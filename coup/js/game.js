/* The rules. No DOM and no network in here, so node can run it.
 *
 * All state is plain JSON in game.s. Every move goes through act(seat, move),
 * which checks it is that seat's business before anything changes. `step` goes
 * up each time the table moves on to a new question; clients echo it back so a
 * late click cannot land on a different question from the one it answered. */
(function () {
	'use strict';
	const FD = globalThis.FD = globalThis.FD || {};

	const RANKS = ['J', 'A', 'K', '10', 'Q'];
	const ROLES = { J: 'duke', A: 'assassin', K: 'captain', '10': 'ambassador', Q: 'contessa' };
	const SUITS = ['s', 'h', 'd'];
	const MUST_COUP = 10;

	/* claim: the card you say you hold. blocks: the cards that stop it. */
	const ACTIONS = {
		income: {},
		aid: { blocks: ['J'] },
		coup: { cost: 7, target: true },
		tax: { claim: 'J' },
		assassinate: { claim: 'A', cost: 3, target: true, blocks: ['Q'] },
		steal: { claim: 'K', target: true, blocks: ['K', '10'] },
		exchange: { claim: '10' }
	};

	function an(rank) { return (rank === 'A' ? 'an ' : 'a ') + rank; }

	function Game(names, options) {
		if (!names) return;
		options = options || {};
		this.rng = options.rng || Math.random;
		const deck = [];
		RANKS.forEach(function (r) {
			SUITS.forEach(function (s) { deck.push({ r: r, s: s, lost: false }); });
		});
		const starter = options.starter === undefined
			? Math.floor(this.rng() * names.length) : options.starter;
		this.s = {
			players: names.map(function (name, i) {
				// Two-handed, going first is worth a coin, so the starter gets one less.
				return { name: name, coins: names.length === 2 && i === starter ? 1 : 2, cards: [], drawn: [] };
			}),
			deck: deck, turn: starter, phase: 'action', waiting: [starter],
			pending: null, after: null, winner: null, step: 1, log: [], history: []
		};
		this.shuffle();
		this.s.players.forEach(function (p) { p.cards = [deck.pop(), deck.pop()]; });
		this.note(names[starter] + ' goes first');
	}

	Game.fromJSON = function (s, rng) {
		const g = new Game();
		g.s = s;
		g.rng = rng || Math.random;
		return g;
	};

	const P = Game.prototype;

	P.shuffle = function () {
		const d = this.s.deck;
		for (let i = d.length - 1; i > 0; i--) {
			const j = Math.floor(this.rng() * (i + 1));
			const t = d[i]; d[i] = d[j]; d[j] = t;
		}
	};
	P.note = function (text) {
		this.s.log.push(text);
		if (this.s.log.length > 80) this.s.log.shift();
	};
	/* What the whole table has seen each player do, for bots to reason from:
	 *   claim r   said they hold r        proved r  showed it, then drew a new card
	 *   lied r    could not show it       lost r    turned it face up
	 *   swap      exchanged cards         let type  could have blocked type, did not
	 *   plain     took income or aid instead of claiming anything */
	P.saw = function (seat, what, which) {
		if (!this.s.history) this.s.history = [];   // a game saved before this existed
		this.s.history.push({ seat: seat, what: what, which: which });
	};
	P.name = function (seat) { return this.s.players[seat].name; };
	P.live = function (seat) {
		return this.s.players[seat].cards.filter(function (c) { return !c.lost; }).length;
	};
	P.others = function (seat) {
		const g = this;
		return this.s.players.map(function (_, i) { return i; })
			.filter(function (i) { return i !== seat && g.live(i) > 0; });
	};
	P.ask = function (phase, waiting) {
		this.s.phase = phase;
		this.s.waiting = waiting;
		this.s.step++;
	};

	/* ------------------------------------------------------------------ moves */

	P.act = function (seat, move) {
		const s = this.s;
		const no = function (error) { return { ok: false, error: error }; };
		if (!move || typeof move !== 'object') return no('bad move');
		if (s.phase === 'over') return no('the game is over');
		if (move.step !== s.step) return no('too late');
		if (s.waiting.indexOf(seat) < 0) return no('not your call right now');

		const asking = s.phase === 'challenge' || s.phase === 'block' || s.phase === 'challengeBlock';

		if (move.t === 'action' && s.phase === 'action') return this.declare(seat, move, no);

		if (move.t === 'pass' && asking) {
			if (s.phase === 'block') this.saw(seat, 'let', s.pending.type);
			s.waiting = s.waiting.filter(function (i) { return i !== seat; });
			if (!s.waiting.length) {
				if (s.phase === 'challenge') this.toBlock();
				else if (s.phase === 'block') this.resolve();
				else this.blocked();
			}
			return { ok: true };
		}

		if (move.t === 'challenge' && (s.phase === 'challenge' || s.phase === 'challengeBlock')) {
			const p = s.pending;
			p.onBlock = s.phase === 'challengeBlock';
			p.challenger = seat;
			p.defender = p.onBlock ? p.blocker : p.actor;
			p.rank = p.onBlock ? p.blockRank : ACTIONS[p.type].claim;
			this.note(this.name(seat) + ' challenges ' + this.name(p.defender) + "'s " + p.rank);
			this.ask('reveal', [p.defender]);
			return { ok: true };
		}

		if (move.t === 'block' && s.phase === 'block') {
			if (ACTIONS[s.pending.type].blocks.indexOf(move.rank) < 0) return no('that card does not block this');
			s.pending.blocker = seat;
			s.pending.blockRank = move.rank;
			this.saw(seat, 'claim', move.rank);
			this.note(this.name(seat) + ' says ' + move.rank + ', blocks');
			this.ask('challengeBlock', this.others(seat));
			return { ok: true };
		}

		if (move.t === 'card' && (s.phase === 'reveal' || s.phase === 'lose')) {
			const c = Number.isInteger(move.i) ? s.players[seat].cards[move.i] : null;
			if (!c || c.lost) return no('pick one of your face-down cards');
			if (s.phase === 'reveal') this.reveal(seat, move.i);
			else {
				const after = s.after;
				if (!this.flip(seat, move.i)) this.go(after);
			}
			return { ok: true };
		}

		if (move.t === 'keep' && s.phase === 'exchange') return this.keep(seat, move.keep, no);

		return no('you cannot do that now');
	};

	P.declare = function (seat, move, no) {
		const s = this.s;
		const me = s.players[seat];
		const a = Object.prototype.hasOwnProperty.call(ACTIONS, move.type) ? ACTIONS[move.type] : null;
		if (!a) return no('no such action');
		if (me.coins >= MUST_COUP && move.type !== 'coup') return no('you have 10+ coins so you have to coup');
		if (a.cost && me.coins < a.cost) return no('not enough coins');
		if (a.target && this.others(seat).indexOf(move.target) < 0) return no('pick a player still in the game');

		const target = a.target ? move.target : null;
		// Paid up front: a blocked assassination still costs the coins.
		if (a.cost) me.coins -= a.cost;
		s.pending = { type: move.type, actor: seat, target: target };

		const on = target === null ? '' : this.name(target);
		this.note(me.name + {
			income: ' takes income',
			aid: ' wants foreign aid',
			coup: ' coups ' + on,
			tax: ' says J, takes tax',
			assassinate: ' says A, tries to assassinate ' + on,
			steal: ' says K, tries to steal from ' + on,
			exchange: ' says 10, swaps cards'
		}[move.type]);

		if (a.claim) this.saw(seat, 'claim', a.claim);
		else if (!a.cost) this.saw(seat, 'plain');

		if (a.claim) this.ask('challenge', this.others(seat));
		else this.toBlock();
		return { ok: true };
	};

	P.reveal = function (seat, i) {
		const s = this.s;
		const p = s.pending;
		const me = s.players[seat];
		const c = me.cards[i];

		if (c.r === p.rank) {
			this.note(me.name + ' actually had the ' + c.r);
			this.saw(seat, 'proved', c.r);
			s.deck.push(c);
			this.shuffle();
			me.cards[i] = s.deck.pop();
			// A proven block stands; a proven action can still be blocked.
			this.startLoss(p.challenger, p.onBlock ? 'blocked' : 'block');
			return;
		}
		this.note(me.name + ' was lying about the ' + p.rank);
		this.saw(seat, 'lied', p.rank);
		if (!p.onBlock && ACTIONS[p.type].cost) {
			me.coins += ACTIONS[p.type].cost;   // the action never happened
		}
		if (!this.flip(seat, i)) this.go(p.onBlock ? 'resolve' : 'end');
	};

	P.keep = function (seat, keep, no) {
		const s = this.s;
		const me = s.players[seat];
		const lost = me.cards.filter(function (c) { return c.lost; });
		const pool = me.cards.filter(function (c) { return !c.lost; }).concat(me.drawn);
		const need = this.live(seat);
		if (!Array.isArray(keep) || keep.length !== need || new Set(keep).size !== need ||
			!keep.every(function (i) { return Number.isInteger(i) && i >= 0 && i < pool.length; })) {
			return no('keep exactly ' + need);
		}
		me.cards = lost.concat(pool.filter(function (_, i) { return keep.indexOf(i) >= 0; }));
		me.drawn = [];
		pool.forEach(function (c, i) { if (keep.indexOf(i) < 0) s.deck.push(c); });
		this.shuffle();
		this.saw(seat, 'swap');
		this.endTurn();
		return { ok: true };
	};

	/* ------------------------------------------------------------------- flow */

	P.go = function (after) {
		if (after === 'block') this.toBlock();
		else if (after === 'resolve') this.resolve();
		else if (after === 'blocked') this.blocked();
		else this.endTurn();
	};

	P.toBlock = function () {
		const p = this.s.pending;
		const a = ACTIONS[p.type];
		if (!a.blocks) return this.resolve();
		if (!a.target) return this.ask('block', this.others(p.actor));
		// The target may have just lost their last card by challenging.
		if (!this.live(p.target)) return this.endTurn();
		this.ask('block', [p.target]);
	};

	P.blocked = function () {
		this.note('blocked');
		this.endTurn();
	};

	P.resolve = function () {
		const s = this.s;
		const p = s.pending;
		const me = s.players[p.actor];
		const target = p.target === null ? null : s.players[p.target];
		if (target && !this.live(p.target)) return this.endTurn();

		if (p.type === 'income') me.coins += 1;
		if (p.type === 'aid') me.coins += 2;
		if (p.type === 'tax') me.coins += 3;
		if (p.type === 'steal') {
			const n = Math.min(2, target.coins);
			target.coins -= n;
			me.coins += n;
			this.note(me.name + ' steals ' + n + ' from ' + target.name);
		}
		if (p.type === 'coup' || p.type === 'assassinate') return this.startLoss(p.target, 'end');
		if (p.type === 'exchange') {
			me.drawn = [s.deck.pop(), s.deck.pop()];
			return this.ask('exchange', [p.actor]);
		}
		this.endTurn();
	};

	/* With one card left there is nothing to choose, so it just goes. */
	P.startLoss = function (seat, after) {
		if (this.live(seat) > 1) {
			this.s.after = after;
			return this.ask('lose', [seat]);
		}
		const i = this.s.players[seat].cards.findIndex(function (c) { return !c.lost; });
		if (!this.flip(seat, i)) this.go(after);
	};

	/* Turns a card face up. Returns true if that ended the game. */
	P.flip = function (seat, i) {
		const s = this.s;
		const me = s.players[seat];
		me.cards[i].lost = true;
		this.saw(seat, 'lost', me.cards[i].r);
		this.note(me.name + ' loses ' + an(me.cards[i].r));
		if (!this.live(seat)) {
			me.coins = 0;
			this.note(me.name + ' is out');
		}
		const left = this.others(-1);
		if (left.length > 1) return false;
		s.winner = left[0];
		s.pending = null;
		this.note(this.name(left[0]) + ' wins');
		this.ask('over', []);
		return true;
	};

	P.endTurn = function () {
		const s = this.s;
		do { s.turn = (s.turn + 1) % s.players.length; } while (!this.live(s.turn));
		s.pending = null;
		s.after = null;
		this.ask('action', [s.turn]);
	};

	/* What one seat is allowed to know: its own cards, and everyone's face-up
	 * ones. This is all that is ever sent to another browser. */
	P.viewFor = function (seat) {
		const s = this.s;
		return JSON.parse(JSON.stringify({
			seat: seat, turn: s.turn, phase: s.phase, waiting: s.waiting, pending: s.pending,
			winner: s.winner, step: s.step, log: s.log, history: s.history || [], deck: s.deck.length,
			players: s.players.map(function (p, i) {
				const open = i === seat || s.phase === 'over';
				return {
					name: p.name, coins: p.coins,
					cards: p.cards.map(function (c) { return open || c.lost ? c : { lost: false }; }),
					drawn: i === seat ? p.drawn : []
				};
			})
		}));
	};

	FD.Game = Game;
	FD.ACTIONS = ACTIONS;
	FD.RANKS = RANKS;
	FD.ROLES = ROLES;
	FD.an = an;
	FD.MUST_COUP = MUST_COUP;
})();
