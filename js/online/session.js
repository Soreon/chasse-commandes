// Une partie en ligne vue d'un appareil : la connexion, le poste du joueur, et chez l'hôte l'arbitre.
// Sans DOM : l'interface fournit de quoi se connecter et reçoit les événements.
//
// Chez l'hôte, l'arbitre écoute à la fois les postes distants (`remote`) et l'écran de l'hôte,
// relié par une boucle locale : l'hôte joue par le même chemin que les autres.
//
// Chez un invité, `connect()` ouvre une liaison vers l'hôte (elle peut mettre du temps à s'ouvrir :
// voir peer.js). Une fois que l'hôte a répondu, toute liaison perdue est rouverte d'elle-même
// (coupure, hôte qui recharge sa page), et aussi une liaison restée muette, car une liaison morte ne
// prévient pas toujours. Avant toute réponse, un échec est rapporté ('failed') et la session se
// ferme : un code mal tapé ne doit pas faire tourner l'appareil en rond. Sauf avec `keepTrying`,
// pour revenir dans un salon après le rechargement de la page : l'hôte peut être en train de
// recharger la sienne.

import { loopbackHub, mergeTransports } from './transport.js';
import { createReferee } from './referee.js';
import { createClient } from './client.js';
import { HEARTBEAT_MS } from './sync.js';

export const SESSION_TIMING = {
  heartbeat: HEARTBEAT_MS,
  reconnect: 4000,        // au moins tant entre deux tentatives de connexion
  answer: 25000,          // tentative abandonnée sans réponse de l'hôte (une liaison met jusqu'à 20 s à s'ouvrir)
  silentReconnect: 8000,  // hôte muet (SILENCE_MS) depuis tant de plus : on rouvre la liaison
  leaveGrace: 300,        // le temps que le dernier message parte avant de fermer
};

export function createOnlineSession({
  role,                     // 'host' ou 'guest'
  remote = null,            // hôte : transport des postes distants
  connect = null,           // invité : () => transport vers l'hôte (avec `failure` s'il échoue, voir peer.js)
  name,
  token,                    // identité de cet appareil, conservée d'une page à l'autre
  fingerprint,              // empreinte du moteur (engineFingerprint)
  restore = null,           // hôte : état noté par onSnapshot, pour reprendre après un rechargement
  keepTrying = false,       // invité : retenter même si l'hôte n'a encore jamais répondu
  onSnapshot = () => {},    // hôte : (état) à conserver
  on = {},                  // événements : lobby, start, seats, refused, hostSilent, hostLeft(raison),
                            // reconnected, failed(raison), closed, mismatch, absent, back, error
                            // (voir client.js et referee.js ; les raisons : voir failureMessage dans peer.js)
  now = () => Date.now(),
  timing: customTiming = {},
} = {}) {
  const timing = { ...SESSION_TIMING, ...customTiming };
  const emit = (name, ...args) => on[name]?.(...args);
  let referee = null;
  let closed = false;
  let link = null;              // invité : liaison en cours
  let everAnswered = false;     // l'hôte a répondu au moins une fois
  let reconnecting = false;
  let lastAttempt = 0;
  let retryTimer = null;
  let answerTimer = null;
  let silentSince = null;

  // Invité : une liaison neuve, abandonnée si l'hôte n'y répond pas
  function attempt() {
    lastAttempt = Date.now();
    link = connect();
    clearTimeout(answerTimer);
    answerTimer = setTimeout(() => linkFailed('no-answer'), timing.answer);
    return link;
  }

  let firstLink;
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
    firstLink = attempt();
  }

  // Invité : la liaison est perdue, ou n'a rien donné. On retente, sans s'emballer.
  function linkFailed(reason) {
    if (closed || role !== 'guest') return;
    clearTimeout(answerTimer);
    if (!everAnswered && !keepTrying) {
      close();
      emit('failed', reason);
      return;
    }
    reconnecting = true;
    emit('hostLeft', reason);
    clearTimeout(retryTimer);
    const wait = Math.max(0, lastAttempt + timing.reconnect - Date.now());
    retryTimer = setTimeout(() => { if (!closed) client.reconnect(attempt()); }, wait);
  }

  function answered() {
    everAnswered = true;
    clearTimeout(answerTimer);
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
    now,
    onLobby: lobby => { answered(); emit('lobby', lobby); },
    onStart: info => { answered(); emit('start', info); },
    onSeats: seats => emit('seats', seats),
    onRefused: (reason, n) => { if (n === undefined) answered(); emit('refused', reason, n); },
    onHostSilent: (silent) => {
      silentSince = silent ? now() : null;
      emit('hostSilent', silent);
    },
    onHostLeft: () => linkFailed(link?.failure || 'closed'),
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
    // Une liaison qui a marché puis s'est tue est sans doute morte sans l'avoir dit
    if (role === 'guest' && everAnswered && !reconnecting && silentSince !== null
      && now() - silentSince > timing.silentReconnect) {
      linkFailed('silence');
    }
  }, timing.heartbeat);

  function close() {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    clearTimeout(retryTimer);
    clearTimeout(answerTimer);
    client.close();
    if (referee) referee.close();
  }

  return {
    role,
    client,
    referee,
    get closed() { return closed; },
    get reconnecting() { return reconnecting; },
    // Quitter : un invité laisse d'abord sa place à l'IA, pour que la partie continue sans lui.
    // L'hôte, lui, arrête la partie pour tout le monde, et le dit.
    leave() {
      if (closed) return;
      if (role === 'guest' && client.setup) {
        client.setAutopilot(true);
        setTimeout(close, timing.leaveGrace);
      } else if (referee) {
        referee.end();
        setTimeout(close, timing.leaveGrace);
      } else {
        close();
      }
    },
    close,
  };
}
