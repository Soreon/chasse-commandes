// Modèle de joueur. Module pur.

import { RULES } from './config.js';

export const PLAYER_COLORS = ['#4a9eff', '#ff6b6b', '#50e890'];
// Joueurs de l'ordinateur : IA 1, IA 2… (autant que de places autour du plateau)
export const AI_NAMES = PLAYER_COLORS.map((_, i) => `IA ${i + 1}`);

export function createPlayer(id, name, isHuman, color, hand) {
  return {
    id,
    name,
    isHuman,
    color,
    gp: RULES.startingGP,   // pièces en poche (« gp » dans tout le code)
    position: 0,            // id de la case occupée
    hand,
    checkpoints: { red: false, blue: false, yellow: false, green: false },
    // États temporaires
    stunned: false,         // passe son prochain tour
    confusedTurns: 0,       // tours restants à partir au hasard aux croisements
    gpProtector: 0,         // Boucliers : pertes de pièces encore bloquées (cumulable)
    doubleTollTurns: 0,     // tours restants de péages doublés
    starTurns: 0,           // tours restants avec la Bonne étoile
    catTurns: 0,            // tours restants avec le Chat noir
    boosterPercent: RULES.boosterStart,
    lastDirection: null,    // pour interdire le demi-tour
    eliminated: false,
  };
}

// Fortune = pièces en poche + valeur des parcelles possédées
export function calculateNetWorth(player, tiles) {
  let tileValues = 0;
  for (const tile of tiles) {
    if (tile.owner === player.id) tileValues += tile.currentValue;
  }
  return player.gp + tileValues;
}

export function removeCardFromHand(player, instanceId) {
  const idx = player.hand.findIndex(c => c.instanceId === instanceId);
  return idx !== -1 ? player.hand.splice(idx, 1)[0] : null;
}

export function allCheckpointsVisited(player) {
  return Object.values(player.checkpoints).every(Boolean);
}

export function resetCheckpoints(player) {
  for (const color of Object.keys(player.checkpoints)) {
    player.checkpoints[color] = false;
  }
}
