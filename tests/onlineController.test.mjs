// Le chef d'orchestre (js/controller.js) en partie en ligne, sans navigateur : une interface
// factice, la session en ligne (js/online/session.js) et la boucle locale à la place du réseau.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { decide } from '../js/engine/ai.js';
import { GameController, onlineGame } from '../js/controller.js';
import { loopbackHub } from '../js/online/transport.js';
import { createOnlineSession } from '../js/online/session.js';
import { engineFingerprint, stateHash } from '../js/online/sync.js';

const boards = JSON.parse(readFileSync(fileURLToPath(new URL('../boards.json', import.meta.url)), 'utf8'));
const BOARD = { boardEntry: boards.Moisson, boardName: 'Moisson' };
const FINGERPRINT = engineFingerprint(BOARD);
const SPEED = 1e6; // animations instantanées

// Rien ne doit être écrit dans le stockage du navigateur : en ligne, on ne sauvegarde pas
const written = [];
globalThis.localStorage = {
  getItem: () => null,
  setItem: key => written.push(key),
  removeItem: key => written.push(`-${key}`),
};

async function until(condition, what, timeout = 30000) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeout) throw new Error(`Délai dépassé : ${what}`);
    await new Promise(resolve => setTimeout(resolve, 2));
  }
}

// Une interface factice : répond comme l'IA, note ce qu'on lui demande
function fakeUi({ moveMs = 0, onSync = null } = {}) {
  const ui = {
    asked: 0, cancelled: 0, messages: 0, replaced: [], failures: 0, victory: false, game: null, moveMs,
    sync(game) { ui.game = game; if (onSync) onSync(game); },
    log() {}, notif() {}, gain() {}, rollDice: () => Promise.resolve(),
    animateMove: () => (ui.moveMs > 0 ? new Promise(resolve => setTimeout(resolve, ui.moveMs)) : Promise.resolve()),
    animateTeleport: () => Promise.resolve(),
    animateCubeBreak: () => Promise.resolve(),
    announce: () => Promise.resolve(),
    ask(request, game) {
      ui.asked++;
      return new Promise(resolve => setImmediate(() => resolve(decide(game, request))));
    },
    cancelAsk() { ui.cancelled++; },
    showMessage() { ui.messages++; return Promise.resolve(); },
    showVictory() { ui.victory = true; },
    persistJournal() {},
    replaceGame(game, reason) { ui.replaced.push(reason); ui.game = game; },
    onlineFailure() { ui.failures++; },
  };
  return ui;
}

// Un appareil : la session en ligne, et un contrôleur lancé à chaque partie reçue (comme main.js)
function device({ role, name, hub, ui }) {
  const device = { ui, controller: null, events: [] };
  device.session = createOnlineSession({
    role, name, token: `jeton-${name}`, fingerprint: FINGERPRINT,
    remote: role === 'host' ? hub.host : null,
    connect: role === 'guest' ? () => hub.connect() : null,
    on: {
      start: ({ newGame, conflict }) => {
        const { client } = device.session;
        if (newGame || !device.controller) {
          const built = onlineGame(client);
          device.controller = new GameController(built.game, ui, {
            speed: SPEED, online: { client, n: built.n, turnIndex: built.turnIndex },
          });
          client.ready();
          device.done = device.controller.run();
        } else if (conflict) {
          device.controller.requestRebuild('conflit');
        } else {
          client.ready();
          device.controller.requestCatchUp();
        }
      },
      mismatch: () => device.controller?.requestRebuild('écart'),
      hostLeft: () => device.events.push('hostLeft'),
      closed: () => device.events.push('closed'),
    },
  });
  return device;
}

async function room({ ai = ['IA 1'], seed = 5, hostUi = fakeUi(), guestUi = fakeUi() } = {}) {
  const hub = loopbackHub({ defer: setImmediate });
  const host = device({ role: 'host', name: 'Ana', hub, ui: hostUi });
  await until(() => host.session.referee.players.length === 1, 'hôte au salon');
  const guest = device({ role: 'guest', name: 'Bo', hub, ui: guestUi });
  await until(() => host.session.referee.players.length === 2, 'invité au salon');
  const started = host.session.referee.start({ ...BOARD, gpGoal: 3000, aiPlayers: ai, seed, options: { speed: SPEED } });
  assert.ok(started.ok, started.reason);
  await until(() => host.controller && guest.controller, 'parties lancées');
  return { host, guest, referee: host.session.referee };
}

async function finished({ host, guest, referee }) {
  await until(() => host.ui.victory && guest.ui.victory, 'fin de partie sur les deux écrans');
  const expected = stateHash(referee.game);
  assert.equal(stateHash(host.controller.game), expected, 'écran de l\'hôte');
  assert.equal(stateHash(guest.controller.game), expected, 'écran de l\'invité');
  host.session.close();
  guest.session.close();
}

test('en ligne, deux écrans jouent la partie de l\'arbitre, sans rien sauvegarder', async () => {
  written.length = 0;
  const r = await room();
  await finished(r);
  assert.ok(r.host.ui.asked > 10 && r.guest.ui.asked > 10, 'chacun a eu la main');
  assert.deepEqual(r.host.ui.replaced, []);
  assert.deepEqual(r.guest.ui.replaced, []);
  assert.deepEqual(written, [], 'aucune sauvegarde ni effacement de la sauvegarde solo');
});

test('un écran en retard saute au tour en cours quand on le lui demande', async () => {
  // Bo laisse jouer l'IA, et son écran est lent : l'arbitre prend de l'avance sur lui
  const guestUi = fakeUi({ moveMs: 15 });
  const r = await room({ guestUi, seed: 6 });
  r.guest.session.client.setAutopilot(true);
  await until(() => r.referee.seats[1].ai === 'self', 'pilote automatique');
  await until(() => r.guest.session.client.latestTurn - r.guest.controller._turnIndex >= 4, 'retard de l\'invité');

  r.guest.controller.requestCatchUp();
  await until(() => guestUi.replaced.length === 1, 'rattrapage');
  assert.deepEqual(guestUi.replaced, ['retard']);
  guestUi.moveMs = 0;
  r.guest.session.client.setAutopilot(false);
  await finished(r);
});

test('l\'hôte qui quitte arrête la partie : l\'invité le sait et ne cherche pas à revenir', async () => {
  const guestUi = fakeUi({ moveMs: 5 });
  const r = await room({ guestUi, seed: 8 });
  await until(() => r.referee.choices.length > 5, 'partie entamée');
  r.host.session.leave();
  await until(() => r.guest.session.closed, 'invité prévenu');
  assert.deepEqual(r.guest.events, ['closed']);
  await new Promise(resolve => setTimeout(resolve, 500)); // l'hôte ferme sa connexion après un délai
  assert.ok(r.host.session.closed);
  assert.deepEqual(r.guest.events, ['closed'], 'pas de tentative de reconnexion');
  assert.deepEqual(r.host.events, [], 'l\'écran de l\'hôte n\'est pas prévenu par son propre arbitre');
});

test('un écran qui s\'écarte de l\'arbitre est reconstruit et finit la même partie', async () => {
  let tampered = false;
  const guestUi = fakeUi({
    onSync: (game) => {
      if (!tampered && game.turnNumber === 3) {
        tampered = true;
        game.players[0].gp += 1;
      }
    },
  });
  const r = await room({ guestUi, seed: 7 });
  await finished(r);
  assert.ok(tampered);
  assert.deepEqual(guestUi.replaced, ['écart']);
  assert.equal(guestUi.failures, 0);
});
