// Une partie en ligne vue d'un appareil : la connexion, le poste du joueur, et chez l'hôte l'arbitre.
// Sans DOM : l'interface fournit de quoi se connecter et reçoit les événements.
//
// Chez l'hôte, l'arbitre écoute à la fois les postes distants (`remote`) et l'écran de l'hôte,
// relié par une boucle locale : l'hôte joue par le même chemin que les autres.
// Chez un invité, `connect()` ouvre une connexion vers l'hôte ; elle est rouverte d'elle-même
// si elle se ferme (coupure, hôte qui recharge sa page).

import { loopbackHub, mergeTransports } from './transport.js';
import { createReferee } from './referee.js';
import { createClient } from './client.js';
import { HEARTBEAT_MS } from './sync.js';

const RECONNECT_MS = 4000;
const LEAVE_GRACE_MS = 300; // le temps que le dernier message parte avant de fermer

export function createOnlineSession({
  role,                     // 'host' ou 'guest'
  remote = null,            // hôte : transport des postes distants
  connect = null,           // invité : () => transport vers l'hôte
  name,
  token,                    // identité de cet appareil, conservée d'une page à l'autre
  fingerprint,              // empreinte du moteur (engineFingerprint)
  restore = null,           // hôte : état noté par onSnapshot, pour reprendre après un rechargement
  onSnapshot = () => {},    // hôte : (état) à conserver
  on = {},                  // événements : lobby, start, seats, refused, hostSilent, hostLeft,
                            // reconnected, closed, mismatch, absent, back, error (voir client.js et referee.js)
} = {}) {
  const emit = (name, ...args) => on[name]?.(...args);
  let referee = null;
  let firstLink;
  let closed = false;
  let reconnecting = false;
  let retryTimer = null;

  if (role === 'host') {
    const local = loopbackHub();
    referee = createReferee({
      transport: mergeTransports(local.host, remote),
      fingerprint,
      restore,
      onChange: () => { if (referee) onSnapshot(referee.snapshot()); },
      onAbsent: (playerId, reason) => emit('absent', playerId, reason),
      onBack: playerId => emit('back', playerId),
      onMismatch: (playerId, turn) => emit('playerMismatch', playerId, turn),
      onError: message => emit('error', message),
    });
    onSnapshot(referee.snapshot());
    firstLink = local.connect();
  } else {
    firstLink = connect();
  }

  // Invité : tant que l'hôte ne répond pas à la demande de place, on retente avec une connexion neuve
  function reconnect() {
    if (closed || role !== 'guest') return;
    reconnecting = true;
    clearTimeout(retryTimer);
    client.reconnect(connect());
    retryTimer = setTimeout(() => { if (reconnecting) reconnect(); }, RECONNECT_MS);
  }

  function answered() {
    if (!reconnecting) return;
    reconnecting = false;
    clearTimeout(retryTimer);
    emit('reconnected');
  }

  const client = createClient({
    transport: firstLink,
    name,
    token,
    fingerprint,
    onLobby: lobby => { answered(); emit('lobby', lobby); },
    onStart: info => { answered(); emit('start', info); },
    onSeats: seats => emit('seats', seats),
    onRefused: (reason, n) => { if (n === undefined) answered(); emit('refused', reason, n); },
    onHostSilent: silent => emit('hostSilent', silent),
    onHostLeft: () => {
      emit('hostLeft');
      reconnect();
    },
    // Chez l'hôte, c'est son propre arbitre qui vient de l'annoncer : leave() ferme à son heure
    onClosed: () => {
      if (role === 'host') return;
      close();
      emit('closed');
    },
    onMismatch: turn => emit('mismatch', turn),
  });

  const heartbeat = setInterval(() => {
    client.tick();
    if (referee) referee.tick();
  }, HEARTBEAT_MS);

  function close() {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    clearTimeout(retryTimer);
    client.close();
    if (referee) referee.close();
  }

  return {
    role,
    client,
    referee,
    get closed() { return closed; },
    // Quitter : un invité laisse d'abord sa place à l'IA, pour que la partie continue sans lui.
    // L'hôte, lui, arrête la partie pour tout le monde, et le dit.
    leave() {
      if (closed) return;
      if (role === 'guest' && client.setup) {
        client.setAutopilot(true);
        setTimeout(close, LEAVE_GRACE_MS);
      } else if (referee) {
        referee.end();
        setTimeout(close, LEAVE_GRACE_MS);
      } else {
        close();
      }
    },
    close,
  };
}
