/* SVG board rendering, shared by the map editor and the game screen.
 *
 * Everything is drawn in model units (hex radius = SIZE) and the viewBox is
 * fitted to the board, so the same markup scales to any container. Interactive
 * pieces carry data-hex / data-vertex / data-edge / data-port attributes and the
 * callers attach a single delegated click handler to the <svg>. */
window.CatanRender = (function () {
	'use strict';

	const H = window.CatanHex;
	const M = window.CatanMap;

	const SIZE = 100;

	/* One 24x24 glyph each, used on the board and in the panels alike. */
	const ICONS = {
		lumber: 'M12 2l6 8h-3l5 7h-6.5v5h-3v-5H4l5-7H6z',
		brick: 'M2 6h9v5H2zM13 6h9v5h-9zM2 13h5v5H2zM9 13h7v5H9zM18 13h4v5h-4z',
		wool: 'M8 6a4 4 0 0 1 6-1 4 4 0 0 1 4 2c3-1 5 1 4 4-.5 1.5-2 2-3 2a3.5 3.5 0 0 1-2 3v4h-2v-3.5H9V20H7v-4a4 4 0 0 1-3-6 3 3 0 0 1 4-4z',
		grain: 'M11 22V10h2v12zM12 2c2 2 2 4 0 6-2-2-2-4 0-6zM13 12c0-3 2-4 5-4 0 3-2 4-5 4zM11 12c0-3-2-4-5-4 0 3 2 4 5 4zM13 17c0-3 2-4 5-4 0 3-2 4-5 4zM11 17c0-3-2-4-5-4 0 3 2 4 5 4z',
		ore: 'M2 20L9 6l4 6 3-4 6 12z',
		desert: 'M10.5 21V4.5a1.5 1.5 0 0 1 3 0V13h2V9a1.3 1.3 0 0 1 2.6 0v6.5h-4.6V21zM10.5 16.5H6V11a1.3 1.3 0 0 1 2.6 0v3h1.9z',
		road: 'M3 18L18 3l3 3L6 21z',
		settlement: 'M4 21V11l8-7 8 7v10z',
		city: 'M2 21V10l5-6 5 6v2h10v9z',
		dev: 'M6 2h12v20H6z'
	};

	/* Inline icon for HTML. Resource icons carry their colour; the rest inherit. */
	function icon(name) {
		const meta = M.RESOURCE_META[name];
		return '<svg class="icon' + (meta ? ' icon--res' : '') + '" viewBox="0 0 24 24" aria-hidden="true"' +
			(meta ? ' style="fill:' + meta.color + '"' : '') + '><path d="' + ICONS[name] + '"/></svg>';
	}

	function boardIcon(name, cx, cy, size, cls) {
		const k = size / 24;
		return '<path class="' + cls + '" d="' + ICONS[name] + '" transform="translate(' +
			(cx - size / 2).toFixed(1) + ',' + (cy - size / 2).toFixed(1) + ') scale(' + k.toFixed(3) + ')"/>';
	}

	function esc(text) {
		return String(text).replace(/[&<>"]/g, function (ch) {
			return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch];
		});
	}

	function polygon(points, attrs) {
		return '<polygon points="' + points + '" ' + attrs + '/>';
	}

	/* The editor needs the ring of water round the board, because that is where you
	 * click to grow it. Everyone else gets the land plus room for the ports. */
	function bounds(map, withSea) {
		const xs = [];
		const ys = [];
		const cells = withSea ? map.hexes.concat(M.seaRing(map)) : map.hexes;
		cells.forEach(function (h) {
			H.hexCorners(h.q, h.r, SIZE).forEach(function (p) {
				xs.push(p.x);
				ys.push(p.y);
			});
		});
		if (!xs.length) return { x: -SIZE, y: -SIZE, w: SIZE * 2, h: SIZE * 2 };
		const padX = SIZE * (withSea ? 0.1 : 0.84);
		const padY = SIZE * (withSea ? 0.1 : 0.46);
		const minX = Math.min.apply(null, xs) - padX;
		const minY = Math.min.apply(null, ys) - padY;
		return {
			x: minX,
			y: minY,
			w: Math.max.apply(null, xs) + padX - minX,
			h: Math.max.apply(null, ys) + padY - minY
		};
	}

	/* --------------------------------------------------------------- board bits */

	function seaLayer(map, opts) {
		return M.seaRing(map).map(function (cell) {
			const points = H.hexPoints(cell.q, cell.r, SIZE);
			const target = opts.addHexTargets
				? '<polygon points="' + points + '" class="c-add-hex" data-add="' + cell.q + ',' + cell.r + '"/>'
				: '';
			return polygon(points, 'class="c-sea"') + target;
		}).join('');
	}

	/* A strip of sand under the land, so the coast reads as a coast. */
	function shoreLayer(map) {
		return map.hexes.map(function (h) {
			return polygon(H.hexPoints(h.q, h.r, SIZE), 'class="c-shore"');
		}).join('');
	}

	function hexLayer(board, opts) {
		return Object.keys(board.hexes).map(function (key) {
			const hex = board.hexes[key];
			const terrain = M.TERRAINS[hex.terrain] || M.TERRAINS.desert;
			const center = H.hexCenter(hex.q, hex.r, SIZE);
			const rolled = opts.roll && hex.number === opts.roll && key !== opts.robber;
			let out = polygon(H.hexPoints(hex.q, hex.r, SIZE),
				'class="c-hex" style="fill:' + terrain.color + '" data-hex="' + key + '"');
			if (rolled) {
				out += polygon(H.hexCorners(hex.q, hex.r, SIZE).map(function (p) {
					return (center.x + (p.x - center.x) * 0.9).toFixed(1) + ',' + (center.y + (p.y - center.y) * 0.9).toFixed(1);
				}).join(' '), 'class="c-hex-rolled"');
			}
			out += boardIcon(terrain.resource || 'desert', center.x, center.y - SIZE * (hex.number ? 0.6 : 0.45),
				SIZE * 0.44, 'c-hex-icon');

			if (hex.number) {
				const red = hex.number === 6 || hex.number === 8;
				out += '<circle cx="' + center.x.toFixed(1) + '" cy="' + center.y.toFixed(1) +
					'" r="' + (SIZE * 0.30).toFixed(1) + '" class="c-token"/>';
				out += '<text x="' + center.x.toFixed(1) + '" y="' + (center.y - SIZE * 0.02).toFixed(1) +
					'" class="c-token-num' + (red ? ' c-token-num--red' : '') + '">' + hex.number + '</text>';
				out += pipRow(center.x, center.y + SIZE * 0.19, M.pips(hex.number), red);
			}
			return out;
		}).join('');
	}

	function pipRow(cx, cy, count, red) {
		const gap = SIZE * 0.075;
		const start = cx - (count - 1) * gap / 2;
		let out = '';
		for (let i = 0; i < count; i++) {
			out += '<circle cx="' + (start + i * gap).toFixed(1) + '" cy="' + cy.toFixed(1) +
				'" r="' + (SIZE * 0.022).toFixed(1) + '" class="c-pip' + (red ? ' c-pip--red' : '') + '"/>';
		}
		return out;
	}

	function portLayer(map, opts) {
		return map.ports.map(function (port, index) {
			const edgeKey = H.hexEdgeKey(port.q, port.r, port.edge);
			const ends = H.edgeEnds(edgeKey);
			const a = H.vertexPoint(ends[0], SIZE);
			const b = H.vertexPoint(ends[1], SIZE);
			const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
			const from = H.hexCenter(port.q, port.r, SIZE);
			const dx = mid.x - from.x;
			const dy = mid.y - from.y;
			const len = Math.sqrt(dx * dx + dy * dy) || 1;
			const anchor = { x: mid.x + dx / len * SIZE * 0.52, y: mid.y + dy / len * SIZE * 0.52 };
			const generic = port.type === '3:1';

			let out = '<line x1="' + a.x.toFixed(1) + '" y1="' + a.y.toFixed(1) + '" x2="' + anchor.x.toFixed(1) +
				'" y2="' + anchor.y.toFixed(1) + '" class="c-port-line"/>';
			out += '<line x1="' + b.x.toFixed(1) + '" y1="' + b.y.toFixed(1) + '" x2="' + anchor.x.toFixed(1) +
				'" y2="' + anchor.y.toFixed(1) + '" class="c-port-line"/>';
			out += '<rect x="' + (anchor.x - SIZE * 0.36).toFixed(1) + '" y="' + (anchor.y - SIZE * 0.18).toFixed(1) +
				'" width="' + (SIZE * 0.72).toFixed(1) + '" height="' + (SIZE * 0.36).toFixed(1) +
				'" rx="6" class="c-port"' +
				(opts.portTargets ? ' data-port="' + index + '"' : '') + '/>';
			if (!generic) {
				out += '<g style="fill:' + M.RESOURCE_META[port.type].color + '">' +
					boardIcon(port.type, anchor.x - SIZE * 0.18, anchor.y, SIZE * 0.28, 'c-port-icon') + '</g>';
			}
			out += '<text x="' + (anchor.x + (generic ? 0 : SIZE * 0.14)).toFixed(1) + '" y="' + anchor.y.toFixed(1) +
				'" class="c-port-label">' + (generic ? '3:1' : '2:1') + '</text>';
			return out;
		}).join('');
	}

	/* Stands beside the number token rather than on it. */
	function robberLayer(hexKey, board) {
		const pos = H.parseHexKey(hexKey);
		const c = H.hexCenter(pos.q, pos.r, SIZE);
		const hex = board.hexes[hexKey];
		if (hex && hex.number) c.x += SIZE * 0.55;
		else c.y += SIZE * 0.25;
		const s = SIZE * 0.01;
		return '<g class="c-robber" transform="translate(' + c.x.toFixed(1) + ',' + c.y.toFixed(1) + ')">' +
			'<path d="M ' + (-22 * s) + ' ' + (30 * s) + ' Q ' + (-22 * s) + ' ' + (-2 * s) + ' ' + (-8 * s) + ' ' + (-8 * s) +
			' L ' + (8 * s) + ' ' + (-8 * s) + ' Q ' + (22 * s) + ' ' + (-2 * s) + ' ' + (22 * s) + ' ' + (30 * s) + ' Z"/>' +
			'<circle cx="0" cy="' + (-18 * s) + '" r="' + (12 * s) + '"/>' +
			'</g>';
	}

	/* --------------------------------------------------------------- game pieces */

	function roadLayer(game) {
		return Object.keys(game.roads).map(function (edgeKey) {
			const player = game.players[game.roads[edgeKey]];
			const ends = H.edgeEnds(edgeKey);
			const a = H.vertexPoint(ends[0], SIZE);
			const b = H.vertexPoint(ends[1], SIZE);
			const inset = 0.16;
			const x1 = a.x + (b.x - a.x) * inset;
			const y1 = a.y + (b.y - a.y) * inset;
			const x2 = b.x - (b.x - a.x) * inset;
			const y2 = b.y - (b.y - a.y) * inset;
			const coords = 'x1="' + x1.toFixed(1) + '" y1="' + y1.toFixed(1) +
				'" x2="' + x2.toFixed(1) + '" y2="' + y2.toFixed(1) + '"';
			// A black underlay keeps pale player colours readable on any terrain.
			return '<line ' + coords + ' class="c-road-edge"/>' +
				'<line ' + coords + ' class="c-road" stroke="' + player.fill + '"/>';
		}).join('');
	}

	function buildingLayer(game) {
		return Object.keys(game.buildings).map(function (vertexKey) {
			const building = game.buildings[vertexKey];
			const player = game.players[building.owner];
			const p = H.vertexPoint(vertexKey, SIZE);
			const s = SIZE * 0.30;
			const shape = building.type === 'city'
				? [[-0.9, 0.6], [-0.9, -0.15], [-0.4, -0.7], [0.1, -0.15], [0.1, 0.1], [0.9, 0.1], [0.9, 0.6]]
				: [[-0.6, 0.55], [-0.6, -0.1], [0, -0.7], [0.6, -0.1], [0.6, 0.55]];
			const points = shape.map(function (pt) {
				return (p.x + pt[0] * s).toFixed(1) + ',' + (p.y + pt[1] * s).toFixed(1);
			}).join(' ');
			return polygon(points, 'class="c-building" fill="' + player.fill + '"');
		}).join('');
	}

	/* -------------------------------------------------------------- interaction */

	/* The pad under each mark is invisible and much bigger than it, so a spot can
	 * be hit with a thumb. Neighbouring corners are SIZE apart. */
	function button(label) {
		return ' tabindex="0" role="button" aria-label="' + label + '"';
	}

	function targetLayer(board, opts) {
		let out = '';

		(opts.hexTargets || []).forEach(function (key) {
			const pos = H.parseHexKey(key);
			out += '<polygon points="' + H.hexPoints(pos.q, pos.r, SIZE) + '" class="c-target-hex" data-hex="' + key + '"' +
				button('move the robber here') + '/>';
		});

		(opts.edgeTargets || []).forEach(function (key) {
			const ends = H.edgeEnds(key);
			const a = H.vertexPoint(ends[0], SIZE);
			const b = H.vertexPoint(ends[1], SIZE);
			const line = '<line x1="' + a.x.toFixed(1) + '" y1="' + a.y.toFixed(1) + '" x2="' + b.x.toFixed(1) +
				'" y2="' + b.y.toFixed(1) + '"';
			out += '<g class="c-target-edge" data-edge="' + esc(key) + '"' + button('build a road here') + '>' +
				line + ' class="c-target-pad"/>' + line + ' class="c-target-mark"/></g>';
		});

		(opts.vertexTargets || []).forEach(function (key) {
			const p = H.vertexPoint(key, SIZE);
			const circle = '<circle cx="' + p.x.toFixed(1) + '" cy="' + p.y.toFixed(1) + '" r="';
			out += '<g class="c-target-vertex" data-vertex="' + esc(key) + '"' + button('build here') + '>' +
				circle + (SIZE * 0.45).toFixed(1) + '" class="c-target-pad"/>' +
				circle + (SIZE * 0.15).toFixed(1) + '" class="c-target-mark"/></g>';
		});

		if (opts.editHexes) {
			Object.keys(board.hexes).forEach(function (key) {
				const hex = board.hexes[key];
				out += '<polygon points="' + H.hexPoints(hex.q, hex.r, SIZE) + '" class="c-hit" data-hex="' + key + '"/>';
			});
		}

		if (opts.coastTargets) {
			opts.coastTargets.forEach(function (spot) {
				const ends = H.edgeEnds(H.hexEdgeKey(spot.q, spot.r, spot.edge));
				const a = H.vertexPoint(ends[0], SIZE);
				const b = H.vertexPoint(ends[1], SIZE);
				out += '<line x1="' + a.x.toFixed(1) + '" y1="' + a.y.toFixed(1) + '" x2="' + b.x.toFixed(1) +
					'" y2="' + b.y.toFixed(1) + '" class="c-target-coast" data-coast="' +
					spot.q + ',' + spot.r + ',' + spot.edge + '"/>';
			});
		}

		return out;
	}

	/* --------------------------------------------------------------------- entry */

	function draw(svg, board, options) {
		const opts = options || {};
		const map = board.map;
		const box = bounds(map, opts.editHexes);

		let markup = '<g class="c-board">';
		if (opts.editHexes) markup += seaLayer(map, opts);
		markup += shoreLayer(map);
		markup += hexLayer(board, opts);
		markup += portLayer(map, opts);
		if (opts.game) {
			markup += roadLayer(opts.game);
			markup += buildingLayer(opts.game);
		}
		markup += robberLayer(opts.robber || board.robber, board);
		markup += targetLayer(board, opts);
		markup += '</g>';

		svg.setAttribute('viewBox', [box.x, box.y, box.w, box.h].map(function (n) {
			return n.toFixed(1);
		}).join(' '));
		// Bots tick twice a second; redrawing an unchanged board would drop focus and
		// swallow any click that straddles the redraw.
		if (svg.__markup === markup) return;
		svg.__markup = markup;
		svg.innerHTML = markup;
	}

	return { draw: draw, icon: icon };
})();
