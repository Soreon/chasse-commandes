// Lancer de dés en 3D : les dés roulent, puis s'arrêtent sur le nombre que le moteur de jeu a déjà
// tiré avec sa graine. Le hasard de l'animation (départ, élan, rotation) vient de `random`
// (Math.random par défaut) et ne touche jamais au hasard de la partie : deux appareils voient deux
// lancers différents, mais le même résultat.
//
// Avec la physique (styles `sky` et `front`), le lancer est d'abord simulé en entier (voir
// diceThrow.js). On regarde quelle face finit en haut, puis on tourne le dessin du dé dans son
// corps pour que cette face porte le nombre tiré. Le mouvement ne change pas : seules les faces
// échangent leurs nombres, ce qui ne se voit pas.
//
// Styles :
//   sky   : les dés tombent du ciel sur la case du joueur, rebondissent et roulent autour de son
//           pion, s'arrêtent, puis sautent vers lui
//   front : de gros dés lancés au premier plan depuis le bas de l'écran, au-dessus du plateau et
//           vus sous le même angle que lui, qui filent ensuite vers le joueur
//   drawn : comme sky, mais sans physique : chute et rebonds dessinés, le dé ralentit sa rotation
//           pour se poser sur la bonne face
//
// buildDiceRoll(style, context) construit l'effet ; il se pilote par update(k), k allant de 0 à 1.

import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { FACE_VALUES, DIE_INK, faceTexture } from './diceFx.js';
import { FACE_AXES, STEP, frontThrow, simulateThrow, skyThrow } from './diceThrow.js';
import { PAWN_HEIGHT } from './pawn.js';

export const ROLL_STYLES = {
  sky: 'Du ciel, sur la case',
  front: 'Au premier plan',
  drawn: 'Du ciel, sans physique',
};

const ROLL_SHARE = 0.66;  // part de l'effet laissée au lancer, au plus : le reste montre le résultat
const OUTRO = 0.16;       // dernière part de l'effet : les dés s'en vont
const SKY_SIDE = 0.24;    // côté d'un dé sur la case (une case fait 1) : plus gros, ils ne
                          // tiennent plus à plat dans ses coins, autour du pion
const PAWN_RADIUS = 0.14; // place prise par le pion au milieu de la case (ses mains flottent un
                          // peu au-delà)

const clamp01 = v => Math.max(0, Math.min(1, v));
const easeOut = t => 1 - (1 - t) ** 2;
const UP = new THREE.Vector3(0, 1, 0);

// Dés d'un lancer : matériaux partagés, et un groupe par dé. `inner` porte le dessin : il est
// tourné dans le corps du dé pour que la face finale du dessus porte le bon nombre.
function makeDice(count, side, gradientMap) {
  const box = new THREE.BoxGeometry(1, 1, 1);
  const faces = FACE_VALUES.map(value => new THREE.MeshToonMaterial({ map: faceTexture(value), gradientMap }));
  const outline = new THREE.MeshBasicMaterial({ color: DIE_INK, side: THREE.BackSide });
  const group = new THREE.Group();
  const dice = Array.from({ length: count }, () => {
    const die = new THREE.Group();
    const inner = new THREE.Group();
    const body = new THREE.Mesh(box, faces);
    body.castShadow = true;
    const hull = new THREE.Mesh(box, outline); // contour : l'envers d'un cube un peu plus grand
    hull.scale.setScalar(1.1);
    inner.add(hull, body);
    inner.scale.setScalar(side);
    die.add(inner);
    group.add(die);
    return { die, inner };
  });
  return {
    group,
    dice,
    dispose() {
      box.dispose();
      outline.dispose();
      for (const face of faces) {
        face.map.dispose();
        face.dispose();
      }
    },
  };
}

// Rotation du dessin qui amène la face portant `value` sur l'axe `upIndex` du dé (un quart ou un
// demi-tour : le cube garde sa forme)
function relabel(value, upIndex) {
  const from = new THREE.Vector3(...FACE_AXES[FACE_VALUES.indexOf(value)]);
  const to = new THREE.Vector3(...FACE_AXES[upIndex]);
  return new THREE.Quaternion().setFromUnitVectors(from, to);
}

// Nombre lu sur la face du dessus d'un dé, d'après son orientation dans le monde
function readTop(object) {
  const q = object.getWorldQuaternion(new THREE.Quaternion());
  let best = 0;
  let height = -Infinity;
  FACE_AXES.forEach((axis, i) => {
    const h = new THREE.Vector3(...axis).applyQuaternion(q).y;
    if (h > height) {
      best = i;
      height = h;
    }
  });
  return FACE_VALUES[best];
}

// Lancer simulé, rejoué : place chaque dé à un instant donné (en secondes de simulation)
function player(result) {
  const qa = new THREE.Quaternion();
  const qb = new THREE.Quaternion();
  return (i, time, target) => {
    const f = result.frames[i];
    const s = Math.min(Math.max(time, 0) / STEP, result.steps - 1);
    const a = Math.floor(s);
    const b = Math.min(a + 1, result.steps - 1);
    const w = s - a;
    target.position.set(
      f[a * 7] + (f[b * 7] - f[a * 7]) * w,
      f[a * 7 + 1] + (f[b * 7 + 1] - f[a * 7 + 1]) * w,
      f[a * 7 + 2] + (f[b * 7 + 2] - f[a * 7 + 2]) * w,
    );
    qa.set(f[a * 7 + 3], f[a * 7 + 4], f[a * 7 + 5], f[a * 7 + 6]);
    qb.set(f[b * 7 + 3], f[b * 7 + 4], f[b * 7 + 5], f[b * 7 + 6]);
    target.quaternion.slerpQuaternions(qa, qb, w);
  };
}

// Temps de simulation montré à l'instant k : en temps réel, ou plus vite si le lancer dépasse sa part
function clockOf(result, durationMs) {
  const seconds = durationMs / 1000;
  const rate = Math.max(1, result.time / (seconds * ROLL_SHARE));
  return k => k * seconds * rate;
}

// Pion : ce qu'il faut savoir de lui pour lancer les dés sur sa case
function pawnOf(token) {
  const { mesh } = token;
  const size = mesh.scale.x;
  return {
    mesh,
    size,
    ground: token.baseY,
    top: new THREE.Vector3(mesh.position.x, token.baseY + PAWN_HEIGHT * size, mesh.position.z),
  };
}

// Fin commune aux dés posés sur la case : ils sautent ensemble vers la tête du pion et y
// disparaissent, et le pion gonfle en les recevant
function hopToPawn(dice, pawn, k) {
  const leap = clamp01((k - (1 - OUTRO)) / OUTRO);
  if (leap > 0) {
    for (const { die } of dice) {
      die.position.lerp(pawn.top, easeOut(leap));
      die.position.y += Math.sin(leap * Math.PI) * 0.3;
      die.scale.setScalar(Math.max(1 - leap * leap, 0.001));
    }
  } else {
    for (const { die } of dice) die.scale.setScalar(1);
  }
  const gulp = Math.max(0, 1 - Math.abs(k - 0.97) / 0.03);
  pawn.mesh.scale.setScalar(pawn.size * (1 + 0.15 * gulp));
}

// --- Du ciel, avec la physique ---

function buildSky({ rolls, token, center, gradientMap, durationMs, random }) {
  const pawn = pawnOf(token);
  const options = skyThrow({
    count: rolls.length,
    center,
    floorY: pawn.ground,
    pawn: { x: pawn.top.x, z: pawn.top.z, radius: PAWN_RADIUS * pawn.size, height: PAWN_HEIGHT * pawn.size },
    side: SKY_SIDE,
  });
  const result = simulateThrow(CANNON, { ...options, random });
  const made = makeDice(rolls.length, SKY_SIDE, gradientMap);
  made.dice.forEach(({ inner }, i) => inner.quaternion.copy(relabel(rolls[i], result.up[i])));
  const place = player(result);
  const clock = clockOf(result, durationMs);

  return {
    group: made.group,
    update(k) {
      const time = clock(k);
      made.dice.forEach(({ die }, i) => place(i, time, die));
      hopToPawn(made.dice, pawn, k);
    },
    // Nombres lus sur les dés une fois arrêtés (pour vérifier)
    check() {
      made.dice.forEach(({ die }, i) => place(i, result.time, die));
      made.group.updateMatrixWorld(true);
      return made.dice.map(({ inner }) => readTop(inner));
    },
    dispose() {
      made.dispose();
      pawn.mesh.scale.setScalar(pawn.size);
    },
  };
}

// --- Au premier plan : une scène à part, dessinée par-dessus le plateau ---

// Hauteur du sol invisible des dés, entre le point visé par la caméra (0) et la caméra (1) : plus
// près d'elle, les dés paraissent plus gros
const TRAY_RISE = 0.45;
const FRONT_SIZE = 0.14; // côté d'un dé, en part de la hauteur de la zone libre de l'écran

// Cap de la caméra : rotation autour de la verticale qui fait regarder un objet (son -z) dans la
// même direction qu'elle, à l'horizontale
function headingOf(camera) {
  const forward = camera.getWorldDirection(new THREE.Vector3());
  return Math.atan2(-forward.x, -forward.z);
}

// Les dés sont vus par la caméra du plateau elle-même : même perspective, même angle, même
// lumière que lui. Ils roulent sur un sol invisible et horizontal posé entre elle et le plateau, et
// sont dessinés par-dessus lui (scène à part), sans jamais traverser une case ou un pion. Ce sol
// suit la caméra si elle bouge pendant le lancer : les dés restent dans la zone libre de l'écran.
//
// view : { camera (caméra du plateau), target (point qu'elle vise), width, height (taille de la
// vue), insets (place prise par l'interface sur chaque bord, en pixels), lights ({ ambient, sun },
// lumières du plateau) }
// token : pion du joueur ; à la fin, les dés filent vers lui (facultatif)
function buildFront({ rolls, view, token, gradientMap, durationMs, random }) {
  const { camera, target, width, height, insets, lights } = view;
  camera.updateMatrixWorld();

  // Zone libre de l'écran (hors interface), un peu en retrait de ses bords, de -1 à 1
  const margin = 0.08;
  const ndc = {
    left: -1 + (2 * insets.left) / width + margin,
    right: 1 - (2 * insets.right) / width - margin,
    top: 1 - (2 * insets.top) / height - margin,
    bottom: -1 + (2 * insets.bottom) / height + margin,
  };
  const middle = new THREE.Vector2((ndc.left + ndc.right) / 2, (ndc.top + ndc.bottom) / 2);

  // Point du sol des dés vu en un point de l'écran. Un rayon qui passe au-dessus de l'horizon ne le
  // touche pas : on le rapproche du milieu de la zone libre.
  const floorY = target.y + TRAY_RISE * (camera.position.y - target.y);
  const plane = new THREE.Plane(UP, -floorY);
  const ray = new THREE.Raycaster();
  const hit = (x, y) => {
    for (let t = 0; t <= 1.001; t += 0.1) {
      ray.setFromCamera(new THREE.Vector2(x + (middle.x - x) * t, y + (middle.y - y) * t), camera);
      const point = ray.ray.intersectPlane(plane, new THREE.Vector3());
      if (point) return point;
    }
    return null;
  };
  const ahead = camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(5).add(camera.position).setY(floorY);
  const center = hit(middle.x, middle.y) || ahead;

  // Repère du sol des dés : x vers la droite de l'écran, z vers son bas
  const tray = new THREE.Group();
  tray.position.copy(center);
  tray.rotation.y = headingOf(camera);
  tray.updateMatrixWorld();
  const corner = (x, y) => tray.worldToLocal(hit(x, y) || center.clone());
  const topLeft = corner(ndc.left, ndc.top);
  const topRight = corner(ndc.right, ndc.top);
  const bottomLeft = corner(ndc.left, ndc.bottom);
  const bottomRight = corner(ndc.right, ndc.bottom);
  // La zone vue est un trapèze (plus large au loin) : on garde le plus grand rectangle qui y tient
  const bounds = {
    minX: Math.max(topLeft.x, bottomLeft.x),
    maxX: Math.min(topRight.x, bottomRight.x),
    minZ: Math.max(topLeft.z, topRight.z),
    maxZ: Math.min(bottomLeft.z, bottomRight.z),
  };

  // Taille des dés : une part de la zone libre, quelle que soit la distance de la caméra
  const distance = camera.position.distanceTo(center);
  const viewHeight = (2 * distance * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) / camera.zoom;
  const freeHeight = (height - insets.top - insets.bottom) / height;
  const freeWidth = (width - insets.left - insets.right) / width;
  const side = Math.min(FRONT_SIZE * viewHeight * freeHeight, 0.2 * viewHeight * camera.aspect * freeWidth);
  // Zone libre trop petite (téléphone couché) : les dés débordent un peu plutôt que de s'entasser
  for (const [min, max] of [['minX', 'maxX'], ['minZ', 'maxZ']]) {
    const mid = (bounds[min] + bounds[max]) / 2;
    const half = Math.max((bounds[max] - bounds[min]) / 2, 1.8 * side);
    bounds[min] = mid - half;
    bounds[max] = mid + half;
  }

  const options = frontThrow({ count: rolls.length, bounds, side });
  const result = simulateThrow(CANNON, { ...options, random });
  const made = makeDice(rolls.length, side, gradientMap);
  made.dice.forEach(({ inner }, i) => inner.quaternion.copy(relabel(rolls[i], result.up[i])));
  const place = player(result);
  const clock = clockOf(result, durationMs);

  const scene = new THREE.Scene();
  scene.add(tray);
  tray.add(made.group);
  // Sol invisible qui ne garde que l'ombre des dés
  const trayMiddle = new THREE.Vector3((bounds.minX + bounds.maxX) / 2, 0, (bounds.minZ + bounds.maxZ) / 2);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShadowMaterial({ opacity: 0.25 }));
  floor.rotation.x = -Math.PI / 2;
  floor.scale.set((bounds.maxX - bounds.minX) * 1.6, (bounds.maxZ - bounds.minZ) * 1.6, 1);
  floor.position.copy(trayMiddle);
  floor.receiveShadow = true;
  tray.add(floor);

  // Lumières : celles du plateau (couleur de l'ambiance, direction du soleil), recopiées à chaque image
  const ambient = new THREE.AmbientLight();
  const sun = new THREE.DirectionalLight();
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.bias = -0.002;
  const reach = Math.hypot(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ) / 2 + side * 2;
  Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 0.1, far: reach * 6 });
  scene.add(ambient, sun, sun.target);
  const sunWay = new THREE.Vector3();
  const lightUp = () => {
    ambient.color.copy(lights.ambient.color);
    ambient.intensity = lights.ambient.intensity;
    sun.color.copy(lights.sun.color);
    sun.intensity = lights.sun.intensity;
    sunWay.copy(lights.sun.position).sub(lights.sun.target.position).normalize();
    tray.localToWorld(sun.target.position.copy(trayMiddle));
    sun.position.copy(sun.target.position).addScaledVector(sunWay, reach * 3);
  };

  // Le sol des dés suit la caméra : même décalage et même cap relatifs qu'au départ
  const startHeading = tray.rotation.y;
  const startOffset = tray.position.clone().sub(camera.position);
  const anchor = () => {
    const turn = headingOf(camera) - startHeading;
    tray.position.copy(startOffset).applyAxisAngle(UP, turn).add(camera.position);
    tray.rotation.y = startHeading + turn;
    tray.updateMatrixWorld();
  };

  const pawnTop = new THREE.Vector3();
  const goal = new THREE.Vector3();
  let progress = 0;
  // Pose les dés à l'instant `progress` : appelée juste avant de dessiner, une fois la caméra placée
  const pose = () => {
    anchor();
    const time = clock(progress);
    const out = clamp01((progress - (1 - OUTRO)) / OUTRO);
    if (out > 0 && token) {
      pawnTop.set(token.mesh.position.x, token.baseY + PAWN_HEIGHT * token.mesh.scale.x, token.mesh.position.z);
      tray.worldToLocal(goal.copy(pawnTop));
    }
    made.dice.forEach(({ die }, i) => {
      place(i, time, die);
      // À la fin, ils filent vers le joueur en rapetissant
      if (out > 0 && token) die.position.lerp(goal, easeOut(out));
      die.scale.setScalar(Math.max(1 - out * out, 0.001));
    });
    lightUp();
  };

  return {
    overlay: { scene, camera, sync: pose },
    update(k) {
      progress = k;
    },
    check() {
      made.dice.forEach(({ die }, i) => place(i, result.time, die));
      tray.updateMatrixWorld(true);
      return made.dice.map(({ inner }) => readTop(inner));
    },
    dispose() {
      made.dispose();
      floor.geometry.dispose();
      floor.material.dispose();
      sun.shadow.map?.dispose();
    },
  };
}

// --- Du ciel, sans physique ---

// Rebonds d'un dé, en temps comptés depuis son départ : [début, fin, hauteur]. Avant, il tombe.
const LANDING = 0.3;
const BOUNCES = [[LANDING, 0.6, 0.45], [0.6, 0.82, 0.16], [0.82, 1, 0.05]];
const FALL_HEIGHT = 2.6;
const DRAWN_SHARE = 0.6;  // part de l'effet que dure la chute d'un dé, rebonds compris
const STAGGER = 0.06;     // décalage entre deux dés

function buildDrawn({ rolls, token, center, gradientMap, random }) {
  const pawn = pawnOf(token);
  const made = makeDice(rolls.length, SKY_SIDE, gradientMap);
  const rest = pawn.ground + SKY_SIDE / 2;
  const corners = [[1, 1], [1, -1], [-1, 1], [-1, -1]].sort(() => random() - 0.5);
  const plans = rolls.map((value, i) => {
    const [sx, sz] = corners[i % 4];
    const spot = new THREE.Vector3(center.x + sx * (0.25 + random() * 0.04), rest, center.z + sz * (0.25 + random() * 0.04));
    const from = spot.clone().add(new THREE.Vector3((random() - 0.5) * 0.5, 0, (random() - 0.5) * 0.5));
    // Orientation finale : la face tirée en haut, tournée au hasard autour de la verticale
    const faceUp = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(...FACE_AXES[FACE_VALUES.indexOf(value)]), UP);
    const end = new THREE.Quaternion().setFromAxisAngle(UP, random() * Math.PI * 2).multiply(faceUp);
    const axis = new THREE.Vector3(random() - 0.5, random() - 0.5, random() - 0.5).normalize();
    return { spot, from, end, axis, turns: Math.PI * (3 + random() * 3), delay: i * STAGGER };
  });
  const spin = new THREE.Quaternion();

  return {
    group: made.group,
    update(k) {
      made.dice.forEach(({ die, inner }, i) => {
        const { spot, from, end, axis, turns, delay } = plans[i];
        const t = clamp01((k - delay) / DRAWN_SHARE);
        let height = (1 - (t / LANDING) ** 2) * FALL_HEIGHT;
        let landed = LANDING;
        for (const [start, stop, peak] of BOUNCES) {
          if (t >= start) {
            height = Math.sin(clamp01((t - start) / (stop - start)) * Math.PI) * peak;
            landed = start;
          }
        }
        die.position.lerpVectors(from, spot, easeOut(t));
        die.position.y = rest + Math.max(0, height);
        // La rotation ralentit jusqu'à s'arrêter pile sur l'orientation finale
        spin.setFromAxisAngle(axis, turns * (1 - t) ** 3);
        die.quaternion.multiplyQuaternions(spin, end);
        // Le dé s'écrase un instant à chaque contact
        const squash = t >= LANDING && t < 1 ? Math.max(0, 1 - (t - landed) / 0.035) : 0;
        inner.scale.set(SKY_SIDE, SKY_SIDE * (1 - 0.25 * squash), SKY_SIDE);
        die.visible = k >= delay;
      });
      hopToPawn(made.dice, pawn, k);
    },
    check() {
      made.dice.forEach(({ die }, i) => die.quaternion.copy(plans[i].end));
      made.group.updateMatrixWorld(true);
      return made.dice.map(({ inner }) => readTop(inner));
    },
    dispose() {
      made.dispose();
      pawn.mesh.scale.setScalar(pawn.size);
    },
  };
}

// style : clé de ROLL_STYLES.
// context : { rolls (nombres tirés par le moteur), durationMs, gradientMap, random,
//   token et center (styles sky et drawn : pion du joueur et milieu de sa case { x, z }),
//   view (style front : voir buildFront ; token y sert aussi) }
// Retourne { group (à ajouter à la scène) ou overlay ({ scene, camera, sync }, à dessiner par-dessus),
//   update(k), check(), dispose() }
export function buildDiceRoll(style, context) {
  const ctx = { random: Math.random, ...context };
  if (style === 'front') return buildFront(ctx);
  if (style === 'drawn') return buildDrawn(ctx);
  return buildSky(ctx);
}
