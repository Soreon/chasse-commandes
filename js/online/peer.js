// Transport réseau : PeerJS (WebRTC). Le courtier public de PeerJS (0.peerjs.com) met les appareils
// en relation, puis ils se parlent en direct, sans serveur entre eux. Même interface que les autres
// transports (voir transport.js).
//
// L'hôte s'inscrit auprès du courtier sous un nom tiré du code du salon ; un invité s'inscrit sous
// un nom quelconque et ouvre une liaison vers ce nom. Chaque liaison d'invité est neuve : c'est le
// jeton du poste (client.js) qui lui fait retrouver sa place, pas son nom chez le courtier.
//
// Limite connue : la liaison directe passe par UDP. Un réseau qui le bloque (réseau d'entreprise,
// certains Wi-Fi publics) l'empêche ; il faudrait alors un relais TURN, à ajouter à ICE_SERVERS.
//
// Repris de Kwrkl (soreon.github.io/kwrkl, net.js), avec en plus : la réinscription de l'hôte quand
// le courtier le perd, un même code de salon après le rechargement de la page de l'hôte, et des
// échecs nommés (failureMessage) au lieu d'un seul « le service ne répond pas ».

import { Transport } from './transport.js';

const PEERJS_URL = 'https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js';

// La configuration par défaut de PeerJS annonce des relais TURN qui n'existent plus : ils ne font
// que retarder la liaison. On ne garde que des serveurs STUN.
export const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

const ID_PREFIX = 'chasse-commandes-';
const ALPHABET = 'ACDEFGHJKLMNPQRTUVWXY3456789'; // sans les caractères qu'on confond en les dictant
export const CODE_LENGTH = 4;

export const TIMEOUTS = {
  broker: 15000,      // inscription auprès du courtier
  link: 20000,        // ouverture de la liaison directe
  brokerRetry: 5000,  // hôte perdu par le courtier : nouvelle inscription
  codeRetry: 2000,    // code encore tenu par la page d'avant (hôte qui recharge) : on réessaie
};

export function newRoomCode(random = Math.random) {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) code += ALPHABET[Math.floor(random() * ALPHABET.length)];
  return code;
}

// Code saisi ou reçu -> code propre, ou null s'il ne peut pas en être un
export function normalizeCode(text) {
  const code = String(text ?? '').toUpperCase().replace(/[\s-]/g, '');
  if (code.length !== CODE_LENGTH || [...code].some(c => !ALPHABET.includes(c))) return null;
  return code;
}

export const roomPeerId = code => ID_PREFIX + code;

// Le code voyage après le # : un fragment n'est jamais envoyé au serveur qui sert la page
export function inviteLink(code, { origin, pathname } = window.location) {
  return `${origin}${pathname}#salon=${code}`;
}

export function codeFromHash(hash) {
  const found = /[#&]salon=([^&]+)/.exec(hash || '');
  return found ? normalizeCode(decodeURIComponent(found[1])) : null;
}

const FAILURES = {
  load: 'Impossible de charger le module de jeu en ligne : vérifiez la connexion à Internet.',
  'browser-incompatible': 'Ce navigateur ne permet pas de jouer en ligne.',
  'ssl-unavailable': 'La page doit être ouverte en https pour jouer en ligne.',
  broker: 'Le service de mise en relation (PeerJS) est injoignable. Réessayez dans un moment.',
  'peer-unavailable': 'Aucun salon ne porte ce code. Il a peut-être été fermé.',
  link: 'La liaison directe avec l\'hôte n\'a pas pu s\'établir. Un des réseaux la bloque sans doute'
    + ' (réseau d\'entreprise, certains Wi-Fi publics) : essayez depuis un autre réseau, en 4G par exemple.',
  'room-taken': 'Ce code de salon est encore pris. Réessayez dans un moment.',
  'no-code': 'Impossible de trouver un code de salon libre. Réessayez.',
  'no-answer': 'L\'hôte ne répond pas.',
  closed: 'Connexion avec l\'hôte perdue.',
};
const BROKER_ERRORS = ['network', 'server-error', 'socket-error', 'socket-closed', 'broker-timeout'];
const LINK_ERRORS = ['link-timeout', 'webrtc', 'negotiation-failed', 'connection-closed'];

// Type d'échec (erreur PeerJS ou nôtre) -> phrase pour le joueur
export function failureMessage(type) {
  if (FAILURES[type]) return FAILURES[type];
  if (BROKER_ERRORS.includes(type)) return FAILURES.broker;
  if (LINK_ERRORS.includes(type)) return FAILURES.link;
  return 'Connexion impossible.';
}

export class OnlineError extends Error {
  constructor(type) {
    super(failureMessage(type));
    this.type = type;
  }
}

// Chargée à la demande : une partie seul n'a pas à télécharger PeerJS
let loading = null;
export function loadPeerJS() {
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      if (window.Peer) return resolve(window.Peer);
      const script = document.createElement('script');
      script.src = PEERJS_URL;
      script.onload = () => (window.Peer ? resolve(window.Peer) : reject(new OnlineError('load')));
      script.onerror = () => reject(new OnlineError('load'));
      document.head.appendChild(script);
    }).catch((error) => {
      loading = null; // on pourra réessayer
      throw error;
    });
  }
  return loading;
}

const peerOptions = () => ({ debug: 0, config: { iceServers: ICE_SERVERS } });

// Attend l'inscription d'un Peer auprès du courtier -> { ok } ou { ok: false, type }
function registered(peer) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ ok: false, type: 'broker-timeout' }), TIMEOUTS.broker);
    peer.on('open', () => { clearTimeout(timer); resolve({ ok: true }); });
    peer.on('error', (error) => { clearTimeout(timer); resolve({ ok: false, type: error?.type || 'unknown' }); });
  });
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Une page fermée ou rechargée libère tout de suite son nom chez le courtier, et l'autre bout voit
// la liaison se fermer au lieu d'attendre qu'elle expire
function closeOnPageHide(transport) {
  if (typeof window === 'undefined' || !window.addEventListener) return () => {};
  const onPageHide = () => transport.close();
  window.addEventListener('pagehide', onPageHide);
  return () => window.removeEventListener('pagehide', onPageHide);
}

// === Hôte ===

// Ouvre un salon -> { code, transport }. `code` : reprendre ce code (page de l'hôte rechargée) ;
// le courtier peut le tenir encore quelques secondes pour la page d'avant, on attend jusqu'à
// `waitForCode` ms. Sans code, un code libre est tiré au hasard. Lève une OnlineError.
export async function openRoom({ code = null, waitForCode = 0, Peer = null } = {}) {
  const PeerClass = Peer || await loadPeerJS();
  const started = Date.now();
  for (let attempt = 0; ; attempt++) {
    const tried = code || newRoomCode();
    const peer = new PeerClass(roomPeerId(tried), peerOptions());
    const outcome = await registered(peer);
    if (outcome.ok) return { code: tried, transport: new PeerHost(peer) };
    try { peer.destroy(); } catch { /* déjà détruit */ }
    if (outcome.type !== 'unavailable-id') throw new OnlineError(outcome.type);
    if (!code) {
      if (attempt >= 4) throw new OnlineError('no-code');
    } else if (Date.now() - started + TIMEOUTS.codeRetry > waitForCode) {
      throw new OnlineError('room-taken');
    } else {
      await sleep(TIMEOUTS.codeRetry);
    }
  }
}

class PeerHost extends Transport {
  constructor(peer) {
    super();
    this.peer = peer;
    this.links = new Map(); // identifiant de la liaison -> DataConnection
    this.closed = false;
    this._brokerTimer = null;
    // On écoute dès que la liaison est annoncée, pas à son ouverture : l'invité peut parler dès
    // que son bout est prêt, avant le nôtre, et ce premier message est sa demande de place
    peer.on('connection', conn => this._adopt(conn));
    // Le courtier a perdu l'hôte (réseau coupé, mise en veille) : les liaisons ouvertes tiennent,
    // mais plus personne ne peut entrer ni revenir tant qu'il ne s'est pas réinscrit
    peer.on('disconnected', () => this._keepRegistered());
    peer.on('error', (error) => {
      if (!this.closed) console.warn('Salon en ligne :', error?.type, error?.message);
    });
    this._stopPageHide = closeOnPageHide(this);
  }

  _adopt(conn) {
    const id = conn.connectionId;
    this.links.set(id, conn);
    let joined = false;
    const join = () => {
      if (joined || this.closed) return;
      joined = true;
      this._emit('join', id);
    };
    const leave = () => {
      if (!this.links.delete(id) || this.closed) return;
      this._emit('leave', id);
    };
    conn.on('data', (data) => { if (!this.closed) this._emit('message', id, data); });
    conn.on('open', join);
    conn.on('close', leave);
    conn.on('error', leave);
    if (conn.open) join();
  }

  _keepRegistered() {
    if (this.closed || this._brokerTimer) return;
    this._brokerTimer = setInterval(() => {
      if (this.closed || this.peer.destroyed || !this.peer.disconnected) {
        clearInterval(this._brokerTimer);
        this._brokerTimer = null;
        return;
      }
      try { this.peer.reconnect(); } catch { /* on réessaiera */ }
    }, TIMEOUTS.brokerRetry);
  }

  send(to, message) {
    const conn = this.links.get(to);
    if (conn?.open) conn.send(message);
  }

  broadcast(message) {
    for (const conn of this.links.values()) if (conn.open) conn.send(message);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this._brokerTimer);
    this._stopPageHide();
    for (const conn of this.links.values()) {
      try { conn.close(); } catch { /* déjà fermée */ }
    }
    this.links.clear();
    try { this.peer.destroy(); } catch { /* déjà détruit */ }
  }
}

// === Invité ===

// Une liaison vers le salon `code`, rendue tout de suite : elle s'ouvre en arrière-plan. Ce qui est
// envoyé avant est gardé (une seule fois s'il est répété, comme les demandes de place) et part à
// l'ouverture. En cas d'échec, `failure` dit pourquoi, et le départ de l'hôte est annoncé.
export function joinRoom(code, { Peer = null } = {}) {
  return new PeerGuest(code, Peer);
}

class PeerGuest extends Transport {
  constructor(code, PeerClass) {
    super();
    this.code = code;
    this.failure = null;
    this.closed = false;
    this.open = false;
    this.peer = null;
    this.conn = null;
    this._pending = [];
    this._timer = null;
    this._stopPageHide = closeOnPageHide(this);
    this._start(PeerClass);
  }

  async _start(PeerClass) {
    let Peer = PeerClass;
    if (!Peer) {
      try {
        Peer = await loadPeerJS();
      } catch {
        return this._fail('load');
      }
    }
    if (this.closed) return;
    const peer = this.peer = new Peer(peerOptions());
    this._timer = setTimeout(() => this._fail('broker-timeout'), TIMEOUTS.broker);
    // Avant l'ouverture, une erreur du Peer fait échouer la liaison. Après, la liaison directe
    // n'a plus besoin du courtier : on ne l'abandonne que si elle se ferme elle-même.
    peer.on('error', (error) => { if (!this.open) this._fail(error?.type || 'unknown'); });
    peer.on('open', () => {
      if (this.closed) return;
      clearTimeout(this._timer);
      this._timer = setTimeout(() => this._fail('link-timeout'), TIMEOUTS.link);
      const conn = this.conn = peer.connect(roomPeerId(this.code), { reliable: true });
      conn.on('open', () => {
        if (this.closed) return;
        clearTimeout(this._timer);
        this.open = true;
        const pending = this._pending;
        this._pending = [];
        for (const { message } of pending) conn.send(message);
      });
      conn.on('data', (data) => { if (!this.closed) this._emit('message', 'host', data); });
      conn.on('close', () => this._fail('closed'));
      conn.on('error', error => this._fail(error?.type || 'closed'));
    });
  }

  _fail(type) {
    if (this.closed) return;
    this.failure = this.open ? 'closed' : type;
    this.close();
    this._emit('leave', 'host');
  }

  send(_to, message) {
    if (this.closed) return;
    if (this.open) {
      this.conn.send(message);
      return;
    }
    const text = JSON.stringify(message);
    if (!this._pending.some(p => p.text === text)) this._pending.push({ text, message });
  }

  broadcast(message) {
    this.send('host', message);
  }

  // Fermée de ce côté : pas d'annonce de départ (c'est nous qui partons)
  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this._timer);
    this._stopPageHide();
    this._pending = [];
    try { this.conn?.close(); } catch { /* déjà fermée */ }
    try { this.peer?.destroy(); } catch { /* déjà détruit */ }
  }
}
