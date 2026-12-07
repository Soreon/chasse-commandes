// Synchronisation d'une partie en ligne : ce que l'arbitre et chaque poste font de la même façon.
// Module pur (ni DOM ni réseau) : sert à l'arbitre, aux postes et aux tests.
//
// Principe : chaque poste fait tourner son propre moteur. Seuls circulent la mise en place de la
// partie (plateau, joueurs, graine) et la liste des choix, chacun accompagné de l'état du hasard
// au moment où il a été fait : l'IA consomme du hasard pour décider, et le poste qui ne la fait
// pas tourner doit retrouver le même état. Deux moteurs identiques qui reçoivent la même liste
// passent par les mêmes états ; on le vérifie à chaque début de tour par une empreinte.
//
// Les tours sont numérotés par un compteur propre (0 pour le premier début de tour, puis un de
// plus à chaque joueur qui commence le sien) : `game.turnNumber` compte les manches, et plusieurs
// débuts de tour partagent le même.

import { Game } from '../engine/game.js';
import { decide } from '../engine/ai.js';
import { RULES } from '../engine/config.js';

// Version des échanges : deux postes qui ne parlent pas la même ne peuvent pas jouer ensemble
export const PROTOCOL = 1;

// Signe de vie : chacun en envoie un à ce rythme, et s'inquiète au-delà de SILENCE_MS sans nouvelles
export const HEARTBEAT_MS = 3000;
export const SILENCE_MS = 12000;

const clone = value => JSON.parse(JSON.stringify(value));

// Un choix tel qu'il voyage : du JSON pur. `undefined` (pas de choix) devient null.
export function toWire(value) {
  return value === undefined ? null : clone(value);
}

// Un choix tel que le moteur le reçoit, en copie neuve : le moteur ne partage rien avec la liste.
export function fromWire(value) {
  return value === null || value === undefined ? undefined : clone(value);
}

// Applique un choix de la liste { n, v, r } : numéro, valeur transmise, état du hasard
export function applyChoice(game, choice) {
  game.rng.setState(choice.r);
  return game.resume(fromWire(choice.v));
}

// Empreinte courte d'un texte (cyrb53) : sert à comparer des états, pas à les protéger
export function hashText(text) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

// Empreinte de l'état complet de la partie (celui que le journal note en début de tour)
export function stateHash(game) {
  return hashText(JSON.stringify(game.snapshot()));
}

// Partie neuve à partir de sa mise en place, sans la démarrer
export function newGame(setup, { journal = false } = {}) {
  const game = new Game(clone(setup));
  game.journal.enabled = journal;
  return game;
}

// Recrée une partie à partir de sa mise en place et des choix connus, sans rien montrer.
//   untilTurn  s'arrêter au début de ce tour (effet 'turnStart' en attente) ; sinon, aller jusqu'à
//              la première décision que personne n'a encore prise
//   hashes     empreintes attendues { tour: empreinte } : la première différence est signalée
//   journal    tenir le journal détaillé (partie affichée) ou non (arbitre)
// La fin de partie arrête aussi la reconstruction, effet 'gameOver' en attente.
// -> { game, n, turnIndex, hashes, mismatch }
//   n          nombre de choix consommés
//   turnIndex  numéro que portera le prochain début de tour traité
//   hashes     empreintes des débuts de tour traversés
//   mismatch   premier tour dont l'empreinte diffère de celle attendue, ou null
export function rebuild(setup, choices, { untilTurn = null, hashes: expected = null, journal = false } = {}) {
  const game = newGame(setup, { journal });
  game.start();
  const hashes = {};
  let n = 0;
  let turnIndex = 0;
  let mismatch = null;

  while (game.pending) {
    const request = game.pending;
    if (request.kind === 'effect') {
      if (request.type === 'gameOver') break;
      if (request.type === 'turnStart') {
        const hash = stateHash(game);
        hashes[turnIndex] = hash;
        if (mismatch === null && expected && expected[turnIndex] !== undefined && expected[turnIndex] !== hash) {
          mismatch = turnIndex;
        }
        if (untilTurn !== null && turnIndex >= untilTurn) break;
        turnIndex++;
      }
      game.resume();
    } else {
      if (n >= choices.length || !choices[n]) break;
      applyChoice(game, choices[n++]);
    }
    // Rien de tout cela n'est à montrer : seule compte la suite
    game.events.length = 0;
  }
  return { game, n, turnIndex, hashes, mismatch };
}

// Empreinte du comportement du moteur : une courte partie entre IA sur un plateau donné, avec une
// graine fixe. Deux postes qui obtiennent la même empreinte sur le même plateau ont toutes les
// chances de jouer exactement la même partie ; une différence signale deux versions du jeu.
// Une modification qui ne touche que l'affichage ne change pas l'empreinte.
// Coût : ~85 ms sur un PC pour 10 manches (c'est l'IA qui coûte), plusieurs fois plus sur un
// téléphone. À calculer une seule fois, en ouvrant le menu en ligne, pas au chargement de la page.
export function engineFingerprint({ boardEntry, boardName = '' }, { turns = 10 } = {}) {
  const game = newGame({
    boardEntry,
    boardName,
    gpGoal: 7500,
    seed: 20261207,
    players: [{ name: 'A', isHuman: false }, { name: 'B', isHuman: false }, { name: 'C', isHuman: false }],
  });
  game.start();
  while (game.pending && game.turnNumber <= turns) {
    const request = game.pending;
    game.resume(request.kind === 'decision' ? decide(game, request) : undefined);
    game.events.length = 0;
  }
  return hashText(JSON.stringify({ protocol: PROTOCOL, rules: RULES, state: game.snapshot() }));
}
