/* How the bytes travel: Trystero over public Nostr relays to find each other,
 * then WebRTC directly between browsers. The bundle is the one catan vendors.
 * See catan/js/transport.js for the longer explanation. */
import { joinRoom } from '../../catan/js/trystero-nostr.min.js';

const CHANNELS = ['hello', 'act', 'state'];

globalThis.FD = globalThis.FD || {};
globalThis.FD.open = function (code) {
	const room = joinRoom({ appId: 'ryan-ltt-coup', password: code }, code);
	const actions = {};
	CHANNELS.forEach(function (name) { actions[name] = room.makeAction(name); });
	return {
		on: function (name, cb) {
			actions[name].onMessage = function (payload, meta) { cb(payload, meta && meta.peerId); };
		},
		send: function (name, payload, target) {
			return actions[name].send(payload, target ? { target: target } : undefined)
				.catch(function (err) { console.warn('coup: send failed', name, err); });
		},
		onPeerJoin: function (cb) { room.onPeerJoin = cb; },
		onPeerLeave: function (cb) { room.onPeerLeave = cb; },
		leave: function () { room.leave(); }
	};
};
