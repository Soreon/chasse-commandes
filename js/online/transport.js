// Les tuyaux d'une partie en ligne. Tous offrent la même interface :
//
//   send(to, message)     à un pair
//   broadcast(message)    à tous les pairs (pour un poste : à l'hôte, son seul pair)
//   onMessage(callback)   callback(from, message)
//   onJoin(callback)      un pair se connecte   (côté hôte)
//   onLeave(callback)     un pair s'en va       (côté hôte comme côté poste)
//   close()
//
// - Boucle locale : des transports reliés dans la même page, sans réseau. Sert aux tests, et à
//   relier l'écran de l'hôte à l'arbitre qui tourne dans la même page.
// - Réunion : plusieurs transports vus comme un seul. L'arbitre de l'hôte écoute ainsi à la fois
//   l'écran de l'hôte (boucle locale) et les postes distants (réseau).
// Le transport réseau (peer.js, PeerJS) et celui entre deux onglets (broadcast.js) ont la même interface.
//
// Repris de Kwrkl (soreon.github.io/kwrkl, net.js).

// Rien n'est perdu avant que les rappels soient posés : un transport existe avant que l'arbitre
// ou le poste s'y abonne, et un message peut arriver dans cet intervalle.
export class Transport {
  constructor() {
    this._callbacks = { message: null, join: null, leave: null };
    this._waiting = { message: [], join: [], leave: [] };
  }

  onMessage(callback) { this._bind('message', callback); }
  onJoin(callback) { this._bind('join', callback); }
  onLeave(callback) { this._bind('leave', callback); }

  _bind(name, callback) {
    this._callbacks[name] = callback;
    const waiting = this._waiting[name];
    this._waiting[name] = [];
    for (const args of waiting) callback(...args);
  }

  _emit(name, ...args) {
    const callback = this._callbacks[name];
    if (callback) callback(...args);
    else this._waiting[name].push(args);
  }
}

// === Boucle locale ===

// Un hôte, et autant de postes qu'on en branche. Les messages sont livrés plus tard (`defer`,
// setTimeout(0) par défaut) et en copie JSON, comme sur le réseau : un code qui suppose une
// livraison immédiate, ou qui partage un objet avec l'autre bout, se trahit tout de suite.
export function loopbackHub({ defer = callback => setTimeout(callback, 0) } = {}) {
  const host = new LoopbackTransport('host', defer);
  let count = 0;
  return {
    host,
    // Branche un poste de plus. Son arrivée est annoncée en différé, après que l'appelant a posé
    // ses rappels.
    connect() {
      const id = `poste${++count}`;
      const client = new LoopbackTransport(id, defer);
      host._peers.set(id, client);
      client._peers.set('host', host);
      defer(() => host.open && client.open && host._emit('join', id));
      return client;
    },
  };
}

class LoopbackTransport extends Transport {
  constructor(id, defer) {
    super();
    this.id = id;
    this._defer = defer;
    this._peers = new Map();
    this.open = true;
  }

  send(to, message) {
    const peer = this._peers.get(to);
    if (!this.open || !peer || !peer.open) return;
    const copy = JSON.parse(JSON.stringify(message));
    this._defer(() => this.open && peer.open && peer._emit('message', this.id, copy));
  }

  broadcast(message) {
    for (const id of this._peers.keys()) this.send(id, message);
  }

  close() {
    if (!this.open) return;
    this.open = false;
    for (const peer of this._peers.values()) {
      if (peer.open) this._defer(() => peer._emit('leave', this.id));
    }
  }
}

// === Réunion ===

// Les pairs de chaque transport sont renommés « numéro:pair » pour ne jamais se confondre.
export function mergeTransports(...parts) {
  return new MergedTransport(parts);
}

class MergedTransport extends Transport {
  constructor(parts) {
    super();
    this.parts = parts;
    parts.forEach((part, index) => {
      const id = peer => `${index}:${peer}`;
      part.onMessage((from, message) => this._emit('message', id(from), message));
      part.onJoin(peer => this._emit('join', id(peer)));
      part.onLeave(peer => this._emit('leave', id(peer)));
    });
  }

  send(to, message) {
    const text = String(to);
    const cut = text.indexOf(':');
    const part = this.parts[Number(text.slice(0, cut))];
    if (part) part.send(text.slice(cut + 1), message);
  }

  broadcast(message) {
    for (const part of this.parts) part.broadcast(message);
  }

  close() {
    for (const part of this.parts) part.close();
  }
}
