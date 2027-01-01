/* Wires the page to a room: clicks become moves, changes become a redraw. */
(function () {
	'use strict';
	const FD = globalThis.FD;
	const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // no 0/O/1/I
	const SLOW_MS = 25000;
	const app = document.getElementById('app');
	let room = null;
	let slowTimer = null;
	let lastStep = null;
	const ui = { name: get(localStorage, 'fd-name') || '', code: '', message: '', type: null, keep: [], slow: false };

	function get(store, key) { try { return store.getItem(key); } catch (e) { return null; } }
	function put(store, key, value) {
		try { if (value === null) store.removeItem(key); else store.setItem(key, value); } catch (e) { /* private mode */ }
	}
	function random(n) {
		return Array.from(crypto.getRandomValues(new Uint8Array(n)), function (b) { return ALPHABET[b % 32]; }).join('');
	}
	function id(store, key) {
		const value = get(store, key) || random(16);
		put(store, key, value);
		return value;
	}
	function rng() { return crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296; }
	function cleanCode(raw) { return String(raw).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6); }
	function link() { return location.origin + location.pathname + '#join=' + room.state().code; }

	function draw() {
		const s = room && room.state();
		const v = s && s.view;
		const step = v ? v.step : null;
		if (step !== lastStep) {
			lastStep = step;
			ui.type = null;
			ui.keep = [];
			ui.slow = false;
			clearTimeout(slowTimer);
			if (v) slowTimer = setTimeout(function () { ui.slow = true; draw(); }, SLOW_MS);
		}
		const had = document.activeElement && document.activeElement.dataset;
		const log = app.querySelector('.log ol');
		const scroll = log ? log.scrollTop : 0;
		app.innerHTML = FD.render(s, ui, s ? link() : '');
		if (log && app.querySelector('.log ol')) app.querySelector('.log ol').scrollTop = scroll;
		if (had && had.act) {
			const again = app.querySelector('[data-act="' + had.act + '"][data-value="' + had.value + '"]');
			if (again) again.focus({ preventScroll: true });
		}
		document.title = (v && v.waiting.indexOf(v.seat) >= 0 ? '(your move) ' : '') + 'coup';
	}

	function saveHost(data) { put(sessionStorage, 'fd-host', data ? JSON.stringify(data) : null); }

	function ready() {
		if (FD.open) return true;
		ui.message = 'could not load the connection code. check your internet and reload.';
		draw();
		return false;
	}

	function host(saved) {
		if (!ready()) return;
		room = FD.host({
			open: FD.open, rng: rng, code: saved ? saved.code : random(6), key: saved ? saved.key : random(16),
			name: ui.name, saved: saved, save: saveHost, onChange: draw
		});
		draw();
	}

	function join() {
		if (!ready()) return;
		put(sessionStorage, 'fd-in', ui.code);
		history.replaceState(null, '', '#join=' + ui.code);
		room = FD.join({
			open: FD.open, code: ui.code, name: ui.name, onChange: draw,
			token: id(localStorage, 'fd-token'), tab: id(sessionStorage, 'fd-tab')
		});
		draw();
	}

	function move(m) {
		m.step = room.state().view.step;
		room.move(m);
	}

	const on = {
		host: function () { if (named()) host(null); },
		join: function () {
			if (!named()) return;
			if (ui.code.length !== 6) { ui.message = 'a room code has 6 characters'; return draw(); }
			join();
		},
		leave: function () {
			if (!confirm(room.state().role === 'host' ? 'leave? this closes the room for everyone.' : 'leave this room?')) return;
			room.leave();
			room = null;
			ui.code = '';
			put(sessionStorage, 'fd-in', null);
			history.replaceState(null, '', location.pathname);
			draw();
		},
		copy: function (_, button) {
			navigator.clipboard.writeText(link()).then(function () { button.textContent = 'copied'; }, function () {});
		},
		bot: function () { room.addBot(); },
		unbot: function (value) { room.removeBot(Number(value)); },
		start: function () { room.start(); },
		again: function () { room.again(); },
		lobby: function () { room.toLobby(); },
		nudge: function () { room.nudge(); },
		action: function (type) {
			if (!FD.ACTIONS[type].target) return move({ t: 'action', type: type });
			ui.type = type;
			draw();
		},
		untarget: function () { ui.type = null; draw(); },
		target: function (seat) { move({ t: 'action', type: ui.type, target: Number(seat) }); },
		challenge: function () { move({ t: 'challenge' }); },
		pass: function () { move({ t: 'pass' }); },
		block: function (rank) { move({ t: 'block', rank: rank }); },
		card: function (i) { move({ t: 'card', i: Number(i) }); },
		toggle: function (i) {
			i = Number(i);
			ui.keep = ui.keep.indexOf(i) >= 0 ? ui.keep.filter(function (k) { return k !== i; }) : ui.keep.concat(i);
			draw();
		},
		keep: function () { move({ t: 'keep', keep: ui.keep.slice() }); }
	};

	function named() {
		ui.name = ui.name.trim();
		ui.message = ui.name ? '' : 'a name first';
		if (ui.name) put(localStorage, 'fd-name', ui.name);
		else draw();
		return !!ui.name;
	}

	app.addEventListener('click', function (e) {
		const button = e.target.closest('[data-act]');
		if (button) on[button.dataset.act](button.dataset.value, button);
	});
	app.addEventListener('input', function (e) {
		if (e.target.id === 'name') ui.name = e.target.value;
		if (e.target.id === 'code') ui.code = e.target.value = cleanCode(e.target.value);
	});
	app.addEventListener('keydown', function (e) {
		if (e.key === 'Enter' && e.target.tagName === 'INPUT') on[ui.code ? 'join' : 'host']();
	});

	/* The transport is a module, so wait for it before resuming after a refresh. */
	window.addEventListener('load', function () {
		const match = /join=([A-Za-z0-9]+)/.exec(location.hash);
		let saved = null;
		try { saved = JSON.parse(get(sessionStorage, 'fd-host')); } catch (e) { /* start fresh */ }
		if (match) ui.code = cleanCode(match[1]);
		if (match && ui.name && get(sessionStorage, 'fd-in') === ui.code) return join();
		if (!match && saved) return host(saved);
		draw();
	});
	window.addEventListener('hashchange', function () { location.reload(); });
})();
