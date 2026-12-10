// Lancer de dés simulé d'avance, sans rien afficher : un moteur physique (cannon-es, passé en
// paramètre) fait tomber, rebondir et rouler les dés jusqu'à ce qu'ils s'arrêtent. Le résultat
// est la suite des positions et orientations de chaque dé, image par image, à rejouer ensuite.
//
// Le hasard du lancer (point de départ, élan, rotation) vient de `random`, jamais du hasard de la
// partie. Le nombre obtenu ne compte pas : l'affichage tourne le dessin de chaque dé dans son
// corps pour que la face finale porte le nombre tiré par le moteur de jeu (voir relabel).
//
// Sans dépendance à Three.js : ce module se teste dans Node.

export const STEP = 1 / 120;  // pas de la simulation, en secondes
const MAX_TIME = 2.4;         // un lancer qui ne s'arrête pas à temps est refait : les dés ne
                              // traînent pas
const CALM_TIME = 0.25;       // les dés doivent rester immobiles ce temps-là pour être arrêtés
const FLAT = 0.985;           // à plat : la face du dessus penche de moins de 10°

// Axes des faces d'un cube, dans l'ordre des faces de Three.js : +x, -x, +y, -y, +z, -z
export const FACE_AXES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

// Face tournée vers le haut pour une orientation (quaternion x, y, z, w) : son indice, et la
// hauteur de son axe (1 : parfaitement à plat)
export function upFace(x, y, z, w) {
  // Ligne « y » de la matrice de rotation : hauteur, une fois tourné, de chaque axe du dé
  const row = [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)];
  let index = 0;
  let height = -Infinity;
  FACE_AXES.forEach((axis, i) => {
    const h = axis[0] * row[0] + axis[1] * row[1] + axis[2] * row[2];
    if (h > height) {
      index = i;
      height = h;
    }
  });
  return { index, height };
}

// Orientation tirée au hasard, uniformément (méthode de Shoemake) : [x, y, z, w]
export function randomQuaternion(random) {
  const [u1, u2, u3] = [random(), random(), random()];
  const a = Math.sqrt(1 - u1);
  const b = Math.sqrt(u1);
  return [a * Math.sin(2 * Math.PI * u2), a * Math.cos(2 * Math.PI * u2), b * Math.sin(2 * Math.PI * u3), b * Math.cos(2 * Math.PI * u3)];
}

// Hasard entre a et b
const between = (random, a, b) => a + random() * (b - a);
// Vitesse de rotation au hasard sur chaque axe, dans un sens ou dans l'autre
const spin = (random, min, max) => [0, 0, 0].map(() => between(random, min, max) * (random() < 0.5 ? -1 : 1));

// Du ciel : les dés tombent sur la case du joueur, dans les coins libres autour de son pion.
//   center : milieu de la case { x, z } ; floorY : hauteur où se pose le pion ;
//   pawn : { x, z, radius, height } ; side : côté d'un dé
export function skyThrow({ count, center, floorY, pawn, side, reach = 0.47 }) {
  const half = side / 2;
  const halfDiagonal = half * Math.SQRT2;
  // Départ dans un coin, en diagonale du pion : assez loin de lui, assez loin des bords
  const near = (pawn.radius + halfDiagonal) / Math.SQRT2 + 0.01;
  const far = Math.max(near, reach - halfDiagonal);
  let corners = null;
  return {
    count,
    half,
    gravity: 18,
    floorY,
    // reach : bords de la case, un peu en deçà de son rebord
    walls: { minX: center.x - reach, maxX: center.x + reach, minZ: center.z - reach, maxZ: center.z + reach },
    posts: [{ x: pawn.x, z: pawn.z, radius: pawn.radius, height: 3 }],
    launch(i, random) {
      // Un coin par dé, dans un ordre tiré au hasard une fois pour tout le lancer
      if (i === 0) corners = [[1, 1], [1, -1], [-1, 1], [-1, -1]].sort(() => random() - 0.5);
      const [sx, sz] = corners[i % 4];
      return {
        position: [
          center.x + sx * between(random, near, far),
          floorY + between(random, 1.5, 2) + i * 0.2,
          center.z + sz * between(random, near, far),
        ],
        velocity: [between(random, -0.4, 0.4), -between(random, 0.5, 1.5), between(random, -0.4, 0.4)],
        spin: spin(random, 8, 16),
      };
    },
  };
}

// Au premier plan : de gros dés lancés depuis le bas de l'écran, sur un sol invisible.
//   bounds : { minX, maxX, minZ, maxZ }, partie du sol visible à l'écran (z grandit vers le bas
//   de l'écran) ; side : côté d'un dé
export function frontThrow({ count, bounds, side }) {
  const half = side / 2;
  const width = bounds.maxX - bounds.minX;
  const depth = bounds.maxZ - bounds.minZ;
  const middle = (bounds.minX + bounds.maxX) / 2;
  let offset = 0;
  return {
    count,
    half,
    gravity: 30 * side, // le même mouvement, à toute taille
    floorY: 0,
    walls: bounds,
    launch(i, random) {
      if (i === 0) offset = between(random, -0.15, 0.15) * width;
      const x = middle + offset + (i - (count - 1) / 2) * side * 1.4;
      return {
        position: [Math.max(bounds.minX + side, Math.min(bounds.maxX - side, x)), between(random, 1, 1.6) * side, bounds.maxZ - side],
        velocity: [between(random, -0.3, 0.3) * width - offset, between(random, 1.5, 3) * side, -between(random, 0.45, 0.65) * depth],
        spin: spin(random, 10, 18),
      };
    },
  };
}

// CANNON : le module cannon-es.
// options :
//   count     nombre de dés ; half : demi-côté d'un dé ; gravity : pesanteur (unités par s²)
//   floorY    hauteur du sol ; walls : { minX, maxX, minZ, maxZ }, bords qui retiennent les dés
//   posts     obstacles verticaux [{ x, z, radius, height }] (le pion, par exemple)
//   launch(i, random) → { position, velocity, spin } (tableaux de 3 nombres) : départ du dé i
//   random    source de hasard ; tries : nombre d'essais au plus ; maxTime : durée d'un lancer au plus
// Retourne { steps, time, frames, up } : `frames[i]` donne, pour le dé i et chaque pas, 7 nombres
// (position x, y, z puis quaternion x, y, z, w) ; `up[i]` est l'indice de sa face finale du dessus.
export function simulateThrow(CANNON, options) {
  const { tries = 12 } = options;
  let fallback = null;
  for (let attempt = 0; attempt < tries; attempt++) {
    const result = runOnce(CANNON, options);
    result.attempts = attempt + 1;
    if (result.settled && result.flat) return result;
    if (!fallback || (result.settled && !fallback.settled)) fallback = result;
  }
  return fallback;
}

function runOnce(CANNON, { count, half, gravity, floorY = 0, walls, posts = [], launch, random, maxTime = MAX_TIME }) {
  const world = new CANNON.World({ gravity: new CANNON.Vec3(0, -gravity, 0) });
  world.solver.iterations = 12;
  world.defaultContactMaterial.friction = 0.32;
  world.defaultContactMaterial.restitution = 0.38;

  // Sol, puis les quatre bords (un plan de cannon-es regarde vers +z : on le tourne)
  const plane = (position, euler) => {
    const body = new CANNON.Body({ type: CANNON.Body.STATIC, shape: new CANNON.Plane() });
    body.position.set(...position);
    body.quaternion.setFromEuler(...euler);
    world.addBody(body);
  };
  plane([0, floorY, 0], [-Math.PI / 2, 0, 0]);
  if (walls) {
    plane([walls.minX, floorY, 0], [0, Math.PI / 2, 0]);
    plane([walls.maxX, floorY, 0], [0, -Math.PI / 2, 0]);
    plane([0, floorY, walls.minZ], [0, 0, 0]);
    plane([0, floorY, walls.maxZ], [0, Math.PI, 0]);
  }
  for (const post of posts) {
    const body = new CANNON.Body({ type: CANNON.Body.STATIC, shape: new CANNON.Cylinder(post.radius, post.radius, post.height, 12) });
    body.position.set(post.x, floorY + post.height / 2, post.z);
    world.addBody(body);
  }

  const bodies = [];
  for (let i = 0; i < count; i++) {
    const start = launch(i, random);
    const body = new CANNON.Body({
      mass: 1,
      shape: new CANNON.Box(new CANNON.Vec3(half, half, half)),
      linearDamping: 0.08,
      angularDamping: 0.12,
    });
    body.position.set(...start.position);
    body.velocity.set(...start.velocity);
    body.angularVelocity.set(...start.spin);
    body.quaternion.set(...randomQuaternion(random));
    world.addBody(body);
    bodies.push(body);
  }

  const maxSteps = Math.round(maxTime / STEP);
  const calmSteps = Math.round(CALM_TIME / STEP);
  const frames = bodies.map(() => new Float32Array((maxSteps + 1) * 7));
  const record = (step) => {
    bodies.forEach((body, i) => {
      const { position: p, quaternion: q } = body;
      frames[i].set([p.x, p.y, p.z, q.x, q.y, q.z, q.w], step * 7);
    });
  };
  // Immobile : moins d'un cinquième de côté par seconde, et presque plus de rotation
  const slow = (2 * half * 0.2) ** 2;
  let calm = 0;
  let step = 0;
  record(0);
  while (step < maxSteps && calm < calmSteps) {
    world.step(STEP);
    step += 1;
    record(step);
    const still = bodies.every(b => b.velocity.lengthSquared() < slow && b.angularVelocity.lengthSquared() < 0.25);
    calm = still ? calm + 1 : 0;
  }

  const faces = bodies.map(({ quaternion: q }) => upFace(q.x, q.y, q.z, q.w));
  const steps = step + 1;
  return {
    steps,
    time: step * STEP,
    frames: frames.map(f => f.slice(0, steps * 7)),
    up: faces.map(f => f.index),
    settled: calm >= calmSteps,
    flat: faces.every(f => f.height >= FLAT),
  };
}
