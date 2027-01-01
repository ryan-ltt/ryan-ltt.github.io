/* Rooms. The host's tab holds the real game and sends each player their own
 * redacted view. Both roles expose the same shape to the UI:
 *
 *   room.state()     { role, code, seat, started, seats, view, error, notice }
 *   room.move(m)     make a move
 *   room.leave()
 *
 * `open` is injected so node can run this over a fake network. */
(function () {
	'use strict';
	const FD = globalThis.FD = globalThis.FD || {};
	const MAX = 6;
	const BOT_NAMES = ['bot 1', 'bot 2', 'bot 3', 'bot 4', 'bot 5'];
	const AWAY_MS = 10000;      // long enough for a refresh to come back
	const HELLO_MS = 3000;

	function cleanName(raw) {
		return String(raw || '').replace(/\s+/g, ' ').trim().slice(0, 16) || 'player';
	}

	/* opts: { open, code, name, key, onChange, save(data), saved, pace } */
	FD.host = function (opts) {
		const pace = opts.pace === undefined ? 1 : opts.pace;
		const saved = opts.saved;
		const seats = saved ? saved.seats : [{ name: cleanName(opts.name), isBot: false }];
		let game = saved && saved.game ? FD.Game.fromJSON(saved.game, opts.rng) : null;
		let error = '';
		let timer = null;
		let botStep = -1;
		let closed = false;

		// After a host refresh nobody is connected until they say hello again.
		seats.forEach(function (e, i) {
			if (i > 0 && !e.isBot) { e.peer = null; waitForReturn(e); }
		});

		const net = opts.open(opts.code);
		net.on('hello', onHello);
		net.on('act', function (move, peer) {
			const seat = seatOf(peer);
			if (seat < 1 || !game) return;
			const result = game.act(seat, move);
			if (!result.ok) return sendTo(seat, result.error);
			changed();
		});
		net.onPeerLeave(function (peer) {
			const seat = seatOf(peer);
			if (seat < 1) return;
			const e = seats[seat];
			e.peer = null;
			if (game) waitForReturn(e);
			else seats.splice(seat, 1);
			changed();
		});

		function seatOf(peer) {
			return peer ? seats.findIndex(function (e) { return e.peer === peer; }) : -1;
		}

		function waitForReturn(e) {
			e.away = false;
			setTimeout(function () {
				if (closed || e.peer) return;
				e.away = true;
				changed();
			}, AWAY_MS * pace);
		}

		function onHello(msg, peer) {
			if (!msg || !peer) return;
			const tab = String(msg.tab || peer), token = String(msg.token || peer);
			let seat = seatOf(peer);
			// The same tab refreshed, possibly before we noticed the old one go.
			if (seat < 0) seat = seats.findIndex(function (e) { return e.tab === tab; });
			// Or the same browser came back in a new tab.
			if (seat < 0) seat = seats.findIndex(function (e, i) {
				return i > 0 && !e.isBot && !e.peer && e.token === token;
			});
			if (seat < 0) {
				if (game || seats.length >= MAX) {
					return net.send('state', {
						key: opts.key, seat: null,
						notice: game ? "they already started, you'll get in next game" : 'the room is full'
					}, peer);
				}
				seats.push({ name: unique(cleanName(msg.name)), isBot: false });
				seat = seats.length - 1;
			}
			const e = seats[seat];
			e.peer = peer;
			e.tab = tab;
			e.token = token;
			e.away = false;
			changed();
		}

		function unique(name) {
			let out = name, n = 2;
			while (seats.some(function (e) { return e.name === out; })) out = name.slice(0, 13) + ' ' + n++;
			return out;
		}

		function roster() {
			return seats.map(function (e, i) {
				return { name: e.name, isBot: !!e.isBot, here: i === 0 || e.isBot || !!e.peer };
			});
		}

		function payload(seat, err) {
			return {
				key: opts.key, seat: seat, seats: roster(), started: !!game,
				view: game ? game.viewFor(seat) : null, error: err || ''
			};
		}

		function sendTo(seat, err) {
			if (seats[seat].peer) net.send('state', payload(seat, err), seats[seat].peer);
		}

		function changed() {
			if (closed) return;
			if (opts.save) opts.save({ code: opts.code, key: opts.key, seats: seats, game: game ? game.s : null });
			seats.forEach(function (_, i) { if (i > 0) sendTo(i); });
			runBots();
			opts.onChange();
		}

		/* One bot decision at a time. The first answer to a question takes a
		 * moment so people can jump in; the rest follow quickly. */
		function runBots() {
			if (timer || !game) return;
			const autos = function () {
				return game.s.waiting.filter(function (i) { return seats[i].isBot || seats[i].away; });
			};
			if (!autos().length) return;
			const wait = game.s.step === botStep ? 350 : 1600 + Math.random() * 900;
			timer = setTimeout(function () {
				timer = null;
				if (closed || !game) return;
				const list = autos();
				if (list.length) {
					botStep = game.s.step;
					play(list[Math.floor(Math.random() * list.length)]);
				}
				changed();
			}, wait * pace);
		}

		function play(seat) { game.act(seat, FD.botMove(game.viewFor(seat), opts.rng)); }

		function start(starter) {
			if (seats.length < 2) return;
			error = '';
			game = new FD.Game(seats.map(function (e) { return e.name; }), { rng: opts.rng, starter: starter });
			changed();
		}

		const room = {
			state: function () {
				return {
					role: 'host', code: opts.code, seat: 0, started: !!game, seats: roster(),
					view: game ? game.viewFor(0) : null, error: error, notice: ''
				};
			},
			move: function (m) {
				const result = game.act(0, m);
				error = result.ok ? '' : result.error;
				changed();
			},
			addBot: function () {
				if (game || seats.length >= MAX) return;
				const free = BOT_NAMES.filter(function (n) { return !seats.some(function (e) { return e.name === n; }); });
				seats.push({ name: free[0] || unique('bot'), isBot: true });
				changed();
			},
			removeBot: function (seat) {
				if (game || !seats[seat] || !seats[seat].isBot) return;
				seats.splice(seat, 1);
				changed();
			},
			start: function () { if (!game) start(); },
			again: function () { if (game && game.s.phase === 'over') start(game.s.winner); },
			toLobby: function () {
				if (!game || game.s.phase !== 'over') return;
				game = null;
				for (let i = seats.length - 1; i > 0; i--) {
					if (!seats[i].isBot && !seats[i].peer) seats.splice(i, 1);
				}
				changed();
			},
			/* For someone who has wandered off without closing their tab. */
			nudge: function () {
				if (!game) return;
				game.s.waiting.slice().forEach(function (i) {
					if (i > 0 && game.s.waiting.indexOf(i) >= 0) play(i);
				});
				changed();
			},
			leave: function () {
				closed = true;
				clearTimeout(timer);
				if (opts.save) opts.save(null);
				net.leave();
			}
		};
		setTimeout(changed, 0);
		return room;
	};

	/* opts: { open, code, name, token, tab, onChange, pace } */
	FD.join = function (opts) {
		const pace = opts.pace === undefined ? 1 : opts.pace;
		let last = null;
		let hostPeer = null;
		let hostKey = null;
		let notice = 'looking for the room...';

		const net = opts.open(opts.code);
		net.on('state', function (data, peer) {
			// Only the first host we met may speak, though it may change peer id.
			if (!data || (hostKey && data.key !== hostKey)) return;
			hostKey = data.key;
			hostPeer = peer;
			last = data;
			notice = data.notice || '';
			opts.onChange();
		});
		net.onPeerJoin(function (peer) { hello(peer); });
		net.onPeerLeave(function (peer) {
			if (peer !== hostPeer) return;
			hostPeer = null;
			notice = "the host disconnected. if they don't come back the game is over";
			opts.onChange();
		});

		function hello(peer) {
			net.send('hello', { name: cleanName(opts.name), token: opts.token, tab: opts.tab }, peer);
		}
		const timer = setInterval(function () {
			if (!hostPeer || !last || last.seat === null) hello();
		}, HELLO_MS * pace);

		return {
			state: function () {
				const d = last || {};
				const seated = d.seat !== null && d.seat !== undefined;
				return {
					role: 'guest', code: opts.code, seat: seated ? d.seat : null, started: !!d.started,
					seats: d.seats || [], view: seated && d.view ? d.view : null, error: d.error || '', notice: notice
				};
			},
			move: function (m) { if (hostPeer) net.send('act', m, hostPeer); },
			leave: function () { clearInterval(timer); net.leave(); }
		};
	};

	FD.MAX_SEATS = MAX;
})();
