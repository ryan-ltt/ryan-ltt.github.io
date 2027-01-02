/* node coup/test/harness.js [games]
 * Rules cases, random and bot games with invariants, and host + guests over a
 * fake network. */
'use strict';
const assert = require('assert');
['game', 'bot', 'room', 'view'].forEach(function (f) { require('../js/' + f + '.js'); });
const FD = globalThis.FD;
const GAMES = Number(process.argv[2]) || 3000;
const ui = { name: '', code: '', message: '', type: null, keep: [], slow: true };

/* ------------------------------------------------------------------- rules */

function deal(hands, coins) {
	const g = new FD.Game(hands.map(function (_, i) { return 'p' + i; }), { starter: 0 });
	const all = g.s.deck.concat(...g.s.players.map(function (p) { return p.cards; }));
	g.s.players.forEach(function (p, i) {
		p.coins = coins === undefined ? 2 : coins;
		p.cards = hands[i].map(function (r) {
			return all.splice(all.findIndex(function (c) { return c.r === r; }), 1)[0];
		});
	});
	g.s.deck = all;
	return g;
}
function go(g, seat, move) {
	const r = g.act(seat, Object.assign({ step: g.s.step }, move));
	assert(r.ok, r.error + ' ' + JSON.stringify(move) + ' in ' + g.s.phase);
}
function bad(g, seat, move) {
	const before = JSON.stringify(g.s);
	assert(!g.act(seat, Object.assign({ step: g.s.step }, move)).ok);
	assert.strictEqual(JSON.stringify(g.s), before);
}
const act = function (type, target) { return { t: 'action', type: type, target: target }; };
const PASS = { t: 'pass' }, CH = { t: 'challenge' };
const coins = function (g) { return g.s.players.map(function (p) { return p.coins; }); };

let g = deal([['J', 'A'], ['K', 'Q'], ['10', 'Q']]);
go(g, 0, act('income')); assert.deepStrictEqual(coins(g), [3, 2, 2]); assert.strictEqual(g.s.turn, 1);
go(g, 1, act('aid')); go(g, 0, PASS); go(g, 2, PASS); assert.strictEqual(coins(g)[1], 4);
go(g, 2, act('aid')); go(g, 1, { t: 'block', rank: 'J' });          // bluffed block
go(g, 0, CH); go(g, 1, { t: 'card', i: 0 });
assert.deepStrictEqual(coins(g), [3, 4, 4]); assert.strictEqual(g.live(1), 1);

g = deal([['J', 'A'], ['K', 'Q'], ['10', 'Q']]);                    // true claim, wrong challenge
go(g, 0, act('tax')); go(g, 1, CH); go(g, 0, { t: 'card', i: 0 });
assert.strictEqual(g.s.phase, 'lose'); go(g, 1, { t: 'card', i: 1 });
assert.strictEqual(coins(g)[0], 5); assert.strictEqual(g.live(0), 2); assert.strictEqual(g.live(1), 1);

g = deal([['J', 'J'], ['K', 'Q'], ['10', 'Q']], 3);                 // caught bluffing: refund
go(g, 0, act('assassinate', 1)); assert.strictEqual(coins(g)[0], 0);
go(g, 2, CH); go(g, 0, { t: 'card', i: 0 });
assert.strictEqual(coins(g)[0], 3); assert.strictEqual(g.live(1), 2); assert.strictEqual(g.s.turn, 1);

g = deal([['A', 'J'], ['K', 'Q'], ['10', 'Q']], 3);                 // blocked: coins stay spent
go(g, 0, act('assassinate', 1)); go(g, 1, PASS); go(g, 2, PASS);
bad(g, 2, { t: 'block', rank: 'Q' });
go(g, 1, { t: 'block', rank: 'Q' }); go(g, 0, PASS); go(g, 2, PASS);
assert.strictEqual(coins(g)[0], 0); assert.strictEqual(g.live(1), 2);

g = deal([['A', 'J'], ['K', 'K'], ['10', 'Q']], 3);                 // bluffed Q costs both cards
go(g, 0, act('assassinate', 1)); go(g, 1, PASS); go(g, 2, PASS);
go(g, 1, { t: 'block', rank: 'Q' }); go(g, 0, CH); go(g, 1, { t: 'card', i: 0 });
assert.strictEqual(g.live(1), 0); assert.strictEqual(g.s.turn, 2);

g = deal([['A', 'J'], ['K', 'Q'], ['10', 'Q']], 3);                 // failed challenge, then a real block
go(g, 0, act('assassinate', 1)); go(g, 1, CH); go(g, 0, { t: 'card', i: 0 });
go(g, 1, { t: 'card', i: 0 }); assert.strictEqual(g.s.phase, 'block');
go(g, 1, { t: 'block', rank: 'Q' }); go(g, 0, PASS); go(g, 2, PASS); assert.strictEqual(g.live(1), 1);

g = deal([['K', 'J'], ['K', 'Q']], 1);                              // steal what is there
go(g, 0, act('steal', 1)); go(g, 1, PASS); bad(g, 1, { t: 'block', rank: 'J' }); go(g, 1, PASS);
assert.deepStrictEqual(coins(g), [2, 0]);

g = deal([['10', 'J'], ['K', 'Q']]);                                // exchange
go(g, 0, act('exchange')); go(g, 1, PASS); assert.strictEqual(g.s.players[0].drawn.length, 2);
bad(g, 0, { t: 'keep', keep: [1, 1] }); bad(g, 0, { t: 'keep', keep: [0] });
go(g, 0, { t: 'keep', keep: [1, 2] }); assert.strictEqual(g.s.deck.length, 11);

g = deal([['A', 'J'], ['K', 'Q']], 10);                             // forced coup, unblockable
bad(g, 0, act('income')); bad(g, 1, act('coup', 0)); bad(g, 0, act('coup', 0)); bad(g, 0, act('toString'));
go(g, 0, act('coup', 1)); assert.strictEqual(g.s.phase, 'lose'); assert.strictEqual(coins(g)[0], 3);
assert(!g.act(1, { t: 'card', i: 0, step: g.s.step - 1 }).ok);
assert.strictEqual(new FD.Game(['a', 'b'], { starter: 1 }).s.players[1].coins, 1);
console.log('rules ok');

/* -------------------------------------------------------- what bots believe */

/* Share of tries in which any of `seats` answers the open question with `t`. */
function often(g, seats, t) {
	let n = 0;
	for (let i = 0; i < 400; i++) {
		if (seats.some(function (s) { return FD.botMove(g.viewFor(s)).t === t; })) n++;
	}
	return n / 400;
}
const four = function () { return deal([['J', 'Q'], ['K', 'A'], ['10', 'K'], ['A', 'Q']]); };
const odds = function (g, seat, rank) { return FD.odds(g.viewFor(1), seat, rank); };
/* One unchallenged tax from seat 0, then back round to them. */
const taxRound = function (g) {
	go(g, 0, act('tax')); [1, 2, 3].forEach(function (s) { go(g, s, PASS); });
	[1, 2, 3].forEach(function (s) { go(g, s, act('income')); });
};

g = four();                                                        // J all game, then a J block
const cold = odds(g, 0, 'J');
for (let i = 0; i < 2; i++) taxRound(g);
assert(odds(g, 0, 'J') > cold + 0.2);
go(g, 0, act('income')); go(g, 1, act('aid')); go(g, 0, { t: 'block', rank: 'J' });
for (let i = 0; i < 2; i++) g.saw(0, 'claim', 'J');
assert.strictEqual(often(g, [1, 2, 3], 'challenge'), 0);

g = four();                                                        // proof means a new card
for (let i = 0; i < 2; i++) taxRound(g);
const sure = odds(g, 0, 'J');
go(g, 0, act('tax')); go(g, 1, CH); go(g, 0, { t: 'card', i: 0 }); go(g, 1, { t: 'card', i: 0 });
assert(odds(g, 0, 'J') < sure - 0.1);

g = four();                                                        // caught lying
go(g, 0, act('exchange')); go(g, 1, CH); go(g, 0, { t: 'card', i: 1 });
assert.strictEqual(odds(g, 0, '10'), 0);
g.saw(0, 'claim', 'J'); assert(odds(g, 0, 'J') > 0.2);

g = four();                                                        // three stories, two cards
['J', 'A', 'K'].forEach(function (r) { g.saw(0, 'claim', r); });
assert(odds(g, 0, 'J') < 0.75);

g = deal([['J', 'Q'], ['J', 'J'], ['10', 'K']]);                   // they hold the other two
go(g, 0, act('income')); go(g, 1, act('income')); go(g, 2, act('tax'));
g.s.players[0].cards[0].lost = true;
assert.strictEqual(often(g, [1], 'challenge'), 1);                  // all three accounted for

g = four();                                                        // and a game saved before this
delete g.s.history;
assert(FD.botMove(g.viewFor(0)).t === 'action');
go(g, 0, act('tax')); assert.strictEqual(g.s.history.length, 1);
console.log('beliefs ok');

/* -------------------------------------------------------------- full games */

function check(g) {
	const s = g.s, count = {};
	s.deck.concat(...s.players.map(function (p) { return p.cards.concat(p.drawn); }))
		.forEach(function (c) { count[c.r + c.s] = (count[c.r + c.s] || 0) + 1; });
	assert.strictEqual(Object.keys(count).length, 15);
	assert(Object.values(count).every(function (n) { return n === 1; }));
	s.players.forEach(function (p, i) {
		assert(p.coins >= 0 && p.coins <= 12 && p.cards.length === 2);
		const v = g.viewFor(i);
		v.players.forEach(function (q, j) {
			if (j !== i && v.phase !== 'over') {
				assert(!q.drawn.length);
				q.cards.forEach(function (c) { assert(c.lost || !c.r, 'leak'); });
			}
		});
		const html = FD.render({ role: i ? 'guest' : 'host', seat: i, code: 'X', seats: [], view: v, error: '', notice: '' }, ui, '');
		assert(!/undefined|NaN|\[object/.test(html), html);
	});
	s.waiting.forEach(function (i) { assert(g.live(i) > 0); });
}
function randomMove(g, seat) {
	const pick = function (a) { return a[Math.floor(Math.random() * a.length)]; };
	const n = g.live(seat);
	return pick([
		act(pick(Object.keys(FD.ACTIONS)), pick([0, 1, 2, 3, 4, 5])), PASS, CH,
		{ t: 'block', rank: pick(FD.RANKS) }, { t: 'card', i: pick([0, 1]) },
		{ t: 'keep', keep: n === 2 ? pick([[0, 1], [2, 3], [1, 2]]) : [pick([0, 1, 2])] }
	]);
}
let turns = 0;
for (let k = 0; k < GAMES; k++) {
	const size = 2 + k % 5, bots = k % 2;
	const g = new FD.Game(['a', 'b', 'c', 'd', 'e', 'f'].slice(0, size));
	let n = 0;
	while (g.s.phase !== 'over') {
		assert(++n < 20000, 'stuck in ' + g.s.phase);
		const seat = g.s.waiting[Math.floor(Math.random() * g.s.waiting.length)];
		if (bots) go(g, seat, FD.botMove(g.viewFor(seat)));
		else if (!g.act(seat, Object.assign({ step: g.s.step }, randomMove(g, seat))).ok) continue;
		if (k % 10 < 2) check(g);
		turns++;
	}
	check(g);
}
console.log(GAMES + ' games ok, ' + turns + ' moves');

/* ------------------------------------------------------------------- rooms */

const peers = {};
let nextPeer = 1;
function open() {
	const id = 'peer' + nextPeer++;
	const me = { on: {} };
	const each = function (cb) { Object.keys(peers).forEach(function (k) { if (k !== id) cb(k, peers[k]); }); };
	setTimeout(function () {
		peers[id] = me;
		each(function (k, p) {
			if (p.join) p.join(id);
			if (me.join) me.join(k);
		});
	}, 1);
	return {
		on: function (name, cb) { me.on[name] = cb; },
		send: function (name, payload, target) {
			const text = JSON.stringify(payload);
			each(function (k, p) {
				if (target && k !== target) return;
				setTimeout(function () { if (peers[id] === me && peers[k] === p && p.on[name]) p.on[name](JSON.parse(text), id); }, 1);
			});
		},
		onPeerJoin: function (cb) { me.join = cb; },
		onPeerLeave: function (cb) { me.gone = cb; },
		leave: function () {
			delete peers[id];
			each(function (k, p) { if (p.gone) p.gone(id); });
		}
	};
}
const sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
async function until(what, test) {
	for (let i = 0; i < 1500; i++) { if (test()) return; await sleep(4); }
	throw new Error('timed out: ' + what);
}
/* A "human" who plays the bot's choice through the public room interface. */
function autoplay(room) {
	return setInterval(function () {
		const v = room.state().view;
		if (v && v.waiting.indexOf(v.seat) >= 0) room.move(FD.botMove(v));
	}, 5);
}

(async function () {
	const pace = 0.01, noop = function () {};
	let disk = null;
	const hostOpts = function (saved) {
		return { open: open, code: 'ABCDEF', key: 'k', name: 'host', pace: pace, onChange: noop, saved: saved, save: function (d) { disk = JSON.stringify(d); } };
	};
	const guest = function (name, tab) {
		return FD.join({ open: open, code: 'ABCDEF', name: name, token: 't-' + name, tab: tab, pace: pace, onChange: noop });
	};
	let host = FD.host(hostOpts());
	let ann = guest('ann', 'tab1');
	const ben = guest('ann', 'tab2');                                 // same name, same browser
	await until('both seated', function () { return ann.state().seat && ben.state().seat; });
	assert.notStrictEqual(ann.state().seat, ben.state().seat);
	assert.strictEqual(new Set(host.state().seats.map(function (e) { return e.name; })).size, 3);
	host.addBot();
	await sleep(20);
	assert(FD.render(ann.state(), ui, 'x').indexOf('bot') > 0);
	assert(FD.render(host.state(), ui, 'x').indexOf('data-act="start"') > 0);
	host.start();
	await until('views', function () { return ann.state().view && ben.state().view; });

	const late = guest('late', 'tab3');
	await until('late notice', function () { return /already started/.test(late.state().notice); });
	assert.strictEqual(late.state().view, null);

	const seat = ann.state().seat;                                    // a guest refreshes
	ann.leave();
	ann = guest('ann', 'tab1');
	await until('ann back', function () { return ann.state().view; });
	assert.strictEqual(ann.state().seat, seat);

	const cards = JSON.stringify(ann.state().view.players[seat].cards); // the host refreshes
	const saved = JSON.parse(disk);
	host.leave();
	await until('host lost', function () { return /host disconnected/.test(ann.state().notice); });
	host = FD.host(hostOpts(saved));
	await until('host back', function () { return ann.state().notice === '' && ben.state().notice === ''; });
	assert.strictEqual(JSON.stringify(ann.state().view.players[seat].cards), cards);

	let timers = [host, ann].map(autoplay);
	ben.leave();                                                      // never returns: a bot takes over
	await until('game over', function () { return host.state().view.phase === 'over'; });
	await until('guest sees it', function () { return ann.state().view.phase === 'over'; });
	host.toLobby();
	await until('late seated', function () { return late.state().seat !== null; });
	host.start();
	timers.push(autoplay(late));
	await until('second game over', function () { return host.state().view.phase === 'over'; });
	host.again();
	assert.notStrictEqual(host.state().view.phase, 'over');
	timers.forEach(clearInterval);
	assert(FD.render(null, ui, '').indexOf('data-act="host"') > 0);
	console.log('rooms ok');
	process.exit(0);
})().catch(function (err) { console.error(err); process.exit(1); });
