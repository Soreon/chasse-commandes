// Lancer de dés (js/diceThrow.js) : lecture de la face du dessus, orientations et départs tirés au
// hasard. La simulation elle-même passe par cannon-es, chargé depuis un CDN dans le navigateur :
// elle n'est pas testée ici.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FACE_AXES, frontThrow, randomQuaternion, upFace } from '../js/diceThrow.js';

// Quaternion [x, y, z, w] d'une rotation d'angle `angle` autour d'un axe unitaire
const rotation = ([x, y, z], angle) => {
  const s = Math.sin(angle / 2);
  return [x * s, y * s, z * s, Math.cos(angle / 2)];
};

// Hasard reproductible
function seeded(seed) {
  let state = seed;
  return () => (state = (state * 16807) % 2147483647) / 2147483647;
}

test('sans rotation, la face du dessus est celle de l\'axe +y, parfaitement à plat', () => {
  const { index, height } = upFace(0, 0, 0, 1);
  assert.deepEqual(FACE_AXES[index], [0, 1, 0]);
  assert.equal(height, 1);
});

test('un quart ou un demi-tour amène une autre face sur le dessus', () => {
  // Autour de +z : l'axe +x monte
  assert.deepEqual(FACE_AXES[upFace(...rotation([0, 0, 1], Math.PI / 2)).index], [1, 0, 0]);
  // Autour de +x : l'axe -z monte
  assert.deepEqual(FACE_AXES[upFace(...rotation([1, 0, 0], Math.PI / 2)).index], [0, 0, -1]);
  // Demi-tour autour de +x : le dessous passe dessus
  assert.deepEqual(FACE_AXES[upFace(...rotation([1, 0, 0], Math.PI)).index], [0, -1, 0]);
});

test('un dé penché le dit : la hauteur de sa face du dessus baisse', () => {
  const { index, height } = upFace(...rotation([1, 0, 0], Math.PI / 6));
  assert.deepEqual(FACE_AXES[index], [0, 1, 0]);
  assert.ok(Math.abs(height - Math.cos(Math.PI / 6)) < 1e-9);
});

test('les orientations tirées au hasard sont des rotations', () => {
  const random = seeded(3);
  for (let i = 0; i < 50; i++) {
    const q = randomQuaternion(random);
    assert.ok(Math.abs(Math.hypot(...q) - 1) < 1e-9, `quaternion unitaire : ${q}`);
  }
});

test('les dés partent du bas de la zone, dans ses bords, vers le haut de l\'écran', () => {
  const bounds = { minX: -1, maxX: 1, minZ: -1.5, maxZ: 1.5 };
  const side = 0.33;
  for (const count of [1, 2, 3]) {
    const options = frontThrow({ count, bounds, side });
    assert.equal(options.half, side / 2);
    const random = seeded(7 + count);
    for (let i = 0; i < count; i++) {
      const { position: [x, y, z], velocity } = options.launch(i, random);
      assert.ok(x >= bounds.minX && x <= bounds.maxX, `x dans les bords : ${x}`);
      assert.ok(y > 0, 'au-dessus du sol');
      assert.ok(z > 0 && z <= bounds.maxZ, `en bas de la zone : ${z}`);
      assert.ok(velocity[2] < 0, 'lancé vers le haut de l\'écran');
    }
  }
});
