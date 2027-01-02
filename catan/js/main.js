/* Screen routing plus the new-game menu.
 *
 * Four screens live in the page at once and only one is visible: menu, editor,
 * lobby and game. The fragment says which one to open on load - #map=... (a
 * shared board) goes to the editor, #join=CODE goes to the lobby. */
(function () {
	'use strict';

	const M = window.CatanMap;
	const R = window.CatanRender;
	const Net = window.CatanNet;
	const Lobby = window.CatanLobby;

	const BOT_NAMES = ['ada', 'bram', 'cleo', 'dmitri', 'esther'];

	const menu = {
		choice: { kind: 'preset', id: 'standard' },
		map: null,
		players: [
			{ name: 'you', isBot: false },
			{ name: BOT_NAMES[0], isBot: true },
			{ name: BOT_NAMES[1], isBot: true }
		],
		targetVP: 0,
		specialBuild: null,   // null = auto (on from five players)
		message: '',
		rulesOpen: false
	};

	/* How many players a board can actually seat. The two-apart rule means a board
	 * runs out of settlement spots long before it runs out of hexes, and a table
	 * that outgrows its board does not just get cramped - it can deadlock with
	 * everyone a point or two short and nowhere left to build. */
	function seatsFor(map) {
		const hexes = map.hexes.length;
		if (hexes >= 30) return 6;
		if (hexes >= 19) return 4;
		if (hexes >= 12) return 3;
		return 2;
	}

	let els = {};

	function esc(text) {
		return String(text).replace(/[&<>"]/g, function (ch) {
			return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch];
		});
	}

	function init() {
		els = {
			menu: document.getElementById('screen-menu'),
			editor: document.getElementById('screen-editor'),
			lobby: document.getElementById('screen-lobby'),
			game: document.getElementById('screen-game'),
			setup: document.getElementById('menu-setup'),
			preview: document.getElementById('menu-preview')
		};
		els.setup.addEventListener('click', onMenuClick);
		els.setup.addEventListener('input', onMenuInput);
		Lobby.attach(lobbyHooks());

		const route = parseHash();
		menu.map = M.standardMap();
		if (menu.players[0].name === 'you' && Lobby.savedName()) menu.players[0].name = Lobby.savedName();

		if (route.kind === 'map') {
			showScreen('editor');
			window.CatanEditor.open(route.map, null, editorHooks());
		} else if (route.kind === 'join') {
			Lobby.join(route.code, Lobby.savedName());
		} else {
			showScreen('menu');
		}
		renderMenu();
		window.addEventListener('hashchange', onHashChange);
	}

	/* Pasting an invite link into the address bar of a page that is already open
	 * only changes the fragment - the document never reloads - so without this the
	 * link silently does nothing. Same for the back button. */
	function onHashChange() {
		const route = parseHash();
		if (route.kind === 'join' && route.code) {
			window.CatanUI.stop();
			Lobby.leave();
			return Lobby.join(route.code, Lobby.savedName());
		}
		if (route.kind === 'map') {
			window.CatanUI.stop();
			Lobby.leave();
			showScreen('editor');
			return window.CatanEditor.open(route.map, null, editorHooks());
		}
		if (!location.hash) {
			window.CatanUI.stop();
			Lobby.leave();
			showScreen('menu');
			renderMenu();
		}
	}

	/* One fragment, several meanings. Worth a real parse rather than a stack of
	 * indexOf checks - #replay= is the obvious next one. */
	function parseHash() {
		const hash = location.hash || '';
		if (hash.indexOf('#map=') === 0) {
			try {
				return { kind: 'map', map: M.decode(hash) };
			} catch (err) {
				return { kind: 'menu' };
			}
		}
		if (hash.indexOf('#join=') === 0) return { kind: 'join', code: hash.slice(6) };
		return { kind: 'menu' };
	}

	function showScreen(name) {
		['menu', 'editor', 'lobby', 'game'].forEach(function (key) {
			els[key].classList.toggle('is-visible', key === name);
		});
		document.body.classList.toggle('in-game', name === 'game');
		window.scrollTo(0, 0);
	}

	function toMenu() {
		if (location.hash) history.replaceState(null, '', location.pathname + location.search);
		showScreen('menu');
		renderMenu();
	}

	function lobbyHooks() {
		return {
			onScreen: function () {
				showScreen('lobby');
			},
			onExit: toMenu,
			onNotice: function (text) {
				window.CatanUI.notice(text);
			},
			onGame: function (net, room) {
				showScreen('game');
				window.CatanUI.start(net, { onExit: toMenu, room: room });
			}
		};
	}

	function editorHooks() {
		return {
			onExit: function () {
				showScreen('menu');
				renderMenu();
			},
			onPlay: function (map) {
				menu.choice = { kind: 'custom', id: null };
				menu.map = map;
				showScreen('menu');
				menu.message = 'loaded "' + map.name + '" - pick your players and start';
				renderMenu();
			}
		};
	}

	/* ------------------------------------------------------------------ menu input */

	function onMenuInput(event) {
		const field = event.target;
		if (field.dataset.playerName !== undefined) {
			menu.players[Number(field.dataset.playerName)].name = field.value.slice(0, 16);
		}
	}

	function onMenuClick(event) {
		const button = event.target.closest('[data-act]');
		if (!button) return;
		const act = button.dataset.act;
		const value = button.dataset.value;
		menu.message = '';

		if (act === 'preset') {
			const preset = M.PRESETS.filter(function (p) {
				return p.id === value;
			})[0];
			menu.choice = { kind: 'preset', id: value };
			menu.map = preset.build();
			return renderMenu();
		}
		if (act === 'saved') {
			const record = M.getMap(value);
			if (record) {
				menu.choice = { kind: 'saved', id: value };
				menu.map = M.clone(record.map);
			}
			return renderMenu();
		}
		if (act === 'reroll') {
			if (menu.choice.kind === 'preset') {
				const preset = M.PRESETS.filter(function (p) {
					return p.id === menu.choice.id;
				})[0];
				menu.map = preset.build();
			} else {
				M.assignNumbers(menu.map);
			}
			return renderMenu();
		}
		if (act === 'edit') {
			showScreen('editor');
			window.CatanEditor.open(menu.map, menu.choice.kind === 'saved' ? menu.choice.id : null, editorHooks());
			return;
		}
		if (act === 'new-map') {
			showScreen('editor');
			window.CatanEditor.open(M.fromShape('my map', M.rowsShape([2, 3, 2])), null, editorHooks());
			return;
		}
		if (act === 'add-player') {
			if (menu.players.length >= 6) return;
			const free = BOT_NAMES.filter(function (name) {
				return !menu.players.some(function (p) {
					return p.name === name;
				});
			});
			menu.players.push({ name: free[0] || 'bot', isBot: true });
			return renderMenu();
		}
		if (act === 'drop-player') {
			if (menu.players.length <= 2) return;
			menu.players.splice(Number(value), 1);
			return renderMenu();
		}
		if (act === 'rules') {
			menu.rulesOpen = !menu.rulesOpen;
			return renderMenu();
		}
		if (act === 'resume') {
			const saved = window.CatanUI.savedGame();
			if (saved) play(Net.resume(saved));
			return;
		}
		if (act === 'toggle-bot') {
			const player = menu.players[Number(value)];
			player.isBot = !player.isBot;
			return renderMenu();
		}
		if (act === 'vp') {
			menu.targetVP = Number(value);
			return renderMenu();
		}
		if (act === 'special-build') {
			menu.specialBuild = value === 'auto' ? null : value === 'on';
			return renderMenu();
		}
		if (act === 'start') {
			const report = M.validate(menu.map);
			if (!report.ok) {
				menu.message = report.errors[0];
				return renderMenu();
			}
			return startLocal();
		}
		if (act === 'host') {
			const report = M.validate(menu.map);
			if (!report.ok) {
				menu.message = report.errors[0];
				return renderMenu();
			}
			return Lobby.host(menu.map, gameOptions(), menu.players[0].name);
		}
		if (act === 'join') return Lobby.join('', menu.players[0].name);
	}

	function startLocal() {
		const people = menu.players.filter(function (p) {
			return !p.isBot;
		}).length;
		play(Net.local(menu.map, menu.players.map(function (p, i) {
			// "you" stops meaning anything once several people share the screen.
			const name = p.name.trim();
			return { name: name && !(name === 'you' && people > 1) ? name : 'player ' + (i + 1), isBot: p.isBot };
		}), gameOptions()));
	}

	/* A preset is a recipe, so deal it again. A drawn board is played as drawn. */
	function playAgain() {
		if (menu.choice.kind === 'preset') {
			menu.map = M.PRESETS.filter(function (p) {
				return p.id === menu.choice.id;
			})[0].build();
		}
		startLocal();
	}

	function play(net) {
		showScreen('game');
		window.CatanUI.start(net, { onExit: toMenu, onAgain: playAgain });
	}

	function gameOptions() {
		return { targetVP: menu.targetVP || undefined, specialBuild: menu.specialBuild };
	}

	/* ---------------------------------------------------------------- menu drawing */

	function renderMenu() {
		if (!menu.map) menu.map = M.standardMap();
		R.draw(els.preview, M.buildBoard(menu.map), { robber: menu.map.robber || undefined });
		els.setup.innerHTML = setupMarkup();
	}

	function choice(act, value, label, active) {
		return '<button class="btn btn--small' + (active ? ' is-active' : '') + '" aria-pressed="' + !!active +
			'" data-act="' + act + '" data-value="' + esc(value) + '">' + esc(label) + '</button>';
	}

	function setupMarkup() {
		return resumeMarkup() + boardMarkup() + playersMarkup() + rulesMarkup() + friendsMarkup() + startMarkup();
	}

	function resumeMarkup() {
		const saved = window.CatanUI.savedGame();
		if (!saved) return '';
		return '<div class="resume"><span>game in progress<small>' + esc(saved.players.map(function (p) {
			return p.name;
		}).join(', ')) + '</small></span><button class="btn btn--primary" data-act="resume">continue</button></div>';
	}

	function boardMarkup() {
		const saved = M.loadAll();
		let out = '<div class="block"><h3>board <small>' + menu.map.hexes.length + ' hexes, ' + menu.map.ports.length + ' ports</small></h3>' +
			'<div class="btn-row btn-row--wrap">';
		M.PRESETS.forEach(function (preset) {
			out += choice('preset', preset.id, preset.id, menu.choice.kind === 'preset' && menu.choice.id === preset.id);
		});
		saved.forEach(function (record) {
			out += choice('saved', record.id, record.name, menu.choice.kind === 'saved' && menu.choice.id === record.id);
		});
		if (menu.choice.kind === 'custom') out += '<span class="btn btn--small is-active">' + esc(menu.map.name) + '</span>';
		return out + '</div><div class="btn-row btn-row--wrap">' +
			'<button class="btn btn--small btn--ghost" data-act="reroll">shuffle</button>' +
			'<button class="btn btn--small btn--ghost" data-act="edit">edit</button>' +
			'<button class="btn btn--small btn--ghost" data-act="new-map">draw a new one</button></div></div>';
	}

	function playersMarkup() {
		const few = menu.players.length <= 2;
		let out = '<div class="block"><h3>players</h3>';
		menu.players.forEach(function (player, index) {
			const color = window.CatanGame.PLAYER_COLORS[index % window.CatanGame.PLAYER_COLORS.length];
			out += '<div class="player-setup">' +
				'<span class="swatch" style="background:' + color.fill + '"></span>' +
				'<input type="text" data-player-name="' + index + '" value="' + esc(player.name) + '" maxlength="16" aria-label="player ' + (index + 1) + ' name">' +
				'<button class="btn btn--small btn--kind" data-act="toggle-bot" data-value="' + index + '" title="switch between bot and human">' +
				(player.isBot ? 'bot' : 'human') + '</button>' +
				'<button class="btn btn--small" data-act="drop-player" data-value="' + index + '" aria-label="remove ' + esc(player.name) + '"' +
				(few ? ' disabled' : '') + '>&times;</button></div>';
		});
		if (menu.players.length < 6) out += '<button class="btn btn--small btn--ghost" data-act="add-player">+ add a player</button>';

		const seats = seatsFor(menu.map);
		if (menu.players.length > seats) {
			out += '<p class="hint warn">this board fits ' + seats + '. with ' + menu.players.length +
				' it can fill up before anyone wins' + (seats < 6 ? ' - try the large board.' : '.') + '</p>';
		}
		return out + '</div>';
	}

	function rulesMarkup() {
		// The 5-6 player extension rule. Auto is what you want almost always; the
		// override is there because it plays well at four too.
		const autoOn = menu.players.length >= 5;
		const special = menu.specialBuild === null ? autoOn : menu.specialBuild;
		let out = '<div class="block"><button class="btn btn--ghost btn--fold" data-act="rules" aria-expanded="' + menu.rulesOpen + '">' +
			'<span>rules</span><small>first to ' + (menu.targetVP || 10) + (special ? ', special build' : '') + '</small></button>';
		if (!menu.rulesOpen) return out + '</div>';

		out += '<h4>points to win</h4><div class="btn-row btn-row--wrap">';
		[8, 10, 12].forEach(function (value) {
			out += choice('vp', value, String(value), (menu.targetVP || 10) === value);
		});
		out += '</div>';
		if (menu.targetVP === 12 && menu.players.length >= 5) {
			out += '<p class="hint warn">a big table can fill the board before anyone gets to twelve.</p>';
		}
		out += '<h4>special build phase</h4><div class="btn-row btn-row--wrap">' +
			choice('special-build', 'auto', 'auto (' + (autoOn ? 'on' : 'off') + ')', menu.specialBuild === null) +
			choice('special-build', 'on', 'always', menu.specialBuild === true) +
			choice('special-build', 'off', 'never', menu.specialBuild === false) +
			'</div><p class="hint">lets everyone else build between turns. on by default with five or six.</p>';
		return out + '</div>';
	}

	/* The map travels with the invite, so a board you drew is the board your
	 * friends load - nothing to import at the other end. */
	function friendsMarkup() {
		return '<div class="block"><h3>play online</h3>' + (Lobby.available()
			? '<div class="btn-row"><button class="btn btn--small" data-act="host"' + (M.validate(menu.map).ok ? '' : ' disabled') +
				' title="your browser runs the game, so keep the tab open">host a room</button>' +
				'<button class="btn btn--small" data-act="join">join with a code</button></div>'
			: '<p class="hint bad">could not load - check your connection and reload.</p>') + '</div>';
	}

	function startMarkup() {
		const report = M.validate(menu.map);
		return '<div class="panel-foot">' +
			(menu.message ? '<p class="notice">' + esc(menu.message) + '</p>' : '') +
			(report.ok ? '' : '<p class="hint bad">' + esc(report.errors[0]) + '</p>') +
			'<button class="btn btn--primary btn--wide" data-act="start"' + (report.ok ? '' : ' disabled') + '>start the game</button></div>';
	}

	document.addEventListener('DOMContentLoaded', init);
})();
