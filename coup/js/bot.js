/* Bots, for empty chairs and for anyone who drops. They are handed the same
 * redacted view a player gets, so they cannot peek.
 *
 * Everything they think about other people comes from belief(): the odds of each
 * hand a player could hold, updated by everything the table has watched them do.
 * Claim the J all game and the bots come to believe it. Show it and they know you
 * drew a new card. Claim three different cards with two in hand and they notice.
 * They look at themselves the same way, so their bluffs fit their own story. */
(function () {
	'use strict';
	const FD = globalThis.FD = globalThis.FD || {};
	const WORTH = { J: 5, A: 4, Q: 3.5, K: 3, '10': 2 };
	const LIFE = 7;              // a card is worth a coup

	/* How likely a player without the card is to claim it anyway, next to one who
	 * has it. Saying it again adds a little each time: liars repeat themselves. */
	const FIRST_LIE = 0.4, SAME_LIE = 0.75;
	/* How likely someone holding a blocker is to let it go, next to someone without. */
	const LETS = { assassinate: 0.05, steal: 0.2, aid: 0.5 };
	const PLAIN_WITH_J = 0.5;    // takes income while holding the J
	const SUSPICION = 0.3;       // how readily an unproven claim gets called on a hunch

	function live(p) { return p.cards.filter(function (c) { return !c.lost; }); }

	/* ---------------------------------------------------------------- beliefs */

	/* Cards of each rank this seat cannot see. With `open`, only what everybody
	 * can see is taken off: the view from across the table. */
	function unseen(v, open) {
		const left = {};
		FD.RANKS.forEach(function (r) { left[r] = 3; });
		v.players.forEach(function (p, i) {
			p.cards.concat(p.drawn).forEach(function (c) {
				if (c.r && (c.lost || (!open && i === v.seat))) left[c.r]--;
			});
		});
		return left;
	}

	function total(map) {
		return Object.keys(map).reduce(function (sum, k) { return sum + map[k]; }, 0);
	}

	/* Hands are keyed 'A,J', sorted, so the same two cards are always one entry. */
	function put(odds, hand, weight) {
		if (!(weight > 0)) return;
		const key = hand.slice().sort().join();
		odds[key] = (odds[key] || 0) + weight;
	}
	function each(odds, fn) {
		Object.keys(odds).forEach(function (key) { fn(key ? key.split(',') : [], odds[key]); });
	}
	function drop(hand, r) {
		const out = hand.slice();
		out.splice(out.indexOf(r), 1);
		return out;
	}
	/* Every way to add a card from `left` to a hand. */
	function draw(odds, left) {
		const out = {};
		each(odds, function (hand, weight) {
			FD.RANKS.forEach(function (r) {
				const n = left[r] - hand.filter(function (h) { return h === r; }).length;
				put(out, hand.concat(r), weight * Math.max(0, n));
			});
		});
		return out;
	}
	function scale(odds, fn) {
		const out = {};
		each(odds, function (hand, weight) { put(out, hand, weight * fn(hand)); });
		return out;
	}
	function normal(odds) {
		const sum = total(odds);
		return sum ? scale(odds, function () { return 1 / sum; }) : odds;
	}

	function best(pool, count) {
		const rest = pool.slice(), keep = [];
		while (keep.length < count) {
			const worth = function (r) { return WORTH[r] - (keep.indexOf(r) >= 0 ? 3 : 0); };
			rest.sort(function (a, b) { return worth(b) - worth(a); });
			keep.push(rest.shift());
		}
		return keep;
	}

	/* What `seat` probably holds, as { hand: odds }. */
	function belief(v, seat, open) {
		const now = unseen(v, open);
		// Past hands may have held cards that are somewhere else by now, so history
		// is replayed from a full pack, less what is dead or in this bot's hand.
		const past = {};
		FD.RANKS.forEach(function (r) { past[r] = Math.max(now[r], 0.1); });

		let odds = normal(draw(draw({ '': 1 }, past), past));
		const claimed = {};
		(v.history || []).forEach(function (e) {
			if (e.seat !== seat) return;
			const r = e.which;
			const has = function (hand) { return hand.indexOf(r) >= 0; };
			if (e.what === 'claim') {
				const lie = claimed[r] ? SAME_LIE : FIRST_LIE;
				claimed[r] = true;
				odds = scale(odds, function (hand) { return has(hand) ? 1 : lie; });
			} else if (e.what === 'plain') {
				odds = scale(odds, function (hand) { return hand.indexOf('J') >= 0 ? PLAIN_WITH_J : 1; });
			} else if (e.what === 'let') {
				const blocks = FD.ACTIONS[r].blocks;
				odds = scale(odds, function (hand) {
					return hand.some(function (h) { return blocks.indexOf(h) >= 0; }) ? LETS[r] : 1;
				});
			} else if (e.what === 'lied') {
				claimed[r] = false;
				odds = scale(odds, function (hand) { return has(hand) ? 0 : 1; });
			} else if (e.what === 'proved' || e.what === 'lost') {
				claimed[r] = false;
				const without = {};
				each(odds, function (hand, weight) { if (has(hand)) put(without, drop(hand, r), weight); });
				odds = e.what === 'lost' ? without : draw(without, past);
			} else if (e.what === 'swap') {
				Object.keys(claimed).forEach(function (k) { claimed[k] = false; });
				const count = Object.keys(odds).length ? Object.keys(odds)[0].split(',').length : 0;
				const pools = draw(draw(odds, past), past);
				odds = {};
				each(pools, function (pool, weight) { put(odds, best(pool, count), weight); });
			}
			odds = normal(odds);
		});

		// Only hands that can still exist, given where the cards are now.
		const size = live(v.players[seat]).length;
		const possible = function (hand) {
			return hand.length === size && FD.RANKS.every(function (r) {
				return hand.filter(function (h) { return h === r; }).length <= now[r];
			});
		};
		odds = normal(scale(odds, function (hand) { return possible(hand) ? 1 : 0; }));
		if (total(odds)) return odds;
		// Nothing fits (or a game from before history was kept): just count cards.
		odds = { '': 1 };
		for (let i = 0; i < size; i++) odds = draw(odds, now);
		return normal(odds);
	}

	/* Chance that hand holds any of `ranks`. */
	function holds(odds, ranks) {
		let sum = 0;
		each(odds, function (hand, weight) {
			if (hand.some(function (h) { return ranks.indexOf(h) >= 0; })) sum += weight;
		});
		return sum;
	}

	/* -------------------------------------------------------------- decisions */

	function choose(v, rng) {
		const me = v.players[v.seat];
		const hand = live(me);
		const has = function (r) { return hand.some(function (c) { return c.r === r; }); };
		const roll = function (p) { return rng() < p; };
		const noise = function (size) { return (rng() - 0.5) * 2 * size; };
		const p = v.pending;
		const foes = v.players.map(function (_, i) { return i; })
			.filter(function (i) { return i !== v.seat && live(v.players[i]).length; });
		const myLife = LIFE * (hand.length === 1 ? 2 : 1);   // the last card is the game
		const act = function (type, target) { return { t: 'action', type: type, target: target }; };

		const beliefs = {};
		const think = function (seat) { return beliefs[seat] || (beliefs[seat] = belief(v, seat)); };
		const might = function (seat, ranks) { return holds(think(seat), ranks); };

		/* How a claim of mine would look to the table, and so how likely someone is
		 * to call it. Nobody believes a card whose three copies are face up. */
		let mine = null;
		const called = function (r) {
			mine = mine || belief(v, v.seat, true);
			const before = holds(mine, [r]);
			const said = (v.history || []).some(function (e) { return e.seat === v.seat && e.what === 'claim' && e.which === r; });
			const trust = before / (before + (1 - before) * (said ? SAME_LIE : FIRST_LIE) || 1);
			return trust === 0 ? 1 : Math.max(0.04, Math.min(0.9, (0.8 - trust) * 1.1));
		};

		/* The player most worth hurting: able to hurt back, and hard to finish later. */
		const danger = function (i) {
			const q = v.players[i];
			return live(q).length * 3 + q.coins * 0.6 + (q.coins >= 7 ? 5 : q.coins >= 3 ? 1.5 : 0);
		};
		const pick = function (score) {
			return foes.map(function (i) { return { seat: i, score: score(i) }; })
				.sort(function (a, b) { return b.score - a.score; })[0];
		};

		if (v.phase === 'action') {
			if (me.coins >= 7) return act('coup', pick(function (i) { return danger(i) + noise(1); }).seat);

			// Everything in coins. A claim I can prove costs the challenger; one I
			// cannot costs me.
			const claim = function (type, value, target) {
				const r = FD.ACTIONS[type].claim;
				const risk = called(r);
				const ev = has(r)
					? value + risk * LIFE / foes.length
					: (1 - risk) * value - risk * myLife - 0.8;
				return { move: act(type, target), ev: ev };
			};
			const nobodyHas = function (ranks) {
				return foes.reduce(function (odds, i) { return odds * (1 - might(i, ranks)); }, 1);
			};
			const options = [
				{ move: act('income'), ev: 1 },
				{ move: act('aid'), ev: 2 * (0.15 + 0.85 * nobodyHas(['J'])) },
				claim('tax', 3)
			];
			const mark = pick(function (i) {
				const n = Math.min(2, v.players[i].coins);
				return n * (1 + 1 / foes.length) * (1 - 0.85 * might(i, ['K', '10'])) + danger(i) * 0.03;
			});
			if (v.players[mark.seat].coins) options.push(claim('steal', mark.score, mark.seat));
			if (me.coins >= 3) {
				const hit = pick(function (i) {
					return (LIFE + danger(i) * 0.2) * (1 - 0.9 * might(i, ['Q'])) - 3;
				});
				options.push(claim('assassinate', hit.score, hit.seat));
			}
			// Worth swapping when the hand is weak or doubled up.
			const quality = hand.reduce(function (sum, c, i) {
				return sum + (hand.some(function (d, j) { return j < i && d.r === c.r; }) ? 1 : WORTH[c.r]);
			}, 0) / hand.length;
			options.push(claim('exchange', Math.max(0.3, (4.6 - quality) * 1.3)));

			options.forEach(function (o) { o.ev += noise(0.6); });
			return options.sort(function (a, b) { return b.ev - a.ev; })[0].move;
		}

		if (v.phase === 'challenge' || v.phase === 'challengeBlock') {
			const onBlock = v.phase === 'challengeBlock';
			const liar = onBlock ? p.blocker : p.actor;
			const truth = might(liar, [onBlock ? p.blockRank : FD.ACTIONS[p.type].claim]);
			if (truth === 0) return { t: 'challenge' };

			const toMe = !onBlock && p.target === v.seat;
			const myMove = onBlock && p.actor === v.seat;
			const doomed = toMe && p.type === 'assassinate' && !has('Q');
			// One card left and no Q: letting it through is losing. Call it or claim
			// the Q, whichever is likelier to be believed.
			if (doomed && hand.length === 1) return { t: 1 - truth > 1 - called('Q') ? 'challenge' : 'pass' };
			// Past this point it is not a read, it is a coin flip with a card on it.
			if (truth > 0.78) return { t: 'pass' };
			// A claim with little behind it gets called now and then regardless, or
			// lying every turn would be free. It fades out as the story holds up.
			if (hand.length > 1 && roll((0.7 - truth) * SUSPICION)) return { t: 'challenge' };

			let gain = LIFE / foes.length * (live(v.players[liar]).length === 1 ? 1.5 : 1);
			if (doomed) gain += LIFE;
			else if (toMe) gain += has('K') || has('10') ? 0 : 3;
			else if (myMove) gain += p.type === 'assassinate' ? LIFE * 0.7 : 2;
			else gain *= 0.75;          // someone else can take this risk
			const ev = (1 - truth) * gain - truth * myLife;
			return { t: ev + noise(1) > 0.5 ? 'challenge' : 'pass' };
		}

		if (v.phase === 'block') {
			const blocks = FD.ACTIONS[p.type].blocks;
			const real = blocks.filter(has)[0];
			if (real) return { t: 'block', rank: real };
			const rank = blocks.slice().sort(function (a, b) { return called(a) - called(b); })[0];
			const risk = called(rank);
			// Caught bluffing the Q costs a card on top of the one being shot at.
			const saved = p.type === 'assassinate' ? LIFE
				: p.type === 'steal' ? Math.min(2, me.coins) * 1.5 : 2 / foes.length;
			if (p.type === 'assassinate' && hand.length === 1) return { t: 'block', rank: rank };
			return saved * (1 - risk) - risk * LIFE + noise(0.6) > 0.8 ? { t: 'block', rank: rank } : { t: 'pass' };
		}

		if (v.phase === 'exchange') {
			const pool = hand.concat(me.drawn);
			const keep = [];
			best(pool.map(function (c) { return c.r; }), hand.length).forEach(function (r) {
				keep.push(pool.findIndex(function (c, i) { return c.r === r && keep.indexOf(i) < 0; }));
			});
			return { t: 'keep', keep: keep };
		}

		// reveal or lose
		if (v.phase === 'reveal' && has(p.rank)) {
			return { t: 'card', i: me.cards.findIndex(function (c) { return !c.lost && c.r === p.rank; }) };
		}
		const kept = best(hand.map(function (c) { return c.r; }), 1)[0];
		const spare = me.cards.findIndex(function (c) { return !c.lost && c.r !== kept; });
		return { t: 'card', i: spare >= 0 ? spare : me.cards.findIndex(function (c) { return !c.lost; }) };
	}

	FD.botMove = function (view, rng) {
		const move = choose(view, rng || Math.random);
		move.step = view.step;
		return move;
	};
	FD.odds = function (view, seat, rank) { return holds(belief(view, seat), [rank]); };
})();
