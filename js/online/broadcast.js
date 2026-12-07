// Deux onglets (ou plus) du même navigateur reliés sans réseau, par un BroadcastChannel. Sert à
// essayer le jeu en ligne seul sur son ordinateur. Même interface que les autres transports
// (voir transport.js). Les messages d'un même onglet arrivent dans l'ordre où il les a envoyés.
//
// Enveloppe : { kind, from, to, body }
//   kind  'hello' (un poste arrive), 'bye' (il s'en va, ou l'hôte), 'host-up' (un hôte démarre
//         ou redémarre : les postes déjà là doivent se reconnecter), 'msg'
//   to    identifiant du destinataire, 'host', ou '*'

import { Transport } from './transport.js';

const randomId = () => Math.random().toString(36).slice(2, 10);

export function broadcastHost(channelName) {
  return new BroadcastHost(channelName);
}

export function broadcastClient(channelName) {
  return new BroadcastClient(channelName);
}

class BroadcastEnd extends Transport {
  constructor(channelName, id) {
    super();
    this.id = id;
    this.channel = new BroadcastChannel(channelName);
    this.channel.onmessage = ({ data }) => {
      if (data && (data.to === this.id || data.to === '*') && data.from !== this.id) this._receive(data);
    };
    // Onglet fermé ou rechargé : on prévient, sans compter dessus (le silence fera le reste)
    this._onPageHide = () => this.close();
    window.addEventListener('pagehide', this._onPageHide);
  }

  _post(kind, to, body = null) {
    if (this.channel) this.channel.postMessage({ kind, from: this.id, to, body });
  }

  close() {
    if (!this.channel) return;
    this._post('bye', '*');
    this.channel.close();
    this.channel = null;
    window.removeEventListener('pagehide', this._onPageHide);
  }
}

class BroadcastHost extends BroadcastEnd {
  constructor(channelName) {
    super(channelName, 'host');
    this.peers = new Set();
    this._post('host-up', '*');
  }

  _receive({ kind, from, body }) {
    if (kind === 'bye') {
      if (this.peers.delete(from)) this._emit('leave', from);
      return;
    }
    if (kind !== 'hello' && kind !== 'msg') return;
    if (!this.peers.has(from)) {
      this.peers.add(from);
      this._emit('join', from);
    }
    if (kind === 'msg') this._emit('message', from, body);
  }

  send(to, message) {
    if (this.peers.has(to)) this._post('msg', to, message);
  }

  broadcast(message) {
    for (const peer of this.peers) this.send(peer, message);
  }
}

class BroadcastClient extends BroadcastEnd {
  constructor(channelName) {
    super(channelName, randomId());
    this._post('hello', 'host');
  }

  _receive({ kind, from, body }) {
    if (from !== 'host') return;
    // L'hôte s'en va, ou repart de zéro : cette connexion-ci est finie
    if (kind === 'bye' || kind === 'host-up') {
      this._emit('leave', 'host');
      return;
    }
    if (kind === 'msg') this._emit('message', 'host', body);
  }

  send(_to, message) {
    this._post('msg', 'host', message);
  }

  broadcast(message) {
    this._post('msg', 'host', message);
  }
}
