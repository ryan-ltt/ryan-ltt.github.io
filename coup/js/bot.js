/* Bots, for empty chairs and for anyone who drops. They are handed the same
 * redacted view a player gets, so they cannot peek. */
(function () {
	'use strict';
	const FD = globalThis.FD = globalThis.FD || {};
	const WORTH = { J: 5, A: 4, Q: 3.5, K: 3, '10': 2 };

	function live(p) { return p.cards.filter(function (c) { return !c.lost; }); }

	/* Chance that a player really holds `rank`, from the cards this seat can see. */
	function chance(v, seat, rank) {
		let seen = 0, ofRank = 0;
		v.players.forEach(function (p, i) {
			p.cards.concat(i === v.seat ? p.drawn : []).forEach(function (c) {
				if (!c.r) return;
				seen++;
				if (c.r === rank) ofRank++;
			});
		});
		const unseen = 15 - seen, hits = 3 - ofRank;
		let none = 1;
		for (let i = 0; i < live(v.players[seat]).length; i++) {
			none *= Math.max(0, unseen - hits - i) / (unseen - i);
		}
		return 1 - none;
	}

	function choose(v, rng) {
		const me = v.players[v.seat];
		const hand = live(me);
		const has = function (r) { return hand.some(function (c) { return c.r === r; }); };
		const roll = function (p) { return rng() < p; };
		const p = v.pending;
		const act = function (type, target) { return { t: 'action', type: type, target: target }; };

		if (v.phase === 'action') {
			const foes = v.players.map(function (_, i) { return i; })
				.filter(function (i) { return i !== v.seat && live(v.players[i]).length; });
			const by = function (score) {
				return foes.slice().sort(function (a, b) { return score(v.players[b]) - score(v.players[a]); })[0];
			};
			const threat = by(function (q) { return live(q).length * 4 + q.coins + rng() * 2; });
			const rich = by(function (q) { return Math.min(q.coins, 2) + rng(); });
			const canRob = v.players[rich].coins > 0;

			if (me.coins >= FD.MUST_COUP || (me.coins >= 7 && roll(0.9))) return act('coup', threat);
			if (me.coins >= 3 && has('A') && roll(0.8)) return act('assassinate', threat);
			if (has('J') && roll(0.85)) return act('tax');
			if (has('K') && canRob && roll(0.8)) return act('steal', rich);
			if (has('10') && roll(0.5)) return act('exchange');
			if (roll(0.3)) {
				if (me.coins >= 3 && roll(0.25)) return act('assassinate', threat);
				if (canRob && roll(0.35)) return act('steal', rich);
				return act('tax');
			}
			return act(roll(0.5) ? 'aid' : 'income');
		}

		if (v.phase === 'challenge' || v.phase === 'challengeBlock') {
			const onBlock = v.phase === 'challengeBlock';
			const odds = chance(v, onBlock ? p.blocker : p.actor, onBlock ? p.blockRank : FD.ACTIONS[p.type].claim);
			if (odds === 0) return { t: 'challenge' };
			const mine = onBlock ? p.actor === v.seat : p.target === v.seat;
			const risky = hand.length === 1 ? 0.5 : 1;
			return { t: roll((1 - odds) * (mine ? 0.45 : 0.15) * risky) ? 'challenge' : 'pass' };
		}

		if (v.phase === 'block') {
			const blocks = FD.ACTIONS[p.type].blocks;
			const real = blocks.filter(has)[0];
			if (real) return { t: 'block', rank: real };
			// About to be knocked out anyway: a bluff costs nothing.
			const bluff = p.type === 'assassinate' ? (hand.length === 1 ? 1 : 0.35) : p.type === 'steal' ? 0.2 : 0.06;
			return roll(bluff) ? { t: 'block', rank: blocks[Math.floor(rng() * blocks.length)] } : { t: 'pass' };
		}

		if (v.phase === 'exchange') {
			const pool = hand.concat(me.drawn);
			const keep = [];
			const held = {};
			while (keep.length < hand.length) {
				let best = -1, top = -1;
				pool.forEach(function (c, i) {
					const worth = WORTH[c.r] - (held[c.r] ? 3 : 0);
					if (keep.indexOf(i) < 0 && worth > top) { top = worth; best = i; }
				});
				keep.push(best);
				held[pool[best].r] = true;
			}
			return { t: 'keep', keep: keep };
		}

		// reveal or lose
		let pick = -1, low = Infinity;
		me.cards.forEach(function (c, i) {
			if (c.lost) return;
			const worth = v.phase === 'reveal' && c.r === p.rank ? -1 : WORTH[c.r];
			if (worth < low) { low = worth; pick = i; }
		});
		return { t: 'card', i: pick };
	}

	FD.botMove = function (view, rng) {
		const move = choose(view, rng || Math.random);
		move.step = view.step;
		return move;
	};
})();
