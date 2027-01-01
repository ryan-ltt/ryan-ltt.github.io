/* State in, markup out. No DOM, so the tests can render every screen. */
(function () {
	'use strict';
	const FD = globalThis.FD = globalThis.FD || {};
	const A = FD.ACTIONS;
	const SUIT = { s: '\u2660\uFE0E', h: '\u2665\uFE0E', d: '\u2666\uFE0E' };
	const BUTTONS = [
		['income', 'income', '+1'],
		['aid', 'foreign aid', '+2'],
		['tax', 'J: tax', '+3'],
		['steal', 'K: steal', 'take 2'],
		['exchange', '10: exchange', 'swap cards'],
		['assassinate', 'A: assassinate', 'costs 3'],
		['coup', 'coup', 'costs 7']
	];

	function esc(t) {
		return String(t).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; });
	}
	function claim(r) { return r + ' (' + FD.ROLES[r] + ')'; }
	function btn(act, value, label, extra, off) {
		return '<button class="btn ' + (extra || '') + '" data-act="' + act + '" data-value="' + value + '"' +
			(off ? ' disabled' : '') + '>' + label + '</button>';
	}

	function cardMarkup(c, opts) {
		opts = opts || {};
		if (!c.r) return '<span class="card card--back" role="img" aria-label="face-down card"></span>';
		const inner = '<span class="card-rank">' + c.r + '<br>' + SUIT[c.s] + '</span>' +
			'<span class="card-suit">' + SUIT[c.s] + '</span>' +
			'<span class="card-role">' + FD.ROLES[c.r] + '</span>';
		const cls = 'card' + (c.s === 's' ? '' : ' card--red') + (c.lost ? ' card--lost' : '') +
			(opts.on ? ' is-on' : '');
		if (opts.act) {
			return '<button class="' + cls + ' card--pick" data-act="' + opts.act + '" data-value="' + opts.value +
				'" aria-label="' + claim(c.r) + '"' + (opts.on ? ' aria-pressed="true"' : '') + '>' + inner + '</button>';
		}
		return '<span class="' + cls + '">' + inner + '</span>';
	}

	/* One chip per coin, in stacks of five. The number stays for a quick read. */
	function coins(n) {
		let out = '<div class="coins">';
		for (let left = n; left > 0; left -= 5) {
			out += '<span class="stack" aria-hidden="true">' + '<i class="chip"></i>'.repeat(Math.min(5, left)) + '</span>';
		}
		return out + '<span class="coin-count">' + n + (n === 1 ? ' coin' : ' coins') + '</span></div>';
	}

	/* One sentence: what is being asked, and of whom. */
	function situation(v) {
		const p = v.pending;
		const mine = function (i) { return i === v.seat; };
		const n = function (i) { return mine(i) ? 'you' : esc(v.players[i].name); };
		const asked = v.waiting.indexOf(v.seat) >= 0;
		const first = v.waiting[0];

		if (v.phase === 'over') return mine(v.winner) ? 'you win!' : n(v.winner) + ' wins';
		if (v.phase === 'action') return mine(v.turn) ? 'your turn' : n(v.turn) + "'s turn";
		if (v.phase === 'reveal') return n(first) + ' got challenged on ' + (mine(first) ? 'your ' : 'their ') + p.rank;
		if (v.phase === 'lose') return n(first) + (mine(first) ? ' have' : ' has') + ' to lose a card';
		if (v.phase === 'exchange') return mine(first) ? 'pick which cards to keep' : n(first) + ' is picking cards';

		const says = function (i, rank) { return n(i) + (mine(i) ? ' said you have ' : ' says they have ') + FD.an(rank); };
		if (v.phase === 'challengeBlock') {
			return says(p.blocker, p.blockRank) + ' and ' + (mine(p.blocker) ? 'blocked' : 'blocks') + (asked ? '. challenge?' : '');
		}
		const on = p.target === null ? '' : n(p.target);
		const what = (mine(p.actor) ? ' want ' : ' wants ') + {
			aid: 'foreign aid', tax: 'tax', assassinate: 'to assassinate ' + on,
			steal: 'to steal from ' + on, exchange: 'to swap cards'
		}[p.type];
		if (v.phase === 'challenge') return says(p.actor, A[p.type].claim) + ' and' + what + (asked ? '. challenge?' : '');
		return n(p.actor) + what + (asked ? '. block?' : '');
	}

	function prompt(v, ui) {
		const me = v.players[v.seat];
		const p = v.pending;
		if (v.waiting.indexOf(v.seat) < 0) {
			if (v.phase === 'over') return '';
			const out = !me.cards.some(function (c) { return !c.lost; });
			return '<p class="hint">' + (out ? "you're out. " : '') + 'waiting for ' +
				v.waiting.map(function (i) { return esc(v.players[i].name); }).join(', ') + '</p>';
		}
		if (v.phase === 'action') {
			if (ui.type) {
				return '<p class="hint">' + ui.type + ' who?</p><div class="btn-row">' +
					v.players.map(function (q, i) {
						if (i === v.seat || !q.cards.some(function (c) { return !c.lost; })) return '';
						return btn('target', i, esc(q.name));
					}).join('') + btn('untarget', '', 'back', 'btn--ghost') + '</div>';
			}
			const must = me.coins >= FD.MUST_COUP;
			return (must ? '<p class="hint">you have 10+ coins so you have to coup</p>' : '') + '<div class="btn-row">' +
				BUTTONS.map(function (b) {
					const off = (must && b[0] !== 'coup') || (A[b[0]].cost || 0) > me.coins;
					return btn('action', b[0], b[1] + '<small>' + b[2] + '</small>', '', off);
				}).join('') + '</div>';
		}
		if (v.phase === 'challenge' || v.phase === 'challengeBlock') {
			return '<div class="btn-row">' + btn('challenge', '', 'challenge', 'btn--hot') + btn('pass', '', 'pass') + '</div>';
		}
		if (v.phase === 'block') {
			return '<div class="btn-row">' + A[p.type].blocks.map(function (r) {
				return btn('block', r, 'block with ' + r, 'btn--hot');
			}).join('') + btn('pass', '', 'pass') + '</div>';
		}
		if (v.phase === 'reveal') {
			return '<p class="hint">show your ' + p.rank + ' if you actually have it, otherwise pick a card to lose</p>';
		}
		if (v.phase === 'lose') return '<p class="hint">pick a card to lose</p>';
		const need = me.cards.filter(function (c) { return !c.lost; }).length;
		return '<p class="hint">keep ' + need + '</p><div class="btn-row">' +
			btn('keep', '', 'keep these', 'btn--hot', ui.keep.length !== need) + '</div>';
	}

	function hand(v, ui) {
		const me = v.players[v.seat];
		const mine = v.waiting.indexOf(v.seat) >= 0;
		const picking = mine && (v.phase === 'reveal' || v.phase === 'lose');
		if (mine && v.phase === 'exchange') {
			const lost = me.cards.filter(function (c) { return c.lost; });
			const pool = me.cards.filter(function (c) { return !c.lost; }).concat(me.drawn);
			return pool.map(function (c, i) {
				return cardMarkup(c, { act: 'toggle', value: i, on: ui.keep.indexOf(i) >= 0 });
			}).join('') + lost.map(function (c) { return cardMarkup(c); }).join('');
		}
		return me.cards.map(function (c, i) {
			return cardMarkup(c, picking && !c.lost ? { act: 'card', value: i } : {});
		}).join('');
	}

	function table(s, ui) {
		const v = s.view;
		const order = v.players.map(function (_, i) { return (v.seat + 1 + i) % v.players.length; }).slice(0, -1);
		const me = v.players[v.seat];
		const my = v.waiting.indexOf(v.seat) >= 0;

		let out = '<div class="foes">' + order.map(function (i) {
			const q = v.players[i];
			const dead = !q.cards.some(function (c) { return !c.lost; });
			const gone = s.seats[i] && !s.seats[i].here;
			return '<section class="foe' + (v.turn === i && v.phase !== 'over' ? ' is-turn' : '') + (dead ? ' is-out' : '') + '">' +
				'<div class="foe-head"><b>' + esc(q.name) + '</b></div>' + coins(q.coins) +
				'<div class="cards">' + q.cards.map(function (c) { return cardMarkup(c); }).join('') + '</div>' +
				'<p class="tag">' + (gone ? 'away' : dead ? 'out' : v.waiting.indexOf(i) >= 0 ? 'thinking...' : '&nbsp;') + '</p></section>';
		}).join('') + '</div>';

		out += '<section class="centre' + (my ? ' is-mine' : '') + '" aria-live="polite"><h2>' + situation(v) + '</h2>' + prompt(v, ui);
		if (s.error) out += '<p class="notice">' + esc(s.error) + '</p>';
		if (s.notice) out += '<p class="notice">' + esc(s.notice) + '</p>';
		if (s.role === 'host') {
			if (v.phase === 'over') {
				out += '<div class="btn-row">' + btn('again', '', 'play again', 'btn--hot') + btn('lobby', '', 'back to the room') + '</div>';
			} else if (ui.slow && v.waiting.some(function (i) { return i > 0; })) {
				out += btn('nudge', '', "they're taking forever, let a bot go", 'btn--ghost');
			}
		} else if (v.phase === 'over') out += '<p class="hint">waiting for the host to start another one</p>';
		out += '</section>';

		out += '<div class="bottom"><section class="me"><div class="foe-head"><b>' + esc(me.name) + ' (you)</b></div>' + coins(me.coins) +
			'<div class="cards cards--big">' + hand(v, ui) + '</div></section>' +
			'<section class="log"><h3>log</h3><ol>' + v.log.slice().reverse().map(function (l) {
				return '<li>' + esc(l) + '</li>';
			}).join('') + '</ol></section></div>';
		return out;
	}

	function lobby(s, link) {
		let out = '<section class="panel"><h3>room code</h3><p class="code">' + esc(s.code) + '</p>';
		out += btn('copy', '', 'copy invite link') + '<p class="hint">' + esc(link) + '</p>';
		out += '<h3>players</h3><ul class="seats">' + s.seats.map(function (e, i) {
			return '<li>' + esc(e.name) + (i === s.seat ? ' (you)' : '') + (i === 0 ? ' - host' : '') +
				(e.here ? '' : ' - away') +
				(s.role === 'host' && e.isBot ? ' ' + btn('unbot', i, 'remove', 'btn--ghost') : '') + '</li>';
		}).join('') + '</ul>';
		if (s.role === 'host') {
			out += '<div class="btn-row">' + btn('bot', '', 'add a bot', '', s.seats.length >= FD.MAX_SEATS) +
				btn('start', '', 'start', 'btn--hot', s.seats.length < 2) + '</div>' +
				'<p class="hint">don\'t close this tab, the game is running on it</p>';
		} else {
			out += '<p class="notice">' + esc(s.notice || 'waiting for the host to start') + '</p>';
		}
		return out + btn('leave', '', 'leave room', 'btn--ghost') + '</section>';
	}

	function home(ui) {
		return '<section class="panel"><p>bluffing game for 2-6 people. you get two cards and you can lie about what they are. last person with a card left wins</p>' +
			'<label>your name<input id="name" maxlength="16" autocomplete="off" value="' + esc(ui.name) + '"></label>' +
			'<label>room code<input id="code" maxlength="6" autocomplete="off" autocapitalize="characters" value="' + esc(ui.code) + '"></label>' +
			'<div class="btn-row">' + btn('join', '', 'join room', ui.code ? 'btn--hot' : '') +
			btn('host', '', 'host a new room', ui.code ? '' : 'btn--hot') + '</div>' +
			(ui.message ? '<p class="notice">' + esc(ui.message) + '</p>' : '') + '</section>';
	}

	FD.render = function (s, ui, link) {
		if (!s) return home(ui);
		return s.view ? table(s, ui) + btn('leave', '', 'leave game', 'btn--ghost') : lobby(s, link);
	};
})();
