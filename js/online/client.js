// Un poste d'une partie en ligne : l'appareil d'un joueur. Module pur (protocole dans referee.js).
//
// Le poste ne décide de rien. Il demande une place, reçoit la partie (mise en place, choix déjà
// faits, empreintes) et la suit choix après choix. Quand c'est à son joueur de décider, il lui pose
// la question et envoie la réponse à l'arbitre, puis attend comme tout le monde le choix diffusé :
// c'est lui qu'il applique, même quand c'est le sien. Si l'IA a pris la place entre-temps, c'est son
// choix qui arrive, et la question est retirée.
//
// L'interface qui s'en sert fait, pour chaque arrêt du moteur :
//   effet 'turnStart'  client.checkTurn(turnIndex++, stateHash(game)), puis l'animation éventuelle
//   décision           const choice = await client.decide(n++, request, { ask, cancel });
//                      applyChoice(game, choice)
// et reconstruit sa partie (rebuild) au démarrage, après un écart, ou quand elle est trop en retard,
// avant de dire client.ready(). Le transport doit livrer les messages dans l'ordre (voir decide).

import { PROTOCOL, SILENCE_MS, toWire } from './sync.js';

const JOIN_RETRIES_MS = [600, 1800, 4000];

// Identité d'un appareil. À conserver (sessionStorage) pour retrouver sa place après un rechargement.
export function newToken() {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

export function createClient({
  transport,
  name,
  token,
  fingerprint,              // empreinte du moteur de ce poste (engineFingerprint)
  now = () => Date.now(),
  onLobby = () => {},       // ({ you, players, info }) salon
  onStart = () => {},       // ({ round, setup, playerId, newGame, conflict }) partie reçue (début, retour)
  onSeats = () => {},       // (seats) présence et contrôle des sièges
  onRefused = () => {},     // (reason, n) place refusée (n absent), ou choix n refusé
  onHostSilent = () => {},  // (silent) l'hôte ne donne plus de nouvelles, ou de nouveau
  onHostLeft = () => {},    // la connexion avec l'hôte est fermée
  onClosed = () => {},      // l'hôte a arrêté la partie (la connexion est fermée, sans retour)
  onMismatch = () => {},    // (turn) l'état de ce poste diffère de celui de l'arbitre à ce tour
} = {}) {
  let link = null;
  let answered = false;     // l'arbitre a répondu à la demande de place
  let retries = [];
  let lastHeard = now();
  let hostSilent = false;

  let lobby = null;
  let round = 0;
  let setup = null;
  let options = {};
  let playerId = null;
  let seats = [];
  let choices = [];         // choix connus, rangés par numéro
  let hashes = {};          // empreintes de l'arbitre, par tour
  let localHashes = {};     // empreintes de ce poste, par tour

  let choiceWaiters = new Map();   // n -> [resolve]
  let refusalWaiters = new Map();  // n -> [resolve]
  let proposals = new Map();       // n -> réponse envoyée, pas encore diffusée par l'arbitre

  // === Connexion ===

  const stopRetries = () => {
    retries.forEach(clearTimeout);
    retries = [];
  };

  const joinMessage = () => ({ t: 'join', name, token, protocol: PROTOCOL, fingerprint });

  // Vers l'hôte, s'il y a encore une connexion
  const send = message => {
    if (link) link.broadcast(message);
  };

  // La demande de place est répétée tant que l'arbitre n'a pas répondu : c'est sans risque, le
  // jeton empêche qu'une seconde demande crée une seconde place.
  function askForSeat() {
    stopRetries();
    answered = false;
    send(joinMessage());
    retries = JOIN_RETRIES_MS.map(delay => setTimeout(() => {
      if (!answered) send(joinMessage());
    }, delay));
  }

  function attach(next) {
    link = next;
    lastHeard = now();
    next.onMessage((_, message) => {
      if (link === next) receive(message);
    });
    next.onLeave(() => {
      if (link === next) onHostLeft();
    });
    askForSeat();
  }

  function close() {
    stopRetries();
    const previous = link;
    link = null;
    try { previous.close(); } catch { /* déjà fermée */ }
  }

  function heardFromHost() {
    lastHeard = now();
    if (hostSilent) {
      hostSilent = false;
      onHostSilent(false);
    }
  }

  function receive(message) {
    if (!message || typeof message !== 'object') return;
    heardFromHost();
    switch (message.t) {
      case 'lobby':
        answered = true;
        stopRetries();
        lobby = message;
        return onLobby(message);
      case 'start':
        answered = true;
        stopRetries();
        return receiveStart(message);
      case 'choice':
        return learn(message);
      case 'turn':
        hashes[message.turn] = message.hash;
        return compare(message.turn);
      case 'seats':
        seats = message.seats;
        return onSeats(seats);
      case 'refused':
        if (message.n !== undefined) return refused(message.n, message.reason);
        answered = true;
        stopRetries();
        return onRefused(message.reason);
      case 'closed':
        close(); // la fermeture du lien qui suit n'est pas une coupure
        return onClosed();
    }
  }

  // === Partie ===

  function receiveStart(message) {
    const newGame = message.round !== round;
    // De retour dans la même partie : ce qu'on savait doit être le début de ce qu'on reçoit
    let conflict = false;
    if (!newGame) {
      for (let i = 0; i < choices.length && !conflict; i++) {
        if (choices[i] && JSON.stringify(choices[i]) !== JSON.stringify(message.choices[i])) conflict = true;
      }
    }

    round = message.round;
    setup = message.setup;
    options = message.options || {};
    playerId = message.you;
    seats = message.seats;
    choices = message.choices.slice();
    hashes = { ...message.hashes };
    localHashes = {};

    if (newGame || conflict) {
      // L'ancienne partie est abandonnée : ce qui l'attendait n'aura jamais de réponse
      choiceWaiters = new Map();
      refusalWaiters = new Map();
      proposals = new Map();
    } else {
      for (const n of [...choiceWaiters.keys()]) if (choices[n]) resolveChoice(n);
      // Une réponse partie juste avant la coupure a pu se perdre : on la renvoie
      for (const [n, v] of proposals) {
        if (choices[n]) proposals.delete(n);
        else send({ t: 'choice', n, v });
      }
    }
    onSeats(seats);
    onStart({ round, setup, playerId, newGame, conflict });
  }

  function learn({ n, v, r }) {
    if (!Number.isInteger(n) || n < 0) return;
    choices[n] = { n, v, r };
    proposals.delete(n);
    resolveChoice(n);
  }

  function resolveChoice(n) {
    const waiting = choiceWaiters.get(n);
    if (!waiting) return;
    choiceWaiters.delete(n);
    for (const resolve of waiting) resolve(choices[n]);
  }

  function refused(n, reason) {
    const waiting = refusalWaiters.get(n);
    refusalWaiters.delete(n);
    proposals.delete(n);
    if (waiting) for (const resolve of waiting) resolve(reason);
    onRefused(reason, n);
  }

  const waitFor = (map, n) => new Promise(resolve => {
    if (!map.has(n)) map.set(n, []);
    map.get(n).push(resolve);
  });

  // Le choix n, dès qu'il est connu : { n, v, r }
  function waitChoice(n) {
    return choices[n] ? Promise.resolve(choices[n]) : waitFor(choiceWaiters, n);
  }

  // Ce joueur est-il celui de ce poste, aux commandes (siège non confié à l'IA) ?
  function inControl(id) {
    if (id !== playerId) return false;
    const seat = seats.find(s => s.playerId === id);
    return !!seat && seat.ai === null;
  }

  // Le choix n de la partie, pour la décision `request` du moteur. Si c'est au joueur de ce poste,
  // la question lui est posée (ask -> Promise de sa réponse), puis retirée (cancel) si le choix
  // arrive d'ailleurs entre-temps. Retourne le choix diffusé par l'arbitre : { n, v, r }.
  //
  // Le contrôle du siège est lu une fois, en arrivant sur la décision. Les messages arrivent dans
  // l'ordre : un siège rendu à son joueur l'est avant que l'arbitre n'attende sa décision, et
  // l'arbitre n'attend jamais celle d'un siège tenu par l'IA, qui décide sur-le-champ.
  async function decide(n, request, { ask, cancel = () => {} }) {
    const known = waitChoice(n).then(choice => ({ choice }));
    if (!inControl(request.playerId)) return (await known).choice;

    for (;;) {
      const answer = Promise.resolve().then(() => ask(request)).then(value => ({ value }));
      let next = await Promise.race([known, answer]);
      if (next.choice) {
        cancel();
        return next.choice;
      }
      const v = toWire(next.value);
      proposals.set(n, v);
      send({ t: 'choice', n, v });

      next = await Promise.race([known, waitFor(refusalWaiters, n).then(reason => ({ reason }))]);
      if (next.choice) return next.choice;
      // Refusé : la question est reposée
    }
  }

  // Compare l'empreinte de ce poste à celle de l'arbitre, dès que les deux sont connues
  function checkTurn(turn, hash) {
    localHashes[turn] = hash;
    compare(turn);
  }

  function compare(turn) {
    const mine = localHashes[turn];
    if (mine === undefined || hashes[turn] === undefined || mine === hashes[turn]) return;
    delete localHashes[turn];
    send({ t: 'mismatch', turn });
    onMismatch(turn);
  }

  attach(transport);

  return {
    get round() { return round; },
    get setup() { return setup; },
    get options() { return options; },
    get playerId() { return playerId; },
    get seats() { return seats; },
    get lobby() { return lobby; },
    get hostSilent() { return hostSilent; },
    // Choix connus sans trou, depuis le premier : ce qu'une reconstruction peut rejouer
    get choices() {
      const list = [];
      while (choices[list.length]) list.push(choices[list.length]);
      return list;
    },
    get hashes() { return hashes; },
    // Dernier début de tour atteint par l'arbitre (-1 avant le premier)
    get latestTurn() {
      return Object.keys(hashes).reduce((max, turn) => Math.max(max, Number(turn)), -1);
    },

    decide,
    waitChoice,
    inControl,
    checkTurn,
    // À dire après s'être reconstruit et vérifié : un siège confié à l'IA pendant l'absence revient
    ready() { send({ t: 'ready', round }); },
    setAutopilot(on) { send({ t: 'autopilot', on: !!on }); },
    rename(next) {
      name = next;
      if (!setup) send(joinMessage());
    },
    // Signe de vie : à appeler toutes les HEARTBEAT_MS
    tick() {
      send({ t: 'ping' });
      if (!hostSilent && now() - lastHeard > SILENCE_MS) {
        hostSilent = true;
        onHostSilent(true);
      }
    },
    // Nouvelle connexion avec l'hôte : on redemande sa place, et la partie reprend où elle en était
    reconnect(next) {
      const previous = link;
      link = null;
      try { previous.close(); } catch { /* déjà fermée */ }
      attach(next);
    },
    close,
  };
}
