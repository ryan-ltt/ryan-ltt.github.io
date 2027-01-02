/* Game screen: draws the board, hand and panels from engine state and turns
 * clicks back into net calls. All rules live in game.js - this file only decides
 * what is worth showing and when the bots get to move.
 *
 * Nothing here mutates the game directly. Every action goes out through
 * `net.send`, which either applies it in this tab (single player, or hosting) or
 * posts it to whoever is hosting. `game` is therefore a *view*: the real thing
 * when authoritative, a redacted copy when a guest. */
window.CatanUI = (function () {
	'use strict';

	const M = window.CatanMap;
	const G = window.CatanGame;
	const AI = window.CatanAI;
	const R = window.CatanRender;

	const BOT_DELAY = 420;
	const MAX_BOT_STEPS = 60;
	const OFFER_MS = 30000;     // online, how long a bot waits for people to answer
	const DELTA_MS = 2600;      // how long "+2" stays on a card after the hand changes
	const SAVE_KEY = 'catan-save';

	const CARD_TEXT = {
		knight: 'move the robber and steal a card. three knights can earn largest army, worth 2 points.',
		roadBuilding: 'build two roads for free.',
		yearOfPlenty: 'take any two cards from the bank.',
		monopoly: 'name a resource and take every card of it from every other player.',
		victoryPoint: 'worth one point. it stays hidden until you win.'
	};

	let game = null;
	let net = null;
	let seat = null;       // the seat this browser plays, or null for hot seat
	let hooks = {};
	let els = null;
	let timer = null;
	let botSteps = 0;
	let asked = {};        // bot id -> its last offer, and when it may repeat it
	let offeredOn = null;  // the turn a bot last made an offer on: one each is plenty
	let offerUntil = 0;
	let ui = freshUi();

	function freshUi() {
		return {
			mode: null,          // 'road' | 'settlement' | 'city' | null
			modal: null,
			message: null,       // { text, bad }
			holder: null,        // hot seat: who has picked the device up
			seenEnd: false,
			hand: null,          // last hand drawn, to work out what changed
			delta: null
		};
	}

	function esc(text) {
		return String(text).replace(/[&<>"]/g, function (ch) {
			return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch];
		});
	}

	/* ------------------------------------------------------------ start and stop */

	/* The elements outlive any one game, so they are wired up exactly once. */
	function wire() {
		if (els) return;
		els = {
			board: document.getElementById('game-board'),
			panel: document.getElementById('game-panel'),
			status: document.getElementById('game-status'),
			players: document.getElementById('game-players'),
			log: document.getElementById('game-log'),
			dock: document.getElementById('game-dock'),
			modal: document.getElementById('game-modal')
		};
		els.board.addEventListener('click', onBoardClick);
		els.board.addEventListener('keydown', onBoardKey);
		els.panel.addEventListener('click', onPanelClick);
		els.modal.addEventListener('click', onModalClick);
		document.addEventListener('keydown', onEscape);
	}

	function start(connection, callbacks) {
		wire();
		hooks = callbacks || {};
		net = connection;
		seat = net.seat;
		game = net.game();
		ui = freshUi();
		botSteps = 0;
		asked = {};
		offeredOn = null;
		offerUntil = 0;

		net.onUpdate(function () {
			update();
			if (net && net.authoritative) schedule(120);
		});

		update();
		schedule();
		return game;
	}

	function stop() {
		if (timer) clearTimeout(timer);
		timer = null;
		if (net) net.close();
		net = null;
		game = null;
	}

	function exit() {
		stop();
		if (hooks.onExit) hooks.onExit();
	}

	/* ------------------------------------------------------------- saved games */

	/* Only games that live entirely in this browser. An online game belongs to its
	 * room, and guests never hold the real state at all. */
	function save() {
		if (!net || net.mode !== 'local') return;
		try {
			if (game.phase === 'over') localStorage.removeItem(SAVE_KEY);
			else localStorage.setItem(SAVE_KEY, JSON.stringify(game.toJSON()));
		} catch (err) {
			// Storage full or blocked: the game still plays, it just will not resume.
		}
	}

	function savedGame() {
		try {
			const data = JSON.parse(localStorage.getItem(SAVE_KEY));
			return data && data.v === 1 && data.players && data.map ? data : null;
		} catch (err) {
			return null;
		}
	}

	/* ------------------------------------------------------------------ plumbing */

	/* Bots, and therefore the timer, only exist where the real state does. */
	function schedule(delay) {
		if (timer) clearTimeout(timer);
		timer = null;
		if (!net || !net.authoritative) return;
		timer = setTimeout(tick, delay === undefined ? BOT_DELAY : delay);
	}

	/* Send an intent and re-render on the answer. Guests answer over the network,
	 * so the callback may land a round trip later - or never, if the tab has
	 * moved on by then. */
	function send(action, args, cb) {
		if (!net) return;
		net.send(action, args, function (result) {
			if (!net) return;
			const answer = result || { ok: true };
			if (answer.ok) save();
			if (cb) cb(answer);
			else report(answer);
		});
	}

	function update() {
		if (!net) return;
		if (!net.authoritative) game = net.game();
		if (!game) return;
		if (!mine(game.current().id) || !(game.canBuildNow() || game.hasFreeRoad())) ui.mode = null;
		attend();
		render();
	}

	/* Whether this browser may act for a seat. Hot seat: anyone not a bot.
	 * Online: your own seat and nobody else's. */
	function mine(playerId) {
		if (!game || !game.players[playerId]) return false;
		if (seat === null) return !game.players[playerId].isBot;
		return playerId === seat;
	}

	function humans() {
		return game.players.filter(function (p) {
			return !p.isBot;
		});
	}

	/* Several people round one screen, so hands need hiding between turns. */
	function sharedScreen() {
		return seat === null && humans().length > 1;
	}

	/* Whose cards are face up right now, or null. */
	function viewer() {
		if (seat !== null) return game.players[seat];
		const people = humans();
		if (people.length === 1) return people[0];
		const player = game.current();
		if (player.isBot || game.phase === 'discard') return null;
		return game.phase === 'setup' || ui.holder === player.id ? player : null;
	}

	/* Something happened outside the game worth saying out loud - the host closing
	 * their tab, mostly, which otherwise just looks like everyone going quiet. */
	function notice(text) {
		if (!net || !game) return;
		ui.message = { text: text, bad: true };
		render();
	}

	/* Open whatever dialog the state is waiting on. Derived from the state rather
	 * than from the click that caused it, so it also works after a refresh. */
	function attend() {
		if (!game) return;
		const open = ui.modal && ui.modal.kind;
		if (open === 'discard' && !game.pendingDiscards[ui.modal.playerId]) ui.modal = null;
		if (open === 'steal' && !game.awaitingSteal) ui.modal = null;
		// Who it is for gets worked out afresh below, in case the turn moved on.
		if (open === 'handover') ui.modal = null;
		if (ui.modal) return;

		if (game.phase === 'over') {
			ui.message = null;
			if (!ui.seenEnd) ui.modal = { kind: 'gameover' };
			return;
		}

		let who;
		if (game.phase === 'discard') who = Object.keys(game.pendingDiscards).map(Number).filter(mine)[0];
		else if (mine(game.current().id)) who = game.current().id;
		if (who === undefined) return;
		// About to be skipped by tick(), so not worth passing the screen for.
		if (net.authoritative && game.phase === 'build' && !game.canBuyAnything(who)) return;

		if (sharedScreen() && game.phase !== 'setup' && ui.holder !== who) {
			ui.modal = { kind: 'handover', playerId: who };
		} else if (game.phase === 'discard') {
			ui.modal = { kind: 'discard', playerId: who, picks: G.emptyResources() };
		} else if (game.awaitingSteal) {
			ui.modal = { kind: 'steal', candidates: game.awaitingSteal };
		}
	}

	/* --------------------------------------------------------------- bot driving */

	/* Bots act on the state directly rather than through net.send: they are the
	 * host's own code, running where the real hands are, so there is nobody to
	 * authorise them against. Each step is followed by a push to the guests. */
	function refresh() {
		net.sync();
		save();
		update();
	}

	/* A bot's trade offer, start to finish. Returns true if it used this tick. */
	function botTrade() {
		if (game.phase !== 'main') return false;

		if (game.offer) {
			// At one screen a bot waits as long as it takes. Online, one person who has
			// wandered off must not hold up the table.
			const online = net.mode === 'host';
			const late = online && offerUntil && Date.now() >= offerUntil;
			if (AI.answerOffer(game, late)) {
				if (online && !offerUntil) offerUntil = Date.now() + OFFER_MS;
				refresh();
				if (online) schedule(Math.max(0, offerUntil - Date.now()));
				return true;
			}
			offerUntil = 0;
			if (AI.closeOffer(game)) delete asked[game.current().id];
			refresh();
			schedule();
			return true;
		}

		if (offeredOn === game.turn) return false;
		const bot = game.current().id;
		const offer = AI.proposal(game);
		if (!offer) return false;
		// Turned down lately? Do not nag.
		const key = JSON.stringify(offer);
		if (asked[bot] && asked[bot].key === key && game.turn < asked[bot].again) return false;

		offeredOn = game.turn;
		asked[bot] = { key: key, again: game.turn + 3 * game.players.length };
		if (!game.openOffer(offer.give, offer.want).ok) return false;
		AI.answerOffer(game);
		refresh();
		// Long enough to read who said what before it closes.
		schedule(BOT_DELAY * 2);
		return true;
	}

	function tick() {
		timer = null;
		if (!game) return;
		if (game.phase === 'over') return update();

		if (game.phase === 'discard') {
			const bot = Object.keys(game.pendingDiscards).map(Number).filter(function (id) {
				return game.players[id].isBot;
			})[0];
			// Humans discard for themselves; their action reschedules us.
			if (bot === undefined) return update();
			game.discard(bot, AI.discard(game, bot));
			refresh();
			return schedule();
		}

		// Nobody should have to click through a special build they cannot use.
		let skipped = false;
		while (game.phase === 'build' && !game.canBuyAnything(game.current().id)) {
			game.endTurn();
			botSteps = 0;
			skipped = true;
		}
		if (skipped) {
			refresh();
			return schedule();
		}

		if (!game.current().isBot) return update();
		if (botTrade()) return;

		if (game.phase === 'setup') {
			if (game.setupStep === 'settlement') game.placeSetupSettlement(AI.setupSettlement(game));
			else game.placeSetupRoad(AI.setupRoad(game));
		} else if (game.phase === 'robber') {
			if (game.awaitingSteal) {
				// A player dropped out halfway through stealing and a bot took over.
				game.chooseVictim(game.awaitingSteal[0]);
			} else {
				const choice = AI.robberChoice(game);
				game.moveRobber(choice.hex, choice.victim);
			}
		} else {
			// 'build' is the special build phase between turns, where endTurn means
			// "done building" rather than "next player".
			botSteps++;
			const wantsMore = botSteps < MAX_BOT_STEPS && AI.step(game);
			if (!wantsMore && game.canBuildNow()) {
				game.endTurn();
				botSteps = 0;
			}
		}
		refresh();
		schedule();
	}

	/* ---------------------------------------------------------------- board input */

	function onBoardClick(event) {
		const target = event.target.closest('[data-hex],[data-vertex],[data-edge]');
		if (!target || !game || !mine(game.current().id)) return;
		if (target.dataset.vertex) handleVertex(target.dataset.vertex);
		else if (target.dataset.edge) handleEdge(target.dataset.edge);
		else if (target.dataset.hex) handleHex(target.dataset.hex);
	}

	function onBoardKey(event) {
		if (event.key !== 'Enter' && event.key !== ' ') return;
		event.preventDefault();
		onBoardClick(event);
	}

	function handleVertex(key) {
		if (game.phase === 'setup') return send('placeSetupSettlement', [key]);
		if (ui.mode === 'settlement' || ui.mode === 'city') {
			return send(ui.mode === 'city' ? 'buildCity' : 'buildSettlement', [key], function (result) {
				if (result.ok) ui.mode = null;
				report(result);
			});
		}
	}

	function handleEdge(key) {
		if (game.phase === 'setup') return send('placeSetupRoad', [key]);
		if (ui.mode === 'road') {
			return send('buildRoad', [key], function (result) {
				if (result.ok && (!game.freeRoads || !game.hasSpotFor(game.current().id, 'road'))) ui.mode = null;
				report(result);
			});
		}
	}

	function handleHex(key) {
		if (game.phase === 'robber') send('moveRobber', [key]);
	}

	/* `done` is what to say when it worked; by default, nothing. */
	function report(result, done) {
		if (!net) return;
		ui.message = !result.ok ? { text: result.error, bad: true } : done ? { text: done } : null;
		update();
		if (net.authoritative && result.ok) schedule(120);
	}

	/* ---------------------------------------------------------------- panel input */

	function onPanelClick(event) {
		const button = event.target.closest('[data-act]');
		if (!button || !game) return;
		const act = button.dataset.act;
		const value = button.dataset.value;

		if (act === 'quit') {
			// A local game is saved and waiting on the menu; an online one is not.
			if (net.mode === 'local' || game.phase === 'over') return exit();
			return openModal('leave');
		}
		if (act === 'roll') return send('rollDice');
		if (act === 'end-turn') {
			ui.mode = null;
			return send('endTurn');
		}
		if (act === 'mode') {
			ui.mode = ui.mode === value ? null : value;
			ui.message = null;
			return render();
		}
		if (act === 'buy-dev') {
			return send('buyDev', [], function (result) {
				report(result, 'you drew ' + G.DEV_LABELS[result.card]);
			});
		}
		if (act === 'trade') return openModal('trade', { give: G.emptyResources(), want: G.emptyResources() });
		if (act === 'card') return openModal('card', { card: value, picks: [] });
		if (act === 'results') return openModal('gameover');
		if (act === 'offer-cancel') return send('cancelOffer');
		if (act === 'offer-respond') {
			const parts = value.split(':');
			return send('respondToOffer', [Number(parts[0]), parts[1] === 'yes']);
		}
		if (act === 'offer-accept') return send('acceptTradeWith', [Number(value)]);
	}

	/* ------------------------------------------------------------- modal input */

	function openModal(kind, data) {
		ui.modal = Object.assign({ kind: kind }, data || {});
		ui.message = null;
		render();
	}

	function closeModal() {
		if (ui.modal && ui.modal.kind === 'gameover') ui.seenEnd = true;
		ui.modal = null;
		update();
		schedule(120);
	}

	const DISMISSIBLE = { trade: 1, card: 1, leave: 1, gameover: 1 };

	function onEscape(event) {
		if (event.key !== 'Escape' || !game) return;
		if (ui.modal) {
			if (DISMISSIBLE[ui.modal.kind]) closeModal();
		} else if (ui.mode) {
			ui.mode = null;
			render();
		}
	}

	/* Anything a dialog sends: close it if that worked, explain inside it if not. */
	function sendFromModal(action, args, done) {
		send(action, args, function (result) {
			if (result.ok) ui.modal = null;
			report(result, done);
		});
	}

	function onModalClick(event) {
		if (!ui.modal || !game) return;
		if (event.target === els.modal && DISMISSIBLE[ui.modal.kind]) return closeModal();
		const button = event.target.closest('[data-modal]');
		if (!button) return;
		const act = button.dataset.modal;
		const value = button.dataset.value;
		const modal = ui.modal;

		if (act === 'close') return closeModal();
		if (act === 'exit') return exit();
		if (act === 'again') {
			const again = hooks.onAgain;
			stop();
			return again();
		}
		if (act === 'handover') {
			ui.holder = modal.playerId;
			ui.hand = null;
			ui.message = null;
			return closeModal();
		}

		if (act === 'discard-adjust') {
			const parts = value.split(':');
			const next = modal.picks[parts[0]] + Number(parts[1]);
			const held = game.players[modal.playerId].resources[parts[0]];
			const room = game.pendingDiscards[modal.playerId] - G.countCards(modal.picks);
			if (next >= 0 && next <= held && Number(parts[1]) <= room) modal.picks[parts[0]] = next;
			return render();
		}
		if (act === 'discard-confirm') {
			return sendFromModal('discard', [modal.playerId, Object.assign({}, modal.picks)]);
		}
		if (act === 'steal') return sendFromModal('chooseVictim', [Number(value)]);

		if (act === 'play') {
			return sendCard(modal.card, modal.card === 'yearOfPlenty' ? { resources: modal.picks } : {});
		}
		if (act === 'monopoly') return sendCard('monopoly', { resource: value });
		if (act === 'yop-pick') {
			modal.picks.push(value);
			return render();
		}
		if (act === 'yop-drop') {
			modal.picks.splice(Number(value), 1);
			return render();
		}

		if (act === 'trade-adjust') {
			const parts = value.split(':');
			const side = modal[parts[0]];
			const other = modal[parts[0] === 'give' ? 'want' : 'give'];
			const held = game.current().resources[parts[1]];
			const limit = parts[0] === 'give' ? held : 19;
			side[parts[1]] = Math.max(0, Math.min(limit, side[parts[1]] + Number(parts[2])));
			if (side[parts[1]]) other[parts[1]] = 0;
			return render();
		}
		if (act === 'trade-bank') {
			const swaps = bankSwaps(game.current(), modal);
			if (swaps) bankTrade(swaps);
			return;
		}
		if (act === 'trade-offer') {
			return sendFromModal('openOffer', [Object.assign({}, modal.give), Object.assign({}, modal.want)]);
		}
	}

	function sendCard(card, args) {
		send('playDev', [card, args], function (result) {
			if (result.ok) {
				ui.modal = null;
				if (card === 'roadBuilding') ui.mode = 'road';
			}
			report(result);
		});
	}

	/* The engine swaps one card at a time. Turn "8 ore for 2 brick" into the list
	 * of single swaps that adds up to it, or null if the rates do not work out. */
	function bankSwaps(player, trade) {
		const out = [];
		const wanted = [];
		M.RESOURCES.forEach(function (res) {
			for (let i = 0; i < trade.want[res]; i++) wanted.push(res);
		});
		const exact = M.RESOURCES.every(function (res) {
			const ratio = game.tradeRatio(player, res);
			for (let i = 0; i < trade.give[res] / ratio; i++) out.push([res]);
			return trade.give[res] % ratio === 0 && trade.want[res] <= game.bank[res];
		});
		if (!exact || !wanted.length || out.length !== wanted.length) return null;
		return out.map(function (swap, i) {
			return [swap[0], wanted[i]];
		});
	}

	function bankTrade(swaps) {
		send('tradeBank', swaps[0], function (result) {
			if (result.ok && swaps.length > 1) return bankTrade(swaps.slice(1));
			if (result.ok) ui.modal = null;
			report(result);
		});
	}

	/* -------------------------------------------------------------------- drawing */

	/* Replace an element's contents only when they changed. Bots tick twice a
	 * second, and rewriting everything each time loses focus and scroll position,
	 * and eats any click whose press and release straddle the redraw. */
	function paint(el, markup) {
		if (el.__markup === markup) return;
		el.__markup = markup;
		const active = document.activeElement;
		const button = active && el.contains(active) ? active.closest('[data-act],[data-modal]') : null;
		const data = button && Object.assign({}, button.dataset);
		el.innerHTML = markup;
		if (!data) return;
		const again = Array.from(el.querySelectorAll('[data-act],[data-modal]')).filter(function (b) {
			return b.dataset.act === data.act && b.dataset.modal === data.modal && b.dataset.value === data.value;
		})[0];
		if (again) again.focus({ preventScroll: true });
	}

	function render() {
		if (!game) return;
		trackHand();
		drawBoard();
		paint(els.status, statusMarkup());
		paint(els.players, playersMarkup());
		paint(els.log, logMarkup());
		paint(els.dock, dockMarkup());

		const opening = !!ui.modal && !els.modal.classList.contains('is-open');
		els.modal.classList.toggle('is-open', !!ui.modal);
		els.modal.classList.toggle('modal--solid', !!ui.modal && ui.modal.kind === 'handover');
		paint(els.modal, modalMarkup());
		if (opening) {
			const dialog = els.modal.querySelector('.dialog');
			if (dialog) dialog.focus({ preventScroll: true });
		}
	}

	/* Remember what just changed in the visible hand, so the cards can say so. */
	function trackHand() {
		const player = viewer();
		if (!player) {
			ui.hand = null;
			ui.delta = null;
			return;
		}
		const now = Object.assign({ id: player.id }, player.resources);
		if (ui.hand && ui.hand.id === now.id) {
			const changes = {};
			let any = false;
			M.RESOURCES.forEach(function (res) {
				if (now[res] !== ui.hand[res]) {
					changes[res] = now[res] - ui.hand[res];
					any = true;
				}
			});
			if (any) {
				ui.delta = changes;
				setTimeout(function () {
					if (ui.delta !== changes) return;
					ui.delta = null;
					render();
				}, DELTA_MS);
			}
		} else {
			ui.delta = null;
		}
		ui.hand = now;
	}

	function drawBoard() {
		const player = game.current();
		const opts = { robber: game.robber, game: game };
		if (game.dice && game.phase !== 'roll') opts.roll = game.dice[0] + game.dice[1];

		if (mine(player.id)) {
			if (game.phase === 'setup') {
				if (game.setupStep === 'settlement') opts.vertexTargets = game.legalSetupSettlements();
				else opts.edgeTargets = game.legalSetupRoads();
			} else if (game.phase === 'robber' && !game.awaitingSteal) {
				opts.hexTargets = Object.keys(game.board.hexes).filter(function (key) {
					return key !== game.robber;
				});
			} else if (ui.mode) {
				if (ui.mode === 'road') opts.edgeTargets = game.legalRoads(player.id);
				if (ui.mode === 'settlement') opts.vertexTargets = game.legalSettlements(player.id);
				if (ui.mode === 'city') opts.vertexTargets = game.legalCities(player.id);
			}
		}
		els.board.style.setProperty('--who', player.fill);
		R.draw(els.board, game.board, opts);
	}

	function cardCount(n) {
		return n + (n === 1 ? ' card' : ' cards');
	}

	function swatch(player) {
		return '<span class="swatch" style="background:' + player.fill + '"></span>';
	}

	/* ------------------------------------------------------------------ status */

	function statusMarkup() {
		const over = game.phase === 'over';
		const player = over ? game.players[game.winner] : game.current();
		const message = ui.message
			? '<span class="turn-prompt' + (ui.message.bad ? ' turn-prompt--bad' : '') + '" role="status">' + esc(ui.message.text) + '</span>'
			: '<span class="turn-prompt">' + esc(prompt(player)) + '</span>';
		// During the special build phase the bar follows whoever is building, so it
		// has to say so.
		const tag = game.phase === 'build' ? '<span class="tag">special build</span>' : '';
		return '<div class="turn-bar" style="border-left-color:' + player.fill + '">' +
			'<span class="turn-text"><span class="turn-name">' + esc(over ? 'game over' : whose(player)) + '</span>' + tag + message + '</span>' +
			diceMarkup() + '</div>' +
			'<div class="status-side">' + roomMarkup() +
			'<span class="status-goal">first to ' + game.targetVP + '</span>' +
			'<button class="btn btn--small" data-act="quit">leave</button></div>';
	}

	function whose(player) {
		return player.name === 'you' ? 'your turn' : player.name + "'s turn";
	}

	function diceMarkup() {
		if (!game.dice) return '';
		return '<span class="dice" role="img" aria-label="rolled ' + (game.dice[0] + game.dice[1]) + '">' +
			game.dice.map(dieMarkup).join('') + '<b>' + (game.dice[0] + game.dice[1]) + '</b></span>';
	}

	function dieMarkup(n) {
		const spots = [];
		if (n % 2) spots.push([12, 12]);
		if (n > 1) spots.push([6.5, 6.5], [17.5, 17.5]);
		if (n > 3) spots.push([17.5, 6.5], [6.5, 17.5]);
		if (n === 6) spots.push([6.5, 12], [17.5, 12]);
		return '<svg class="die" viewBox="0 0 24 24"><rect x="1" y="1" width="22" height="22" rx="4"/>' +
			spots.map(function (s) {
				return '<circle cx="' + s[0] + '" cy="' + s[1] + '" r="2.2"/>';
			}).join('') + '</svg>';
	}

	/* Hosting is worth stating plainly: the host's browser holds every hand, and
	 * closing the tab ends the game for everyone. */
	function roomMarkup() {
		if (!hooks.room) return '';
		return '<span class="tag" title="' +
			(net.mode === 'host'
				? 'you are hosting - keep this tab open, and you can see everyone&#39;s cards'
				: 'hosted by ' + esc(hooks.room.host || 'another player')) + '">' +
			esc(hooks.room.code) + (net.mode === 'host' ? ' &middot; hosting' : '') + '</span>';
	}

	/* Is an offer from somebody else waiting on a person at this screen? */
	function offerWaiting() {
		return !!game.offer && !mine(game.offer.from) && Object.keys(game.offer.responses).some(function (id) {
			return game.offer.responses[id] === 'pending' && mine(Number(id));
		});
	}

	function prompt(player) {
		const yours = mine(player.id);
		if (offerWaiting()) return 'has a trade for you';
		if (game.phase === 'over') {
			const winner = game.players[game.winner].name;
			return winner === 'you' ? 'you win' : winner + ' wins';
		}
		if (game.phase === 'discard') {
			if (seat !== null && game.pendingDiscards[seat]) return 'pick cards to discard';
			return 'waiting on the discards';
		}
		if (game.phase === 'robber') return yours ? 'pick a hex for the robber' : 'moving the robber';
		if (game.phase === 'setup') {
			if (!yours) return 'setting up';
			return game.setupStep === 'settlement' ? 'pick a corner for a settlement' : 'pick an edge for its road';
		}
		if (game.phase === 'roll' && !ui.mode) {
			return yours ? 'roll the dice' : (player.isBot ? 'thinking' : 'waiting on the roll');
		}
		if (yours && ui.mode) {
			if (ui.mode === 'road' && game.freeRoads) return 'place a free road - ' + game.freeRoads + ' left';
			return ui.mode === 'city' ? 'pick a settlement to upgrade' : 'pick a spot for the ' + ui.mode;
		}
		if (game.phase === 'build') return yours ? 'build or buy before the next roll' : 'building';
		return yours ? 'build or trade' : 'playing';
	}

	/* -------------------------------------------------------------------- dock */

	function dockMarkup() {
		const player = viewer();
		return offerMarkup() +
			'<div class="dock-head">' + (player ? handHead(player) : '<h3>hands are hidden between turns</h3>') + '</div>' +
			'<div class="dock-row"><div class="cards">' + (player ? handMarkup(player) : '') + '</div>' + actionsMarkup() + '</div>';
	}

	function handMarkup(player) {
		return M.RESOURCES.map(function (res) {
			const count = player.resources[res];
			const ratio = game.tradeRatio(player, res);
			const change = ui.delta && ui.delta[res];
			return '<span class="card' + (count ? '' : ' card--empty') + '" title="' + count + ' ' + res + ' - the bank takes ' +
				ratio + ' for 1">' + R.icon(res) + '<b>' + count + '</b><small>' + res + '</small>' +
				(change ? '<i class="card-delta' + (change < 0 ? ' card-delta--down' : '') + '">' +
					(change > 0 ? '+' : '') + change + '</i>' : '') + '</span>';
		}).join('');
	}

	/* Development cards sit on the title line, so holding some never makes the dock
	 * taller and the board smaller. */
	function handHead(player) {
		const devs = Object.keys(G.DEV_LABELS).map(function (key) {
			const count = player.dev[key] + player.devPending[key];
			if (!count) return '';
			return '<button class="btn btn--small' + (cardBlock(player, key) ? '' : ' btn--primary') +
				'" data-act="card" data-value="' + key + '">' + esc(G.DEV_LABELS[key]) + (count > 1 ? ' x' + count : '') + '</button>';
		}).join('');

		const total = G.countCards(player.resources);
		const name = player.name === 'you' ? 'your hand' : player.name + "'s hand";
		return '<h3>' + esc(name) + ' <small' + (total > 7 ? ' class="is-risky" title="a 7 makes you discard half"' : '') +
			'>' + cardCount(total) + '</small></h3>' + devs;
	}

	/* Why a development card cannot be played right now, or '' if it can. */
	function cardBlock(player, key) {
		if (key === 'victoryPoint') return 'nothing to play - it already counts.';
		if (!player.dev[key]) return 'bought this turn - playable from your next one.';
		if (game.current().id !== player.id || game.phase === 'build') return 'playable on your turn.';
		if (game.playedDevThisTurn) return 'only one card per turn.';
		if (game.phase === 'main' || game.phase === 'roll') return '';
		return 'not right now.';
	}

	/* Always the same buttons in the same places, greyed when they do not apply,
	 * so the board never jumps as turns pass. */
	function actionsMarkup() {
		const player = game.current();
		const yours = mine(player.id) && !!viewer();
		const building = yours && game.canBuildNow();
		const trading = yours && game.phase === 'main';

		const items = [
			{ what: 'road', label: 'road' },
			{ what: 'settlement', label: 'settlement' },
			{ what: 'city', label: 'city' },
			{ what: 'dev', label: 'card' }
		].map(function (item) {
			const dev = item.what === 'dev';
			const free = item.what === 'road' && yours && game.hasFreeRoad();
			let why = '';
			if (!building && !free) why = 'not right now';
			else if (dev && !game.deckCount()) why = 'the deck is empty';
			else if (!dev && game.piecesLeft(player.id, item.what) <= 0) why = 'none left to place';
			else if (!dev && !game.hasSpotFor(player.id, item.what)) why = 'nowhere to put one';
			else if (!free && !G.canAfford(player.resources, G.COSTS[item.what])) why = 'you cannot afford it';
			const left = dev ? game.deckCount() : yours ? game.piecesLeft(player.id, item.what) : null;
			const title = (free ? 'free' : G.costLabel(G.COSTS[item.what])) +
				(left === null ? '' : ' - ' + left + ' left') + (why && building ? ' - ' + why : '');
			return '<button class="btn btn--build' + (ui.mode === item.what ? ' is-active' : '') + '" ' +
				(dev ? 'data-act="buy-dev"' : 'data-act="mode" data-value="' + item.what + '"') +
				(why ? ' disabled' : '') + ' title="' + esc(title) + '">' +
				'<span class="btn-title">' + R.icon(item.what) + item.label + '</span>' +
				(free ? '<span class="cost">free</span>' : costMarkup(G.COSTS[item.what], building ? player : null)) + '</button>';
		}).join('');

		let main;
		if (game.phase === 'over') {
			main = '<button class="btn btn--primary" data-act="results">results</button>';
		} else if (game.phase === 'roll') {
			main = '<button class="btn btn--primary" data-act="roll"' + (yours ? '' : ' disabled') + '>roll</button>';
		} else {
			main = '<button class="btn btn--primary" data-act="end-turn"' + (building ? '' : ' disabled') + '>' +
				(game.phase === 'build' ? 'done' : 'end turn') + '</button>';
		}
		return '<div class="actions">' + items +
			'<button class="btn" data-act="trade"' + (trading ? '' : ' disabled') + '>trade</button>' + main + '</div>';
	}

	/* The price as a row of icons, faded where the hand comes up short. */
	function costMarkup(cost, player) {
		return '<span class="cost" aria-label="' + esc(G.costLabel(cost)) + '">' + Object.keys(cost).map(function (res) {
			let out = '';
			for (let i = 0; i < cost[res]; i++) {
				const short = player && player.resources[res] <= i;
				out += '<span' + (short ? ' class="is-short"' : '') + '>' + R.icon(res) + '</span>';
			}
			return out;
		}).join('') + '</span>';
	}

	function offerMarkup() {
		const offer = game.offer;
		if (!offer) return '';
		const from = game.players[offer.from];
		const replies = Object.keys(offer.responses).map(Number).map(function (id) {
			const other = game.players[id];
			const state = offer.responses[id];
			let out = '<span class="reply">' + swatch(other) + esc(other.name) + ' ';
			if (state === 'pending' && mine(id)) {
				const canPay = G.canAfford(other.resources, offer.want);
				out += '<button class="btn btn--small btn--primary" data-act="offer-respond" data-value="' + id + ':yes"' +
					(canPay ? '' : ' disabled title="' + esc(other.name) + ' does not have those cards"') + '>accept</button>' +
					'<button class="btn btn--small" data-act="offer-respond" data-value="' + id + ':no">pass</button>';
			} else if (state === 'accept' && mine(offer.from)) {
				// Only the player who made the offer gets to close it.
				out += '<button class="btn btn--small btn--primary" data-act="offer-accept" data-value="' + id + '">trade</button>';
			} else {
				out += '<em>' + { pending: 'thinking', accept: 'accepted', decline: 'passed' }[state] + '</em>';
			}
			return out + '</span>';
		}).join('');
		return '<div class="offer"><span class="offer-terms">' + swatch(from) +
			esc(from.name === 'you' ? 'you offer' : from.name + ' offers') + bundle(offer.give) + 'for' + bundle(offer.want) + '</span>' +
			'<span class="replies">' + replies + '</span>' +
			(mine(offer.from) ? '<button class="btn btn--small" data-act="offer-cancel">withdraw</button>' : '') + '</div>';
	}

	function bundle(res) {
		return '<span class="bundle" title="' + esc(G.describe(res)) + '">' + M.RESOURCES.filter(function (key) {
			return res[key];
		}).map(function (key) {
			return '<b>' + res[key] + '</b>' + R.icon(key);
		}).join('') + '</span>';
	}

	/* ----------------------------------------------------------- players and log */

	function playersMarkup() {
		const looking = viewer();
		const acting = game.phase === 'discard' ? null : game.current().id;
		return '<h3>players</h3><div class="player-rows">' + game.players.map(function (p) {
			const open = looking === p || game.phase === 'over';
			const points = open ? game.points(p) : game.publicPoints(p);
			const note = game.pendingDiscards[p.id] ? 'discarding' : p.id === seat ? 'you' : p.isBot ? 'bot' : '';
			return '<div class="player-row' + (p.id === acting ? ' is-current' : '') + '" style="--who:' + p.fill + '">' +
				'<span class="player-name">' + swatch(p) + '<span>' + esc(p.name) + '</span>' +
				(note ? ' <em>' + note + '</em>' : '') + '</span>' +
				'<b class="player-vp" title="' + (open ? 'victory points' : 'victory points, not counting hidden cards') + '">' + points + '</b>' +
				'<span class="player-stats">' +
				'<span title="resource cards">' + cardCount(G.handSize(p)) + '</span>' +
				'<span title="development cards in hand">' + G.devTotal(p) + ' dev</span>' +
				'<span class="' + (game.largestArmy === p.id ? 'is-award' : '') + '" title="knights played' +
				(game.largestArmy === p.id ? ' - largest army, 2 points' : '') + '">' + p.knightsPlayed + ' army</span>' +
				'<span class="' + (game.longestRoadHolder === p.id ? 'is-award' : '') + '" title="longest road' +
				(game.longestRoadHolder === p.id ? ' - 2 points' : '') + '">' + p.longestRoad + ' road</span>' +
				'</span></div>';
		}).join('') + '</div>';
	}

	/* The engine writes every line in the third person. "you" is the default name,
	 * so fix up the verbs: "you rolls 5" reads like a bug. */
	function phrase(text) {
		return text
			.replace(/(^|- )you (has|is|[a-z]+s)\b/g, function (all, lead, verb) {
				return lead + 'you ' + ({ has: 'have', is: 'are' }[verb] || verb.slice(0, -1));
			})
			.replace(/^(you .* and )(takes|collects)\b/, function (all, lead, verb) {
				return lead + verb.slice(0, -1);
			});
	}

	function logMarkup() {
		const entries = game.log.slice(-60).reverse().map(function (entry) {
			const text = entry.text.replace(/^--- /, '');
			const who = game.players.filter(function (p) {
				return text.indexOf(p.name + ' ') === 0;
			})[0];
			return '<li class="log-' + entry.kind + '"' + (who ? ' style="border-left-color:' + who.fill + '"' : '') + '>' +
				esc(phrase(text)) + '</li>';
		}).join('');
		return '<h3>log</h3><ul class="log">' + entries + '</ul>';
	}

	/* -------------------------------------------------------------- modal markup */

	function stepper(act, key, value, canAdd) {
		return '<span class="stepper">' +
			'<button data-modal="' + act + '" data-value="' + key + ':-1" aria-label="one less"' + (value ? '' : ' disabled') + '>-</button>' +
			'<b>' + value + '</b>' +
			'<button data-modal="' + act + '" data-value="' + key + ':1" aria-label="one more"' + (canAdd ? '' : ' disabled') + '>+</button></span>';
	}

	function modalMarkup() {
		if (!ui.modal) return '';
		const kind = ui.modal.kind;

		if (kind === 'handover') {
			const player = game.players[ui.modal.playerId];
			return dialog('pass the screen to ' + player.name,
				'<p>' + (game.phase === 'discard' ? 'a 7 was rolled and ' + esc(player.name) + ' has to discard.' : 'nobody else should be looking.') + '</p>' +
				'<button class="btn btn--primary btn--wide" data-modal="handover">' + swatch(player) + 'i am ' + esc(player.name) + '</button>');
		}

		if (kind === 'leave') {
			return dialog('leave this game?',
				'<p>' + (net.mode === 'host' ? 'you are hosting, so the game ends for everyone.' : 'a bot plays your seat until you come back.') + '</p>' +
				'<div class="btn-row"><button class="btn" data-modal="close">stay</button>' +
				'<button class="btn btn--primary" data-modal="exit">leave</button></div>');
		}

		if (kind === 'discard') {
			const player = game.players[ui.modal.playerId];
			const needed = game.pendingDiscards[ui.modal.playerId];
			const chosen = G.countCards(ui.modal.picks);
			const rows = M.RESOURCES.filter(function (res) {
				return player.resources[res];
			}).map(function (res) {
				const picked = ui.modal.picks[res];
				return '<tr><td>' + R.icon(res) + res + '</td><td>' + (player.resources[res] - picked) + ' kept</td><td>' +
					stepper('discard-adjust', res, picked, chosen < needed && picked < player.resources[res]) + '</td></tr>';
			}).join('');
			return dialog('the robber takes a cut',
				'<p>' + (player.name === 'you' ? 'you hold ' : esc(player.name) + ' holds ') + G.countCards(player.resources) +
				' cards. discard ' + needed + '.</p>' + error() + '<table class="trade-table">' + rows + '</table>' +
				'<button class="btn btn--primary btn--wide" data-modal="discard-confirm"' +
				(chosen === needed ? '' : ' disabled') + '>discard ' + chosen + ' / ' + needed + '</button>');
		}

		if (kind === 'steal') {
			return dialog('steal from whom?', error() + ui.modal.candidates.map(function (id) {
				const p = game.players[id];
				return '<button class="btn btn--wide" data-modal="steal" data-value="' + id + '">' +
					swatch(p) + esc(p.name) + ' <small>' + cardCount(G.handSize(p)) + ', ' + game.publicPoints(p) + ' points</small></button>';
			}).join(''));
		}

		if (kind === 'trade') return tradeMarkup(game.current());
		if (kind === 'card') return cardMarkup();

		if (kind === 'gameover') {
			const winner = game.players[game.winner];
			const table = game.players.slice().sort(function (a, b) {
				return game.points(b) - game.points(a);
			}).map(function (p) {
				const parts = [
					[Object.keys(p.settlements).length, 'settlements'], [Object.keys(p.cities).length, 'cities'],
					[p.dev.victoryPoint, 'point cards']
				].filter(function (part) {
					return part[0];
				}).map(function (part) {
					return part[0] + ' ' + (part[0] === 1 ? part[1].replace(/ies$/, 'y').replace(/s$/, '') : part[1]);
				});
				if (game.longestRoadHolder === p.id) parts.push('longest road');
				if (game.largestArmy === p.id) parts.push('largest army');
				return '<div class="card-row"><span>' + swatch(p) + '<span>' + esc(p.name) + '<small>' + parts.join(', ') +
					'</small></span></span><b>' + game.points(p) + '</b></div>';
			}).join('');
			return dialog(winner.name === 'you' ? 'you win' : winner.name + ' wins', table +
				'<div class="btn-row"><button class="btn" data-modal="close">see the board</button>' +
				(hooks.onAgain ? '<button class="btn" data-modal="again">play again</button>' : '') +
				'<button class="btn btn--primary" data-modal="exit">menu</button></div>');
		}
		return '';
	}

	function cardMarkup() {
		const modal = ui.modal;
		const player = viewer();
		const block = player ? cardBlock(player, modal.card) : 'playable on your turn.';
		let body = '<p>' + CARD_TEXT[modal.card] + '</p>' + error();
		if (block) {
			return dialog(G.DEV_LABELS[modal.card], body + '<p class="hint">' + block + '</p>' +
				'<button class="btn btn--wide" data-modal="close">close</button>');
		}
		if (modal.card === 'monopoly') {
			body += '<div class="res-picks">' + M.RESOURCES.map(function (res) {
				return '<button class="btn" data-modal="monopoly" data-value="' + res + '">' + R.icon(res) + res + '</button>';
			}).join('') + '</div><button class="btn btn--wide" data-modal="close">cancel</button>';
			return dialog(G.DEV_LABELS[modal.card], body);
		}
		const plenty = modal.card === 'yearOfPlenty';
		if (plenty) {
			body += '<div class="res-picks">' + M.RESOURCES.map(function (res) {
				const taken = modal.picks.filter(function (p) {
					return p === res;
				}).length;
				return '<button class="btn" data-modal="yop-pick" data-value="' + res + '"' +
					(modal.picks.length < 2 && game.bank[res] > taken ? '' : ' disabled') + '>' + R.icon(res) + res + '</button>';
			}).join('') + '</div><p class="picked">taking: ' + (modal.picks.length ? modal.picks.map(function (res, i) {
				return '<button class="btn btn--small" data-modal="yop-drop" data-value="' + i + '" title="put it back">' +
					R.icon(res) + res + ' &times;</button>';
			}).join(' ') : 'pick two') + '</p>';
		}
		return dialog(G.DEV_LABELS[modal.card], body +
			'<div class="btn-row"><button class="btn" data-modal="close">cancel</button>' +
			'<button class="btn btn--primary" data-modal="play"' + (plenty && modal.picks.length < 2 ? ' disabled' : '') + '>play it</button></div>');
	}

	/* One form for both kinds of trade: say what you give and what you want, then
	 * take it to the bank or to the table. */
	function tradeMarkup(player) {
		const modal = ui.modal;
		const rows = M.RESOURCES.map(function (res) {
			const held = player.resources[res];
			return '<tr><td>' + R.icon(res) + res + '<small>have ' + held + '</small></td>' +
				'<td class="rate">' + game.tradeRatio(player, res) + ':1</td>' +
				'<td>' + stepper('trade-adjust', 'give:' + res, modal.give[res], modal.give[res] < held) + '</td>' +
				'<td>' + stepper('trade-adjust', 'want:' + res, modal.want[res], modal.want[res] < 19) + '</td></tr>';
		}).join('');
		const ready = G.countCards(modal.give) && G.countCards(modal.want);
		return dialog('trade', error() +
			'<table class="trade-table"><tr><th></th><th>bank rate</th><th>give</th><th>get</th></tr>' + rows + '</table>' +
			'<div class="btn-row"><button class="btn btn--primary" data-modal="trade-bank"' + (bankSwaps(player, modal) ? '' : ' disabled') +
			' title="the amounts have to match the bank rate">with the bank</button>' +
			'<button class="btn btn--primary" data-modal="trade-offer"' + (ready ? '' : ' disabled') + '>ask the players</button></div>' +
			'<button class="btn btn--wide" data-modal="close">cancel</button>');
	}

	function error() {
		return ui.message && ui.message.bad ? '<p class="notice">' + esc(ui.message.text) + '</p>' : '';
	}

	function dialog(title, body) {
		return '<div class="dialog" role="dialog" aria-modal="true" aria-label="' + esc(title) + '" tabindex="-1"><h2>' +
			esc(title) + '</h2>' + body + '</div>';
	}

	return { start: start, stop: stop, notice: notice, savedGame: savedGame };
})();
