// Lancer de dés en 3D : de gros dés lancés depuis le bas de l'écran, au-dessus du plateau et vus
// sous le même angle que lui, s'arrêtent sur le nombre que le moteur de jeu a déjà tiré avec sa
// graine, puis filent vers le joueur.
//
// Le lancer est d'abord simulé en entier par un moteur physique (voir diceThrow.js). On regarde
// quelle face finit en haut, puis on tourne le dessin du dé dans son corps pour que cette face porte
// le nombre tiré. Le mouvement ne change pas : seules les faces échangent leurs nombres, ce qui ne se
// voit pas. Le hasard de l'animation (départ, élan, rotation) vient de `random` (Math.random par
// défaut) et ne touche jamais au hasard de la partie : deux appareils voient deux lancers
// différents, mais le même résultat.
//
// buildDiceRoll(context) construit l'effet ; il se pilote par update(k), k allant de 0 à 1, et se
// dessine par-dessus le plateau (voir Renderer3D.rollDice).

import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { FACE_VALUES, DIE_INK, faceTexture } from './diceFx.js';
import { FACE_AXES, STEP, frontThrow, simulateThrow } from './diceThrow.js';
import { PAWN_HEIGHT } from './pawn.js';

const ROLL_SHARE = 0.66;  // part de l'effet laissée au lancer, au plus : le reste montre le résultat
const OUTRO = 0.16;       // dernière part de l'effet : les dés filent vers le joueur
// Place du milieu du sol invisible des dés, entre le point visé par la caméra (0) et la caméra (1) :
// plus près d'elle, les dés paraissent plus gros
const TRAY_RISE = 0.45;
const DIE_SIZE = 0.14;    // côté d'un dé, en part de la hauteur de la zone libre de l'écran
// Les dés ne vont pas là où la caméra voit leur sol de moins haut que cet angle (voir buildFront)
const MIN_DIP = THREE.MathUtils.degToRad(10);
// Le fond du sol des dés s'arrête là où ils paraîtraient FAR fois plus petits qu'en son milieu
const FAR = 1.6;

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
  return { clock: k => k * seconds * rate, rate };
}

// Cap de la caméra : rotation autour de la verticale qui fait regarder un objet (son -z) dans la
// même direction qu'elle, à l'horizontale
function headingOf(camera) {
  const forward = camera.getWorldDirection(new THREE.Vector3());
  return Math.atan2(-forward.x, -forward.z);
}

// Les dés sont vus par la caméra du plateau elle-même : même perspective, même angle, même
// lumière que lui. Ils roulent sur un sol invisible et horizontal, en général entre elle et le
// plateau, et sont dessinés par-dessus lui (scène à part), sans jamais traverser une case ou un
// pion. Ce sol suit la caméra si elle bouge pendant le lancer : les dés restent dans la zone libre
// de l'écran.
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
  // Caméra presque à l'horizontale : vers le haut de l'écran, elle voit le sol des dés de trop bas
  // (un dé y dépasserait la hauteur de son œil, de profil). Les dés ne roulent alors que dans le bas
  // de la zone libre, jusqu'à la ligne où elle voit le sol à MIN_DIP sous l'horizontale. Le sol reste
  // horizontal : ils ont la perspective du plateau à cet endroit de l'écran.
  const ray = new THREE.Raycaster();
  const dipAt = (y) => {
    ray.setFromCamera(new THREE.Vector2((ndc.left + ndc.right) / 2, y), camera);
    return Math.asin(-ray.ray.direction.y);
  };
  let top = ndc.top;
  if (dipAt(top) < MIN_DIP) {
    // Plus haut sur l'écran, le sol se voit de plus bas : on cherche la ligne par dichotomie
    let low = ndc.bottom;
    let high = ndc.top;
    for (let i = 0; i < 24; i++) {
      const y = (low + high) / 2;
      if (dipAt(y) < MIN_DIP) high = y;
      else low = y;
    }
    top = low;
  }
  const middle = new THREE.Vector2((ndc.left + ndc.right) / 2, (top + ndc.bottom) / 2);

  // Milieu du sol des dés : vu au milieu de la zone où ils roulent, à un peu plus de la moitié de la
  // distance de la caméra au point visé. En général, il est sur le chemin de la caméra à ce point.
  // Sous une caméra rasante, le sol des dés passe sous le plateau, ce qui ne se voit pas : ils sont
  // dessinés par-dessus lui.
  ray.setFromCamera(middle, camera);
  const center = camera.position.clone().addScaledVector(ray.ray.direction, (1 - TRAY_RISE) * camera.position.distanceTo(target));

  // Repère du sol des dés : x vers la droite de l'écran, z vers son bas
  const tray = new THREE.Group();
  tray.position.copy(center);
  tray.rotation.y = headingOf(camera);
  tray.updateMatrixWorld();

  // Point du sol des dés vu en un point de l'écran. Un rayon qui passe au-dessus de l'horizon ne le
  // touche pas : on le rapproche du milieu de la zone où roulent les dés.
  const plane = new THREE.Plane(UP, -center.y);
  const hit = (x, y) => {
    for (let t = 0; t <= 1.001; t += 0.1) {
      ray.setFromCamera(new THREE.Vector2(x + (middle.x - x) * t, y + (middle.y - y) * t), camera);
      const point = ray.ray.intersectPlane(plane, new THREE.Vector3());
      if (point) return point;
    }
    return null;
  };
  const corner = (x, y) => tray.worldToLocal(hit(x, y) || center.clone());
  const topLeft = corner(ndc.left, top);
  const topRight = corner(ndc.right, top);
  const bottomLeft = corner(ndc.left, ndc.bottom);
  const bottomRight = corner(ndc.right, ndc.bottom);
  // La zone vue est un trapèze (plus large au loin) : on garde le plus grand rectangle qui y tient
  const bounds = {
    minX: Math.max(topLeft.x, bottomLeft.x),
    maxX: Math.min(topRight.x, bottomRight.x),
    minZ: Math.max(topLeft.z, topRight.z),
    maxZ: Math.min(bottomLeft.z, bottomRight.z),
  };
  // Un dé paraît d'autant plus petit qu'il est loin devant la caméra. Sur le sol des dés, cet
  // éloignement ne dépend que de z (la caméra ne penche pas sur le côté) : le fond s'arrête au z où
  // il atteint FAR fois celui du milieu. (Caméra presque à la verticale : il ne varie plus.)
  const forward = camera.getWorldDirection(new THREE.Vector3());
  const depthPerZ = new THREE.Vector3(0, 0, 1).applyQuaternion(tray.quaternion).dot(forward); // < 0
  if (depthPerZ < -1e-3) {
    const centerDepth = center.clone().sub(camera.position).dot(forward);
    bounds.minZ = Math.max(bounds.minZ, ((FAR - 1) * centerDepth) / depthPerZ);
  }

  // Taille des dés : une part de la zone libre, quelle que soit la distance de la caméra
  const distance = camera.position.distanceTo(center);
  const viewHeight = (2 * distance * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) / camera.zoom;
  const freeHeight = (height - insets.top - insets.bottom) / height;
  const freeWidth = (width - insets.left - insets.right) / width;
  const side = Math.min(DIE_SIZE * viewHeight * freeHeight, 0.2 * viewHeight * camera.aspect * freeWidth);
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
  const { clock, rate } = clockOf(result, durationMs);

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
    // Moment (de 0 à 1) où les dés s'immobilisent : le résultat se lit
    settleAt: Math.min(1 - OUTRO, result.rest / ((durationMs / 1000) * rate)),
    update(k) {
      progress = k;
    },
    dispose() {
      made.dispose();
      floor.geometry.dispose();
      floor.material.dispose();
      sun.shadow.map?.dispose();
    },
  };
}

// context : { rolls (nombres tirés par le moteur), durationMs, gradientMap (dégradé de l'ombrage
//   « toon »), token (pion du joueur, facultatif), view (voir buildFront), random }
// Retourne { overlay: { scene, camera, sync }, settleAt, update(k), dispose() } : `overlay` est à
// dessiner par-dessus le plateau, après avoir appelé sync().
export function buildDiceRoll(context) {
  return buildFront({ random: Math.random, ...context });
}
