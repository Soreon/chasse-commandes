// Jeu en ligne sans réseau : l'arbitre et des postes simulés, reliés par la boucle locale.
// Seul le tuyau diffère de la vraie partie en ligne.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { decide } from '../js/engine/ai.js';
import { RULES } from '../js/engine/config.js';
import { loopbackHub, mergeTransports } from '../js/online/transport.js';
import { createReferee } from '../js/online/referee.js';
import { createClient, newToken } from '../js/online/client.js';
import { PROTOCOL, SILENCE_MS, rebuild, applyChoice, stateHash, engineFingerprint, newGame } from '../js/online/sync.js';

const boards = JSON.parse(readFileSync(fileURLToPath(new URL('../boards.json', import.meta.url)), 'utf8'));
const BOARD = { boardEntry: boards.Moisson, boardName: 'Moisson' };
const FINGERPRINT = engineFingerprint(BOARD);
const GOAL = 3000; // parties courtes : une quarantaine de tours

const pause = (ms = 0) => new Promise(resolve => (ms > 0 ? setTimeout(resolve, ms) : setImmediate(resolve)));

// Livraison différée mais sans le délai minimal d'1 ms de setTimeout sous node
const newHub = () => loopbackHub({ defer: setImmediate });

async function until(condition, what, timeout = 30000) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeout) throw new Error(`Délai dépassé : ${what}`);
    await pause();
  }
}

// === Poste simulé ===
// Fait ce que fera l'interface : suit la partie arrêt par arrêt, répond « à la place du joueur »
// (l'IA, après un court délai) quand c'est à lui, vérifie chaque début de tour, et se reconstruit
// au démarrage, après un écart ou en revenant dans la partie.

function createDevice(transport, { name, token = newToken(), fingerprint = FINGERPRINT, now, onTurn = null } = {}) {
  const device = {
    name, token, game: null, n: 0, turnIndex: 0,
    asked: 0, cancelled: 0, rebuilds: 0, finished: false, frozen: false,
    lobby: null, seats: null, refusals: [], mismatches: [], syncFailure: null, hostLeft: false, hostSilent: false,
  };
  let generation = 0;
  let unfreeze = [];

  function startFrom(untilTurn) {
    const result = rebuild(client.setup, client.choices, { untilTurn, hashes: client.hashes });
    if (result.mismatch !== null) {
      device.syncFailure = result.mismatch;
      return;
    }
    device.rebuilds++;
    Object.assign(device, { game: result.game, n: result.n, turnIndex: result.turnIndex, finished: false });
    client.ready();
    run(++generation);
  }

  // Une question retirée est abandonnée pour de bon : sa réponse tardive ne touche plus à rien
  function ask(game, request) {
    device.asked++;
    const question = { withdrawn: false };
    device.question = question;
    return new Promise(resolve => {
      // Réponse plus ou moins rapide, pour varier l'ordre d'arrivée des messages
      const later = Math.random() < 0.8 ? setImmediate : callback => setTimeout(callback, 1);
      const answer = () => later(() => {
        if (!question.withdrawn) resolve(decide(game, request));
      });
      if (device.frozen) unfreeze.push(answer);
      else answer();
    });
  }

  async function run(mine) {
    const alive = () => mine === generation;
    while (alive()) {
      const game = device.game;
      const request = game.pending;
      if (!request) {
        device.finished = true;
        return;
      }
      if (request.kind === 'effect') {
        if (request.type === 'turnStart') {
          if (onTurn) onTurn(device);
          client.checkTurn(device.turnIndex++, stateHash(game));
        }
        game.resume();
        game.events.length = 0;
        continue;
      }
      const choice = await client.decide(device.n, request, {
        ask: r => ask(game, r),
        cancel: () => {
          device.cancelled++;
          device.question.withdrawn = true;
        },
      });
      if (!alive()) return;
      applyChoice(game, choice);
      game.events.length = 0;
      device.n++;
    }
  }

  const client = createClient({
    transport, name, token, fingerprint, now,
    onLobby: lobby => { device.lobby = lobby; },
    onStart: ({ newGame: fresh, conflict }) => {
      if (fresh || conflict || !device.game) startFrom(Math.max(0, client.latestTurn));
      else client.ready();
    },
    onSeats: seats => { device.seats = seats; },
    onRefused: (reason, n) => { device.refusals.push({ reason, n }); },
    onMismatch: turn => {
      device.mismatches.push(turn);
      startFrom(client.latestTurn);
    },
    onHostLeft: () => { device.hostLeft = true; },
    onHostSilent: silent => { device.hostSilent = silent; },
  });

  device.client = client;
  device.freeze = () => { device.frozen = true; };
  device.thaw = () => {
    device.frozen = false;
    unfreeze.splice(0).forEach(answer => answer());
  };
  return device;
}

// Salon de `humans` postes, partie lancée
async function playingRoom({ humans = 2, aiPlayers = ['Margot'], seed = 7, now, referee: options = {}, devices: deviceOptions = [] } = {}) {
  const hub = newHub();
  const events = [];
  const referee = createReferee({
    transport: hub.host, fingerprint: FINGERPRINT, now,
    onAbsent: (id, reason) => events.push(['absent', id, reason]),
    onBack: id => events.push(['back', id]),
    onMismatch: (id, turn) => events.push(['mismatch', id, turn]),
    ...options,
  });
  const devices = [];
  for (let i = 0; i < humans; i++) {
    const { wrap = transport => transport, ...options } = deviceOptions[i] || {};
    devices.push(createDevice(wrap(hub.connect()), { name: `Joueur ${i + 1}`, now, ...options }));
    // Un par un : l'ordre d'arrivée fixe les numéros des joueurs
    await until(() => referee.players.length === i + 1, 'arrivée au salon');
  }
  const started = referee.start({ ...BOARD, gpGoal: GOAL, aiPlayers, seed, options: { speed: 2 } });
  assert.ok(started.ok, started.reason);
  return { hub, referee, devices, events };
}

// Tous les postes ont fini, et sur exactement la même partie que l'arbitre
async function bothEndsMatch(referee, devices) {
  await until(() => referee.game.over && devices.every(d => d.finished), 'fin de partie');
  const expected = stateHash(referee.game);
  for (const device of devices) {
    assert.equal(stateHash(device.game), expected, `${device.name} n'a pas joué la même partie`);
    assert.equal(device.game.winnerId, referee.game.winnerId);
    assert.equal(device.n, referee.choices.length);
  }
}

const closeAll = (referee, devices) => {
  for (const d of devices) d.client.close();
  referee.close();
};

// === Synchronisation ===

test('rebuild s\'arrête au début du tour demandé, et la suite redonne la même fin', () => {
  // Une partie complète entre IA, notée comme le ferait l'arbitre
  const setup = { ...BOARD, gpGoal: GOAL, seed: 3, players: [{ name: 'A' }, { name: 'B' }, { name: 'C' }] };
  const game = newGame(setup);
  game.start();
  const choices = [];
  while (game.pending) {
    const request = game.pending;
    if (request.kind === 'decision') {
      const value = decide(game, request);
      choices.push({ n: choices.length, v: value === undefined ? null : JSON.parse(JSON.stringify(value)), r: game.rng.getState() });
      game.resume(value);
    } else {
      game.resume();
    }
  }

  const full = rebuild(setup, choices);
  assert.equal(full.n, choices.length);
  assert.equal(full.game.pending.type, 'gameOver');

  const partial = rebuild(setup, choices, { untilTurn: 10, hashes: full.hashes });
  assert.equal(partial.mismatch, null);
  assert.equal(partial.game.pending.type, 'turnStart');
  assert.equal(partial.turnIndex, 10);
  assert.equal(partial.hashes[10], full.hashes[10]);

  // La suite, choix après choix
  const rest = partial.game;
  let n = partial.n;
  while (rest.pending) {
    if (rest.pending.kind === 'decision') applyChoice(rest, choices[n++]);
    else rest.resume();
  }
  game.events.length = 0;
  assert.equal(stateHash(rest), stateHash(game));

  // Une empreinte attendue différente est signalée au bon tour
  const altered = { ...full.hashes, 4: 'autre' };
  assert.equal(rebuild(setup, choices, { hashes: altered }).mismatch, 4);
});

test('l\'empreinte du moteur est stable, et change avec les règles', () => {
  assert.equal(engineFingerprint(BOARD), FINGERPRINT);
  const saved = RULES.startingGP;
  try {
    RULES.startingGP = saved + 100;
    assert.notEqual(engineFingerprint(BOARD), FINGERPRINT);
  } finally {
    RULES.startingGP = saved;
  }
});

// === Parties complètes ===

test('deux postes et une IA jouent exactement la même partie que l\'arbitre', async () => {
  const { referee, devices } = await playingRoom({ humans: 2, aiPlayers: ['Margot'] });
  await bothEndsMatch(referee, devices);
  for (const device of devices) {
    assert.deepEqual(device.client.options, { speed: 2 }, "réglages de l'hôte reçus");
    assert.ok(device.asked > 10, `${device.name} n'a presque jamais eu la main`);
    assert.deepEqual(device.mismatches, []);
  }
  closeAll(referee, devices);
});

test('trois postes, aucune IA', async () => {
  const { referee, devices } = await playingRoom({ humans: 3, aiPlayers: [], seed: 11 });
  await bothEndsMatch(referee, devices);
  closeAll(referee, devices);
});

test('l\'écran de l\'hôte (boucle locale) et un poste distant passent par la même porte', async () => {
  const local = newHub();
  const remote = newHub();
  const referee = createReferee({ transport: mergeTransports(local.host, remote.host), fingerprint: FINGERPRINT });
  const host = createDevice(local.connect(), { name: 'Hôte' });
  await until(() => referee.players.length === 1, 'hôte au salon');
  const guest = createDevice(remote.connect(), { name: 'Invité' });
  await until(() => referee.players.length === 2, 'invité au salon');

  assert.ok(referee.start({ ...BOARD, gpGoal: GOAL, aiPlayers: ['Basile'], seed: 5 }).ok);
  await bothEndsMatch(referee, [host, guest]);
  assert.equal(host.game.players[0].name, 'Hôte');
  closeAll(referee, [host, guest]);
});

test('la revanche repart avec les mêmes joueurs', async () => {
  const { referee, devices } = await playingRoom({ humans: 2, aiPlayers: ['Margot'], seed: 2 });
  await bothEndsMatch(referee, devices);
  assert.ok(referee.start({ ...BOARD, gpGoal: GOAL, aiPlayers: ['Margot'], seed: 9 }).ok);
  assert.equal(referee.round, 2);
  await until(() => devices.every(d => d.game.over === false || d.finished === false), 'nouvelle partie reçue');
  await bothEndsMatch(referee, devices);
  closeAll(referee, devices);
});

// === Salon ===

test('salon : un même appareil n\'a qu\'une place et peut changer de nom ; complet ; trop tard', async () => {
  const hub = newHub();
  const referee = createReferee({ transport: hub.host, fingerprint: FINGERPRINT });
  const token = newToken();
  const first = createDevice(hub.connect(), { name: 'Ana', token });
  await until(() => referee.players.length === 1, 'première arrivée');

  // Le même appareil ouvre une seconde connexion (nouveau clic sur « Rejoindre ») sous un autre nom
  const again = createDevice(hub.connect(), { name: 'Anaïs', token });
  await until(() => referee.players[0].name === 'Anaïs', 'renommage');
  assert.equal(referee.players.length, 1);

  const others = [createDevice(hub.connect(), { name: 'Bo' }), createDevice(hub.connect(), { name: 'Cy' })];
  await until(() => referee.players.length === 3, 'salon plein');
  const late = createDevice(hub.connect(), { name: 'Dan' });
  await until(() => late.refusals.length === 1, 'refus');
  assert.match(late.refusals[0].reason, /complète/);

  assert.ok(referee.start({ ...BOARD, gpGoal: GOAL, seed: 1 }).ok);
  const tooLate = createDevice(hub.connect(), { name: 'Eve' });
  await until(() => tooLate.refusals.length === 1, 'refus en partie');
  assert.match(tooLate.refusals[0].reason, /déjà commencé/);

  closeAll(referee, [first, again, ...others, late, tooLate]);
});

test('salon : une version différente du jeu empêche de lancer la partie', async () => {
  const hub = newHub();
  const referee = createReferee({ transport: hub.host, fingerprint: FINGERPRINT });
  const ok = createDevice(hub.connect(), { name: 'À jour' });
  const old = createDevice(hub.connect(), { name: 'Ancien', fingerprint: 'autre-version' });
  await until(() => old.lobby && old.lobby.players.length === 2, 'salon');

  assert.equal(old.lobby.players[old.lobby.you].versionOk, false);
  assert.equal(referee.players.filter(p => p.versionOk).length, 1);
  const attempt = referee.start({ ...BOARD, gpGoal: GOAL });
  assert.equal(attempt.ok, false);
  assert.match(attempt.reason, /version/);

  // Un poste qui ne parle pas le même protocole est refusé d'emblée
  const raw = hub.connect();
  const replies = [];
  raw.onMessage((_, message) => replies.push(message));
  raw.broadcast({ t: 'join', name: 'Vieux', token: newToken(), protocol: PROTOCOL - 1, fingerprint: FINGERPRINT });
  await until(() => replies.length === 1, 'refus du protocole');
  assert.equal(replies[0].t, 'refused');

  raw.close();
  closeAll(referee, [ok, old]);
});

// === Choix douteux ===

test('un choix périmé, en avance ou d\'un autre joueur est ignoré', async () => {
  const hub = newHub();
  const referee = createReferee({ transport: hub.host, fingerprint: FINGERPRINT });
  const honest = createDevice(hub.connect(), { name: 'Honnête' });
  await until(() => referee.players.length === 1, 'arrivée');
  // Un second joueur, sans interface : il ne fait qu'envoyer des choix au mauvais moment
  const rogue = hub.connect();
  rogue.broadcast({ t: 'join', name: 'Filou', token: newToken(), protocol: PROTOCOL, fingerprint: FINGERPRINT });
  await until(() => referee.players.length === 2, 'arrivée du filou');

  honest.freeze();
  assert.ok(referee.start({ ...BOARD, gpGoal: GOAL, seed: 4 }).ok);
  await until(() => honest.asked === 1, 'première question');
  assert.equal(referee.game.pending.playerId, 0);

  rogue.broadcast({ t: 'choice', n: 0, v: { action: 'roll' } });   // pas son tour
  rogue.broadcast({ t: 'choice', n: 7, v: { action: 'roll' } });   // en avance
  rogue.broadcast({ t: 'choice', n: -1, v: null });                // n'importe quoi
  rogue.broadcast('pas même un objet');
  await pause(20);
  assert.equal(referee.choices.length, 0);

  // Le filou ne jouera jamais : l'hôte confie sa place à l'IA, et la partie va au bout
  referee.takeOver(1);
  honest.thaw();
  await bothEndsMatch(referee, [honest]);
  rogue.close();
  closeAll(referee, [honest]);
});

test('un choix qui fait échouer le moteur est refusé, et la partie continue', async () => {
  // Une graine où le premier joueur peut jouer une main dès son premier tour
  let seed = 1;
  for (;; seed++) {
    const { game } = rebuild({ ...BOARD, gpGoal: GOAL, seed, players: [{ name: 'A', isHuman: true }, { name: 'B' }] }, []);
    if (game.pending.type === 'turn' && game.pending.hands.length > 0) break;
    assert.ok(seed < 500, 'aucune graine ne convient');
  }

  const hub = newHub();
  const referee = createReferee({ transport: hub.host, fingerprint: FINGERPRINT });
  const raw = hub.connect();
  const replies = [];
  raw.onMessage((_, message) => replies.push(message));
  raw.broadcast({ t: 'join', name: 'A', token: newToken(), protocol: PROTOCOL, fingerprint: FINGERPRINT });
  await until(() => referee.players.length === 1, 'arrivée');
  assert.ok(referee.start({ ...BOARD, gpGoal: GOAL, aiPlayers: ['B'], seed }).ok);

  // cardIds doit être une liste : un objet fait lever une erreur au moteur
  const handType = referee.game.pending.hands[0];
  const warnings = [];
  const warn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    raw.broadcast({ t: 'choice', n: 0, v: { action: 'hand', handType, cardIds: { length: 1 } } });
    await until(() => replies.some(m => m.t === 'refused'), 'refus du choix');
  } finally {
    console.warn = warn;
  }
  assert.match(warnings.join(' '), /refusé par le moteur/);
  assert.equal(replies.find(m => m.t === 'refused').n, 0);
  assert.equal(referee.choices.length, 0);
  assert.equal(referee.broken, false);
  assert.equal(referee.game.pending.type, 'turn');

  raw.broadcast({ t: 'choice', n: 0, v: { action: 'roll' } });
  await until(() => referee.choices.length > 0, 'choix accepté');
  // La partie de l'arbitre est bien vivante, et c'est celle que donne sa liste de choix
  assert.ok(referee.game.pending, 'la partie de l\'arbitre s\'est arrêtée');
  assert.equal(stateHash(referee.game), stateHash(rebuild(referee.setup, referee.choices).game));
  raw.close();
  referee.close();
});

// === Absences ===

test('un joueur muet est signalé ; l\'IA joue pour lui ; sa place lui revient quand il reparle', async () => {
  let clock = 0;
  const now = () => clock;
  const { referee, devices, events } = await playingRoom({ humans: 2, aiPlayers: ['Margot'], seed: 8, now });
  const [ana, bo] = devices;

  // Bo ne répond plus (téléphone en veille) : la partie l'attend
  bo.freeze();
  await until(() => bo.asked > 0 && referee.game.pending?.playerId === 1, 'la partie attend Bo');
  const waitingAt = referee.choices.length;

  clock += SILENCE_MS + 1000;
  ana.client.tick();               // Ana donne signe de vie, Bo non
  assert.equal(ana.hostSilent, true, 'l\'hôte se tait depuis trop longtemps');
  await pause(5);
  referee.tick();
  assert.deepEqual(events, [['absent', 1, 'silence']]);
  await pause(5);
  assert.equal(ana.hostSilent, false, 'le signe de vie de l\'hôte est arrivé');
  assert.equal(ana.seats[1].silent, true);

  // L'hôte confie sa place à l'IA : la question posée à Bo est retirée, la partie repart
  referee.takeOver(1);
  await until(() => referee.choices.length > waitingAt + 20, 'la partie continue sans Bo');
  assert.ok(bo.cancelled >= 1);
  assert.equal(referee.seats[1].ai, 'host');

  // Bo se réveille : son premier signe de vie lui rend sa place
  const askedBefore = bo.asked;
  bo.thaw();
  bo.client.tick();
  await until(() => referee.seats[1].ai === null, 'place rendue');
  assert.deepEqual(events.at(-1), ['back', 1]);
  await bothEndsMatch(referee, devices);
  assert.ok(bo.asked > askedBefore, 'Bo a rejoué après son retour');
  closeAll(referee, devices);
});

test('un poste qui recharge sa page retrouve sa place et la partie là où elle en est', async () => {
  const { hub, referee, devices, events } = await playingRoom({ humans: 2, aiPlayers: ['Margot'], seed: 12 });
  const [ana, bo] = devices;
  await until(() => referee.choices.length > 30, 'milieu de partie');

  // La page de Bo se ferme : l'hôte confie sa place à l'IA
  bo.client.close();
  await until(() => events.some(e => e[0] === 'absent'), 'départ signalé');
  assert.deepEqual(events.at(-1), ['absent', 1, 'leave']);
  referee.takeOver(1);
  await until(() => referee.choices.length > 50, 'la partie avance sans Bo');

  // Bo rouvre la page : même jeton (gardé par le navigateur), tout le reste est neuf
  const reborn = createDevice(hub.connect(), { name: 'Bo', token: bo.token });
  await until(() => referee.seats[1].ai === null, 'place rendue après reconstruction');
  assert.equal(reborn.rebuilds, 1);
  assert.ok(reborn.turnIndex > 10, 'la reconstruction est partie du tour en cours, pas du début');
  await bothEndsMatch(referee, [ana, reborn]);
  assert.ok(reborn.asked > 0);
  closeAll(referee, [ana, reborn]);
});

test('une coupure sans rechargement : le poste reprend où il en était, sans se reconstruire', async () => {
  const { hub, referee, devices } = await playingRoom({ humans: 2, aiPlayers: [], seed: 13 });
  const bo = devices[1];
  await until(() => referee.choices.length > 25, 'milieu de partie');

  bo.client.reconnect(hub.connect());
  await bothEndsMatch(referee, devices);
  assert.equal(bo.rebuilds, 1, 'seule la construction du départ');
  closeAll(referee, devices);
});

test('un choix perdu dans une coupure est renvoyé au retour', async () => {
  // Le premier choix de Bo se perd en route, comme si la connexion tombait au même instant
  let lost = null;
  const lossy = transport => {
    const send = transport.broadcast.bind(transport);
    transport.broadcast = message => {
      if (message.t === 'choice' && !lost) lost = message;
      else send(message);
    };
    return transport;
  };
  const { hub, referee, devices } = await playingRoom({ humans: 2, aiPlayers: [], seed: 17, devices: [{}, { wrap: lossy }] });
  const bo = devices[1];
  await until(() => lost !== null, 'choix de Bo perdu');
  await pause(20);
  assert.equal(referee.game.pending.playerId, 1, 'la partie attend toujours Bo');
  assert.equal(referee.choices.length, lost.n);

  bo.client.reconnect(hub.connect());
  await bothEndsMatch(referee, devices);
  assert.deepEqual(referee.choices[lost.n].v, lost.v, 'c\'est bien le choix de Bo qui a été joué');
  closeAll(referee, devices);
});

test('l\'hôte recharge sa page : la partie reprend avec les mêmes joueurs', async () => {
  let saved = null;
  let referee;
  const room = await playingRoom({
    humans: 2, aiPlayers: ['Margot'], seed: 14,
    // L'interface notera l'état à chaque changement (localStorage) ; ici, une variable
    referee: { onChange: () => { if (referee) saved = referee.snapshot(); } },
  });
  // Le premier onChange arrive pendant start(), avant que `referee` soit connu
  referee = room.referee;
  saved = referee.snapshot();
  const { devices } = room;
  await until(() => referee.choices.length > 35, 'milieu de partie');

  referee.close();
  await until(() => devices.every(d => d.hostLeft), 'les postes voient l\'hôte partir');

  const hub = newHub();
  const revived = createReferee({ transport: hub.host, fingerprint: FINGERPRINT, restore: saved });
  assert.equal(revived.round, referee.round);
  assert.deepEqual(saved.options, { speed: 2 });
  assert.equal(revived.choices.length, saved.choices.length);
  for (const device of devices) device.client.reconnect(hub.connect());

  await bothEndsMatch(revived, devices);
  closeAll(revived, devices);
});

// === Écart et pilote automatique ===

test('un écart en cours de partie est repéré, signalé à l\'hôte et réparé', async () => {
  const { referee, devices, events } = await playingRoom({
    humans: 2, aiPlayers: ['Margot'], seed: 15,
    // Le poste de Bo se trompe une fois (comme le ferait une autre version du moteur)
    devices: [{}, { onTurn: d => { if (d.turnIndex === 6 && !d.tampered) { d.tampered = true; d.game.players[0].gp += 1; } } }],
  });
  const bo = devices[1];
  await bothEndsMatch(referee, devices);
  assert.deepEqual(bo.mismatches, [6]);
  assert.equal(bo.rebuilds, 2);
  assert.ok(events.some(e => e[0] === 'mismatch' && e[1] === 1 && e[2] === 6));
  closeAll(referee, devices);
});

test('un joueur peut laisser l\'IA jouer pour lui, puis reprendre la main', async () => {
  const { referee, devices } = await playingRoom({ humans: 2, aiPlayers: [], seed: 16 });
  const [ana] = devices;
  await until(() => referee.choices.length > 10, 'début de partie');

  ana.client.setAutopilot(true);
  await until(() => referee.seats[0].ai === 'self', 'pilote automatique');
  const askedBefore = ana.asked;
  const choicesBefore = referee.choices.length;
  await until(() => referee.choices.length > choicesBefore + 20, 'la partie avance');
  assert.ok(ana.asked <= askedBefore + 1, 'Ana n\'est plus interrogée');

  ana.client.setAutopilot(false);
  await until(() => referee.seats[0].ai === null, 'reprise en main');
  await bothEndsMatch(referee, devices);
  assert.ok(ana.asked > askedBefore + 1);
  closeAll(referee, devices);
});
