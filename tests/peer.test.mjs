// Le transport PeerJS (js/online/peer.js) et la session en ligne par-dessus, sans réseau : un faux
// PeerJS tient lieu de courtier et de liaisons directes, en mémoire.

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  openRoom, joinRoom, TIMEOUTS, normalizeCode, codeFromHash, inviteLink, newRoomCode, failureMessage, roomPeerId,
} from '../js/online/peer.js';
import { createOnlineSession } from '../js/online/session.js';
import { engineFingerprint } from '../js/online/sync.js';

const boards = JSON.parse(readFileSync(fileURLToPath(new URL('../boards.json', import.meta.url)), 'utf8'));
const BOARD = { boardEntry: boards.Moisson, boardName: 'Moisson' };
const FINGERPRINT = engineFingerprint(BOARD);

Object.assign(TIMEOUTS, { broker: 200, link: 200, brokerRetry: 20, codeRetry: 20 });

async function until(condition, what, timeout = 5000) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeout) throw new Error(`Délai dépassé : ${what}`);
    await new Promise(resolve => setTimeout(resolve, 2));
  }
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

// Après chaque test, même raté : tout est fermé, sinon les minuteurs restés en marche bloquent la suite
const opened = { sessions: [], peers: [] };
afterEach(() => {
  for (const session of opened.sessions.splice(0)) session.close();
  for (const peer of opened.peers.splice(0)) peer.destroy();
});

class Emitter {
  constructor() { this._handlers = {}; }
  on(event, handler) { (this._handlers[event] ||= []).push(handler); }
  emit(event, ...args) { for (const handler of this._handlers[event] || []) handler(...args); }
}

// Un faux PeerJS : `down` coupe le courtier, `blockLinks` empêche toute liaison directe ; une
// liaison marquée `frozen` se tait sans se fermer (appareil gelé, liaison morte sans le dire)
function fakeNetwork() {
  const net = { peers: new Map(), down: false, blockLinks: false, created: 0, Peer: null };
  let anonymous = 0;
  let links = 0;

  class FakeConn extends Emitter {
    constructor(owner, peer) {
      super();
      this.owner = owner;          // Peer de ce bout
      this.peer = peer;            // nom de l'autre bout
      this.connectionId = `dc_${++links}`;
      this.open = false;
      this.other = null;
    }
    send(data) {
      if (!this.open || this.frozen) return;
      const copy = JSON.parse(JSON.stringify(data));
      const other = this.other;
      setImmediate(() => other.open && other.emit('data', copy));
    }
    close() {
      if (!this.open && !this.other) return;
      const sides = [this, this.other].filter(Boolean);
      for (const side of sides) side.open = false;
      setImmediate(() => sides.forEach(side => side.emit('close')));
      this.other = null;
    }
  }

  class FakePeer extends Emitter {
    constructor(id) {
      super();
      if (typeof id !== 'string') id = `invite${++anonymous}`;
      net.created++;
      opened.peers.push(this);
      this.id = id;
      this.destroyed = false;
      this.disconnected = false;
      this.reconnects = 0;
      this.conns = [];
      setImmediate(() => this._register());
    }
    _register() {
      if (this.destroyed || net.down) return; // courtier injoignable : pas de réponse
      if (net.peers.has(this.id) && net.peers.get(this.id) !== this) {
        this.emit('error', { type: 'unavailable-id' });
        return;
      }
      net.peers.set(this.id, this);
      this.disconnected = false;
      this.emit('open', this.id);
    }
    connect(target) {
      const conn = new FakeConn(this, target);
      this.conns.push(conn);
      setImmediate(() => {
        const host = net.peers.get(target);
        if (!host || host.destroyed) {
          this.emit('error', { type: 'peer-unavailable' });
          return;
        }
        if (net.blockLinks) return; // jamais ouverte
        const other = new FakeConn(host, this.id);
        conn.other = other;
        other.other = conn;
        host.conns.push(other);
        host.emit('connection', other);
        setImmediate(() => {
          conn.open = other.open = true;
          other.emit('open');
          conn.emit('open');
        });
      });
      return conn;
    }
    // Le courtier perd ce Peer (ses liaisons tiennent)
    loseBroker() {
      net.peers.delete(this.id);
      this.disconnected = true;
      this.emit('disconnected');
    }
    reconnect() {
      this.reconnects++;
      this._register();
    }
    destroy() {
      if (this.destroyed) return;
      this.destroyed = true;
      if (net.peers.get(this.id) === this) net.peers.delete(this.id);
      for (const conn of this.conns) conn.close();
    }
  }

  net.Peer = FakePeer;
  return net;
}

test('codes de salon et liens d\'invitation', () => {
  assert.equal(normalizeCode(' ac3d '), 'AC3D');
  assert.equal(normalizeCode('AC-3D'), 'AC3D');
  assert.equal(normalizeCode('AB0D'), null, 'B et 0 se confondent, ils ne sont pas dans l\'alphabet');
  assert.equal(normalizeCode('ACD'), null);
  assert.match(newRoomCode(), /^[ACDEFGHJKLMNPQRTUVWXY3-9]{4}$/);
  const link = inviteLink('XK7P', { origin: 'https://exemple.github.io', pathname: '/chasse-commandes/' });
  assert.equal(link, 'https://exemple.github.io/chasse-commandes/#salon=XK7P');
  assert.equal(codeFromHash('#salon=xk7p'), 'XK7P');
  assert.equal(codeFromHash('#autre=1&salon=XK7P'), 'XK7P');
  assert.equal(codeFromHash('#salon=??'), null);
  assert.equal(codeFromHash(''), null);
  assert.match(failureMessage('link-timeout'), /réseau/);
  assert.match(failureMessage('socket-error'), /mise en relation/);
});

test('liaison hôte-invité : ce qui part avant l\'ouverture arrive une fois, dans l\'ordre', async () => {
  const net = fakeNetwork();
  const { code, transport: host } = await openRoom({ Peer: net.Peer });
  assert.ok(net.peers.has(roomPeerId(code)));

  const received = [];
  const joined = [];
  const left = [];
  host.onMessage((from, message) => received.push([from, message]));
  host.onJoin(peer => joined.push(peer));
  host.onLeave(peer => left.push(peer));

  const guest = joinRoom(code, { Peer: net.Peer });
  const heard = [];
  let guestLeft = 0;
  guest.onMessage((_, message) => heard.push(message));
  guest.onLeave(() => guestLeft++);
  guest.broadcast({ t: 'join', token: 'a' });
  guest.broadcast({ t: 'join', token: 'a' }); // relance de la demande de place : gardée une fois
  guest.broadcast({ t: 'ping' });

  await until(() => received.length === 2, 'messages de l\'invité');
  assert.deepEqual(received.map(([, m]) => m.t), ['join', 'ping']);
  assert.equal(joined.length, 1);
  const peer = received[0][0];

  host.send(peer, { t: 'lobby', players: ['Ana'] });
  host.broadcast({ t: 'ping' });
  await until(() => heard.length === 2, 'réponse de l\'hôte');
  assert.deepEqual(heard.map(m => m.t), ['lobby', 'ping']);

  // L'hôte ferme : l'invité le voit partir
  host.close();
  await until(() => guestLeft === 1, 'départ de l\'hôte');
  assert.equal(guest.failure, 'closed');
  assert.ok(!net.peers.has(roomPeerId(code)), 'le code est libéré chez le courtier');
  assert.deepEqual(left, [], 'l\'hôte qui ferme ne s\'annonce pas de départs à lui-même');
});

test('un invité qui s\'en va est vu partir ; ses messages tardifs sont ignorés', async () => {
  const net = fakeNetwork();
  const { code, transport: host } = await openRoom({ Peer: net.Peer });
  const left = [];
  host.onLeave(peer => left.push(peer));
  const guest = joinRoom(code, { Peer: net.Peer });
  let guestLeft = 0;
  guest.onLeave(() => guestLeft++);
  await until(() => guest.open, 'liaison ouverte');
  guest.close();
  await until(() => left.length === 1, 'départ de l\'invité');
  assert.equal(guestLeft, 0, 'qui ferme de son côté ne s\'annonce pas son propre départ');
  host.close();
});

test('les échecs de liaison sont nommés', async () => {
  const net = fakeNetwork();

  const lost = joinRoom('ACDE', { Peer: net.Peer });
  let left = 0;
  lost.onLeave(() => left++);
  await until(() => left === 1, 'salon inconnu');
  assert.equal(lost.failure, 'peer-unavailable');

  const { code, transport: host } = await openRoom({ Peer: net.Peer });
  net.blockLinks = true;
  const blocked = joinRoom(code, { Peer: net.Peer });
  blocked.onLeave(() => left++);
  await until(() => left === 2, 'liaison directe impossible');
  assert.equal(blocked.failure, 'link-timeout');
  assert.match(failureMessage(blocked.failure), /4G/);

  net.down = true;
  const noBroker = joinRoom(code, { Peer: net.Peer });
  noBroker.onLeave(() => left++);
  await until(() => left === 3, 'courtier injoignable');
  assert.equal(noBroker.failure, 'broker-timeout');
  host.close();
});

test('l\'hôte qui recharge sa page reprend son code dès que le courtier le libère', async () => {
  const net = fakeNetwork();
  const first = await openRoom({ Peer: net.Peer });
  // La page d'avant tient encore le code : on attend, puis on l'obtient
  setTimeout(() => first.transport.close(), 60);
  const again = await openRoom({ code: first.code, waitForCode: 2000, Peer: net.Peer });
  assert.equal(again.code, first.code);

  // Pas indéfiniment : un code pris trop longtemps est un échec
  await assert.rejects(openRoom({ code: first.code, waitForCode: 50, Peer: net.Peer }), { type: 'room-taken' });
  again.transport.close();
});

test('l\'hôte perdu par le courtier se réinscrit, et un invité peut de nouveau entrer', async () => {
  const net = fakeNetwork();
  const { code, transport: host } = await openRoom({ Peer: net.Peer });
  const joined = [];
  host.onJoin(peer => joined.push(peer));
  host.peer.loseBroker();
  assert.ok(!net.peers.has(roomPeerId(code)));
  await until(() => net.peers.has(roomPeerId(code)), 'réinscription');
  assert.ok(host.peer.reconnects >= 1);

  const guest = joinRoom(code, { Peer: net.Peer });
  await until(() => joined.length === 1, 'invité entré');
  guest.close();
  host.close();
});

// === La session en ligne sur ce transport ===

const FAST = { heartbeat: 10, reconnect: 40, answer: 400, silentReconnect: 30, leaveGrace: 10 };

function guestSession(net, code, { keepTrying = false, now } = {}) {
  const events = [];
  let attempts = 0;
  const session = createOnlineSession({
    role: 'guest', name: 'Bo', token: 'jeton-bo', fingerprint: FINGERPRINT, keepTrying, now,
    connect: () => { attempts++; return joinRoom(code, { Peer: net.Peer }); },
    timing: FAST,
    on: Object.fromEntries(['lobby', 'start', 'hostLeft', 'reconnected', 'failed', 'refused', 'closed', 'hostSilent']
      .map(name => [name, (...args) => events.push([name, ...args])])),
  });
  opened.sessions.push(session);
  return { session, events, attempts: () => attempts };
}

async function hostSession(net, { code = null, restore = null } = {}) {
  const room = await openRoom({ code, waitForCode: 2000, Peer: net.Peer });
  let snapshot = null;
  const session = createOnlineSession({
    role: 'host', name: 'Ana', token: 'jeton-ana', fingerprint: FINGERPRINT, remote: room.transport, restore,
    onSnapshot: state => { snapshot = state; }, timing: FAST,
  });
  opened.sessions.push(session);
  return { ...room, session, snapshot: () => snapshot };
}

test('un code inconnu : échec rapporté une fois, sans tourner en rond', async () => {
  const net = fakeNetwork();
  const g = guestSession(net, 'ACDE');
  await until(() => g.session.closed, 'session fermée');
  await pause(100);
  assert.deepEqual(g.events, [['failed', 'peer-unavailable']]);
  assert.equal(g.attempts(), 1);
});

test('après un rechargement, l\'invité attend que le salon existe, sans s\'emballer', async () => {
  const net = fakeNetwork();
  const code = 'XK7P';
  const g = guestSession(net, code, { keepTrying: true });
  await pause(200);
  assert.ok(g.attempts() >= 2, 'il retente');
  assert.ok(g.attempts() <= 200 / FAST.reconnect + 2, `pas plus d'une tentative toutes les ${FAST.reconnect} ms (${g.attempts()})`);
  assert.ok(g.events.every(([name, reason]) => name === 'hostLeft' && reason === 'peer-unavailable'));

  const host = await hostSession(net, { code });
  await until(() => g.events.some(([name]) => name === 'lobby'), 'salon rejoint');
  assert.ok(g.events.some(([name]) => name === 'reconnected'));
  assert.deepEqual(host.session.referee.players.map(p => p.name).sort(), ['Ana', 'Bo']);
  g.session.close();
  host.session.close();
});

test('l\'hôte recharge sa page en pleine partie : l\'invité revient tout seul, à sa place', async () => {
  const net = fakeNetwork();
  const host = await hostSession(net);
  const g = guestSession(net, host.code);
  await until(() => host.session.referee.players.length === 2, 'salon complet');
  const started = host.session.referee.start({ ...BOARD, gpGoal: 3000, aiPlayers: ['Terra'], seed: 9 });
  assert.ok(started.ok, started.reason);
  await until(() => g.session.client.playerId !== null, 'partie reçue');
  const seat = g.session.client.playerId; // places dans l'ordre d'arrivée : l'hôte n'est pas forcément le premier

  // La page de l'hôte disparaît (sans prévenir) puis revient avec ce qu'elle avait noté
  const saved = host.snapshot();
  host.transport.close();
  host.session.close();
  await until(() => g.events.some(([name]) => name === 'hostLeft'), 'hôte perdu');
  const back = await hostSession(net, { code: host.code, restore: saved });

  await until(() => g.events.some(([name]) => name === 'reconnected'), 'invité revenu');
  await until(() => back.session.referee.seats[seat]?.connected, 'siège de l\'invité repris');
  assert.equal(g.session.client.playerId, seat);
  assert.equal(back.session.referee.round, saved.round);
  assert.ok(!g.events.some(([name]) => name === 'failed'));
  g.session.close();
  back.session.close();
});

test('un hôte muet sur une liaison encore ouverte : l\'invité finit par la rouvrir', async () => {
  const net = fakeNetwork();
  let offset = 0;
  const now = () => Date.now() + offset;
  const host = await hostSession(net);
  const g = guestSession(net, host.code, { now });
  await until(() => g.events.some(([name]) => name === 'lobby'), 'salon rejoint');
  const before = g.attempts();

  // La liaison se tait sans se fermer ; une liaison neuve, elle, marcherait
  for (const conn of host.transport.peer.conns) conn.frozen = true;
  offset += 13000; // plus que SILENCE_MS
  await until(() => g.events.some(([name, silent]) => name === 'hostSilent' && silent), 'silence constaté');
  offset += 10000; // plus que silentReconnect
  await until(() => g.events.some(([name, reason]) => name === 'hostLeft' && reason === 'silence'), 'liaison rouverte');
  await until(() => g.events.some(([name]) => name === 'reconnected'), 'de nouveau en salon');
  assert.equal(g.attempts(), before + 1);
  assert.deepEqual(host.session.referee.players.map(p => p.name).sort(), ['Ana', 'Bo'], 'toujours une seule place');
  g.session.close();
  host.session.close();
});
