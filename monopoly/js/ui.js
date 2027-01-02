// Browser UI controller: renders the board, player panels, and log, and drives the game loop.
// Talks to the headless engine (game.js) via the same agent interface bots use; the human
// player's agent is a HumanAgent whose decisions are resolved by button clicks here.

(function () {
	'use strict';

	const Board = window.MonopolyBoard;
	const { MonopolyGame } = window.MonopolyEngine;
	const { makeBotAgent, BEST_GENOME, estimateAssetValue, propertyValue, evaluateTrade } = window.MonopolyStrategy;
	const { HumanAgent } = window.MonopolyHumanAgent;

	const PLAYER_COLORS = ['#e63946', '#457b9d', '#2a9d8f', '#e9c46a'];
	// Game pieces, drawn as pixels to go with the board icons: hat, car, dog, ship.
	const PIECES = [
		['...######...', '...######...', '...######...', '...######...', '............', '...######...', '.##########.', '.##########.'],
		['....#####...', '...#..#..#..', '..##..#..##.', '############', '############', '############', '..##....##..', '..##....##..'],
		['........#...', '#.......###.', '#.......####', '.##########.', '..########..', '..########..', '..##...##...', '..##...##...'],
		['....#.......', '....#.##....', '..######.#..', '..######.#..', '############', '.##########.', '..########..', '............']
	].map(rows => {
		let d = '';
		rows.forEach((row, y) => [...row].forEach((c, x) => { if (c === '#') d += `M${x} ${y}h1v1h-1z`; }));
		return `<svg viewBox="0 0 12 8" aria-hidden="true" shape-rendering="crispEdges"><path d="${d}"/></svg>`;
	});
	// The board is small, so it gets the short form of a name.
	const SHORT = { Street: 'St', Avenue: 'Ave', Road: 'Rd', Boulevard: 'Blvd', Court: 'Ct', Lane: 'Ln', Place: 'Pl' };
	const shortName = name => name.replace(/\w+$/, w => SHORT[w] || w).replace('Jail / Just Visiting', 'Jail');
	// Kept in sync with the --group-* tokens in monopoly.css (tuned for consistent saturation +
	// AA contrast on the tile face). These drive board color bars, owner chips, mini deed cards,
	// and flying-property cards, so they must match the CSS the tiles use.
	const GROUP_COLORS = {
		brown: '#955436', lightblue: '#7cc4e8', pink: '#d955a3', orange: '#e8811f',
		red: '#d92d3a', yellow: '#f2c018', green: '#1f9d63', darkblue: '#2555c7'
	};
	const RAIL_COLOR = '#777';
	const UTILITY_COLOR = '#b5b5b5';
	const barColorOf = space => GROUP_COLORS[space.group] || (space.type === 'rail' ? RAIL_COLOR : UTILITY_COLOR);
	const TYPE_ICONS = {
		go: 'art/icon-go.png', jail: 'art/icon-jail.png', freeparking: 'art/icon-parking.png',
		gotojail: 'art/icon-gotojail.png', tax: 'art/icon-tax.png', chest: 'art/icon-chest.png',
		fate: 'art/icon-fate.png', rail: 'art/icon-rail.png', utility: 'art/icon-utility.png'
	};
	// Maps board position (0-39) to a {row, col} on an 11x11 grid (standard Monopoly layout,
	// 0 = bottom-right corner = Start, going counter-clockwise).
	function posToGrid(pos) {
		if (pos <= 10) return { row: 10, col: 10 - pos };          // bottom row, right->left
		if (pos <= 20) return { row: 10 - (pos - 10), col: 0 };     // left column, bottom->top
		if (pos <= 30) return { row: 0, col: pos - 20 };            // top row, left->right
		return { row: pos - 30, col: 10 };                          // right column, top->bottom
	}

	const WIN_PROB_ROLLOUTS = 150; // Monte Carlo trials per estimate - enough to be stable, cheap enough to stay smooth
	const WIN_PROB_BATCH_SIZE = 15; // trials per batch between yields to the browser, so a big estimate never blocks input/animation

	class MonopolyUI {
		constructor(rootEl) {
			this.root = rootEl;
			this.game = null;
			this.humanAgent = null;
			this.humanId = 0;
			this.speed = 650; // ms between bot actions, for watchability
			this.paused = false;
			this.winProbs = null; // {playerId: 0..1} from the most recently completed estimate, or null before the first one lands
			this.winProbRunId = 0; // bumped whenever a new estimate starts, so stale/in-flight batches can detect they're outdated and stop early
			// {fromId, toId, offerProps, requestProps, offerMoney, requestMoney, offerCards,
			// requestCards} while the trade tray is open, so the board/player panels can preview
			// what the in-progress (not-yet-sent) offer would do - see _tradePreviewOwner/
			// _tradePreviewCash and _updateTradePreview. Never mutates real game state; null whenever
			// no trade tray is open.
			this._tradePreview = null;
			// pos -> playerId|null (bank), overriding _previewOwner's displayed owner while a
			// _flyProperty animation for that pos is mid-flight - see _previewOwner's comment.
			this._pendingPropertyDisplay = new Map();
			// playerIds whose token is currently mid-walk (see _animateTokenMove) - the board-state
			// stale-position safety net skips these so it can't snap a walking token mid-stride.
			this._walkingTokens = new Set();
			this._build();
		}

		_build() {
			this.root.innerHTML = `
				<div class="mono-table">
					<div class="mono-board-wrap">
						<div id="mono-board" class="mono-board"></div>
						<div id="mono-modal-backdrop" class="mono-modal-backdrop" style="display:none;">
							<div id="mono-modal" class="mono-modal"></div>
						</div>
						<div id="mono-auction-backdrop" class="mono-modal-backdrop" style="display:none;">
							<div id="mono-auction-room" class="mono-modal"></div>
						</div>
						<div id="mono-props-modal-backdrop" class="mono-modal-backdrop" style="display:none;">
							<div id="mono-props-modal" class="mono-modal"></div>
						</div>
					</div>
					<div class="mono-side">
						<div class="mono-players" id="mono-players">
							<div id="mono-seat-0"></div>
							<div id="mono-seat-1"></div>
							<div id="mono-seat-2"></div>
							<div id="mono-seat-3"></div>
						</div>
						<div class="mono-dock">
							<div class="mono-action-bar" id="mono-action-bar"></div>
							<div class="mono-controls" id="mono-controls"></div>
						</div>
						<div id="mono-trade-tray" class="mono-trade-tray" style="display:none;"></div>
						<div class="mono-log-panel">
							<div class="mono-log-tabs" id="mono-log-tabs"></div>
							<div class="mono-log" id="mono-log"></div>
						</div>
					</div>
				</div>
				<div id="mono-fx-layer" class="mono-fx-layer"></div>
				<div id="mono-deed-tip" class="mono-deed-tip" style="display:none;"></div>
			`;
			this.tableEl = this.root.querySelector('.mono-table');
			this.boardEl = this.root.querySelector('#mono-board');
			this.seatEls = [0, 1, 2, 3].map(i => this.root.querySelector('#mono-seat-' + i));
			this.controlsEl = this.root.querySelector('#mono-controls');
			this.actionBarEl = this.root.querySelector('#mono-action-bar');
			this.tradeTrayEl = this.root.querySelector('#mono-trade-tray');
			this.logTabsEl = this.root.querySelector('#mono-log-tabs');
			this.logEl = this.root.querySelector('#mono-log');
			this.modalBackdrop = this.root.querySelector('#mono-modal-backdrop');
			this.modalEl = this.root.querySelector('#mono-modal');
			this.propsModalBackdrop = this.root.querySelector('#mono-props-modal-backdrop');
			this.propsModalEl = this.root.querySelector('#mono-props-modal');
			this.fxLayerEl = this.root.querySelector('#mono-fx-layer');
			this.deedTipEl = this.root.querySelector('#mono-deed-tip');
			this.auctionBackdrop = this.root.querySelector('#mono-auction-backdrop');
			this.auctionRoomEl = this.root.querySelector('#mono-auction-room');
			// A rival's row opens a trade with them on your turn. Any other time, and always for
			// your own, it lists what that player owns.
			this.root.querySelector('#mono-players').onclick = (e) => {
				const row = e.target.closest('.mono-player');
				if (!row || !this.game) return;
				const id = Number(row.dataset.playerId);
				if (id !== this.humanId && this._canProposeTradeNow()) this._onDockClick(id);
				else this._modalPlayerProperties(id);
			};
			const speedEl = document.getElementById('mono-speed');
			if (speedEl) speedEl.onchange = () => { this.speed = Number(speedEl.value); };
			this._eventQueue = []; // pending {html} notifications not yet shown
			this._eventShowing = false; // true while a notification is on screen awaiting its auto-dismiss timer
			this._eventDismissTimer = null; // setTimeout handle for the currently-showing notice's auto-dismiss
			this.activeLogTab = 'all'; // 'all' or a player id
			this._renderBoardSkeleton();
			this.bankEl = this.root.querySelector('#mono-bank');
			this.bankCashEl = this.root.querySelector('#mono-bank-cash');
			this.bankPropsEl = this.root.querySelector('#mono-bank-props');
			this.deckFateEl = this.root.querySelector('#mono-deck-fate');
			this.deckChestEl = this.root.querySelector('#mono-deck-chest');
			this.eventNoticeEl = this.root.querySelector('#mono-event-notice');
			window.addEventListener('resize', () => {
				if (this.game) this.game.players.forEach(p => { if (!this._walkingTokens.has(p.id)) this._placeTokenInstant(p.id, p.pos); });
			});
			this._renderControls();
		}










		_renderBoardSkeleton() {
			this.boardEl.innerHTML = '';
			this.cellEls = {};
			for (const space of Board.SPACES) {
				const { row, col } = posToGrid(space.pos);
				const cell = document.createElement('div');
				cell.className = 'mono-cell';
				cell.style.gridRow = (row + 1);
				cell.style.gridColumn = (col + 1);
				cell.dataset.pos = space.pos;
				// The four corners (Start/Jail/Free Parking/Go-To-Jail) get a distinct larger treatment
				// so they anchor the board's corners visually (see .mono-cell-corner).
				if (space.pos === 0 || space.pos === 10 || space.pos === 20 || space.pos === 30) {
					cell.classList.add('mono-cell-corner');
				}
				// Like the real thing, the colour bar is always on the inside edge.
				cell.classList.add('side-' + (row === 10 ? 'bottom' : row === 0 ? 'top' : col === 0 ? 'left' : 'right'));
				let band = null;
				if (space.group) {
					band = document.createElement('div');
					band.className = 'mono-cell-band';
					band.style.background = GROUP_COLORS[space.group];
					cell.appendChild(band);
				}
				const body = document.createElement('div');
				body.className = 'mono-cell-body';
				cell.appendChild(body);
				if (TYPE_ICONS[space.type]) {
					const icon = document.createElement('img');
					icon.className = 'mono-cell-icon';
					icon.src = TYPE_ICONS[space.type];
					icon.alt = '';
					body.appendChild(icon);
				}
				const label = document.createElement('div');
				label.className = 'mono-cell-label';
				label.textContent = shortName(space.name);
				body.appendChild(label);

				const info = document.createElement('div');
				info.className = 'mono-cell-info';
				if (space.amount) info.textContent = `$${space.amount}`;
				body.appendChild(info);

				cell.addEventListener('click', () => this._onCellClick(space.pos));
				// Hover title-deed tooltip: any purchasable space (property/rail/utility) shows its full
				// rent ladder, costs, and current owner on hover, so the rules are discoverable without
				// landing on it or opening a modal. Non-purchasable spaces (Go, tax, cards...) have none.
				cell.addEventListener('mouseenter', () => this._showDeedTip(space.pos, cell));
				cell.addEventListener('mouseleave', () => this._hideDeedTip());

				this.boardEl.appendChild(cell);
				this.cellEls[space.pos] = { cell, info, band };
			}
			const center = document.createElement('div');
			center.className = 'mono-center';
			center.style.gridRow = '2 / 11';
			center.style.gridColumn = '2 / 11';
			center.innerHTML = `
				<div class="mono-center-title" id="mono-center-title">monopoly</div>
				<div class="mono-event-notice" id="mono-event-notice" style="display:none;"></div>
				<div class="mono-bank" id="mono-bank">
					<div class="mono-bank-cash" id="mono-bank-cash">$</div>
					<div class="mono-bank-props" id="mono-bank-props"></div>
					<div class="mono-deck-label">bank</div>
				</div>
				<div class="mono-deck mono-deck-fate" id="mono-deck-fate">
					<div class="mono-card-back"><img src="${TYPE_ICONS.fate}" alt=""></div>
					<div class="mono-deck-label">wild fate</div>
				</div>
				<div class="mono-deck mono-deck-chest" id="mono-deck-chest">
					<div class="mono-card-back"><img src="${TYPE_ICONS.chest}" alt=""></div>
					<div class="mono-deck-label">fortune chest</div>
				</div>
			`;
			this.boardEl.appendChild(center);

			const tokenLayer = document.createElement('div');
			tokenLayer.className = 'mono-token-layer';
			tokenLayer.id = 'mono-token-layer';
			this.boardEl.appendChild(tokenLayer);
			this.tokenLayerEl = tokenLayer;
			this.tokenEls = {}; // playerId -> token div, created lazily in newGame()
		}

		/** Absolute {left, top} of the center of a board cell, relative to .mono-board, in px. */
		_cellCenter(pos) {
			const { cell } = this.cellEls[pos];
			return {
				left: cell.offsetLeft + cell.offsetWidth / 2,
				top: cell.offsetTop + cell.offsetHeight / 2
			};
		}

		/** Slightly offsets each player's token within a shared cell so up to 4 tokens on the
		 * same space don't fully overlap (small fixed offsets in a 2x2 arrangement). */
		_tokenOffset(playerId) {
			const step = this.tokenEls[playerId].offsetWidth / 2;
			const dx = (playerId % 2 === 0) ? -step : step;
			const dy = (playerId < 2) ? -step : step;
			return { dx, dy };
		}

		_placeTokenInstant(playerId, pos) {
			const token = this.tokenEls[playerId];
			if (!token) return;
			const { left, top } = this._cellCenter(pos);
			const { dx, dy } = this._tokenOffset(playerId);
			token.style.transition = 'none';
			token.style.left = (left + dx) + 'px';
			token.style.top = (top + dy) + 'px';
			// force reflow so the next transitioned move doesn't inherit "transition:none"
			void token.offsetWidth;
			token.style.transition = '';
			token.dataset.renderedPos = String(pos);
		}

		/** Animates a token walking step-by-step from oldPos to newPos around the board
		 * (handling wraparound past Start), pausing briefly on each intermediate space.
		 * @param direction 'forward' (default) or 'backward' - e.g. the "Go Back 3 Spaces" card
		 * moves backward 3 tiles; without this hint the animation would otherwise always step
		 * forward, which for a 3-space retreat means walking almost all the way around the board
		 * and visually crossing Go for no reason.
		 * Returns a Promise that resolves once the token visually arrives at newPos. */
		async _animateTokenMove(playerId, oldPos, newPos, direction) {
			const token = this.tokenEls[playerId];
			if (!token) return;
			const stepDelta = direction === 'backward' ? -1 : 1;
			const steps = [];
			let p = oldPos;
			while (p !== newPos) {
				p = (p + stepDelta + Board.BOARD_SIZE) % Board.BOARD_SIZE;
				steps.push(p);
			}
			if (!steps.length) return;
			const perStep = steps.length > 12 ? 45 : (steps.length > 6 ? 75 : 130);
			// Mark this token as mid-walk so the _renderBoardState stale-position safety net (which
			// exists only to snap TELEPORTS - jail, non-walking cards) doesn't override the walk. Any
			// render that fires while the walk is in flight (e.g. an event popup mid-move) would
			// otherwise see renderedPos out of step with the already-updated player.pos and instantly
			// snap the token to the destination and back - the visible "jump back a few tiles then
			// forward" bug. The walk itself is the source of truth while it runs.
			this._walkingTokens.add(playerId);
			try {
				for (const stepPos of steps) {
					const { left, top } = this._cellCenter(stepPos);
					const { dx, dy } = this._tokenOffset(playerId);
					token.style.left = (left + dx) + 'px';
					token.style.top = (top + dy) + 'px';
					token.dataset.renderedPos = String(stepPos);
					await this._sleep(perStep);
				}
			} finally {
				this._walkingTokens.delete(playerId);
			}
		}

		newGame(numAIs) {
			numAIs = numAIs || 3;
			this.winProbs = null;
			this.winProbRunId++; // abandon any rollout batches still in flight from a previous game
			this.humanAgent = new HumanAgent((kind, ctx) => this._onHumanDecisionNeeded(kind, ctx));
			const agents = [{ name: 'You', agent: this.humanAgent }];
			for (let i = 0; i < numAIs; i++) {
				agents.push({ name: `Bot ${i + 1}`, agent: makeBotAgent(BEST_GENOME) });
			}
			this.humanId = 0;
			this._lastTradeAttempt = null;
			this._pendingTradeRejection = null;
			this._humanPhase = null;
			this._actionCtx = null;
			this._autoRoll = false;
			if (this.tradeTrayEl) { this.tradeTrayEl.style.display = 'none'; this.tradeTrayEl.innerHTML = ''; this.tableEl.classList.remove('is-trading'); }
			this._tradeSession = null;
			this._tradePreview = null;
			this.game = new MonopolyGame(agents, { maxTurns: 600 });
			// baseline for the diff-based flying-money/property detector (see _diffAndAnimate) - set
			// BEFORE the first _renderAll() below, so starting cash/no-ownership isn't misread as a
			// pile of transactions to animate on game start.
			this._txHint = null;
			this._snapshotState();
			this.game.verbose = true;
			this._origLog = this.game.logEvent.bind(this.game);
			this.game.logEvent = (msg) => { this._origLog(msg); this._appendLog(msg); };
			this.game.onRoll = (player, d1, d2) => this._onGameRoll(player, d1, d2);
			this.game.onMove = (player, oldPos, newPos, direction) => this._onGameMove(player, oldPos, newPos, direction);
			this.game.onAgentDecision = (player, method, ctx, result) => this._onAgentDecision(player, method, ctx, result);
			this.game.onEvent = (type, data) => this._onGameEvent(type, data);
			this.game.onTransfer = (from, to, amount) => this._onTransfer(from, to, amount);
			this.game.onAuctionStart = (data) => this._onAuctionStart(data);
			this.game.onAuctionBid = (data) => this._onAuctionBid(data);

			// one log buffer for "all events" plus one per player, so each player's actions can
			// be reviewed in isolation; a line is routed to a player's buffer whenever their name
			// appears in it (covers both "actor did X" and "X owes rent to actor" style lines).
			this.logBuffers = { all: [] };
			this.game.players.forEach(p => { this.logBuffers[p.id] = []; });
			this.activeLogTab = 'all';
			this._renderLogTabs();
			this.logEl.innerHTML = '';
			this._appendLog('New game');

			this.tokenLayerEl.innerHTML = '';
			this.tokenEls = {};
			this.game.players.forEach(p => {
				const token = document.createElement('div');
				token.className = 'mono-token';
				token.style.setProperty('--c', PLAYER_COLORS[p.id]);
				token.innerHTML = PIECES[p.id];
				token.title = p.name;
				this.tokenLayerEl.appendChild(token);
				this.tokenEls[p.id] = token;
			});

			this._renderAll();
			// place tokens after layout has happened (offsetLeft/Top need real geometry)
			requestAnimationFrame(() => {
				this.game.players.forEach(p => this._placeTokenInstant(p.id, p.pos));
			});

			this._runLoop();
			this._updateWinProbabilities();
		}

		async _onGameMove(player, oldPos, newPos, direction) {
			await this._animateTokenMove(player.id, oldPos, newPos, direction);
			this._pulseLandedCell(newPos);
		}

		/** Briefly glows the tile a token just landed on so the eye follows the action. Re-triggering
		 * the CSS animation requires removing the class and forcing a reflow before re-adding it, so
		 * two landings on the same tile still each flash. */
		_pulseLandedCell(pos) {
			const entry = this.cellEls[pos];
			if (!entry) return;
			const { cell } = entry;
			cell.classList.remove('mono-cell-landed');
			void cell.offsetWidth;
			cell.classList.add('mono-cell-landed');
		}

		/** onRoll hook (awaited by the engine). Plays the physical dice-throw for whoever is rolling -
		 * human or AI - and only resolves once the dice have settled, so the token move waits for it. */
		_onGameRoll(player, d1, d2) {
			return this._animateDiceThrow(player, d1, d2);
		}

		async _runLoop() {
			while (this.game && !this.game.gameOver) {
				if (this.paused) { await this._sleep(200); continue; }
				const wasHumanTurn = this.game.currentPlayerIdx === this.humanId;
				await this.game.playTurn();
				this._renderAll();
				// Fallback checkpoint: catches any leftover diff from a turn that produced no notice/
				// modal at all (e.g. a silent no-op decision, or the last mutation before the turn
				// just ended) - see _renderAll's comment for why this isn't folded into every render.
				this._diffAndAnimate();
				if (this.game.gameOver) break;
				// small delay so AI turns are watchable, skip delay right before human's turn
				const next = this.game.players[this.game.currentPlayerIdx];
				if (next.id !== this.humanId) await this._sleep(this.speed);
				// recompute win% once per full round (right after the human's turn wraps around
				// to the next player) rather than every single turn - a Monte Carlo estimate is
				// too expensive to redo after every bot action, and the odds don't meaningfully
				// shift turn-to-turn anyway.
				if (wasHumanTurn) this._updateWinProbabilities();
			}
			if (this.game && this.game.gameOver) {
				this._appendLog(this.game.winner ? `${this.game.winner.name} wins the game!` : 'Game ended in a draw.');
				this._renderControls();
				this.winProbRunId++; // abandon any in-flight estimate - the game is over, no point finishing it
				this.winProbs = {};
				this.game.players.forEach(p => { this.winProbs[p.id] = (this.game.winner && p.id === this.game.winner.id) ? 1 : 0; });
				this._renderPlayers();
			}
		}

		/** Kicks off a fresh Monte Carlo win-probability estimate from the current live game
		 * state, running in small non-blocking batches so it never freezes the UI. Superseded
		 * estimates (a newer one started before this one finished) abandon themselves rather than
		 * overwrite winProbs with stale results. */
		async _updateWinProbabilities() {
			if (!this.game || this.game.gameOver) return;
			const active = this.game.activePlayers();
			if (active.length <= 1) {
				const only = active[0];
				this.winProbs = only ? { [only.id]: 1 } : {};
				this._renderPlayers();
				return;
			}
			const runId = ++this.winProbRunId;
			const snap = this.game.snapshotState();
			const playerMeta = this.game.players.map(p => ({ id: p.id, name: p.name, bankrupt: p.bankrupt }));
			const wins = {};
			playerMeta.forEach(p => { wins[p.id] = 0; });
			let completed = 0;
			let seedCounter = Date.now() % 1000000;

			while (completed < WIN_PROB_ROLLOUTS) {
				if (runId !== this.winProbRunId) return; // a newer estimate has since started - abandon this one
				const batchEnd = Math.min(completed + WIN_PROB_BATCH_SIZE, WIN_PROB_ROLLOUTS);
				for (; completed < batchEnd; completed++) {
					const agents = playerMeta.map(p => ({ name: p.name, agent: makeBotAgent(BEST_GENOME) }));
					const rollout = new MonopolyGame(agents, { seed: seedCounter++, maxTurns: 600 });
					rollout.applySnapshot(snap);
					playerMeta.forEach((p, i) => { rollout.players[i].bankrupt = p.bankrupt; });
					const winner = await rollout.runToCompletion();
					if (winner) wins[winner.id]++;
				}
				// yield to the browser between batches so a ~150-trial estimate never blocks
				// input, animation, or the main game loop's own turn processing
				await this._sleep(0);
			}

			if (runId !== this.winProbRunId) return;
			const probs = {};
			playerMeta.forEach(p => { probs[p.id] = wins[p.id] / WIN_PROB_ROLLOUTS; });
			this.winProbs = probs;
			this._renderPlayers();
		}

		_sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

		_appendLog(msg) {
			msg = this._youVerb(msg);
			if (!this.logBuffers) this.logBuffers = { all: [] }; // before a game exists (e.g. startup message)
			this.logBuffers.all.push(msg);
			let mentionsActiveTabPlayer = false;
			if (this.game) {
				// route to every player whose name is mentioned in this line (covers both
				// "X does something" and "Y owes rent to X" / "X rejects trade from Y" phrasing)
				this.game.players.forEach(p => {
					if (msg.indexOf(p.name) !== -1) {
						this.logBuffers[p.id].push(msg);
						if (String(p.id) === String(this.activeLogTab)) mentionsActiveTabPlayer = true;
					}
				});
			}
			if (this.activeLogTab === 'all' || mentionsActiveTabPlayer) this._appendLogLine(msg);
		}

		_appendLogLine(msg) {
			const line = document.createElement('div');
			line.className = 'mono-log-line';
			line.textContent = msg;
			this.logEl.appendChild(line);
			this.logEl.scrollTop = this.logEl.scrollHeight;
		}

		_renderLogTabs() {
			if (!this.game) { this.logTabsEl.innerHTML = ''; return; }
			this.logTabsEl.innerHTML = '';
			const makeTab = (key, label, color) => {
				const tab = document.createElement('button');
				tab.className = 'mono-log-tab' + (this.activeLogTab === key ? ' active' : '');
				tab.textContent = label;
				if (color) tab.style.setProperty('--tab-color', color);
				tab.onclick = () => this._switchLogTab(key);
				this.logTabsEl.appendChild(tab);
			};
			makeTab('all', 'All');
			this.game.players.forEach(p => makeTab(p.id, p.name, PLAYER_COLORS[p.id]));
		}

		_switchLogTab(key) {
			this.activeLogTab = key;
			this._renderLogTabs();
			this.logEl.innerHTML = '';
			const buffer = this.logBuffers[key] || [];
			buffer.forEach(msg => this._appendLogLine(msg));
		}

		/** Updates every visual (board, player rows, controls) from live game state immediately -
		 * deliberately does NOT fire the flying-bill/property animation (see _diffAndAnimate), which
		 * is instead triggered separately at natural "screen is clear" checkpoints: when the AI
		 * board notice fades (_drainEventQueue's dismiss) or a human decision modal closes
		 * (_hideModal), plus a fallback after every full turn in _runLoop. Calling _renderAll()
		 * itself mid-turn (e.g. once per postLandingActions loop iteration) is common and must stay
		 * cheap/side-effect-free for the animation layer - triggering a flight from an arbitrary,
		 * possibly mid-popup moment is what used to make bills fly while still hidden behind a
		 * notice, or skip over transactions the diff was still waiting to pair up (see git history:
		 * this used to call _diffAndAnimate() on every render, which raced with the popup/notice
		 * queue in exactly this way). */
		_renderAll() {
			this._renderBoardState();
			this._renderPlayers();
			this._renderControls();
			this._renderActionBar();
		}


		/** Effective owner of `pos` to DISPLAY (player rows/board), accounting for two independent
		 * overrides on top of the real game-state owner:
		 *  1. this._tradePreview - the in-progress, not-yet-sent offer in the trade builder.
		 *  2. this._pendingPropertyDisplay - a property currently mid-flight in _flyProperty's
		 *     animation (see _diffAndAnimate). Without this, _renderPlayers() would show the
		 *     property in its new owner's dock the instant the decision resolves, several ms BEFORE
		 *     the flying deed-card animation even starts - so by the time the card visually arrives,
		 *     the destination already displayed it, making the flight look like a no-op. Holding the
		 *     display at the OLD owner until the flight actually lands (cleared in _flyProperty's
		 *     removal timeout) gives the animation a real before/after to bridge, the same way a cash
		 *     pile's dollar total stays visibly different until its bill flight completes.
		 * Trade preview takes priority since it's an explicit, real-time user action (dragging
		 * properties into an offer) - it should never be masked by a leftover flight override from
		 * some earlier, unrelated transaction. */
		_previewOwner(pos) {
			const real = this.game.properties[pos].owner;
			const pv = this._tradePreview;
			if (pv) {
				if (pv.offerProps.includes(pos)) return pv.toId;
				if (pv.requestProps.includes(pos)) return pv.fromId;
			}
			if (this._pendingPropertyDisplay && this._pendingPropertyDisplay.has(pos)) {
				return this._pendingPropertyDisplay.get(pos);
			}
			return real;
		}

		/** Effective cash for player `id` accounting for this._tradePreview, same non-mutating
		 * preview as _previewOwner. Card counts intentionally aren't previewed on the board/player
		 * cards (no on-board representation for jail cards to update). */
		_previewCash(id) {
			const real = this.game.players[id].money;
			const pv = this._tradePreview;
			if (!pv) return real;
			if (id === pv.fromId) return real - (pv.offerMoney || 0) + (pv.requestMoney || 0);
			if (id === pv.toId) return real + (pv.offerMoney || 0) - (pv.requestMoney || 0);
			return real;
		}

		/** Effective Get Out of Jail Free card count for player `id`, accounting for this._tradePreview
		 * (a jail card being offered/requested in the open trade builder), so the dock CARDS box
		 * updates live as the offer is edited - same non-mutating preview as _previewCash. */
		_previewJailCards(id) {
			const real = this.game.players[id].getOutOfJailFree;
			const pv = this._tradePreview;
			if (!pv) return real;
			if (id === pv.fromId) return real - (pv.offerCards || 0) + (pv.requestCards || 0);
			if (id === pv.toId) return real + (pv.offerCards || 0) - (pv.requestCards || 0);
			return real;
		}

		/** True right now if clicking a property owned by someone else should offer to start a
		 * trade for it: it must be the human's turn, and the engine must currently be waiting on
		 * the human's decideAction (the only decision point a trade proposal can be resolved from -
		 * see handleTradeProposal/postLandingActions in game.js). */
		_canProposeTradeNow() {
			return !!(
				this.game && !this.game.gameOver &&
				this.game.currentPlayerIdx === this.humanId &&
				this.humanAgent && this.humanAgent._pending && this.humanAgent._pending.kind === 'action'
			);
		}

		_onCellClick(pos) {
			if (!this._canProposeTradeNow()) return;
			const prop = this.game.properties[pos];
			if (!prop || prop.owner === null) return;
			// Tray already open: clicking any property adds/removes it on the appropriate side.
			if (this._tradeTrayOpen()) { this._tradeAddProp(pos); return; }
			// Tray closed: only a rival's property opens a new trade (clicking your own with no tray
			// open has nothing to target yet).
			if (prop.owner === this.humanId) return;
			const owner = this.game.players[prop.owner];
			if (owner.bankrupt) return;
			this._openTradeTray(this.humanAgent._pending.ctx, { targetId: owner.id, requestPos: pos });
		}

		/** Builds the inner HTML for the hover title-deed tooltip of a purchasable space (property/
		 * rail/utility). Returns null for non-purchasable spaces (Go, jail, tax, cards, parking), which
		 * get no tooltip. Reads live game state for the current owner/houses/mortgage status. */
		_deedTipHtml(pos) {
			const space = this.game ? this.game.getSpace(pos) : Board.SPACES.find(s => s.pos === pos);
			if (!space || (space.type !== 'property' && space.type !== 'rail' && space.type !== 'utility')) return null;
			const prop = this.game ? this.game.properties[pos] : null;
			const barColor = barColorOf(space);
			let ownerLine = '<span class="mono-hint">nobody owns this</span>';
			if (prop && prop.owner !== null) {
				const owner = this.game.players[prop.owner];
				const status = prop.mortgaged ? ' (mortgaged)' : (prop.houses >= 5 ? ', Hotel' : (prop.houses > 0 ? `, ${prop.houses} house${prop.houses > 1 ? 's' : ''}` : ''));
				ownerLine = `Owned by <b class="who" style="--c:${PLAYER_COLORS[owner.id]}">${owner.name}</b>${status}`;
			}
			let rentRows = '';
			if (space.type === 'property') {
				const labels = ['Base rent', '1 house', '2 houses', '3 houses', '4 houses', 'Hotel'];
				const liveTier = prop && !prop.mortgaged ? (prop.houses >= 5 ? 5 : prop.houses) : -1;
				rentRows = space.rent.map((r, i) =>
					`<div class="mono-deed-rent-row${i === liveTier ? ' current' : ''}"><span>${labels[i]}</span><span>$${r}</span></div>`
				).join('');
				rentRows += `<div class="mono-deed-rent-row sub"><span>House cost</span><span>$${space.houseCost} each</span></div>`;
			} else if (space.type === 'rail') {
				const labels = ['1 owned', '2 owned', '3 owned', '4 owned'];
				rentRows = space.rent.map((r, i) => `<div class="mono-deed-rent-row"><span>${labels[i]}</span><span>$${r}</span></div>`).join('');
			} else {
				rentRows = `<div class="mono-deed-rent-row"><span>1 owned</span><span>4× dice</span></div>`
					+ `<div class="mono-deed-rent-row"><span>2 owned</span><span>10× dice</span></div>`;
			}
			return `
				<div class="mono-deed-bar" style="background:${barColor}"></div>
				<div class="mono-deed-body">
					<div class="mono-deed-name">${space.name}</div>
					<div class="mono-deed-meta">Price $${space.price}, Mortgage $${Math.floor(space.price / 2)}</div>
					<div class="mono-deed-owner">${ownerLine}</div>
					<div class="mono-deed-rents">${rentRows}</div>
				</div>
			`;
		}

		_showDeedTip(pos, cell) {
			const html = this._deedTipHtml(pos);
			if (!html) { this._hideDeedTip(); return; }
			this.deedTipEl.innerHTML = html;
			this.deedTipEl.style.display = 'block';
			// position near the cell but clamped to the viewport so edge/corner tiles don't push it
			// off-screen (measured after it's visible so offsetWidth/Height are real)
			const r = cell.getBoundingClientRect();
			const tw = this.deedTipEl.offsetWidth, th = this.deedTipEl.offsetHeight;
			let left = r.right + 8;
			if (left + tw > window.innerWidth - 6) left = r.left - tw - 8;   // flip to the left side
			if (left < 6) left = Math.min(Math.max(6, r.left), window.innerWidth - tw - 6);
			let top = r.top;
			if (top + th > window.innerHeight - 6) top = window.innerHeight - th - 6;
			if (top < 6) top = 6;
			this.deedTipEl.style.left = left + 'px';
			this.deedTipEl.style.top = top + 'px';
		}

		_hideDeedTip() {
			if (this.deedTipEl) this.deedTipEl.style.display = 'none';
		}

		_renderBoardState() {
			const tradeable = this._canProposeTradeNow();
			for (const space of Board.SPACES) {
				const { cell, info, band } = this.cellEls[space.pos];
				const prop = this.game && this.game.properties[space.pos];
				if (prop) {
					info.innerHTML = '';
					if (band) band.innerHTML = '';
					cell.classList.toggle('is-mortgaged', !!prop.mortgaged);
					// chip reflects the PREVIEW owner (what an in-progress trade would result in, or -
					// see _previewOwner - a property mid-flight in _flyProperty still displaying its OLD
					// owner until the animation lands), but clickability/title stay keyed off the real
					// owner - the trade builder must always be opened against actual game state, not a
					// hypothetical mid-edit. previewOwnerId can be null even when prop.owner isn't (a
					// fresh bank purchase still displaying as unowned until its flight lands), so the
					// chip itself is gated on the PREVIEW owner, not the real one.
					const previewOwnerId = prop ? this._previewOwner(space.pos) : null;
					if (prop && prop.owner !== null && previewOwnerId !== null) {
						const owner = this.game.players[previewOwnerId];
						const chip = document.createElement('div');
						chip.className = 'mono-owner-chip' + (previewOwnerId !== prop.owner ? ' mono-owner-chip-preview' : '');
						chip.style.setProperty('--c', PLAYER_COLORS[owner.id]);
						chip.innerHTML = prop.mortgaged ? 'mort.' : PIECES[owner.id];
						info.appendChild(chip);
						if (band && prop.houses > 0) {
							band.innerHTML = prop.houses >= 5 ? '<i class="mono-pip-hotel"></i>' : '<i class="mono-pip-house"></i>'.repeat(prop.houses);
						}
						const realOwner = this.game.players[prop.owner];
						// A rival's tile is always click-to-trade during your turn. Your OWN tiles become
						// clickable only while the trade tray is open (to add them to "You give"), so the
						// tray must be open for the click to have a side to land on. Whichever side a
						// currently-selected tile is on gets an "in this offer" highlight.
						const trayOpen = this._tradeTrayOpen();
						const isMine = realOwner.id === this.humanId;
						const canTradeThis = tradeable && !realOwner.bankrupt && (isMine ? trayOpen : true);
						cell.classList.toggle('mono-cell-tradeable', canTradeThis);
						const inOffer = trayOpen && this._tradeSession &&
							(this._tradeSession.state.offerProps.includes(space.pos) || this._tradeSession.state.requestProps.includes(space.pos));
						cell.classList.toggle('mono-cell-in-trade', !!inOffer);
						cell.title = canTradeThis ? (trayOpen ? `Click to ${inOffer ? 'remove from' : 'add to'} the trade` : `Click to propose a trade for ${space.name}`) : '';
					} else {
						cell.classList.remove('mono-cell-tradeable');
						cell.classList.remove('mono-cell-in-trade');
						cell.title = '';
						// Not owned (or its purchase flight hasn't landed yet - see previewOwnerId above)
						// - show the bank's asking price right on the tile instead of an owner chip, so
						// the cost to buy is visible without having to land on it or open a modal.
						if (prop) {
							const priceTag = document.createElement('div');
							priceTag.className = 'mono-cell-price';
							priceTag.textContent = `$${space.price}`;
							info.appendChild(priceTag);
						}
					}
				}
			}
			if (this.game) {
				this.game.players.forEach(p => {
					const token = this.tokenEls[p.id];
					if (!token) return;
					token.style.display = p.bankrupt ? 'none' : '';
					// safety net: some engine effects (sent to jail, "advance to X" cards) move a
					// player without going through movePlayer/onMove, so no walking animation fires
					// for those - snap the token straight there if it's showing a stale position.
					// BUT never override a token that is currently mid-walk (see _animateTokenMove):
					// its renderedPos is legitimately "behind" the final player.pos step by step, and
					// snapping it here mid-walk is exactly the "jump back and forth" bug.
					if (this._walkingTokens.has(p.id)) return;
					if (Number(token.dataset.renderedPos) !== p.pos) {
						this._placeTokenInstant(p.id, p.pos);
						token.dataset.renderedPos = String(p.pos);
					}
				});
			}
		}

		/** Transparent, engine-independent net-worth estimate for the HUD: cash + full price of each
		 * owned property (half-price when mortgaged) + resale value of houses/hotels (houses sell back
		 * at half the house cost, per standard rules). Deliberately simpler than strategy.js's
		 * genome-weighted estimateAssetValue - this is a display figure a human can reason about ("what
		 * could I liquidate to"), not a strategic valuation, so it needs no genome and stays stable. */
		_netWorth(playerId) {
			const p = this.game.players[playerId];
			let total = p.money;
			for (const pos of p.properties) {
				const space = this.game.getSpace(pos);
				const prop = this.game.properties[pos];
				total += prop.mortgaged ? Math.floor(space.price / 2) : space.price;
				if (prop.houses > 0 && space.houseCost) {
					total += prop.houses * Math.floor(space.houseCost / 2);
				}
			}
			return total;
		}








		// The real Monopoly bank hands each player this exact bill breakdown at game start (not the
		// generic greedy change-making below, which would give 3x$500 for $1500 - see
		// _denominateCash), per the standard rulebook: 2x$500, 4x$100, 1x$50, 1x$20, 2x$10, 1x$5,
		// 5x$1 = $1500.
		static get STARTING_CASH_PILES() {
			return [
				{ value: 500, count: 2 }, { value: 100, count: 4 }, { value: 50, count: 1 },
				{ value: 20, count: 1 }, { value: 10, count: 2 }, { value: 5, count: 1 }, { value: 1, count: 5 }
			];
		}

		/** Breaks `amount` into standard Monopoly bank denominations for display. At exactly $1500
		 * (every player's starting cash, the amount most commonly shown) this uses the canonical
		 * starting-bank breakdown above rather than pure greedy change-making, since that's the actual
		 * physical stack a real Monopoly bank hands out - not an arbitrary "fewest bills" reduction.
		 * Any other amount falls back to real greedy change-making (largest first, as many of each as
		 * needed) - unlike an earlier version of this that capped at one bill per denomination, this
		 * must actually sum to `amount`: showing bill faces that don't add up to the printed total
		 * next to them reads as broken bookkeeping, not stylization.
		 * Returns [{value, count}, ...] (one entry per denomination actually used) so the caller can
		 * render a single pile per denomination with a "xN" count badge instead of N separate bill
		 * divs - keeps the DOM small even for a large stack that's mostly $500s. */
		_denominateCash(amount) {
			if (amount === 1500) return MonopolyUI.STARTING_CASH_PILES;
			const DENOMS = [500, 100, 50, 20, 10, 5, 1];
			let remaining = Math.max(0, Math.floor(amount));
			const piles = [];
			for (const d of DENOMS) {
				const count = Math.floor(remaining / d);
				if (count > 0) {
					piles.push({ value: d, count });
					remaining -= count * d;
				}
			}
			if (!piles.length) piles.push({ value: 1, count: 0 });
			return piles;
		}

		/** Flat list of individual bill values for `amount` (e.g. 1400 -> [500,500,100,100,100,100,50,50]),
		 * uncapped - one entry per real physical bill.
		 * The user explicitly asked for every individual bill to fly, no cap, so this reuses
		 * _denominateCash's breakdown (which already sums exactly to amount) but expands each
		 * {value,count} pile into `count` separate entries. */
		_billList(amount) {
			const piles = this._denominateCash(amount);
			const bills = [];
			piles.forEach(({ value, count }) => { for (let i = 0; i < count; i++) bills.push(value); });
			return bills;
		}

		/** Center-point {x, y} of `el` in viewport coordinates (getBoundingClientRect), or null if the
		 * element doesn't exist/isn't laid out - callers must treat null as "skip the animation",
		 * never throw, since this runs on every money/property change and a missing dock (fast
		 * resize, mid-render edge case) must never freeze the game loop. */
		_elCenter(el) {
			if (!el || !el.getBoundingClientRect) return null;
			const r = el.getBoundingClientRect();
			if (!r.width && !r.height) return null;
			return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
		}

		/** Where money and deeds fly to and from for a player: their row. */
		_dockAnchor(playerId) {
			return this.game ? this._elCenter(this.seatEls[playerId]) : null;
		}

		/** Bank anchor for flying animations. The bank is now split into a cash pile and a property
		 * pile, so bills fly to/from the cash pile and deeds to/from the property pile; falls back to
		 * the whole bank element if a specific pile isn't laid out yet. */
		_bankAnchor(kind) {
			const el = kind === 'props' ? this.bankPropsEl : (kind === 'cash' ? this.bankCashEl : this.bankEl);
			return this._elCenter(el) || this._elCenter(this.bankEl);
		}

		/** Fires-and-forgets a flurry of individual flying `.mono-bill` divs from `from` to `to`
		 * (viewport {x,y} points) for `amount` - one real bill per _billList entry, staggered a few
		 * ms apart so a multi-bill payment reads as a small flurry rather than a teleport, but never
		 * awaited by callers (transactions can be frequent; the game loop must not slow down for a
		 * cosmetic flourish). No-ops quietly if either endpoint is missing or amount is 0 - a
		 * rendering hiccup here must never affect the actual game state. */
		_flyBills(amount, from, to, label) {
			if (!amount || !from || !to || !this.fxLayerEl) {
				return;
			}
			const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
			const bills = this._billList(amount);
			const stagger = reduceMotion ? 0 : 80;
			const duration = reduceMotion ? 1 : 850;
			bills.forEach((value, i) => {
				setTimeout(() => {
					const el = document.createElement('div');
					el.className = `mono-bill mono-fly-bill mono-bill-${value}`;
					el.textContent = String(value);
					el.style.left = from.x + 'px';
					el.style.top = from.y + 'px';
					this.fxLayerEl.appendChild(el);
					requestAnimationFrame(() => {
						el.style.transitionDuration = duration + 'ms';
						el.style.left = to.x + 'px';
						el.style.top = to.y + 'px';
						el.style.opacity = '0';
					});
					setTimeout(() => {
						el.remove();
					}, duration + 60);
				}, i * stagger);
			});
		}

		/** Fire-and-forget flying deed-card animation for a single property ownership change, from
		 * `from` to `to` (viewport {x,y} points) - mirrors _flyBills but for one card, used for
		 * bank<->player and player<->player property transfers (see _diffAndAnimate).
		 * @param expectedDisplayOwner the value the caller just wrote into
		 * this._pendingPropertyDisplay.set(pos, ...) for this specific flight - must be cleared once
		 * the flight is done (lands, or aborts early for a missing anchor/game) so the dock display
		 * can catch up to the real owner (see _previewOwner's comment). Checked-and-cleared rather
		 * than blindly deleted, in case a second flight for the same pos started (and overwrote the
		 * map entry) before this one's timer fired - that would otherwise let this call's landing
		 * incorrectly release the OTHER flight's still-pending override. */
		_flyProperty(pos, from, to, expectedDisplayOwner) {
			const releasePendingDisplay = () => {
				if (this._pendingPropertyDisplay.get(pos) === expectedDisplayOwner) {
					this._pendingPropertyDisplay.delete(pos);
					// both surfaces read _previewOwner (see its comment) and must stay in sync -
					// _renderPlayers for the dock's property list, _renderBoardState for the board
					// tile's owner chip.
					this._renderPlayers();
					this._renderBoardState();
				}
			};
			if (!from || !to || !this.fxLayerEl || !this.game) {
				releasePendingDisplay();
				return;
			}
			const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
			const duration = reduceMotion ? 1 : 900;
			const space = this.game.getSpace(pos);
			const barColor = barColorOf(space);
			const el = document.createElement('div');
			el.className = 'mono-mini-prop mono-fly-prop';
			el.innerHTML = `<div class="mono-mini-prop-bar" style="background:${barColor}"></div><div class="mono-mini-prop-name">${space.name}</div>`;
			el.style.left = from.x + 'px';
			el.style.top = from.y + 'px';
			this.fxLayerEl.appendChild(el);
			requestAnimationFrame(() => {
				el.style.transitionDuration = duration + 'ms';
				el.style.left = to.x + 'px';
				el.style.top = to.y + 'px';
				el.style.opacity = '0';
			});
			setTimeout(() => {
				el.remove();
				releasePendingDisplay();
			}, duration + 60);
		}

		/** Physical card-draw animation: a card slides out of its deck to the board center, flips
		 * face-up to reveal the drawn card's text, holds so it can be read, then flips back and returns
		 * to the deck. Returns a Promise the caller (the engine, via onEvent) awaits, so the turn pauses
		 * on the card just like it paused on the old text notice. Clickable to skip the read pause.
		 * @param deck 'fate' | 'chest'  @param text the card's text  @param player who drew it. */
		_animateCardDraw(deck, text, player) {
			return new Promise(resolve => {
				const deckEl = deck === 'chest' ? this.deckChestEl : this.deckFateEl;
				const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
				const from = this._elCenter(deckEl);
				const center = this._elCenter(this.boardEl);
				// no fx layer / not laid out yet: fall back to a plain notice so the draw is never silent
				if (!this.fxLayerEl || !from || !center) {
					const label = deck === 'chest' ? 'Fortune Chest' : 'Wild Fate';
					const who = player ? `<b class="who" style="--c:${PLAYER_COLORS[player.id]}">${player.name}</b> draws: ` : '';
					this._queueEventPopup(`<div class="mono-event-title">${label}</div><p>${who}${text}</p>`).then(resolve);
					return;
				}
				const deckName = deck === 'chest' ? 'Fortune Chest' : 'Wild Fate';
				const backGlyph = `<img src="${TYPE_ICONS[deck === 'chest' ? 'chest' : 'fate']}" alt="">`;
				const card = document.createElement('div');
				card.className = 'mono-card-draw';
				card.innerHTML = `
					<div class="mono-card-draw-inner">
						<div class="mono-card-face back">${backGlyph}</div>
						<div class="mono-card-face front">
							<div class="mono-card-front-head">${deckName}${player ? ', ' + player.name : ''}</div>
							<div class="mono-card-front-text">${text}</div>
						</div>
					</div>`;
				// start small, at the deck
				const startW = 30, cardW = 150, cardH = 200;
				card.style.width = cardW + 'px';
				card.style.height = cardH + 'px';
				card.style.left = (from.x - cardW / 2) + 'px';
				card.style.top = (from.y - cardH / 2) + 'px';
				card.style.transformOrigin = 'center center';
				card.style.transform = `scale(${startW / cardW})`;
				card.style.opacity = '0';
				this.fxLayerEl.appendChild(card);

				let done = false;
				const finish = () => {
					if (done) return;
					done = true;
					card.remove();
					resolve();
				};
				if (reduceMotion) {
					// no motion: just show it flipped in place briefly, then resolve
					card.style.opacity = '1';
					card.style.transform = 'none';
					card.classList.add('flipped');
					card.onclick = finish;
					const t = setTimeout(finish, Math.max(700, this.speed * 2));
					card._t = t;
					return;
				}
				// 1) fly to center + scale up
				requestAnimationFrame(() => {
					card.style.opacity = '1';
					card.style.left = (center.x - cardW / 2) + 'px';
					card.style.top = (center.y - cardH / 2) + 'px';
					card.style.transform = 'scale(1)';
				});
				// 2) flip face-up
				const flipT = setTimeout(() => card.classList.add('flipped'), 520);
				// 3) hold to read, then fly back
				const holdMs = Math.max(1100, this.speed * 2.2);
				let backT, flyingBack = false;
				const flyBack = () => {
					if (flyingBack) return; // guard against click + timer both firing it
					flyingBack = true;
					clearTimeout(flipT); clearTimeout(backT);
					card.classList.remove('flipped');
					card.style.left = (from.x - cardW / 2) + 'px';
					card.style.top = (from.y - cardH / 2) + 'px';
					card.style.transform = `scale(${startW / cardW})`;
					card.style.opacity = '0';
					setTimeout(finish, 520);
				};
				backT = setTimeout(flyBack, 520 + holdMs);
				// click anywhere on the card to skip straight to flying it back
				card.onclick = flyBack;
			});
		}

		/** Diffs this._prevMoney/_prevProperties (snapshotted after the previous render pass) against
		 * live game state and fires flying-bill/flying-property animations for whatever changed -
		 * the generic mechanism that covers rent, tax, salary, buying, mortgaging, building,
		 * card effects, auctions, and trades without bespoke per-event-type wiring (see class-level
		 * comment in newGame() for why). Only called at a handful of deliberate "screen is clear"
		 * checkpoints - a board notice finishing its dismiss (_drainEventQueue), a human decision
		 * modal closing (_hideModal), and a fallback after every full turn in _runLoop - never as
		 * part of _renderAll's own immediate visual refresh, so it always sees the FULL diff
		 * accumulated since the last checkpoint in one shot, regardless of how many intermediate
		 * decide-then-mutate steps happened in between (a liquidation loop mortgaging several
		 * properties to cover rent, for instance). this._txHint, when set by the caller just before
		 * the event/decision that will need a checkpoint to actually show its effect (see
		 * _onGameEvent/_onAgentDecision), disambiguates player-to-player vs bank-involved for the
		 * cases where the callback itself already knows unambiguously (rent's owner, a resolved
		 * trade's two sides, bankruptcy's creditor) - pure diffing alone can't always tell "A lost $X,
		 * B gained $X" apart from "A lost $X to the bank" + "B separately gained $X from the bank in
		 * the same pass" (rare, but e.g. simultaneous rent+card in one pass could coincide). Falls
		 * back to pure diffing whenever no hint matches or a checkpoint's diff doesn't have the right
		 * shape to be it (exactly one gainer, one loser, matching amounts) - a stale hint just sits
		 * unused until either consumed or overwritten by the next one, no arbitrary expiry needed now
		 * that checkpoints are sparse and deliberate rather than firing on every micro-mutation. */
		/** Sets the current player-to-player transaction hint. Before replacing an existing hint, it
		 * flushes any money diff accumulated so far against the OLD hint (via _diffAndAnimate) - so a
		 * still-unsettled hint (common for rent, which game.js emits before actually moving the money)
		 * is always resolved against its own transaction before a newer event can overwrite it. Without
		 * this, back-to-back money events in one turn would leave the earlier hint stale, and its cash
		 * would fall back to bank legs instead of flying player-to-player. */
		_setTxHint(hint) {
			if (this._txHint && this._prevMoney) {
				// give the old hint a chance to claim whatever's moved since it was set
				this._diffAndAnimate();
			}
			this._txHint = hint;
		}

		/** game.js's onTransfer: a player-to-player cash payment is about to be applied (rent, a
		 * bankruptcy handover - anything routed through payMoney with a creditor). This fires BEFORE
		 * the money moves, which is the whole point: the corresponding rent/bankruptcy notice is only
		 * emitted afterwards, so a hint set from that event can arrive after some intervening
		 * checkpoint has already diffed the transfer and split it into player->bank + bank->player
		 * legs (the bank appearing as a middleman for what is really a direct payment). Tagging the
		 * pair up front means whichever checkpoint first sees this diff already knows to fly the
		 * bills straight dock-to-dock. The later rent/bankruptcy hint is then redundant but harmless
		 * - by that point this one has usually been consumed, and if not it just names the same pair. */
		_onTransfer(from, to, amount) {
			if (!from || !to || from.id === to.id || !(amount > 0)) return;
			this._setTxHint({ type: 'rent', fromId: from.id, toId: to.id, amount });
		}

		/** _setTxHint, but a no-op when an unconsumed hint already names the same payer->payee pair.
		 * Used by the rent/bankruptcy notices, which fire after _onTransfer has already tagged the
		 * same payment: replacing the hint there would trigger _setTxHint's preHintFlush and animate
		 * the pending transfer at that arbitrary mid-turn moment instead of at the next real
		 * checkpoint. Direction-sensitive, so a genuine reverse payment still replaces the hint. */
		_setTxHintIfNew(hint) {
			const cur = this._txHint;
			if (cur && cur.fromId === hint.fromId && cur.toId === hint.toId) {
				return;
			}
			this._setTxHint(hint);
		}

		/** If `hint` names a from/to pair, tries to pull a matching player-to-player leg out of the
		 * accumulated gained/lost lists: the named payer must have lost at least `amt` and the named
		 * payee gained at least `amt`, where `amt` is the hint's own amount if known, else the smaller
		 * of the two sides. Mutates gained/lost in place (subtracting the matched amount, dropping
		 * zeroed entries) and returns the matched {fromId, toId, amount} or null. Robust to OTHER
		 * simultaneous bank transactions in the same diff (e.g. rent paid after a liquidation that
		 * mortgaged properties) - only the matched pair flies player-to-player; the remainder still
		 * routes through the bank below. */
		_matchHintPair(hint, gained, lost) {
			if (!hint || (hint.type !== 'rent' && hint.type !== 'trade' && hint.type !== 'bankruptcyCreditor')) return null;
			// a trade can net either direction depending on the offer, so accept both orderings;
			// rent/bankruptcy always flow payer(from)->payee(to)
			const orderings = hint.type === 'trade'
				? [[hint.fromId, hint.toId], [hint.toId, hint.fromId]]
				: [[hint.fromId, hint.toId]];
			for (const [payerId, payeeId] of orderings) {
				const loser = lost.find(l => l.id === payerId);
				const gainer = gained.find(g => g.id === payeeId);
				if (!loser || !gainer) continue;
				// prefer the hint's declared amount when it's actually present on both sides; otherwise
				// take whatever overlaps (the smaller of the two deltas)
				let amt = Math.min(loser.delta, gainer.delta);
				if (hint.amount && hint.amount <= loser.delta && hint.amount <= gainer.delta) amt = hint.amount;
				if (amt <= 0) continue;
				loser.delta -= amt;
				gainer.delta -= amt;
				if (loser.delta === 0) lost.splice(lost.indexOf(loser), 1);
				if (gainer.delta === 0) gained.splice(gained.indexOf(gainer), 1);
				return { fromId: payerId, toId: payeeId, amount: amt };
			}
			return null;
		}

		_diffAndAnimate() {
			if (!this.game || !this._prevMoney) return;
			const hint = this._txHint;
			const active = this.game.players;
			const bank = this._bankAnchor('cash');       // bills fly to/from the cash pile
			const bankProps = this._bankAnchor('props');  // deeds fly to/from the property pile

			// ---- money diffs ----
			const gained = []; // {id, delta}
			const lost = [];
			active.forEach(p => {
				const delta = p.money - this._prevMoney[p.id];
				if (delta > 0) gained.push({ id: p.id, delta });
				else if (delta < 0) lost.push({ id: p.id, delta: -delta });
			});
			if (gained.length || lost.length) {
				// First, pull out a hinted player-to-player leg (rent/trade/bankruptcy) if the diff
				// contains one - this flies directly dock-to-dock and is removed from the lists so it
				// isn't double-counted. Only consume (null) the hint once its pair actually appears in
				// the diff; a hint set before its money has moved (rent - see _onGameEvent) simply
				// survives to the next checkpoint where the money is finally present.
				const matched = this._matchHintPair(hint, gained, lost);
				if (matched) {
					this._txHint = null; // consumed - its transaction has now been animated
					const fromAnchor = this._dockAnchor(matched.fromId);
					const toAnchor = this._dockAnchor(matched.toId);
					this._flyBills(matched.amount, fromAnchor, toAnchor, `p${matched.fromId}->p${matched.toId}`);
				}
				// Whatever remains after the hinted pair is bank-involved: each gain flies from the bank
				// to that player, each loss flies from that player to the bank - independent flurries,
				// not paired up, since e.g. "collect $10 from every player" is 3 separate player->bank
				// legs into one implicit collector (the hinted single-recipient case is handled above).
				gained.forEach(g => {
					const toAnchor = this._dockAnchor(g.id);
					this._flyBills(g.delta, bank, toAnchor, `bank->p${g.id}`);
				});
				lost.forEach(l => {
					const fromAnchor = this._dockAnchor(l.id);
					this._flyBills(l.delta, fromAnchor, bank, `p${l.id}->bank`);
				});
			}

			// ---- property owner diffs ----
			let propChanges = 0;
			Object.keys(this.game.properties).forEach(posStr => {
				const pos = Number(posStr);
				const prop = this.game.properties[pos];
				const prevOwner = this._prevProperties[pos];
				if (prevOwner === prop.owner) return;
				propChanges++;
				const toAnchor = prop.owner !== null ? this._dockAnchor(prop.owner) : bankProps;
				const fromAnchor = (prevOwner !== null && prevOwner !== undefined) ? this._dockAnchor(prevOwner) : bankProps;
				// Hold the dock display at the OLD owner until this flight lands - see
				// _previewOwner's comment for why (otherwise the destination dock already shows the
				// property before the card even starts flying, and the flight looks like a no-op).
				const displayOwner = prevOwner === undefined ? null : prevOwner;
				this._pendingPropertyDisplay.set(pos, displayOwner);
				this._flyProperty(pos, fromAnchor, toAnchor, displayOwner);
			});
			if (propChanges) {
				// The docks/board were already rendered with the NEW owner (by whatever _renderAll()
				// call happened right after the decision resolved, before this checkpoint) - re-render
				// now so the pending-display overrides just set above actually take effect, rolling the
				// display back to the old owner for the duration of each flight.
				this._renderPlayers();
				this._renderBoardState();
			}

			this._snapshotState();
		}

		/** Captures current money/property-owner state for the next _diffAndAnimate() call to diff
		 * against - see newGame() for initialization and _diffAndAnimate() for consumption. */
		_snapshotState() {
			if (!this.game) return;
			this._prevMoney = {};
			this.game.players.forEach(p => { this._prevMoney[p.id] = p.money; });
			this._prevProperties = {};
			Object.keys(this.game.properties).forEach(posStr => {
				this._prevProperties[Number(posStr)] = this.game.properties[Number(posStr)].owner;
			});
		}


		/** The 10 sets in board order, so a property is always in the same spot in every row. */
		_propGroupSlots() {
			if (!this._propGroupSlotsCache) {
				this._propGroupSlotsCache = [
					...Object.keys(Board.GROUP_MEMBERS).map(key => ({ members: Board.GROUP_MEMBERS[key], color: GROUP_COLORS[key] })),
					{ members: Board.RAIL_POSITIONS, color: RAIL_COLOR },
					{ members: Board.UTILITY_POSITIONS, color: UTILITY_COLOR }
				];
			}
			return this._propGroupSlotsCache;
		}

		/** Every property on the board as a small square, filled in when this player has it. */
		_holdingsHtml(playerId) {
			return this._propGroupSlots().map(slot => {
				const cells = slot.members.map(pos => {
					if (this._previewOwner(pos) !== playerId) return '<i></i>';
					const prop = this.game.properties[pos];
					const mark = prop.mortgaged ? 'm' : prop.houses >= 5 ? 'h' : prop.houses || '';
					return `<i class="has${prop.mortgaged ? ' is-mortgaged' : ''}" style="--c:${slot.color}" title="${this.game.getSpace(pos).name}">${mark}</i>`;
				}).join('');
				return `<span class="mono-set" style="flex-grow:${slot.members.length}">${cells}</span>`;
			}).join('');
		}






		_renderPlayerCardHtml(p) {
			const isHuman = p.id === this.humanId;
			const turn = this.game.currentPlayerIdx === p.id && !this.game.gameOver;
			const preview = this._tradePreview && (p.id === this._tradePreview.fromId || p.id === this._tradePreview.toId);
			const canTrade = !isHuman && !p.bankrupt && this._canProposeTradeNow();
			const win = this.winProbs && this.winProbs[p.id] != null ? Math.round(this.winProbs[p.id] * 100) + '%' : '-';
			const cards = this._previewJailCards(p.id);
			const title = canTrade ? `trade with ${p.name}` : `what ${p.name} ${isHuman ? 'own' : 'owns'}`;
			return `
				<button class="mono-player${turn ? ' is-turn' : ''}${p.bankrupt ? ' is-out' : ''}${preview ? ' is-preview' : ''}" data-player-id="${p.id}" title="${title}">
					<span class="mono-player-head">
						<span class="mono-piece" style="--c:${PLAYER_COLORS[p.id]}">${PIECES[p.id]}</span>
						<b>${p.name}</b>
						${p.bankrupt ? '<span class="mono-tag">out</span>' : ''}
						${p.inJail ? '<span class="mono-tag">in jail</span>' : ''}
						${cards > 0 ? `<span class="mono-tag" title="get out of jail free">jail card${cards > 1 ? ' x' + cards : ''}</span>` : ''}
						<b class="mono-player-cash">$${this._previewCash(p.id)}</b>
					</span>
					<span class="mono-player-sub">
						<span title="cash, property and houses">worth $${this._netWorth(p.id)}</span>
						<span title="from playing out the rest of the game ${WIN_PROB_ROLLOUTS} times">${p.bankrupt ? '-' : win} to win</span>
					</span>
					<span class="mono-holdings">${this._holdingsHtml(p.id)}</span>
				</button>`;
		}

		_renderPlayers() {
			this.seatEls.forEach((el, id) => {
				const p = this.game && this.game.players[id];
				const html = p ? this._renderPlayerCardHtml(p) : '';
				// Leave an unchanged row alone so it keeps its hover and focus.
				if (el._html !== html) { el._html = html; el.innerHTML = html; }
			});
		}

		/** Mirrors _onCellClick but targets a player directly rather than a specific property -
		 * opens the trade builder pre-targeted at whichever opponent's dock was clicked. */
		_onDockClick(playerId) {
			if (!this._canProposeTradeNow()) return;
			const target = this.game.players[playerId];
			if (!target || target.bankrupt) return;
			if (this._tradeTrayOpen()) {
				// retarget the open tray at this opponent instead of opening a second one
				const s = this._tradeSession;
				if (s.targetId !== playerId) { s.targetId = playerId; s.state.requestProps = []; s.state.requestMoney = 0; s.state.requestCards = 0; this._renderTradeTray(); }
				return;
			}
			this._openTradeTray(this.humanAgent._pending.ctx, { targetId: target.id });
		}

		_modalPlayerProperties(playerId) {
			const player = this.game.players[playerId];
			const rows = player.properties.slice().sort((a, b) => a - b).map(pos => {
				const space = this.game.getSpace(pos);
				const prop = this.game.properties[pos];
				const barColor = barColorOf(space);
				let status;
				if (prop.mortgaged) status = 'Mortgaged';
				else if (prop.houses >= 5) status = 'Hotel';
				else if (prop.houses > 0) status = `${prop.houses} house${prop.houses > 1 ? 's' : ''}`;
				else if (space.type === 'property') status = this.game.ownsFullGroup(playerId, space.group) ? 'Full set, no houses' : '';
				else status = '';
				const rent = this.game.calcRent(pos, 7);
				return `
					<div class="mono-prop-card${prop.mortgaged ? ' mortgaged' : ''}">
						<div class="mono-prop-card-bar" style="background:${barColor}"></div>
						<div class="mono-prop-card-body">
							<div class="mono-prop-card-name">${space.name}</div>
							<div class="mono-prop-card-row">
								<span class="mono-prop-status">${status}</span>
								<span class="mono-prop-rent">$${rent} rent, $${space.price} price</span>
							</div>
						</div>
					</div>
				`;
			}).join('');
			const title = playerId === this.humanId ? 'Your Properties' : `${player.name}'s Properties`;
			this.propsModalEl.innerHTML = `
				<h3>${title}</h3>
				<p class="mono-hint">${player.properties.length} propert${player.properties.length === 1 ? 'y' : 'ies'}, Cash: $${player.money}</p>
				<div class="mono-prop-list">${rows || '<p class="mono-hint">No properties owned.</p>'}</div>
				<div class="mono-modal-actions">
					<button class="mono-btn secondary" id="mono-props-close">Close</button>
				</div>
			`;
			this.propsModalBackdrop.style.display = 'flex';
			this.propsModalEl.querySelector('#mono-props-close').onclick = () => {
				this.propsModalBackdrop.style.display = 'none';
			};
		}

		_renderControls() {
			const playing = !!this.game && !this.game.gameOver;
			this.tableEl.classList.toggle('no-game', !this.game);
			this.controlsEl.style.display = playing ? 'none' : '';
			if (playing) return;
			const over = !!this.game;
			const winner = over && this.game.winner;
			this.controlsEl.innerHTML = `
				${over ? `<p><b>${winner ? this._youVerb(`${winner.name} wins`) : 'nobody won'}</b></p>` : `
				<p>you against 3 bots. they learned to play from about 415,000 simulated games (<a href="strategy.html">what they found</a>)</p>
				<ul>
					<li>hover over a property to see its rent</li>
					<li>on your turn, click a bot's property to trade for it</li>
				</ul>`}
				<button class="mono-btn primary" id="mono-start">${over ? 'play again' : 'start game'}</button>`;
			this.controlsEl.querySelector('#mono-start').onclick = () => this.newGame(3);
		}

		/** The engine writes "You pays", people don't. */
		_youVerb(text) {
			const verb = v => ({ is: 'are', passes: 'pass', goes: 'go' })[v] || v.slice(0, -1);
			const out = text.replace(/\bYou(<\/b>|<\/h3><p>)? (\w+s)\b/g, (_, tag, v) => `You${tag || ''} ${verb(v)}`);
			return /^You\b/.test(text) ? out.replace(/, (goes|collects)\b/, (_, v) => ', ' + verb(v)) : out;
		}


		// ---- AI decision / game event notifications (unified queue, centered modal, click X to
		// dismiss - covers both "an AI decided to do X" and "something automatic just happened,
		// like a rent payment or card draw". Both feed the same queue so they can never overlap
		// on screen, and the game loop pauses on each one until the player dismisses it, so nothing
		// can be missed. ----

		async _onAgentDecision(player, method, ctx, result) {
			// A resolved (accepted) trade is a direct player-to-player transfer of money/properties -
			// applyTradeEffects has already run by the time this callback fires (see game.js's
			// callAgent/handleTradeProposal), so tell _diffAndAnimate to fly bills/cards directly
			// between these two docks rather than routing through the bank. Both directions are
			// tagged (proposer<->target) since a trade can net either way depending on the offer.
			if (method === 'decideTradeResponse' && result) {
				this._setTxHint({ type: 'trade', fromId: ctx.proposer.id, toId: player.id });
			}
			this._renderAll(); // reflect this decision's already-applied effects (own or AI's) in dock numbers/board immediately - NOT the flying-bill animation itself, which waits for a checkpoint (see _renderAll's comment)
			// Detect an AI rejecting the HUMAN's own trade proposal (player here is the AI target,
			// so this doesn't hit the early-return below) - stash it so the next 'action' decision
			// reopens the trade builder prefilled with the rejected offer instead of the bare
			// action menu, per _onHumanDecisionNeeded's handling of _pendingTradeRejection.
			if (method === 'decideTradeResponse' && ctx.proposer && ctx.proposer.id === this.humanId && !result) {
				this._pendingTradeRejection = this._lastTradeAttempt;
			}
			if (player.id === this.humanId) return; // human already sees their own choices live
			// This popup describes a decision the engine has already applied the effects of - a bug
			// in describing/rendering it must never be allowed to kill the game loop. _runLoop has no
			// try/catch around playTurn(), so an uncaught exception here would otherwise propagate all
			// the way up and silently freeze the game (this happened in practice: decideAction's ctx
			// has no `pos`, so referencing it crashed on every AI build/mortgage/sellHouse/unmortgage).
			try {
				const html = this._describeAgentDecision(method, ctx, result, player);
				if (!html) return; // no-op decision (e.g. nothing to build, declined to act) - skip the popup
				await this._queueEventPopup(html);
			} catch (err) {
				console.error('AI decision popup failed to render (continuing game):', err);
			}
		}

		/** Human-readable "X, Y, $Z" summary of one side of a trade (properties + cash + jail cards).
		 * Shared by the human's own trade-response modal and the AI-decision popups below, so an
		 * AI-to-AI trade shows the same level of detail a human would see if they were the target. */
		_describeTradeSide(props, money, cards) {
			const parts = props.map(pos => this.game.getSpace(pos).name);
			if (money) parts.push(`$${money}`);
			if (cards) parts.push(`${cards}x Get Out of Jail Free`);
			return parts.length ? parts.join(', ') : 'nothing';
		}

		/** Read-only "what would this AI roughly want for pos" estimate for the trade builder's
		 * "Ask their price" hint - never touches the engine's decide* pipeline or consumes a turn
		 * action, just replays the same math evaluateTrade/composeCounterOffer use (the target's own
		 * genome valuation x tradeFairnessMargin) so the number reflects what would actually clear
		 * their acceptance threshold. Only meaningful for AI targets; the human trade-response modal
		 * is how a human target communicates their own price. */
		_estimateAskingPrice(target, pos) {
			if (!target.agent || !target.agent.genome) return null;
			const genome = target.agent.genome;
			return Math.round(estimateAssetValue(this.game, target.id, pos, genome) * genome.tradeFairnessMargin);
		}

		_describeAgentDecision(method, ctx, result, player) {
			const space = ctx.pos !== undefined ? this.game.getSpace(ctx.pos) : null;
			switch (method) {
				case 'decideBuyProperty':
					return result
						? `<h3>${player.name}</h3><p>Buys <b>${space.name}</b> for $${space.price}.</p>`
						: null; // declining just sends it to auction, which gets its own popups
				case 'decideAuctionBid':
					return result > 0
						? `<h3>${player.name}</h3><p>Bids <b>$${result}</b> on ${space.name}.</p>`
						: `<h3>${player.name}</h3><p>Withdraws from the auction for ${space.name}.</p>`;
				case 'decideJail':
					if (result === 'card') return `<h3>${player.name}</h3><p>Uses a Get Out of Jail Free card.</p>`;
					if (result === 'pay') return `<h3>${player.name}</h3><p>Pays $${Board.JAIL_FINE} bail to get out of jail.</p>`;
					return null; // "stay" - the dice roll attempt itself is visible enough
				case 'decideLiquidation':
					if (!result) return null;
					return result.type === 'mortgage'
						? `<h3>${player.name}</h3><p>Mortgages ${this.game.getSpace(result.pos).name} for cash.</p>`
						: `<h3>${player.name}</h3><p>Sells a house on ${this.game.getSpace(result.pos).name} for cash.</p>`;
				case 'decideAction': {
					if (!result || result.type === 'done') return null;
					// unlike other decide* methods, decideAction's ctx has no `pos` - the position
					// (if any) lives on the returned action itself (result.pos)
					const actionSpace = result.pos !== undefined ? this.game.getSpace(result.pos) : null;
					if (result.type === 'build' && actionSpace) return `<h3>${player.name}</h3><p>Builds a house on <b>${actionSpace.name}</b>.</p>`;
					if (result.type === 'sellHouse' && actionSpace) return `<h3>${player.name}</h3><p>Sells a house on ${actionSpace.name}.</p>`;
					if (result.type === 'mortgage' && actionSpace) return `<h3>${player.name}</h3><p>Mortgages ${actionSpace.name}.</p>`;
					if (result.type === 'unmortgage' && actionSpace) return `<h3>${player.name}</h3><p>Unmortgages ${actionSpace.name}.</p>`;
					if (result.type === 'proposeTrade') {
						const trade = result.trade;
						const target = this.game.players[trade.toId];
						if (!target) return null;
						const gives = this._describeTradeSide(trade.offerProps, trade.offerMoney, trade.offerCards);
						const wants = this._describeTradeSide(trade.requestProps, trade.requestMoney, trade.requestCards);
						return `<h3>${player.name}</h3><p>Proposes a trade to ${target.name}:</p><p><b>Offers:</b> ${gives}</p><p><b>Wants:</b> ${wants}</p>`;
					}
					return null;
				}
				case 'decideTradeResponse': {
					const { trade, proposer } = ctx;
					const gets = this._describeTradeSide(trade.offerProps, trade.offerMoney, trade.offerCards);
					const gives = this._describeTradeSide(trade.requestProps, trade.requestMoney, trade.requestCards);
					return `<h3>${player.name}</h3><p>${result ? 'Accepts' : 'Rejects'} the trade offer from ${proposer.name}:</p><p><b>gets:</b> ${gets}</p><p><b>gives up:</b> ${gives}</p>`;
				}
				default:
					return null;
			}
		}

		// ---- Game event notifications (narrates things the engine does automatically - card draws,
		// rent, tax, jail, bankruptcy, auction results, passing Go - that would otherwise only show
		// up as a line in the scrolling log, which is easy to miss and doesn't explain *why* money
		// or position just changed). Feeds the same queue as AI decision popups (below), so the two
		// kinds of notification never fight for the screen. ----

		async _onGameEvent(type, data) {
			// Auction result: the live auction room is showing this deal, so present the outcome INSIDE
			// the room (winner banner) and close it, rather than firing the generic center-notice. The
			// money/property diff (winner pays the bank, gets the deed) still animates via the normal
			// checkpoint at the end of the turn / next notice.
			if (type === 'auctionResult' && this._auction) {
				this._renderAll();
				await this._showAuctionResult(data);
				return;
			}
			// Card draw: instead of the plain center-notice, play the physical card-draw animation (a
			// card flies out of its deck, flips face-up to read, then flies back). The engine awaits
			// this (emitEvent -> onEvent), so the turn pauses on the card exactly like it did on the
			// notice. Any money/property effect the card triggers still animates at the next checkpoint.
			if (type === 'card') {
				this._renderAll();
				await this._animateCardDraw(data.deck, data.card.text, data.player);
				// The card's own effect (e.g. "collect $200") was already applied before this event
				// fired (drawCard runs before emitEvent for non-cascading cards - see game.js
				// drawCardAndNotify), so the card animation finishing is this path's "screen is clear"
				// checkpoint where those flying bills fire - mirroring _drainEventQueue's dismiss.
				this._diffAndAnimate();
				return;
			}
			const html = this._describeGameEvent(type, data);
			// Unambiguous player-to-player cases the callback data already tells us directly, so
			// _diffAndAnimate doesn't have to guess from the money diff alone - see that method's
			// comment on why pure diffing can occasionally be ambiguous. Both rent and a
			// creditor-bankruptcy are payer->payee with an explicit named counterpart.
			// Rent money now moves BEFORE its notice fires (game.js pays, then emits - so the transfer
			// is already applied by the time this notice's dismiss runs the flying-bill checkpoint, and
			// the bills fly right then rather than being deferred). The hint still carries fromId/toId/
			// amount so _diffAndAnimate can pair that specific payer->owner leg out of a diff that may
			// also include other transactions (e.g. liquidation the rent forced) - see _matchHintPair.
			// These re-tag a pair that game.js's onTransfer (see _onTransfer) has normally already
			// tagged before the money moved - that earlier hint is the one that matters, since it's
			// set early enough to beat any intervening checkpoint. Skip if it's still pending and
			// names the same pair, so we don't force a _setTxHint flush of the very diff it's waiting
			// to claim. Kept as a fallback for any payment path that doesn't route through payMoney.
			if (type === 'rent') { this._setTxHintIfNew({ type: 'rent', fromId: data.player.id, toId: data.owner.id, amount: data.amount }); }
			else if (type === 'bankruptcy' && data.creditor) { this._setTxHintIfNew({ type: 'bankruptcyCreditor', fromId: data.player.id, toId: data.creditor.id }); }
			this._renderAll(); // reflect this event's already-applied effects (rent, tax, bankruptcy, etc.) in dock numbers/board immediately - flying-bill animation itself waits for a checkpoint (see _renderAll's comment)
			if (!html) return;
			await this._queueEventPopup(html);
		}

		_describeGameEvent(type, data) {
			const color = (p) => PLAYER_COLORS[p.id];
			switch (type) {
				case 'card': {
					const deckLabel = data.deck === 'chest' ? 'Fortune Chest' : 'Wild Fate';
					return `<div class="mono-event-title">${deckLabel}</div><p><b class="who" style="--c:${color(data.player)}">${data.player.name}</b> draws: ${data.card.text}</p>`;
				}
				case 'rent':
					return `<div class="mono-event-title">Rent</div><p><b class="who" style="--c:${color(data.player)}">${data.player.name}</b> pays <b>$${data.amount}</b> to <b class="who" style="--c:${color(data.owner)}">${data.owner.name}</b> for ${data.spaceName}.</p>`;
				case 'tax':
					return `<div class="mono-event-title">Tax</div><p><b class="who" style="--c:${color(data.player)}">${data.player.name}</b> pays <b>$${data.amount}</b> in ${data.spaceName}.</p>`;
				case 'passGo':
					return `<div class="mono-event-title">Passed Start</div><p><b class="who" style="--c:${color(data.player)}">${data.player.name}</b> collects $${data.amount}.</p>`;
				case 'gotojail':
					return `<div class="mono-event-title">Go To Jail</div><p><b class="who" style="--c:${color(data.player)}">${data.player.name}</b> is sent to jail${data.reason === 'doubles' ? ' (3 doubles in a row)' : ''}.</p>`;
				case 'jailOutcome':
					if (data.outcome === 'rolledDoubles') return `<div class="mono-event-title">Jail</div><p><b class="who" style="--c:${color(data.player)}">${data.player.name}</b> rolls doubles and gets out of jail free.</p>`;
					if (data.outcome === 'forcedBail') return `<div class="mono-event-title">Jail</div><p><b class="who" style="--c:${color(data.player)}">${data.player.name}</b> failed 3 rolls and is forced to pay bail.</p>`;
					return null;
				case 'bankruptcy':
					return `<div class="mono-event-title">Bankrupt</div><p><b class="who" style="--c:${color(data.player)}">${data.player.name}</b> is bankrupt${data.creditor ? `, assets go to <b class="who" style="--c:${color(data.creditor)}">${data.creditor.name}</b>` : ' and is out of the game'}.</p>`;
				case 'auctionResult':
					return data.winner
						? `<div class="mono-event-title">Auction</div><p><b class="who" style="--c:${color(data.winner)}">${data.winner.name}</b> wins ${data.spaceName} for <b>$${data.amount}</b>.</p>`
						: `<div class="mono-event-title">Auction</div><p>No bids for ${data.spaceName}, the bank keeps it.</p>`;
				default:
					return null;
			}
		}

		/** Queues a notification (AI decision or automatic game event), shown in a spot on the board
		 * itself (.mono-event-notice, overlaid on the center logo - see _renderBoardSkeleton) rather
		 * than a blocking centered popup, and returns a Promise that resolves once it's cleared. Only
		 * one notification is ever on screen at a time; if another is already showing, this one waits
		 * in _eventQueue. Each notice auto-dismisses after a short delay (scaled by the same "AI
		 * speed" setting that paces bot turns, so slowing that down also gives more time to read
		 * notices) rather than requiring a click - clicking it just skips the wait early. The caller
		 * in game.js awaits this (via onAgentDecision/onEvent), so nothing else in the turn proceeds
		 * until the notice has cleared. */
		_queueEventPopup(html) {
			return new Promise(resolve => {
				this._eventQueue.push({ html: this._youVerb(html), resolve });
				this._drainEventQueue();
			});
		}

		_drainEventQueue() {
			if (this._eventShowing || !this._eventQueue.length) return;
			this._eventShowing = true;
			const { html, resolve } = this._eventQueue.shift();
			this.eventNoticeEl.innerHTML = html;
			this.eventNoticeEl.style.display = 'block';
			this._centerTitleEl().style.display = 'none';
			const dismiss = () => {
				if (this._eventDismissTimer) { clearTimeout(this._eventDismissTimer); this._eventDismissTimer = null; }
				this.eventNoticeEl.style.display = 'none';
				this.eventNoticeEl.innerHTML = '';
				this.eventNoticeEl.onclick = null;
				this._centerTitleEl().style.display = '';
				this._eventShowing = false;
				// The board is clear again right here - the one moment guaranteed not to be mid-popup
				// or mid-liquidation-loop, so this is where the flying-bill/property animation for
				// whatever changed while this notice was up (and anything that happened right before
				// it, still unanimated) actually fires. See _renderAll's comment for why this can't
				// just live there instead.
				this._diffAndAnimate();
				resolve();
				this._drainEventQueue(); // show the next queued notification, if any
			};
			this.eventNoticeEl.onclick = dismiss; // click to skip the wait
			// same 150/650/1400ms tiers as the bot-action pacing (this.speed), floored so even "Fast"
			// leaves a notice on screen long enough to register rather than flickering
			this._eventDismissTimer = setTimeout(dismiss, Math.max(500, this.speed * 2));
		}

		_centerTitleEl() {
			return this.root.querySelector('#mono-center-title');
		}

		// ---- Human decision handling ----

		_onHumanDecisionNeeded(kind, ctx) {
			const player = this.game.players[this.humanId];
			switch (kind) {
				case 'roll': return this._showRollButton(ctx);
				case 'buyProperty': return this._modalBuyProperty(ctx);
				case 'auctionBid': return this._modalAuctionBid(ctx);
				case 'jail': return this._modalJail(ctx);
				case 'liquidation': return this._modalLiquidation(ctx);
				case 'action': {
					// phase 'preRoll' (top of turn, before rolling) vs post-roll: the action bar shows a
					// Roll button in preRoll and End Turn otherwise (see _renderActionBar). Trading,
					// building and managing are available in both. rollsAgain (a non-third doubles roll)
					// means another roll follows, so the button reads "Roll Again", not "End Turn".
					this._humanPhase = ctx.phase === 'preRoll' ? 'preRoll' : 'action';
					this._rollsAgain = !!ctx.rollsAgain;
					this._actionCtx = ctx;
					// if the last thing that happened was an AI rejecting the trade THIS decideAction
					// call is following up on, reopen the trade tray prefilled with that rejected offer
					// (see _onAgentDecision) instead of just the action bar, so counteroffers don't mean
					// starting over from scratch each round
					if (this._pendingTradeRejection) {
						const rejected = this._pendingTradeRejection;
						this._pendingTradeRejection = null;
						this._renderActionBar();
						return this._openTradeTray(ctx, Object.assign({ rejected: true }, rejected));
					}
					return this._renderActionBar();
				}
				case 'tradeResponse': return this._modalTradeResponse(ctx);
			}
		}

		// ---- Dice roll ----

		_showRollButton() {
			// Already pressed roll (or chose to roll in jail), so don't ask twice.
			if (this._autoRoll) {
				this._autoRoll = false;
				this.humanAgent.resolve('roll', true);
				return;
			}
			this._humanPhase = 'roll';
			this._renderActionBar();
		}

		/** Physical dice-throw: two dice are flung from the active player's edge, tumble/skid across the
		 * open board center along a randomized path with spin, settle at a slightly-random spot near
		 * center showing the true faces, then a "Move N" badge appears. Returns a Promise the engine
		 * awaits (via onRoll) so the token doesn't move until the throw finishes - for every player,
		 * human and AI alike. @param d1,d2 the true (seeded) face values. */
		_animateDiceThrow(player, d1, d2) {
			return new Promise(resolve => {
				const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
				const boardCenter = this._elCenter(this.boardEl);
				if (!this.fxLayerEl || !boardCenter) { resolve(); return; }

				// clear any previous throw still on screen
				this._clearThrownDice();
				const layer = document.createElement('div');
				layer.className = 'mono-thrown-dice';
				this.fxLayerEl.appendChild(layer);
				this._thrownDiceEl = layer;

				// board half-size, to scope the toss + landing spread to the open center
				const boardRect = this.boardEl.getBoundingClientRect();
				const half = Math.min(boardRect.width, boardRect.height) / 2;
				const settleSpread = half * 0.28;   // how far from dead-center the dice may settle
				// thrown in from the side the players are on
				const origin = { x: half * 0.82, y: (Math.random() - 0.5) * half };

				// The dice come to rest as a neat, centered PAIR in the middle of the board (side by side,
				// a small gap between them) rather than scattered at random spots - and during the
				// tumble they travel toward loosely-random scatter positions, then converge together to
				// this centered pair on the confirm step (see the settle sequence below). 46px die →
				// centers ~30px each side of center = a ~14px gap.
				const PAIR_HALF = 30;
				const scatter = () => ({ x: (Math.random() - 0.5) * settleSpread * 1.4, y: (Math.random() - 0.5) * settleSpread * 1.4 });
				const settle = [{ x: -PAIR_HALF, y: 0 }, { x: PAIR_HALF, y: 0 }];  // final centered pair
				const scatterPos = [scatter(), scatter()];                          // mid-flight scatter

				const faces = [d1, d2];
				const dice = faces.map((face, i) => {
					const el = document.createElement('span');
					el.className = 'mono-die mono-thrown-die';
					el.dataset.face = 1 + Math.floor(Math.random() * 6); // start on a random face
					el.style.left = (boardCenter.x + origin.x) + 'px';
					el.style.top = (boardCenter.y + origin.y) + 'px';
					el.style.transform = 'translate(-50%, -50%) rotate(0deg) scale(0.7)';
					layer.appendChild(el);
					return {
						el, face,
						// mid-flight scatter target (where the toss travels first)
						fx: boardCenter.x + scatterPos[i].x, fy: boardCenter.y + scatterPos[i].y,
						// final resting spot: the centered pair
						sx: boardCenter.x + settle[i].x, sy: boardCenter.y + settle[i].y,
						spin: (200 + Math.random() * 520) * (Math.random() < 0.5 ? 1 : -1)
					};
				});

				const finishBadge = () => {
					// show the move-count badge by the settled dice, then resolve
					const badge = document.createElement('div');
					badge.className = 'mono-dice-badge';
					const isDouble = d1 === d2;
					badge.innerHTML = `${isDouble ? '<span class="mono-dice-badge-dbl">Doubles!</span> ' : ''}Move ${d1 + d2}`;
					badge.style.left = boardCenter.x + 'px';
					// just below the centered dice pair (die half-height + gap)
					badge.style.top = (boardCenter.y + 46) + 'px';
					layer.appendChild(badge);
					requestAnimationFrame(() => badge.classList.add('show'));
					const hold = reduceMotion ? 350 : Math.max(650, this.speed * 1.1);
					setTimeout(() => { this._clearThrownDice(); resolve(); }, hold);
				};

				if (reduceMotion) {
					dice.forEach(d => {
						d.el.dataset.face = d.face;
						d.el.style.left = d.sx + 'px'; d.el.style.top = d.sy + 'px';
						d.el.style.transform = 'translate(-50%, -50%) scale(1)';
					});
					finishBadge();
					return;
				}

				// tumble: cycle faces while the dice are in flight, but with the TRUE result baked into the
				// tail of the roll so the dice settle ON their real faces instead of snapping to them
				// afterward (which looked like a teleport). Faces cycle randomly for most of the roll,
				// then in the final stretch each die "locks" onto its true face, and the interval eases
				// out (slows down) as it lands - so the last visible frame IS the actual result.
				const tumbleMs = 520;
				const lockMs = 170; // before the dice come to rest, each die shows its true face
				const startT = performance.now();
				let tumbling = true;
				const tumble = () => {
					if (!tumbling) return;
					const elapsed = performance.now() - startT;
					const locked = elapsed >= tumbleMs - lockMs;
					dice.forEach(d => {
						d.el.dataset.face = locked ? d.face : (1 + Math.floor(Math.random() * 6));
					});
					if (locked) return; // stop cycling once the true faces are showing; they stay put to rest
					// ease-out: slow the face changes as the roll winds down
					const t = Math.min(1, elapsed / (tumbleMs - lockMs));
					const next = 45 + t * t * 90; // ~45ms early, up to ~135ms near the lock
					setTimeout(tumble, next);
				};
				tumble();

				// Force a synchronous reflow so the browser COMMITS the dice's start position before we
				// set the target below. Without this, appending the element and setting its start +
				// target position can be batched into one layout pass, so the CSS transition never
				// fires and the dice jump straight to the settle spot with no visible throw - the
				// intermittent "animation not played" bug. offsetWidth read forces layout now.
				// eslint-disable-next-line no-unused-expressions
				this.fxLayerEl.offsetWidth;

				// Fling toward the mid-flight SCATTER spots with spin (CSS transition handles travel).
				// A double rAF (two frames) on top of the reflow above ensures the transition always
				// fires even if the first frame is dropped under load.
				requestAnimationFrame(() => requestAnimationFrame(() => {
					dice.forEach(d => {
						d.el.style.transitionDuration = tumbleMs + 'ms';
						d.el.style.left = d.fx + 'px';
						d.el.style.top = d.fy + 'px';
						d.el.style.transform = `translate(-50%, -50%) rotate(${d.spin}deg) scale(1)`;
					});
				}));

				// Settle: once the toss lands, the dice CONVERGE together to a neat centered pair (a
				// smooth glide to the middle) and their spin eases to rest - already showing the true
				// faces (locked during the tumble). No landing "bounce"/shake, which read as janky.
				const convergeMs = reduceMotion ? 0 : 300;
				setTimeout(() => {
					tumbling = false;
					dice.forEach(d => {
						d.el.dataset.face = d.face; // belt-and-suspenders: ensure true face shows
						d.el.style.transitionDuration = convergeMs + 'ms';
						d.el.style.left = d.sx + 'px';
						d.el.style.top = d.sy + 'px';
						d.el.style.transform = 'translate(-50%, -50%) rotate(0deg) scale(1)';
					});
				}, tumbleMs);
				// count badge, a beat after the dice have come together
				const badgePause = reduceMotion ? 0 : 160;
				setTimeout(finishBadge, tumbleMs + convergeMs + badgePause);
			});
		}


		_clearThrownDice() {
			if (this._thrownDiceEl) { this._thrownDiceEl.remove(); this._thrownDiceEl = null; }
		}

		_showModal(html) {
			this.modalEl.innerHTML = html;
			this.modalBackdrop.style.display = 'flex';
		}

		/** @param deferCheckpoint - true for the one case (buying a property) where closing the modal
		 * happens BEFORE resolve() unblocks game.js to actually apply the mutation (see
		 * _modalBuyProperty), so animating here would still see pre-purchase state. In that case the
		 * caller queues _diffAndAnimate() as a macrotask instead (setTimeout 0), which runs after the
		 * resolve() continuation's mutation has had a chance to complete synchronously. */
		_hideModal(deferCheckpoint) {
			this.modalBackdrop.style.display = 'none';
			this.modalEl.innerHTML = '';
			// Mirrors _drainEventQueue's dismiss() for the human's own decisions (buy/jail/action/
			// trade/auction) - the modal closing is this path's "board is clear again" checkpoint, so
			// the flying-bill/property animation for whatever the human's choice just changed fires
			// here rather than inside _renderAll (see its comment for why).
			if (deferCheckpoint) setTimeout(() => this._diffAndAnimate(), 0);
			else this._diffAndAnimate();
		}

		/** How many of a purchasable space's "set" the player would own after acquiring `pos`, and the
		 * set size - drives the buy modal's "completes a set / N of M" callout. Works for color groups,
		 * rails, and utilities. Returns null for non-set spaces. */
		_setProgressAfterBuy(playerId, pos) {
			const space = this.game.getSpace(pos);
			let members;
			let label;
			if (space.type === 'property') { members = Board.GROUP_MEMBERS[space.group]; label = `${space.group} set`; }
			else if (space.type === 'rail') { members = Board.RAIL_POSITIONS; label = 'stations'; }
			else if (space.type === 'utility') { members = Board.UTILITY_POSITIONS; label = 'utilities'; }
			else return null;
			const ownedNow = members.filter(m => this.game.properties[m].owner === playerId).length;
			return { owned: ownedNow + 1, total: members.length, label };
		}

		_modalBuyProperty(ctx) {
			const space = this.game.getSpace(ctx.pos);
			const afford = ctx.player.money >= space.price;
			const prog = this._setProgressAfterBuy(ctx.player.id, ctx.pos);
			let setCallout = '';
			if (prog) {
				const completes = prog.owned === prog.total;
				setCallout = `<div class="mono-buy-callout${completes ? ' complete' : ''}">${completes ? 'Completes your ' + prog.label + '!' : `this makes ${prog.owned} of ${prog.total} ${prog.label}`}</div>`;
			}
			this._showModal(`
				<h3>Buy ${space.name}?</h3>
				<div class="mono-deed-card">${this._deedTipHtml(ctx.pos)}</div>
				${setCallout}
				<p class="mono-buy-cash">you have $${ctx.player.money}, $${ctx.player.money - space.price} after</p>
				<div class="mono-modal-actions">
					<button class="mono-btn primary" id="mono-buy-yes" ${afford ? '' : 'disabled title="Not enough cash"'}>Buy for $${space.price}</button>
					<button class="mono-btn secondary" id="mono-buy-no">auction it</button>
				</div>
			`);
			// Buying is resolved by the human clicking here, but the actual money/property mutation
			// only happens back in game.js's offerPurchaseOrAuction AFTER resolve() unblocks it - so
			// unlike every other human decision modal, _hideModal() here would checkpoint too early
			// (same gap decideBuyProperty has for AI, see callAgent's comment). Defer the checkpoint
			// one tick via resolve()'s continuation instead of firing it inside _hideModal.
			this.modalEl.querySelector('#mono-buy-yes').onclick = () => { this._hideModal(true); this.humanAgent.resolve('buyProperty', true); };
			this.modalEl.querySelector('#mono-buy-no').onclick = () => { this._hideModal(); this.humanAgent.resolve('buyProperty', false); };
		}

		// ---- Live auction room ----
		// Driven by three engine hooks: onAuctionStart (open the room), onAuctionBid (a bid/pass just
		// happened - update the board + history, pace AI raises), and the human's own decideAuctionBid
		// (enable the human's bid controls in the already-open room and wait). auctionResult (via
		// _onGameEvent) then shows the winner and closes it. this._auction holds live room state.

		_onAuctionStart(data) {
			this._auction = {
				pos: data.pos,
				spaceName: data.spaceName,
				highBid: 0,
				highBidder: null,
				out: new Set()         // ids that have withdrawn
			};
			this.auctionBackdrop.style.display = 'flex';
			this._renderAuctionRoom(null);
		}

		async _onAuctionBid(data) {
			if (!this._auction) return;
			this._auction.highBid = data.highBid;
			this._auction.highBidder = data.highBidder;
			if (data.outcome === 'pass') this._auction.out.add(data.playerId);
			this._renderAuctionRoom(data.playerId);
			// pace AI raises so the room reads as a live back-and-forth rather than instant; the human's
			// own bids were already resolved interactively so they don't need an extra pause here
			if (data.playerId !== this.humanId) await this._sleep(Math.max(250, this.speed * 0.6));
		}

		/** @param activeId the player whose bid/pass just landed (for a brief highlight), or null. */
		_renderAuctionRoom(activeId) {
			if (!this._auction) return;
			const a = this._auction;
			const minBid = a.highBid + 5;
			const seats = this.game.players.map(p => {
				const isOut = a.out.has(p.id) || p.bankrupt;
				const isHigh = a.highBidder === p.id;
				const cls = 'mono-auc-seat' + (isOut ? ' out' : '') + (isHigh ? ' high' : '') + (activeId === p.id ? ' pinged' : '') + (p.id === this.humanId ? ' you' : '');
				const status = p.bankrupt ? 'bankrupt' : (isOut ? 'withdrew' : (isHigh ? `$${a.highBid}` : 'in'));
				return `<div class="${cls}">
					<span class="mono-piece" style="--c:${PLAYER_COLORS[p.id]}">${PIECES[p.id]}</span>
					<span class="mono-auc-name who" style="--c:${PLAYER_COLORS[p.id]}">${p.name}</span>
					<span class="mono-auc-status">${status}</span>
					<span class="mono-auc-cash">$${p.money}</span>
				</div>`;
			}).join('');
			const highName = a.highBidder !== null ? this.game.players[a.highBidder].name : null;

			// human's controls (only interactive while it's the human's turn to bid - see _modalAuctionBid
			// which flips this._auction.humanTurn on and wires the buttons; otherwise they're disabled)
			const human = this.game.players[this.humanId];
			const canBid = !!a.humanTurn && !a.out.has(this.humanId) && !human.bankrupt;
			const quick = [10, 50, 100];
			const quickBtns = quick.map(inc => {
				const amt = minBid - 5 + inc; // relative to current high bid
				const afford = amt <= human.money;
				return `<button class="mono-btn mono-auc-quick" data-bid="${amt}" ${canBid && afford ? '' : 'disabled'}>+$${inc}</button>`;
			}).join('');

			this.auctionRoomEl.innerHTML = `
				<h3>Auction</h3>
				<div class="mono-deed-card">${this._deedTipHtml(a.pos)}</div>
				<div class="mono-auc-high">High bid: <b>$${a.highBid}</b> ${highName ? `<span class="who" style="--c:${PLAYER_COLORS[a.highBidder]}">(${highName})</span>` : '<span class="mono-hint">no bids yet</span>'}</div>
				<div class="mono-auc-seats">${seats}</div>
				<div class="mono-auc-controls">
					<div class="mono-auc-quickrow">${quickBtns}</div>
					<div class="mono-auc-customrow">
						<input type="number" id="mono-auc-input" min="${minBid}" max="${human.money}" value="${Math.min(minBid, human.money)}" class="mono-input" ${canBid ? '' : 'disabled'}>
						<button class="mono-btn primary" id="mono-auc-bid" ${canBid ? '' : 'disabled'}>Bid</button>
						<button class="mono-btn secondary" id="mono-auc-pass" ${canBid ? '' : 'disabled'}>Withdraw</button>
					</div>
					<div class="mono-auc-prompt">${canBid ? `your bid, at least $${minBid}` : (a.humanTurn ? '' : 'waiting for the others')}</div>
				</div>
			`;

			if (canBid) {
				const submit = (val) => {
					a.humanTurn = false;
					this.humanAgent.resolve('auctionBid', val);
				};
				this.auctionRoomEl.querySelectorAll('.mono-auc-quick').forEach(btn => {
					btn.onclick = () => submit(Number(btn.dataset.bid));
				});
				this.auctionRoomEl.querySelector('#mono-auc-bid').onclick = () => {
					submit(Number(this.auctionRoomEl.querySelector('#mono-auc-input').value) || 0);
				};
				this.auctionRoomEl.querySelector('#mono-auc-pass').onclick = () => submit(0);
			}
		}

		_modalAuctionBid(ctx) {
			// The engine is asking the human for a bid. The room is already open (onAuctionStart fired
			// first); just flip on the human's controls and re-render - the promise resolves when they
			// click a bid/withdraw button (wired in _renderAuctionRoom).
			if (!this._auction) { this._onAuctionStart({ pos: ctx.pos, spaceName: this.game.getSpace(ctx.pos).name, bidders: [] }); }
			this._auction.highBid = ctx.highBid;
			this._auction.highBidder = ctx.highBidder;
			this._auction.humanTurn = true;
			this._renderAuctionRoom(null);
		}

		/** Shows the auction outcome inside the room (winner banner or "no sale"), waits briefly so the
		 * player can register it, then closes the room. Clickable to dismiss early. Awaited by the
		 * engine (via onEvent) so the turn doesn't continue until the room clears. */
		_showAuctionResult(data) {
			return new Promise(resolve => {
				const banner = data.winner
					? `<div class="mono-auc-result win"><b class="who" style="--c:${PLAYER_COLORS[data.winner.id]}">${data.winner.name}</b> wins ${data.spaceName} for <b>$${data.amount}</b>!</div>`
					: `<div class="mono-auc-result">No bids, the bank keeps ${data.spaceName}.</div>`;
				const bannerEl = document.createElement('div');
				bannerEl.innerHTML = banner;
				this.auctionRoomEl.insertBefore(bannerEl.firstChild, this.auctionRoomEl.firstChild);
				// disable any lingering controls
				this.auctionRoomEl.querySelectorAll('button, input').forEach(el => { el.disabled = true; });
				let done = false;
				const finish = () => {
					if (done) return;
					done = true;
					clearTimeout(timer);
					this._closeAuctionRoom();
					resolve();
				};
				const timer = setTimeout(finish, Math.max(1200, this.speed * 2));
				this.auctionBackdrop.onclick = (e) => { if (e.target === this.auctionBackdrop || this.auctionRoomEl.contains(e.target)) finish(); };
			});
		}

		_closeAuctionRoom() {
			this.auctionBackdrop.style.display = 'none';
			this.auctionBackdrop.onclick = null;
			this.auctionRoomEl.innerHTML = '';
			this._auction = null;
		}

		_modalJail(ctx) {
			const canCard = ctx.player.getOutOfJailFree > 0;
			const canPay = ctx.player.money >= Board.JAIL_FINE;
			this._showModal(`
				<h3>You're in Jail</h3>
				<p>try ${ctx.player.jailTurns + 1} of 3. doubles gets you out free</p>
				<div class="mono-modal-actions vertical">
					${canCard ? '<button class="mono-btn" id="mono-jail-card">Use Get Out of Jail Free card</button>' : ''}
					${canPay ? `<button class="mono-btn" id="mono-jail-pay">Pay $${Board.JAIL_FINE} bail</button>` : ''}
					<button class="mono-btn secondary" id="mono-jail-stay">Try to roll doubles</button>
				</div>
			`);
			if (canCard) this.modalEl.querySelector('#mono-jail-card').onclick = () => { this._hideModal(); this.humanAgent.resolve('jail', 'card'); };
			if (canPay) this.modalEl.querySelector('#mono-jail-pay').onclick = () => { this._hideModal(); this.humanAgent.resolve('jail', 'pay'); };
			this.modalEl.querySelector('#mono-jail-stay').onclick = () => { this._autoRoll = true; this._hideModal(); this.humanAgent.resolve('jail', 'stay'); };
		}

		_modalLiquidation(ctx) {
			const rows = ctx.sellable.map((s, i) => {
				const space = this.game.getSpace(s.pos);
				const label = s.type === 'mortgage' ? `Mortgage ${space.name}` : `Sell house on ${space.name}`;
				return `<button class="mono-btn" data-idx="${i}">${label} (+$${s.value})</button>`;
			}).join('');
			this._showModal(`
				<h3>Raise cash</h3>
				<p>You need <b>$${ctx.amountNeeded}</b> but only have <b>$${ctx.player.money}</b>. Sell houses or mortgage properties to cover it, or risk bankruptcy.</p>
				<div class="mono-modal-actions vertical">${rows}
					<button class="mono-btn danger" id="mono-liq-stop">Stop (risk bankruptcy)</button>
				</div>
			`);
			ctx.sellable.forEach((s, i) => {
				const btn = this.modalEl.querySelector(`[data-idx="${i}"]`);
				if (btn) btn.onclick = () => { this._hideModal(); this.humanAgent.resolve('liquidation', s); };
			});
			this.modalEl.querySelector('#mono-liq-stop').onclick = () => { this._hideModal(); this.humanAgent.resolve('liquidation', null); };
		}

		// ---- Persistent action bar ----
		// The buttons beside the board. They are always there and grey out when it isn't your go, so
		// nothing moves around between turns. 'preRoll' comes before rolling, 'action' after landing,
		// and 'roll' is the rare case where the engine wants a roll without an action phase first.

		/** Resolve the pending decideAction with `action` and tear down the bar's interactive state.
		 * Any open Build/Manage popover is closed and the trade preview cleared first. */
		_resolveAction(action) {
			this._closeActionPopover();
			this._humanPhase = null;
			this._rollsAgain = false;
			this._renderActionBar(); // flip to the "waiting" state immediately for responsiveness
			this.humanAgent.resolve('action', action);
		}

		_closeActionPopover() {
			if (this.actionBarEl) {
				const pop = this.actionBarEl.querySelector('.mono-action-popover');
				if (pop) pop.remove();
			}
		}

		/** Renders the action bar for the current game/turn state. Called on every render (via
		 * _renderAll) so the "whose turn" status stays live during AI turns, and directly by
		 * _onHumanDecisionNeeded when the human's action phase opens. */
		_renderActionBar() {
			if (!this.actionBarEl) return;
			// Don't blow away an open Build/Manage popover mid-interaction (a stray _renderAll during
			// the human's own action phase would otherwise close it under them).
			if (this.actionBarEl.querySelector('.mono-action-popover')) return;
			if (!this.game || this.game.gameOver) { this.actionBarEl.innerHTML = ''; this.actionBarEl.style.display = 'none'; return; }
			this.actionBarEl.style.display = '';

			const human = this.game.players[this.humanId];
			const isHumanTurn = this.game.currentPlayerIdx === this.humanId;
			const myActionPhase = isHumanTurn && !!this._humanPhase && this._canProposeTradeNow();

			const mustRoll = isHumanTurn && this._humanPhase === 'roll';
			const rollAgain = this._humanPhase === 'action' && this._rollsAgain;
			const primaryIsRoll = mustRoll || this._humanPhase === 'preRoll' || rollAgain;
			const primaryLabel = rollAgain ? 'roll again' : (this._humanPhase === 'action' ? 'end turn' : 'roll dice');
			const active = this.game.players[this.game.currentPlayerIdx];
			const buildable = human.properties.filter(pos => this.game.canBuildOn(human, pos));
			const on = ok => (myActionPhase && ok ? '' : 'disabled');

			this.actionBarEl.className = 'mono-action-bar' + (myActionPhase || mustRoll ? ' is-mine' : '');
			this.actionBarEl.innerHTML = `
				<div class="mono-action-status">${isHumanTurn ? 'your turn' : `${active.name}'s turn`}</div>
				<div class="mono-action-btns">
					<button class="mono-btn" id="mono-ab-build" ${on(buildable.length)}>build</button>
					<button class="mono-btn" id="mono-ab-manage" ${on(human.properties.length)}>manage</button>
					<button class="mono-btn" id="mono-ab-trade" ${on(true)}>trade</button>
					<button class="mono-btn primary" id="mono-ab-primary" ${myActionPhase || mustRoll ? '' : 'disabled'}>${primaryLabel}</button>
				</div>
			`;

			this.actionBarEl.querySelector('#mono-ab-primary').onclick = () => {
				if (mustRoll) {
					this._humanPhase = null;
					this._renderActionBar();
					this.humanAgent.resolve('roll', true);
				} else if (primaryIsRoll) {
					// preRoll, or a doubles "Roll Again": end this action loop (resolve done); the engine
					// proceeds to the next roll. Flag _autoRoll so _showRollButton throws the dice
					// straight away rather than making the player click a second on-board Roll button.
					this._autoRoll = true;
					this._resolveAction({ type: 'done' });
				} else {
					this._resolveAction({ type: 'done' });
				}
			};
			const buildBtn = this.actionBarEl.querySelector('#mono-ab-build');
			const manageBtn = this.actionBarEl.querySelector('#mono-ab-manage');
			const tradeBtn = this.actionBarEl.querySelector('#mono-ab-trade');
			if (buildBtn && !buildBtn.disabled) buildBtn.onclick = () => this._toggleActionPopover('build', buildBtn);
			if (manageBtn && !manageBtn.disabled) manageBtn.onclick = () => this._toggleActionPopover('manage', manageBtn);
			if (tradeBtn && !tradeBtn.disabled) tradeBtn.onclick = () => { this._closeActionPopover(); this._openTradeTray(this._actionCtx); };
		}

		/** Build/Manage open an inline popover above the bar (not a modal) listing the eligible
		 * properties. Picking one resolves the action immediately; the engine loops the action phase
		 * so the bar reopens for the next choice. */
		_toggleActionPopover(which, anchorBtn) {
			const existing = this.actionBarEl.querySelector('.mono-action-popover');
			const wasThis = existing && existing.dataset.which === which;
			this._closeActionPopover();
			if (wasThis) return; // second click on the same trigger closes it

			const human = this.game.players[this.humanId];
			let rows = '';
			if (which === 'build') {
				const buildable = human.properties.filter(pos => this.game.canBuildOn(human, pos));
				rows = buildable.map(pos => {
					const space = this.game.getSpace(pos);
					const afford = human.money >= space.houseCost;
					const isHotel = this.game.properties[pos].houses === 4;
					return `<button class="mono-btn" data-action="build" data-pos="${pos}" ${afford ? '' : 'disabled title="Need $' + space.houseCost + '"'}>${isHotel ? 'Build hotel' : 'Build house'} on ${space.name} <span class="mono-action-cost">$${space.houseCost}</span></button>`;
				}).join('') || '<p class="mono-hint">Nothing to build right now.</p>';
			} else {
				const sellableHouses = human.properties.filter(pos => this.game.properties[pos].houses > 0);
				const mortgageable = human.properties.filter(pos => !this.game.properties[pos].mortgaged && this.game.properties[pos].houses === 0);
				const unmortgageable = human.properties.filter(pos => this.game.properties[pos].mortgaged);
				rows = [
					...sellableHouses.map(pos => `<button class="mono-btn" data-action="sellHouse" data-pos="${pos}">Sell house on ${this.game.getSpace(pos).name}</button>`),
					...mortgageable.map(pos => {
						const space = this.game.getSpace(pos);
						return `<button class="mono-btn" data-action="mortgage" data-pos="${pos}">Mortgage ${space.name} <span class="mono-action-cost">+$${Math.floor(space.price / 2)}</span></button>`;
					}),
					...unmortgageable.map(pos => {
						const space = this.game.getSpace(pos);
						const cost = Math.ceil(space.price / 2 * 1.1);
						const afford = human.money >= cost;
						return `<button class="mono-btn" data-action="unmortgage" data-pos="${pos}" ${afford ? '' : 'disabled title="Need $' + cost + '"'}>Unmortgage ${space.name} <span class="mono-action-cost">-$${cost}</span></button>`;
					})
				].join('') || '<p class="mono-hint">Nothing to manage right now.</p>';
			}
			const pop = document.createElement('div');
			pop.className = 'mono-action-popover';
			pop.dataset.which = which;
			pop.innerHTML = `<div class="mono-action-popover-title">${which === 'build' ? 'Build' : 'Manage properties'}</div>${rows}`;
			this.actionBarEl.appendChild(pop);
			pop.querySelectorAll('[data-action]').forEach(btn => {
				if (btn.disabled) return;
				btn.onclick = () => {
					const action = btn.dataset.action;
					const pos = Number(btn.dataset.pos);
					this._resolveAction({ type: action, pos });
				};
			});
		}

		/** @param prefill optional. Two uses:
		 *   - {targetId, requestPos}: opened by clicking a property directly on the board rather
		 *     than via the "Propose a Trade..." button - jumps straight to that owner with the
		 *     clicked property pre-checked.
		 *   - {targetId, offerProps, requestProps, offerMoney, requestMoney, offerCards,
		 *     requestCards, rejected}: reopened automatically after an AI rejects the human's own
		 *     proposal (see _onAgentDecision's tradeResponse handling below) - restores the exact
		 *     offer that was just turned down, with a banner, so adjusting it doesn't mean
		 *     rebuilding from scratch every round of back-and-forth.
		 */
		/** Live "will they accept?" meter for the trade builder, from the AI target's own valuation
		 * (the same estimateAssetValue + tradeFairnessMargin math evaluateTrade uses), so the readout
		 * reflects what would actually clear their acceptance threshold. Values what the target would
		 * RECEIVE vs GIVE UP, both priced from the target's perspective; a non-negative net (after their
		 * fairness margin) reads as likely-accept. No-ops for a human target (no genome to estimate). */
		_updateTradeFairness(targetId, state, scope) {
			const el = (scope || this.modalEl).querySelector('#mono-trade-fairness');
			if (!el) return;
			const target = this.game.players[targetId];
			const empty = !state.offerProps.length && !state.requestProps.length && !state.offerMoney && !state.requestMoney && !state.offerCards && !state.requestCards;
			if (empty) { el.className = 'mono-trade-fairness'; el.innerHTML = '<span class="mono-hint">nothing in the offer yet</span>'; return; }
			if (!target.agent || !target.agent.genome) { el.className = 'mono-trade-fairness'; el.innerHTML = ''; return; }
			const genome = target.agent.genome;
			const CARD_VAL = 60; // same flat jail-card value strategy.js uses in trade evaluation
			// value what the TARGET would receive (my offer) and give up (my request), from their view
			const theyGet = state.offerProps.reduce((s, pos) => s + estimateAssetValue(this.game, targetId, pos, genome), 0)
				+ (state.offerMoney || 0) + (state.offerCards || 0) * CARD_VAL;
			const theyGive = state.requestProps.reduce((s, pos) => s + estimateAssetValue(this.game, targetId, pos, genome), 0)
				+ (state.requestMoney || 0) + (state.requestCards || 0) * CARD_VAL;
			// they accept when what they get covers what they give up, padded by their fairness margin
			const required = theyGive * (genome.tradeFairnessMargin || 1);
			const surplus = theyGet - required;
			let cls, label;
			if (surplus >= 0) { cls = 'good'; label = "they'll probably take it"; }
			else if (surplus >= -required * 0.2) { cls = 'close'; label = 'close, add a bit'; }
			else { cls = 'bad'; label = "they won't take it"; }
			el.className = 'mono-trade-fairness ' + cls;
			el.innerHTML = `<div class="mono-fairness-label">${label}</div>`
				+ `<div class="mono-fairness-detail">to them it's getting $${Math.round(theyGet)} for $${Math.round(theyGive)}</div>`;
		}

		// ---- Trade tray (docked side panel, non-modal) ----
		// Replaces the old trade-builder modal. Because it's docked rather than a full-screen modal,
		// the live board stays visible and clickable behind it: clicking one of YOUR properties adds it
		// to "You give", clicking a rival's (owned by the current target) adds it to "You get". The two
		// sides show as removable chips; cash/jail-card inputs and the live "will they accept?" fairness
		// meter are unchanged from the old builder. this._tradeSession holds the open tray's state so
		// board clicks (_tradeAddProp) can reach it.

		/** @param prefill optional. {targetId, requestPos} jumps to that owner with the clicked property
		 *  pre-added; the {offerProps,...,rejected} shape reopens a just-rejected offer to adjust. */
		_openTradeTray(ctx, prefill) {
			const player = ctx.player;
			const otherPlayers = this.game.activePlayers().filter(p => p.id !== player.id);
			if (!otherPlayers.length) return;
			let targetId = (prefill && prefill.targetId !== undefined) ? prefill.targetId : otherPlayers[0].id;
			this._tradeSession = {
				ctx, player, otherPlayers,
				get targetId() { return targetId; },
				set targetId(v) { targetId = v; },
				state: {
					offerProps: (prefill && prefill.offerProps) ? prefill.offerProps.slice() : [],
					requestProps: (prefill && prefill.requestPos !== undefined) ? [prefill.requestPos] : ((prefill && prefill.requestProps) ? prefill.requestProps.slice() : []),
					offerMoney: (prefill && prefill.offerMoney) || 0,
					requestMoney: (prefill && prefill.requestMoney) || 0,
					offerCards: (prefill && prefill.offerCards) || 0,
					requestCards: (prefill && prefill.requestCards) || 0
				},
				rejected: !!(prefill && prefill.rejected)
			};
			this.tradeTrayEl.style.display = 'flex';
			this.tableEl.classList.add('is-trading');
			this._renderTradeTray();
		}

		_tradeTrayOpen() { return !!this._tradeSession && this.tradeTrayEl && this.tradeTrayEl.style.display !== 'none'; }

		/** Board/dock click-to-add entry point. `pos` is a property; routes it to the correct side of
		 * the open tray (yours -> "give", the current target's -> "get"), toggling if already present. */
		_tradeAddProp(pos) {
			if (!this._tradeTrayOpen()) return false;
			const s = this._tradeSession;
			const prop = this.game.properties[pos];
			if (!prop || prop.owner === null) return false;
			if (prop.owner === s.player.id) {
				const i = s.state.offerProps.indexOf(pos);
				if (i >= 0) s.state.offerProps.splice(i, 1); else s.state.offerProps.push(pos);
			} else if (prop.owner === s.targetId) {
				const i = s.state.requestProps.indexOf(pos);
				if (i >= 0) s.state.requestProps.splice(i, 1); else s.state.requestProps.push(pos);
			} else {
				// clicked a property owned by someone who isn't the current trade target: switch the
				// trade to that owner and add it to "you get"
				if (this.game.players[prop.owner].bankrupt) return false;
				s.targetId = prop.owner;
				s.state.requestProps = [pos];
				s.state.requestMoney = 0; s.state.requestCards = 0;
			}
			this._renderTradeTray();
			return true;
		}

		/** Reads the tray's cash/card inputs back into session state (props are managed directly by
		 * chip/board clicks, not the DOM), then pushes the live preview + fairness readout. */
		_readTradeInputs() {
			const s = this._tradeSession; if (!s) return;
			const om = this.tradeTrayEl.querySelector('#mono-trade-offer-money');
			const rm = this.tradeTrayEl.querySelector('#mono-trade-request-money');
			const oc = this.tradeTrayEl.querySelector('#mono-trade-offer-card');
			const rc = this.tradeTrayEl.querySelector('#mono-trade-request-card');
			if (om) s.state.offerMoney = Number(om.value) || 0;
			if (rm) s.state.requestMoney = Number(rm.value) || 0;
			if (oc) s.state.offerCards = oc.checked ? 1 : 0;
			if (rc) s.state.requestCards = rc.checked ? 1 : 0;
		}

		_updateTradePreview() {
			const s = this._tradeSession; if (!s) return;
			this._tradePreview = {
				fromId: s.player.id, toId: s.targetId,
				offerProps: s.state.offerProps, requestProps: s.state.requestProps,
				offerMoney: s.state.offerMoney, requestMoney: s.state.requestMoney,
				offerCards: s.state.offerCards, requestCards: s.state.requestCards
			};
			this._renderBoardState();
			this._renderPlayers();
			this._updateTradeFairness(s.targetId, s.state, this.tradeTrayEl);
		}

		_renderTradeTray() {
			const s = this._tradeSession;
			if (!s) return;
			const player = s.player;
			const target = this.game.players[s.targetId];

			// side as removable chips
			const chips = (posList, side) => posList.map(pos => {
				const space = this.game.getSpace(pos);
				const barColor = barColorOf(space);
				return `<button class="mono-trade-chip" data-side="${side}" data-pos="${pos}" title="Remove"><span class="mono-trade-chip-bar" style="background:${barColor}"></span>${space.name} <span class="mono-trade-chip-x">×</span></button>`;
			}).join('') || '<span class="mono-hint">click your properties</span>';
			const theirChips = (posList, side) => posList.map(pos => {
				const space = this.game.getSpace(pos);
				const barColor = barColorOf(space);
				const ask = target.agent ? ` <span class="mono-trade-chip-ask" data-pos="${pos}" title="Estimated asking value"></span>` : '';
				return `<button class="mono-trade-chip" data-side="${side}" data-pos="${pos}" title="Remove"><span class="mono-trade-chip-bar" style="background:${barColor}"></span>${space.name} <span class="mono-trade-chip-x">×</span>${ask}</button>`;
			}).join('') || `<span class="mono-hint">click ${target.name}'s properties</span>`;

			this.tradeTrayEl.innerHTML = `
				<div class="mono-trade-tray-head">
					<h3>Propose Trade</h3>
					<button class="mono-tray-close" id="mono-trade-close" title="Cancel" aria-label="Cancel">×</button>
				</div>
				${s.rejected ? `<p class="mono-hint bad">${target.name} rejected your last offer.</p>` : ''}
				<label class="mono-trade-target-row">Trade with:
					<select id="mono-trade-target">
						${s.otherPlayers.map(p => `<option value="${p.id}" ${p.id === s.targetId ? 'selected' : ''}>${p.name}</option>`).join('')}
					</select>
				</label>
				<div class="mono-trade-sides">
				<div class="mono-trade-side-panel give">
					<div class="mono-trade-side-head">You give</div>
					<div class="mono-trade-chips">${chips(s.state.offerProps, 'offer')}</div>
					<div class="mono-trade-extras">
						<label>Cash $<input type="number" id="mono-trade-offer-money" value="${s.state.offerMoney}" min="0" max="${player.money}" class="mono-input small"></label>
						<label class="mono-trade-cardbox"><input type="checkbox" id="mono-trade-offer-card" ${s.state.offerCards ? 'checked' : ''} ${player.getOutOfJailFree > 0 ? '' : 'disabled'}> Jail card</label>
					</div>
				</div>
				<div class="mono-trade-side-panel get">
					<div class="mono-trade-side-head">You get</div>
					<div class="mono-trade-chips">${theirChips(s.state.requestProps, 'request')}</div>
					<div class="mono-trade-extras">
						<label>Cash $<input type="number" id="mono-trade-request-money" value="${s.state.requestMoney}" min="0" max="${target.money}" class="mono-input small"></label>
						<label class="mono-trade-cardbox"><input type="checkbox" id="mono-trade-request-card" ${s.state.requestCards ? 'checked' : ''} ${target.getOutOfJailFree > 0 ? '' : 'disabled'}> Jail card</label>
					</div>
				</div>
				</div>
				<div class="mono-trade-fairness" id="mono-trade-fairness"></div>
				<div class="mono-trade-tray-actions">
					<button class="mono-btn primary" id="mono-trade-send">Send Offer</button>
					<button class="mono-btn secondary" id="mono-trade-cancel">Cancel</button>
				</div>
				${target.agent ? `<button class="mono-btn secondary mono-trade-ask" id="mono-trade-ask" ${s.state.requestProps.length === 1 ? '' : 'disabled title="Pick exactly one of their properties to ask about"'}>Ask what they want for it</button>` : ''}
			`;

			// chip clicks remove that property from its side
			this.tradeTrayEl.querySelectorAll('.mono-trade-chip').forEach(chip => {
				chip.onclick = () => {
					const pos = Number(chip.dataset.pos);
					const list = chip.dataset.side === 'offer' ? s.state.offerProps : s.state.requestProps;
					const i = list.indexOf(pos);
					if (i >= 0) list.splice(i, 1);
					this._renderTradeTray();
				};
			});
			// asking-value hints for the target's properties (AI targets only)
			this.tradeTrayEl.querySelectorAll('.mono-trade-chip-ask').forEach(el => {
				const est = this._estimateAskingPrice(target, Number(el.dataset.pos));
				if (est != null) el.textContent = `$${est}`;
			});
			this.tradeTrayEl.querySelector('#mono-trade-target').onchange = (e) => {
				this._readTradeInputs();
				s.state.requestProps = []; // switching targets invalidates "you get" picks from the old target
				s.state.requestMoney = 0; s.state.requestCards = 0;
				s.targetId = Number(e.target.value);
				this._renderTradeTray();
			};
			const om = this.tradeTrayEl.querySelector('#mono-trade-offer-money');
			const rm = this.tradeTrayEl.querySelector('#mono-trade-request-money');
			const oc = this.tradeTrayEl.querySelector('#mono-trade-offer-card');
			const rc = this.tradeTrayEl.querySelector('#mono-trade-request-card');
			const onInput = () => { this._readTradeInputs(); this._updateTradePreview(); };
			om.oninput = onInput; rm.oninput = onInput; oc.onchange = onInput; rc.onchange = onInput;

			this._updateTradePreview();

			this.tradeTrayEl.querySelector('#mono-trade-send').onclick = () => this._sendTrade();
			this.tradeTrayEl.querySelector('#mono-trade-cancel').onclick = () => this._cancelTrade();
			this.tradeTrayEl.querySelector('#mono-trade-close').onclick = () => this._cancelTrade();
			const askBtn = this.tradeTrayEl.querySelector('#mono-trade-ask');
			if (askBtn && !askBtn.disabled) askBtn.onclick = () => this._askWhatTheyWant();
		}

		/** "What do you want for this?" - the human has selected exactly one of the target AI's
		 * properties (in "You get") and asks the AI to name its price instead of building an offer.
		 * The AI composes what it would want in return (its own valuation x fairness margin, as a cash
		 * ask, plus any property swap it would take - the same math composeCounterOffer/_estimateAskingPrice
		 * use), and that comes back as a concrete offer the human can Accept / Counter / Reject via the
		 * normal negotiation UI. Accepting simply sends that trade as the human's own proposeTrade
		 * action, which the AI then accepts (it meets its own threshold) - so no engine change is needed. */
		_askWhatTheyWant() {
			const s = this._tradeSession;
			if (!s || s.state.requestProps.length !== 1) return;
			const pos = s.state.requestProps[0];
			const target = this.game.players[s.targetId];
			if (!target.agent || !target.agent.genome) return;
			const ctx = s.ctx;
			// Build the AI's asking-offer as a proposer-framed trade where the AI (proposer) gives the
			// asked property and requests its price from the human. Framed so it slots straight into
			// _showTradeOffer, which already labels it "You receive / You give up" from the human's view.
			const askTrade = this._composeAiAsk(target, s.player, pos);
			this._closeTradeTray();
			// Present it exactly like an AI-initiated offer. But accepting/countering here must resolve
			// the human's pending decideAction as a proposeTrade (not decideTradeResponse), so use a
			// dedicated presenter that reuses the same modal UI but the proposeTrade resolution path.
			this._negotiationRound = 0;
			this._showAskedOffer(ctx, target, askTrade, 'initial');
		}

		/** Composes the AI target's asking terms for giving up `pos` to `human`: a cash price at its
		 * own valuation x fairness margin, optionally taking one of the human's properties as part
		 * swap to reduce the cash. Returned proposer-framed (proposer = the AI):
		 *   offerProps=[pos] (AI gives), requestMoney / requestProps / requestCards (AI wants). */
		_composeAiAsk(aiPlayer, human, pos) {
			const genome = aiPlayer.agent.genome;
			// What the AI wants in total value for its property: its own valuation x fairness margin,
			// plus a tiny buffer so that when the human accepts and re-sends this as a proposeTrade, the
			// AI's own evaluateTrade (same margin) reliably clears rather than landing exactly on the
			// borderline where rounding could tip it to a reject.
			const price = Math.round(estimateAssetValue(this.game, aiPlayer.id, pos, genome) * genome.tradeFairnessMargin) + 5;
			let remaining = price;
			let requestProps = [];
			// If the human owns a property the AI would value receiving (e.g. completes/advances an AI
			// group), take it as part of the price to cut the cash - reuses the same swap-candidate
			// heuristic the AI uses when it proposes. Priced from the AI's own perspective.
			const swap = this._findAiWantedSwap(aiPlayer, human, pos, genome);
			if (swap) {
				requestProps = [swap.pos];
				remaining -= swap.value;
			}
			// cap the cash ask at what the human can actually pay (leave them a small buffer)
			const requestMoney = Math.max(0, Math.min(Math.round(remaining), human.money));
			return {
				toId: human.id,           // proposer-framed target = the human
				offerProps: [pos], offerMoney: 0, offerCards: 0,   // AI gives the asked property
				requestProps, requestMoney, requestCards: 0        // AI wants this in return
			};
		}

		/** Picks one of `human`'s properties the AI would most want to receive as part of its asking
		 * price for `pos` (highest value to the AI), or null. Read-only heuristic mirroring the AI's
		 * own swap preference; value is priced from the AI's perspective so it offsets the cash 1:1. */
		_findAiWantedSwap(aiPlayer, human, pos, genome) {
			let best = null;
			const price = estimateAssetValue(this.game, aiPlayer.id, pos, genome) * genome.tradeFairnessMargin;
			for (const hp of human.properties) {
				const v = estimateAssetValue(this.game, aiPlayer.id, hp, genome);
				// only swap in a property the AI genuinely values and that doesn't overshoot the price
				if (v > 40 && v <= price && (!best || v > best.value)) best = { pos: hp, value: v };
			}
			return best;
		}

		/** Presents the AI's asking-offer (proposer-framed, proposer = the AI `seller`) to the human
		 * with Accept / Counter / Reject - visually identical to _showTradeOffer (an AI-initiated
		 * trade), but this is happening during the HUMAN's own decideAction, so Accept resolves it as a
		 * proposeTrade the human sends back (the AI then accepts it, since it's the AI's own price), and
		 * Counter drops the human into the trade builder prefilled with these terms to adjust. Reject
		 * returns to the action bar. @param trade proposer-framed (seller gives offer*, wants request*). */
		_showAskedOffer(ctx, seller, trade, source) {
			const header = `${seller.name} says they'd trade it for:`;
			// human-framed conversion for readouts/prefill: human RECEIVES the seller's offer* side,
			// GIVES the seller's request* side.
			const humanReceives = this._describeTradeSide(trade.offerProps, trade.offerMoney, trade.offerCards);
			const humanGives = this._describeTradeSide(trade.requestProps, trade.requestMoney, trade.requestCards);
			this._showModal(`
				<h3>${header}</h3>
				<div class="mono-trade-response">
					<div class="mono-trade-side get">
						<div class="mono-trade-side-head">You receive</div>
						<div>${humanReceives}</div>
					</div>
					<div class="mono-trade-side give">
						<div class="mono-trade-side-head">You give up</div>
						<div>${humanGives}</div>
					</div>
				</div>
				<div class="mono-modal-actions">
					<button class="mono-btn primary" id="mono-ask-accept">Accept</button>
					<button class="mono-btn secondary" id="mono-ask-counter">Counter</button>
					<button class="mono-btn secondary" id="mono-ask-reject">Reject</button>
				</div>
			`);
			// human-framed proposeTrade: human gives the seller's request* side, wants the seller's offer* side
			const humanTrade = {
				toId: seller.id,
				offerProps: (trade.requestProps || []).slice(), offerMoney: trade.requestMoney || 0, offerCards: trade.requestCards || 0,
				requestProps: (trade.offerProps || []).slice(), requestMoney: trade.offerMoney || 0, requestCards: trade.offerCards || 0
			};
			this.modalEl.querySelector('#mono-ask-accept').onclick = () => {
				this._lastTradeAttempt = Object.assign({ targetId: seller.id }, humanTrade);
				this._hideModal();
				this._humanPhase = null;
				this._renderActionBar();
				this.humanAgent.resolve('action', { type: 'proposeTrade', trade: humanTrade });
			};
			this.modalEl.querySelector('#mono-ask-reject').onclick = () => { this._hideModal(); this._renderActionBar(); };
			this.modalEl.querySelector('#mono-ask-counter').onclick = () => {
				// reopen the trade builder prefilled with these terms (human-framed) so they can adjust
				// and either send it, or ask again
				this._hideModal();
				this._openTradeTray(ctx, {
					targetId: seller.id,
					offerProps: humanTrade.offerProps, requestProps: humanTrade.requestProps,
					offerMoney: humanTrade.offerMoney, requestMoney: humanTrade.requestMoney,
					offerCards: humanTrade.offerCards, requestCards: humanTrade.requestCards
				});
			};
		}

		_sendTrade() {
			const s = this._tradeSession; if (!s) return;
			this._readTradeInputs();
			const trade = { toId: s.targetId, offerProps: s.state.offerProps.slice(), requestProps: s.state.requestProps.slice(), offerMoney: s.state.offerMoney, requestMoney: s.state.requestMoney, offerCards: s.state.offerCards, requestCards: s.state.requestCards };
			this._lastTradeAttempt = Object.assign({ targetId: s.targetId }, trade);
			this._closeTradeTray();
			this._humanPhase = null;
			this._renderActionBar(); // drop to the waiting state while the offer is evaluated
			this.humanAgent.resolve('action', { type: 'proposeTrade', trade });
		}

		_cancelTrade() {
			this._lastTradeAttempt = null;
			this._closeTradeTray();
			// don't end the turn - just return to the action bar so the player can do something else
			this._renderActionBar();
		}

		/** Tears down the tray and clears the board's trade preview. Does NOT resolve the pending
		 * action (cancel returns to the action bar; send resolves separately). */
		_closeTradeTray() {
			this._tradeSession = null;
			this._tradePreview = null;
			if (this.tradeTrayEl) { this.tradeTrayEl.style.display = 'none'; this.tradeTrayEl.innerHTML = ''; this.tableEl.classList.remove('is-trading'); }
			this._renderBoardState();
			this._renderPlayers();
		}

		// ---- Trade response with counteroffers ----
		// The trade object is always proposer-framed: offer* = what the PROPOSER gives (the human
		// responder receives); request* = what the PROPOSER wants (the human responder gives up). The
		// counter builder below lets the human edit BOTH sides and send it back; the AI proposer then
		// evaluates the counter (via strategy.js's evaluateTrade, the same math its own decideTradeResponse
		// uses) and either accepts it, or re-counters with a small adjustment toward what it would accept,
		// up to a fixed number of rounds. An accepted counter is applied by mutating ctx.trade in place
		// (so the engine's applyTradeEffects uses the agreed terms) then resolving true.

		_modalTradeResponse(ctx) {
			this._negotiationRound = 0;
			this._showTradeOffer(ctx, ctx.trade, 'initial');
		}

		/** Shows the current offer on the table to the human, with Accept / Counter / Reject.
		 * @param source 'initial' (AI's first offer) or 'aiCounter' (AI's re-counter after the human's
		 * counter was declined) - only affects the header wording. */
		_showTradeOffer(ctx, trade, source) {
			const proposer = ctx.proposer;
			const roundNote = this._negotiationRound > 0
				? `<p class="mono-hint">Negotiation round ${this._negotiationRound} of ${MonopolyUI.MAX_COUNTER_ROUNDS}</p>` : '';
			const header = source === 'aiCounter'
				? `${proposer.name} counters with:`
				: `${proposer.name} offers a trade`;
			this._showModal(`
				<h3>${header}</h3>
				${roundNote}
				<div class="mono-trade-response">
					<div class="mono-trade-side get">
						<div class="mono-trade-side-head">You receive</div>
						<div>${this._describeTradeSide(trade.offerProps, trade.offerMoney, trade.offerCards)}</div>
					</div>
					<div class="mono-trade-side give">
						<div class="mono-trade-side-head">You give up</div>
						<div>${this._describeTradeSide(trade.requestProps, trade.requestMoney, trade.requestCards)}</div>
					</div>
				</div>
				<div class="mono-modal-actions">
					<button class="mono-btn primary" id="mono-trade-accept">Accept</button>
					<button class="mono-btn secondary" id="mono-trade-counter">Counter</button>
					<button class="mono-btn secondary" id="mono-trade-reject">Reject</button>
				</div>
			`);
			this.modalEl.querySelector('#mono-trade-accept').onclick = () => {
				// accept the CURRENT terms on the table (may be the AI's re-counter, not ctx.trade's
				// original) - write them back into ctx.trade so the engine applies exactly these.
				this._commitTradeTerms(ctx.trade, trade);
				this._hideModal();
				this.humanAgent.resolve('tradeResponse', true);
			};
			this.modalEl.querySelector('#mono-trade-reject').onclick = () => { this._hideModal(); this.humanAgent.resolve('tradeResponse', false); };
			this.modalEl.querySelector('#mono-trade-counter').onclick = () => this._modalCounterBuilder(ctx, trade);
		}

		/** Copies proposer-framed terms from `src` into `dest` (both proposer-framed), so an accepted
		 * counter/re-counter applies the agreed-on terms rather than the original offer. */
		_commitTradeTerms(dest, src) {
			dest.offerProps = src.offerProps.slice();
			dest.requestProps = src.requestProps.slice();
			dest.offerMoney = src.offerMoney || 0;
			dest.requestMoney = src.requestMoney || 0;
			dest.offerCards = src.offerCards || 0;
			dest.requestCards = src.requestCards || 0;
		}

		/** Counter builder: the human edits both sides of the deal (still proposer-framed under the
		 * hood, but labeled from the human's own perspective). On send, the AI proposer evaluates the
		 * counter; accepts it (deal done on the counter terms), or - if rounds remain - re-counters with
		 * a nudge toward its own acceptance threshold. */
		_modalCounterBuilder(ctx, baseTrade) {
			const proposer = ctx.proposer;   // the AI
			const me = ctx.player;            // the human responder
			// working copy, proposer-framed. "You receive" = proposer's offer* side (proposer gives);
			// "You give up" = proposer's request* side (proposer wants).
			const state = {
				offerProps: (baseTrade.offerProps || []).slice(),     // proposer gives -> I receive
				requestProps: (baseTrade.requestProps || []).slice(), // proposer wants -> I give
				offerMoney: baseTrade.offerMoney || 0,
				requestMoney: baseTrade.requestMoney || 0,
				offerCards: baseTrade.offerCards || 0,
				requestCards: baseTrade.requestCards || 0
			};
			const readState = () => {
				state.offerProps = [...this.modalEl.querySelectorAll('[data-cgroup="receive"]:checked')].map(el => Number(el.value));
				state.requestProps = [...this.modalEl.querySelectorAll('[data-cgroup="give"]:checked')].map(el => Number(el.value));
				state.offerMoney = Number(this.modalEl.querySelector('#mono-counter-receive-money').value) || 0;
				state.requestMoney = Number(this.modalEl.querySelector('#mono-counter-give-money').value) || 0;
				state.offerCards = this.modalEl.querySelector('#mono-counter-receive-card').checked ? 1 : 0;
				state.requestCards = this.modalEl.querySelector('#mono-counter-give-card').checked ? 1 : 0;
			};
			const propRow = (props, cgroup, checkedList) => props.map(pos => {
				const space = this.game.getSpace(pos);
				return `<label class="mono-checkbox-row"><input type="checkbox" data-cgroup="${cgroup}" value="${pos}" ${checkedList.includes(pos) ? 'checked' : ''}> ${space.name}</label>`;
			}).join('') || '<p class="mono-hint">none</p>';
			const render = () => {
				this._showModal(`
					<h3>Counter ${proposer.name}'s offer</h3>
					<p class="mono-hint">change whatever you want and send it back</p>
					<div class="mono-trade-cols">
						<div>
							<h4>You receive</h4>
							${propRow(proposer.properties, 'receive', state.offerProps)}
							<label>Cash: <input type="number" id="mono-counter-receive-money" value="${state.offerMoney}" min="0" max="${proposer.money}" class="mono-input small"></label>
							<label class="mono-checkbox-row"><input type="checkbox" id="mono-counter-receive-card" ${state.offerCards ? 'checked' : ''} ${proposer.getOutOfJailFree > 0 ? '' : 'disabled'}> jail card</label>
						</div>
						<div>
							<h4>You give up</h4>
							${propRow(me.properties, 'give', state.requestProps)}
							<label>Cash: <input type="number" id="mono-counter-give-money" value="${state.requestMoney}" min="0" max="${me.money}" class="mono-input small"></label>
							<label class="mono-checkbox-row"><input type="checkbox" id="mono-counter-give-card" ${state.requestCards ? 'checked' : ''} ${me.getOutOfJailFree > 0 ? '' : 'disabled'}> jail card</label>
						</div>
					</div>
					<div class="mono-trade-fairness" id="mono-counter-fairness"></div>
					<div class="mono-modal-actions">
						<button class="mono-btn primary" id="mono-counter-send">Send counter</button>
						<button class="mono-btn secondary" id="mono-counter-back">Back</button>
					</div>
				`);
				const updateFairness = () => {
					readState();
					this._updateCounterFairness(ctx, state);
				};
				this.modalEl.querySelectorAll('[data-cgroup]').forEach(cb => cb.onchange = updateFairness);
				this.modalEl.querySelector('#mono-counter-receive-money').oninput = updateFairness;
				this.modalEl.querySelector('#mono-counter-give-money').oninput = updateFairness;
				this.modalEl.querySelector('#mono-counter-receive-card').onchange = updateFairness;
				this.modalEl.querySelector('#mono-counter-give-card').onchange = updateFairness;
				updateFairness();
				this.modalEl.querySelector('#mono-counter-back').onclick = () => this._showTradeOffer(ctx, baseTrade, this._negotiationRound > 0 ? 'aiCounter' : 'initial');
				this.modalEl.querySelector('#mono-counter-send').onclick = () => {
					readState();
					this._submitCounter(ctx, {
						toId: me.id,
						offerProps: state.offerProps, requestProps: state.requestProps,
						offerMoney: state.offerMoney, requestMoney: state.requestMoney,
						offerCards: state.offerCards, requestCards: state.requestCards
					});
				};
			};
			render();
		}

		/** Live "will they accept your counter?" readout, from the AI proposer's own evaluateTrade. */
		_updateCounterFairness(ctx, state) {
			const el = this.modalEl.querySelector('#mono-counter-fairness');
			if (!el) return;
			const proposer = ctx.proposer;
			if (!proposer.agent || !proposer.agent.genome) { el.className = 'mono-trade-fairness'; el.innerHTML = ''; return; }
			const counter = this._proposerFramedFromState(ctx, state);
			const accepts = this._aiWouldAccept(proposer, counter);
			el.className = 'mono-trade-fairness ' + (accepts ? 'good' : 'bad');
			el.innerHTML = `<div class="mono-fairness-label">${accepts ? 'they\'ll probably take it' : 'they won\'t take it'}</div>`;
		}

		/** Builds a proposer-framed trade object from the human's counter-builder state (which is
		 * already proposer-framed - offer* = proposer gives, request* = proposer wants). */
		_proposerFramedFromState(ctx, state) {
			return {
				toId: ctx.player.id,
				offerProps: state.offerProps.slice(), requestProps: state.requestProps.slice(),
				offerMoney: state.offerMoney, requestMoney: state.requestMoney,
				offerCards: state.offerCards, requestCards: state.requestCards
			};
		}

		/** Does the AI proposer accept `counter` (proposer-framed)? evaluateTrade always scores from the
		 * TARGET's perspective, so to ask "would the proposer accept", we flip the trade to the
		 * proposer-as-responder framing and evaluate it as them. */
		_aiWouldAccept(proposer, counter) {
			// flip: what the proposer would "receive" is the counter's request* side (what they asked
			// for), what they'd "give" is the counter's offer* side.
			const flipped = {
				toId: proposer.id,
				offerProps: counter.requestProps.slice(), offerMoney: counter.requestMoney, offerCards: counter.requestCards,
				requestProps: counter.offerProps.slice(), requestMoney: counter.offerMoney, requestCards: counter.offerCards
			};
			try {
				return !!evaluateTrade(this.game, proposer, flipped, proposer.agent.genome);
			} catch (e) {
				return false;
			}
		}

		/** Handles the human's submitted counter: validate affordability, then let the AI proposer
		 * respond. If they accept, apply the counter terms and resolve true. Otherwise, if rounds
		 * remain, the AI re-counters with a nudge toward its threshold; else the negotiation ends and
		 * the human is asked one more time to accept the AI's last word or walk away. */
		_submitCounter(ctx, counter) {
			const proposer = ctx.proposer;
			const me = ctx.player;
			// basic validation - can't offer money/props you don't have
			if (counter.requestMoney > me.money) counter.requestMoney = me.money;
			if (counter.offerMoney > proposer.money) counter.offerMoney = proposer.money;
			this._negotiationRound++;
			if (this._aiWouldAccept(proposer, counter)) {
				this._commitTradeTerms(ctx.trade, counter);
				this._hideModal();
				this._queueEventPopup(`<h3>${proposer.name}</h3><p>Accepts your counteroffer.</p>`);
				this.humanAgent.resolve('tradeResponse', true);
				return;
			}
			// AI declines. If we've hit the round cap, present the human's own counter back as a final
			// take-it-or-leave-it (they can still Accept their own terms won't apply - so just reject).
			if (this._negotiationRound >= MonopolyUI.MAX_COUNTER_ROUNDS) {
				this._hideModal();
				this._queueEventPopup(`<h3>${proposer.name}</h3><p>Rejects your counteroffer.</p>`).then(() => {
					this.humanAgent.resolve('tradeResponse', false);
				});
				return;
			}
			// AI re-counters: nudge toward what it would accept (a cash midpoint), then show it.
			const reCounter = this._aiReCounter(ctx, counter);
			if (!reCounter) {
				this._hideModal();
				this._queueEventPopup(`<h3>${proposer.name}</h3><p>Can't find a deal.</p>`).then(() => {
					this.humanAgent.resolve('tradeResponse', false);
				});
				return;
			}
			this._showTradeOffer(ctx, reCounter, 'aiCounter');
		}

		/** Produces the AI proposer's re-counter to the human's declined counter: keeps the same
		 * PROPERTIES/CARDS on each side (those are what the two sides actually want) and only adjusts a
		 * single NET cash figure to a fair middle ground between the human's offer and the AI's own
		 * break-even price.
		 *
		 * The cash is always expressed net - it lives on exactly one side, so you never see the
		 * nonsensical "give up a property AND pay cash, to receive less cash" that a naive
		 * inflate-one-side search produces. Concretely:
		 *   - value everything non-cash from the AI's perspective (what it gives vs gets),
		 *   - the AI's break-even net cash is how much cash must flow to the AI to make getValue meet
		 *     giveValue * fairnessMargin,
		 *   - the human's counter already implies some net cash; the re-counter meets in the MIDDLE of
		 *     those two, so it's a genuine compromise, not a shakedown,
		 *   - clamp to what the human can actually pay.
		 * Returns a proposer-framed trade, or null if even a fair midpoint can't be represented (e.g.
		 * the human can't afford the AI's minimum). */
		_aiReCounter(ctx, humanCounter) {
			const proposer = ctx.proposer;
			const me = ctx.player;
			const genome = proposer.agent && proposer.agent.genome;
			if (!genome) return null;
			const margin = genome.tradeFairnessMargin || 1;

			// Value the NON-CASH items from the AI (proposer) perspective. In proposer framing:
			//   offerProps/offerCards  = what the AI GIVES  (proposer gives)
			//   requestProps/requestCards = what the AI GETS (proposer wants)
			const CARD = 60;
			const aiGivesNonCash = humanCounter.offerProps.reduce((s, pos) => s + estimateAssetValue(this.game, proposer.id, pos, genome), 0) + (humanCounter.offerCards || 0) * CARD;
			const aiGetsNonCash = humanCounter.requestProps.reduce((s, pos) => s + estimateAssetValue(this.game, proposer.id, pos, genome), 0) + (humanCounter.requestCards || 0) * CARD;

			// "net cash to the AI" convention: positive means cash flows human->AI (AI's requestMoney),
			// negative means AI->human (AI's offerMoney). The AI accepts when:
			//   aiGetsNonCash + netToAI >= (aiGivesNonCash - min(netToAI,0)... ) - simpler: accepts when
			//   getValue >= giveValue*margin, where getValue = aiGetsNonCash + max(netToAI,0) + (cash it
			//   receives) and giveValue = aiGivesNonCash + max(-netToAI,0). We solve for the break-even
			//   single net figure directly instead of per-side.
			// Break-even (margin applied to the AI's give side): the AI needs
			//   aiGetsNonCash + netToAI >= aiGivesNonCash * margin   =>   netToAI >= aiGivesNonCash*margin - aiGetsNonCash
			const aiBreakEvenNet = Math.ceil(aiGivesNonCash * margin - aiGetsNonCash);

			// the human's own counter, as a single net-to-AI figure
			const humanNet = (humanCounter.requestMoney || 0) - (humanCounter.offerMoney || 0);

			// If the AI's break-even is at or below the human's offer, the AI should just accept - but
			// we only get here after a rejection, so treat that as "meet slightly above the human" to
			// avoid a degenerate no-op. Otherwise meet in the middle of humanNet and break-even.
			let targetNet = Math.round((humanNet + Math.max(aiBreakEvenNet, humanNet)) / 2);
			// never demand more net cash from the human than they can pay (their cash on hand, minus
			// any the AI is also handing over doesn't apply here since net is one-directional)
			if (targetNet > me.money) targetNet = me.money;

			// Re-express the single net figure back onto exactly one side.
			const reCounter = Object.assign({}, humanCounter);
			if (targetNet >= 0) { reCounter.requestMoney = targetNet; reCounter.offerMoney = 0; }
			else { reCounter.requestMoney = 0; reCounter.offerMoney = Math.min(-targetNet, proposer.money); }

			// Sanity: only return it if it's actually different from the human's offer AND the AI would
			// in fact accept it (the valuation heuristic and evaluateTrade agree closely, but clamp/
			// rounding could leave it just short - if so, nudge once toward the AI by $1 increments up
			// to a small cap, else give up).
			const differs = reCounter.requestMoney !== (humanCounter.requestMoney || 0) || reCounter.offerMoney !== (humanCounter.offerMoney || 0);
			if (!differs) return null;
			if (this._aiWouldAccept(proposer, reCounter)) return reCounter;
			// small corrective nudge (raise net-to-AI a little) in case rounding left it under threshold
			for (let bump = 5; bump <= 60; bump += 5) {
				let net = targetNet + bump;
				if (net > me.money) break;
				const t = Object.assign({}, humanCounter);
				if (net >= 0) { t.requestMoney = net; t.offerMoney = 0; } else { t.requestMoney = 0; t.offerMoney = Math.min(-net, proposer.money); }
				if (this._aiWouldAccept(proposer, t)) return t;
			}
			return null;
		}

		static get MAX_COUNTER_ROUNDS() { return 3; }
	}

	window.MonopolyUI = { MonopolyUI };
})();
