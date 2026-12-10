// Gains versés par une case : le moteur les signale à l'écran (des pièces jaillissent de la case
// vers le joueur), et le chef d'orchestre réunit ceux qui arrivent ensemble.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { Game } from '../js/engine/game.js';
import { RULES } from '../js/engine/config.js';
import { mergeGains } from '../js/controller.js';

const boards = JSON.parse(readFileSync(fileURLToPath(new URL('../boards.json', import.meta.url)), 'utf8'));
const newGame = () => new Game({ boardEntry: boards['Clé'], boardName: 'Clé', players: [{ name: 'A' }, { name: 'B' }], gpGoal: 7500, seed: 3 });
const gainsOf = game => game.takeEvents().filter(e => e.type === 'gain');

test('une case qui paie le signale, avec la case d\'où jaillissent les pièces', () => {
  const game = newGame();
  const player = game.players[0];
  game.takeEvents();

  const checkpoint = game.tiles.find(t => t.type.startsWith('checkpoint'));
  player.position = checkpoint.id;
  game._visitCheckpoint(player, checkpoint);
  assert.deepEqual(gainsOf(game), [{ type: 'gain', playerId: player.id, amount: RULES.checkpointBonus, tileId: checkpoint.id }]);

  // Passage au Départ avec tous les checkpoints : le passage et le bonus de tour viennent du Départ
  Object.assign(player.checkpoints, { red: true, blue: true, yellow: true, green: true });
  player.position = game.startTileId;
  game._reachStart(player, false);
  const atStart = gainsOf(game);
  assert.deepEqual(atStart.map(g => [g.amount, g.tileId]), [[RULES.startPassBonus, game.startTileId], [RULES.lapBonus, game.startTileId]]);
  assert.deepEqual(mergeGains(atStart), [{ playerId: player.id, tileId: game.startTileId, amount: RULES.startPassBonus + RULES.lapBonus }]);

  // Des dégâts ne font pas jaillir de pièces
  game._applyDamagePenalty(player);
  assert.deepEqual(gainsOf(game), []);
});

test('mergeGains réunit les gains d\'un même joueur sur une même case, et seulement eux', () => {
  const events = [
    { type: 'log', message: 'ligne de journal' },
    { type: 'gain', playerId: 0, amount: 100, tileId: 5 },
    { type: 'gain', playerId: 1, amount: 300, tileId: 5 },
    { type: 'gain', playerId: 0, amount: 500, tileId: 5 },
    { type: 'gain', playerId: 0, amount: 300, tileId: 9 },
  ];
  assert.deepEqual(mergeGains(events), [
    { playerId: 0, tileId: 5, amount: 600 },
    { playerId: 1, tileId: 5, amount: 300 },
    { playerId: 0, tileId: 9, amount: 300 },
  ]);
  assert.deepEqual(events[1], { type: 'gain', playerId: 0, amount: 100, tileId: 5 }, 'les signaux reçus ne sont pas modifiés');
});
