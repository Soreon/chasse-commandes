// L'arbitre d'une partie en ligne. Tourne dans la page de l'hôte, sans affichage. Module pur.
//
// Il tient la seule liste des choix qui fasse foi, et sa propre copie de la partie, qui avance
// dès qu'un message arrive : elle ne dépend ni des animations ni de l'onglet visible. Il décide
// pour l'IA, vérifie que chaque choix reçu vient du joueur attendu, puis le diffuse à tous, auteur
// compris : un poste n'applique que ce que l'arbitre a diffusé. L'écran de l'hôte est un poste
// comme les autres, relié à l'arbitre par une boucle locale.
//
// Protocole :
//
//   poste -> arbitre   { t: 'join', name, token, protocol, fingerprint }   place, ou retour sur la sienne
//                      { t: 'choice', n, v }          réponse du joueur à la décision n
//                      { t: 'ready', round }          partie reconstruite et vérifiée : prêt à jouer
//                      { t: 'autopilot', on }         laisser l'IA jouer à sa place, ou reprendre la main
//                      { t: 'mismatch', turn }        empreinte différente en début de tour (information)
//                      { t: 'ping' }                  signe de vie, auquel l'arbitre répond aussitôt
//
//   arbitre -> poste   { t: 'lobby', you, players, info }                          salon
//                      { t: 'start', round, you, setup, options, choices, hashes, seats }   partie complète
//                      { t: 'choice', n, v, r }       choix validé, avec l'état du hasard
//                      { t: 'turn', turn, hash }      empreinte de l'état au début d'un tour
//                      { t: 'seats', seats }          présence et contrôle de chaque siège
//                      { t: 'refused', reason, n? }   refus d'une place, ou du choix n
//                      { t: 'closed' }                l'hôte arrête la partie : inutile de revenir
//                      { t: 'ping' }
//
// Un siège humain porte le numéro de son joueur dans la partie ; les joueurs IA viennent après.
// Le contrôle d'un siège (`ai`) vaut null (le joueur), 'host' (l'hôte l'a confié à l'IA, en
// général parce que le joueur ne répond plus) ou 'self' (le joueur a demandé à l'IA de jouer).
// Un siège confié par l'hôte revient à son joueur dès qu'il est de retour : au premier message
// après un silence, ou à son 'ready' après une reconnexion (il a dû d'abord se reconstruire).

import { decide } from '../engine/ai.js';
import { PLAYER_COLORS } from '../engine/player.js';
import { randomSeed } from '../engine/rng.js';
import { PROTOCOL, SILENCE_MS, toWire, fromWire, newGame, rebuild, stateHash } from './sync.js';

export const MAX_PLAYERS = PLAYER_COLORS.length;
const NAME_LENGTH = 16;
const MAX_CHOICE_SIZE = 2000;   // caractères JSON : un vrai choix en fait quelques dizaines
const SNAPSHOT_VERSION = 1;

const clone = value => JSON.parse(JSON.stringify(value));

export function createReferee({
  transport,
  fingerprint,              // empreinte du moteur de l'hôte (engineFingerprint), comparée à celle des postes
  restore = null,           // état noté par snapshot(), pour reprendre après un rechargement de la page
  now = () => Date.now(),
  onLobby = () => {},       // (players) le salon a changé
  onSeats = () => {},       // (seats) présence ou contrôle d'un siège, en partie
  onAbsent = () => {},      // (playerId, reason) 'leave' : connexion fermée ; 'silence' : plus de nouvelles
  onBack = () => {},        // (playerId) de nouveau là
  onMismatch = () => {},    // (playerId, turn) un poste a constaté un écart
  onChange = () => {},      // la liste des choix a changé : c'est le moment de noter snapshot()
  onError = () => {},       // (message) la partie ne peut plus avancer (bogue du moteur)
} = {}) {
  let seats = [];           // { token, name, peer, connected, silent, lastSeen, fingerprint, ai }
  let info = null;          // ce que l'hôte veut montrer dans le salon (plateau choisi…), opaque ici
  let round = 0;            // numéro de la partie : une revanche en commence une autre
  let setup = null;
  let options = {};         // réglages d'affichage communs, choisis par l'hôte (vitesse…)
  let choices = [];
  let hashes = {};
  let turns = 0;            // débuts de tour déjà traversés
  let game = null;
  let broken = false;

  // === Vues ===

  const lobbyPlayers = () => seats.map(s => ({
    name: s.name, connected: s.connected, silent: s.silent, versionOk: s.fingerprint === fingerprint,
  }));
  const seatsView = () => seats.map((s, playerId) => ({
    playerId, name: s.name, connected: s.connected, silent: s.silent, ai: s.ai,
  }));

  const seatOf = peer => seats.findIndex(s => s.connected && s.peer === peer);
  const aiControls = playerId => playerId >= seats.length || seats[playerId].ai !== null;

  function sendTo(seat, message) {
    if (seat.connected) transport.send(seat.peer, message);
  }

  function broadcast(message) {
    for (const seat of seats) sendTo(seat, message);
  }

  function announceLobby() {
    const players = lobbyPlayers();
    seats.forEach((seat, you) => sendTo(seat, { t: 'lobby', you, players, info }));
    onLobby(players);
  }

  function announceSeats() {
    const view = seatsView();
    broadcast({ t: 'seats', seats: view });
    onSeats(view);
  }

  const announce = () => (setup ? announceSeats() : announceLobby());

  function sendStart(seat, playerId) {
    sendTo(seat, { t: 'start', round, you: playerId, setup, options, choices, hashes, seats: seatsView() });
  }

  // === Déroulement ===

  // Fait avancer la partie jusqu'à la prochaine décision d'un joueur humain présent aux commandes
  function advance() {
    while (game && game.pending && !broken) {
      const request = game.pending;
      if (request.kind === 'effect') {
        if (request.type === 'turnStart') {
          const hash = stateHash(game);
          hashes[turns] = hash;
          broadcast({ t: 'turn', turn: turns, hash });
          turns++;
        }
        game.resume();
        game.events.length = 0;
        continue;
      }
      if (!aiControls(request.playerId)) return;

      let value;
      try {
        value = decide(game, request);
      } catch (error) {
        console.warn('L\'IA n\'a pas pu décider :', error);
        value = undefined;
      }
      // Choix par défaut si celui de l'IA fait échouer le moteur ; si même lui échoue, c'est fini
      if (!commit(value) && !commit(undefined)) {
        broken = true;
        onError('Le moteur a rencontré une erreur : la partie ne peut pas continuer.');
      }
    }
  }

  // Applique un choix à la partie de l'arbitre, puis le diffuse. L'état du hasard est noté avant :
  // c'est celui où l'IA l'a laissé en décidant. Retourne false si le moteur a levé une erreur ; la
  // partie est alors reconstruite telle qu'avant ce choix, que personne n'aura vu.
  function commit(value) {
    const choice = { n: choices.length, v: toWire(value), r: game.rng.getState() };
    try {
      game.resume(fromWire(choice.v));
      game.events.length = 0;
    } catch (error) {
      console.warn('Choix refusé par le moteur :', error);
      ({ game, turnIndex: turns } = rebuild(setup, choices));
      return false;
    }
    choices.push(choice);
    onChange();
    broadcast({ t: 'choice', ...choice });
    return true;
  }

  function receiveChoice(playerId, peer, { n, v }) {
    const request = game && game.pending;
    if (broken || !request || request.kind !== 'decision') return;
    // Choix périmé (l'IA a déjà joué pour lui), en avance, ou qui n'est pas le sien : ignoré
    if (n !== choices.length || request.playerId !== playerId || aiControls(playerId)) return;
    if (JSON.stringify(v ?? null).length > MAX_CHOICE_SIZE || !commit(fromWire(v))) {
      transport.send(peer, { t: 'refused', n, reason: 'Ce choix n\'a pas été accepté.' });
      return;
    }
    advance();
  }

  function setControl(playerId, ai) {
    const seat = seats[playerId];
    if (!setup || !seat || seat.ai === ai) return;
    seat.ai = ai;
    announceSeats();
    advance(); // si ce joueur était attendu, l'IA joue tout de suite
  }

  // === Arrivées et départs ===

  function refuse(peer, reason) {
    transport.send(peer, { t: 'refused', reason });
  }

  // Une connexion n'est pas encore un joueur : la place est attribuée sur le message 'join', qui
  // porte le jeton de l'appareil. Un appareil qui revient (coupure, page rechargée) retrouve ainsi
  // sa place au lieu d'en prendre une seconde.
  function welcome(peer, { name, token, protocol, fingerprint: theirs }) {
    if (protocol !== PROTOCOL) return refuse(peer, 'Votre version du jeu diffère de celle de l\'hôte : rechargez la page.');
    if (typeof token !== 'string' || token === '') return refuse(peer, 'Demande de place invalide.');
    const cleanName = String(name ?? '').trim().slice(0, NAME_LENGTH);

    const known = seats.findIndex(s => s.token === token);
    if (known !== -1) {
      const seat = seats[known];
      const wasAway = !seat.connected || seat.silent;
      Object.assign(seat, { peer, connected: true, silent: false, lastSeen: now(), fingerprint: theirs ?? null });
      if (!setup) {
        if (cleanName) seat.name = cleanName;
        return announceLobby();
      }
      // En partie : il reçoit tout, se reconstruit, et dira 'ready' quand il pourra jouer
      sendStart(seat, known);
      if (wasAway) onBack(known);
      return announceSeats();
    }

    if (setup) return refuse(peer, 'La partie a déjà commencé.');
    if (seats.length >= MAX_PLAYERS) return refuse(peer, 'La partie est complète.');
    seats.push({
      token, name: cleanName || `Joueur ${seats.length + 1}`, peer,
      connected: true, silent: false, lastSeen: now(), fingerprint: theirs ?? null, ai: null,
    });
    announceLobby();
  }

  transport.onLeave(peer => {
    const index = seatOf(peer);
    if (index === -1) return;
    if (!setup) {
      seats.splice(index, 1);
      return announceLobby();
    }
    // En partie, le siège reste : le retirer décalerait les numéros des joueurs
    Object.assign(seats[index], { connected: false, peer: null });
    onAbsent(index, 'leave');
    announceSeats();
  });

  transport.onMessage((peer, message) => {
    if (!message || typeof message !== 'object') return;
    if (message.t === 'join') return welcome(peer, message);

    const index = seatOf(peer);
    if (index === -1) return;
    const seat = seats[index];
    seat.lastSeen = now();
    if (seat.silent) {
      seat.silent = false;
      onBack(index);
      announce();
      // Sa connexion a tenu : il a tout reçu pendant son silence et peut rejouer tout de suite
      if (seat.ai === 'host') setControl(index, null);
    }

    switch (message.t) {
      case 'choice':
        return receiveChoice(index, peer, message);
      case 'ready':
        // Un siège confié à l'IA pendant l'absence revient à son joueur dès qu'il peut jouer
        if (setup && message.round === round && seat.ai === 'host') setControl(index, null);
        return;
      case 'autopilot':
        return setControl(index, message.on ? 'self' : null);
      case 'mismatch':
        return onMismatch(index, message.turn);
      case 'ping':
        // Réponse immédiate : un onglet d'hôte en arrière-plan espace ses minuteurs (tick), pas
        // le traitement des messages. Le poste a ainsi des nouvelles de l'hôte à chaque signe de vie.
        return sendTo(seat, { t: 'ping' });
    }
  });

  // === Commandes de l'hôte ===

  function startProblem({ aiPlayers = [] } = {}) {
    if (game && !game.over) return 'Une partie est déjà en cours.';
    const present = seats.filter(s => s.connected);
    if (present.length === 0) return 'Personne dans le salon.';
    if (present.some(s => s.fingerprint !== fingerprint)) {
      return 'Un joueur n\'a pas la même version du jeu : il doit recharger la page.';
    }
    const total = present.length + aiPlayers.length;
    if (total < 2) return 'Il faut au moins deux joueurs.';
    if (total > MAX_PLAYERS) return `${MAX_PLAYERS} joueurs au plus.`;
    return null;
  }

  // Lance la partie (ou la revanche) avec les présents du salon, puis les joueurs IA nommés.
  // `options` : réglages d'affichage imposés à tous (vitesse des animations), hors du moteur.
  function start({ boardEntry, boardName = '', gpGoal = 7500, aiPlayers = [], seed = randomSeed(), options: chosen = {} }) {
    const problem = startProblem({ aiPlayers });
    if (problem) return { ok: false, reason: problem };

    const present = seats.filter(s => s.connected);
    const players = [
      ...present.map(s => ({ name: s.name, isHuman: true })),
      ...aiPlayers.map(name => ({ name: String(name).slice(0, NAME_LENGTH), isHuman: false })),
    ].map((p, i) => ({ ...p, color: PLAYER_COLORS[i] }));
    const nextSetup = clone({ boardEntry, boardName, gpGoal, seed, players });

    let fresh;
    try {
      fresh = newGame(nextSetup);
      fresh.start();
    } catch (error) {
      console.warn('Partie impossible à créer :', error);
      return { ok: false, reason: 'Ce plateau ne peut pas être joué.' };
    }

    seats = present;
    for (const seat of seats) Object.assign(seat, { ai: null, silent: false });
    setup = nextSetup;
    options = clone(chosen);
    game = fresh;
    round++;
    choices = [];
    hashes = {};
    turns = 0;
    broken = false;

    // La partie part vide ; les premiers choix de l'IA et empreintes suivent, dans l'ordre
    seats.forEach((seat, playerId) => sendStart(seat, playerId));
    onChange();
    advance();
    return { ok: true };
  }

  // Signe de vie : à appeler toutes les HEARTBEAT_MS. Repère aussi les joueurs muets.
  function tick() {
    const t = now();
    let changed = false;
    seats.forEach((seat, index) => {
      if (seat.connected && !seat.silent && t - seat.lastSeen > SILENCE_MS) {
        seat.silent = true;
        changed = true;
        onAbsent(index, 'silence');
      }
    });
    broadcast({ t: 'ping' });
    if (changed) announce();
  }

  // Tout ce qu'il faut pour reprendre la partie si la page de l'hôte est rechargée
  function snapshot() {
    return clone({
      version: SNAPSHOT_VERSION, round, setup, options, choices, info,
      seats: seats.map(s => ({ token: s.token, name: s.name, ai: s.ai })),
    });
  }

  if (restore && restore.version === SNAPSHOT_VERSION) {
    ({ round, setup, choices, info } = clone(restore));
    options = clone(restore.options || {});
    seats = restore.seats.map(s => ({
      ...s, peer: null, connected: false, silent: false, lastSeen: 0, fingerprint: null,
    }));
    if (setup) {
      ({ game, turnIndex: turns, hashes } = rebuild(setup, choices));
      advance();
    }
  }

  return {
    get round() { return round; },
    get game() { return game; },
    get setup() { return setup; },
    get choices() { return choices; },
    get seats() { return seatsView(); },
    get players() { return lobbyPlayers(); },
    get broken() { return broken; },

    startProblem,
    start,
    takeOver: playerId => setControl(playerId, 'host'),
    handBack: playerId => setControl(playerId, null),
    setInfo(next) {
      info = next === undefined ? null : clone(next);
      if (!setup) announceLobby();
    },
    tick,
    snapshot,
    // L'hôte arrête : les postes ne chercheront pas à se reconnecter (une coupure, elle, ne prévient pas)
    end() { broadcast({ t: 'closed' }); },
    close() { transport.close(); },
  };
}
