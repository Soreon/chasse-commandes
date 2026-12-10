// Gain de pièces : quand une case rapporte de l'argent (Départ, checkpoint, Tirelire…), des
// pièces en pixel art jaillissent de la case autour du pion, l'une après l'autre, et retombent
// en cloche dans sa tête. Le pion gonfle un peu à chaque pièce reçue ; un éclat doré salue la
// dernière. Le pion peut marcher pendant ce temps (passage au Départ) : les pièces le suivent.
//
// buildCoinGain(options) construit l'effet ; il se pilote par update(k), k allant de 0 à 1.

import * as THREE from 'three';
import { EDGE } from './pixelGrid.js';
import { burstGrid, BURST_STAGES, RIM, CORE } from './lightningArt.js';
import { COIN_FRAMES, COIN_PALETTE, COIN_SIZE } from './coinArt.js';
import { pixelSprite, PIXEL } from './pixelSprite.js';

// Éclats : petit à la sortie de chaque pièce, plus grand à la dernière reçue
const BURSTS = Array.from({ length: BURST_STAGES }, (_, stage) => burstGrid(stage));
const SPARK = { [EDGE]: '#0b0b1c', [RIM]: '#ffd21f', [CORE]: '#fffbe6' };
const BURST_SPAN = 0.12;
const COIN_PIXEL = PIXEL * 0.5;

const LAUNCHES = 0.5;      // les pièces sortent l'une après l'autre jusqu'à cet instant
const EMERGE = 0.08;       // une pièce sort de la case
const FLIGHT = 0.34;       // puis vole jusqu'au pion
const BURIED = -0.16;      // au départ, la pièce est sous la surface : la case la cache
const RISEN = 0.2;         // hauteur atteinte en sortant, au-dessus de la surface
const RING = [0.28, 0.4];  // distance au centre de la case d'où sortent les pièces
const FAN = 3.2;           // éventail des sorties, en radians, tourné vers la caméra
const INTO_HEAD = 0.16;    // les pièces se fondent un peu sous le point au-dessus de la tête

const clamp01 = v => Math.max(0, Math.min(1, v));
const easeOut = t => 1 - (1 - t) ** 2;
const popIn = t => (t < 0.6 ? (t / 0.6) * 1.2 : 1.2 - 0.2 * ((t - 0.6) / 0.4));
// Bosse de 0 à 1 autour de l'instant `at`, large de `width` de chaque côté
const bump = (k, at, width) => Math.max(0, 1 - Math.abs(k - at) / width);
const between = (random, [a, b]) => a + (b - a) * random();

// Nombre de pièces pour un gain : 4 pour 100 pièces, 7 pour 300, jusqu'à 12
export function coinCount(amount) {
  return Math.max(3, Math.min(12, Math.round(2 + amount / 60)));
}

// source : Vector3, centre de la surface d'où sortent les pièces (dessus de la case, ou de la
// Tirelire sous le pion) ;
// head() : point au-dessus de la tête du pion à cet instant (il peut marcher) ;
// mesh : le pion ; restScale() : son échelle normale à cet instant (le joueur courant est plus
// grand, et le tour peut changer pendant l'effet) ; amount : le gain ; camera : la caméra ;
// label : { material, aspect } d'une étiquette « +N » qui monte au-dessus du pion (le matériau
// appartient à l'effet), ou null ; random : hasard des trajets.
// Retourne { group (à ajouter à la scène), update(k), dispose() }.
export function buildCoinGain({ source, head, mesh, restScale, amount, camera, label = null, random = Math.random }) {
  const group = new THREE.Group();
  const count = coinCount(amount);
  // Les pièces sortent du côté de la case tourné vers la caméra, devant le pion
  const facing = Math.atan2(camera.position.z - source.z, camera.position.x - source.x);
  const coins = Array.from({ length: count }, (_, i) => {
    // Réparties dans l'éventail sans que deux pièces de suite sortent au même endroit
    const angle = facing + (((i * 0.618034) % 1) - 0.5) * FAN + (random() - 0.5) * 0.3;
    const radius = between(random, RING);
    const out = { x: Math.cos(angle), z: Math.sin(angle) };
    const at = new THREE.Vector3(source.x + out.x * radius, source.y, source.z + out.z * radius);
    const launch = (i / count) * LAUNCHES;
    const reach = between(random, [0.15, 0.35]);
    return {
      item: pixelSprite(group, at, COIN_SIZE, COIN_SIZE, 41, COIN_PIXEL),
      spark: pixelSprite(group, at.clone().setY(source.y + 0.05), 15, 15, 40, PIXEL * 0.4),
      at,
      launch,
      emerged: launch + EMERGE,
      arrival: launch + EMERGE + FLIGHT,
      // Sommet de la cloche : un peu plus loin du pion que la sortie, bien au-dessus de sa tête
      apex: { x: at.x + out.x * reach, z: at.z + out.z * reach, lift: between(random, [0.9, 1.3]) },
    };
  });
  const last = coins[count - 1].arrival;
  const first = coins[0].arrival;

  const burst = pixelSprite(group, source, 15, 15, 42);
  let tag = null;
  if (label) {
    tag = new THREE.Sprite(label.material);
    tag.renderOrder = 43;
    tag.visible = false;
    group.add(tag);
  }
  const target = new THREE.Vector3();
  let swelled = false; // le pion est en train de gonfler : à remettre à sa taille ensuite
  const rise = new THREE.Vector3();
  const apex = new THREE.Vector3();

  return {
    group,
    update(k) {
      const top = head();
      target.copy(top).setY(top.y - INTO_HEAD);

      coins.forEach((coin, i) => {
        const { item, spark } = coin;
        // Petite étincelle là où la pièce sort
        const sparkle = (k - coin.launch) / EMERGE;
        if (sparkle < 0 || sparkle >= 1) spark.show(null);
        else {
          const stage = Math.min(BURST_STAGES - 1, Math.floor(sparkle * BURST_STAGES));
          spark.show(`burst${stage}`, BURSTS[stage], SPARK);
        }

        if (k < coin.launch || k >= coin.arrival) {
          item.show(null);
          return;
        }
        const position = item.sprite.position;
        if (k < coin.emerged) {
          // Elle sort de la case : tant qu'elle y est encore en partie, la case la cache
          const t = easeOut((k - coin.launch) / EMERGE);
          position.copy(coin.at).setY(source.y + BURIED + (RISEN - BURIED) * t);
          item.material.depthTest = true;
          item.setZoom(0.8 + 0.3 * t);
        } else {
          // Puis une cloche (courbe de Bézier du second degré) qui finit dans le pion
          const t = (k - coin.emerged) / FLIGHT;
          rise.copy(coin.at).setY(source.y + RISEN);
          apex.set(coin.apex.x, Math.max(source.y, target.y) + coin.apex.lift, coin.apex.z);
          position.copy(rise).multiplyScalar((1 - t) ** 2).addScaledVector(apex, 2 * (1 - t) * t).addScaledVector(target, t * t);
          item.material.depthTest = false;
          item.setZoom(1.1 - 0.1 * clamp01(t / 0.2));
        }
        const spin = (Math.floor(k * 40) + i) % COIN_FRAMES.length;
        item.show(`coin${spin}`, COIN_FRAMES[spin], COIN_PALETTE);
      });

      const since = k - last;
      const stage = since < 0 || since >= BURST_SPAN ? -1 : Math.floor((since / BURST_SPAN) * BURST_STAGES);
      if (stage < 0) burst.show(null);
      else {
        burst.sprite.position.copy(target);
        burst.show(`burst${stage}`, BURSTS[stage], SPARK);
      }

      // Le pion gonfle un peu à chaque pièce reçue. Entre deux, on ne touche pas à sa taille :
      // une autre animation peut s'en servir (téléporteur qui le rétrécit).
      const swell = Math.max(0, ...coins.map(c => bump(k, c.arrival, 0.035)));
      if (swell > 0) {
        mesh.scale.setScalar(restScale() * (1 + 0.12 * swell));
        swelled = true;
      } else if (swelled) {
        mesh.scale.setScalar(restScale());
        swelled = false;
      }

      // Montant : il paraît avec la première pièce reçue, monte et s'efface
      if (tag) {
        const shown = k >= first;
        tag.visible = shown;
        if (shown) {
          const t = (k - first) / Math.max(0.01, 1 - first);
          const height = 0.34 * popIn(clamp01(t / 0.2));
          tag.scale.set(height * label.aspect, height, 1);
          tag.position.set(top.x, top.y + 0.3 + t * 0.45, top.z);
          tag.material.opacity = t < 0.7 ? 1 : 1 - (t - 0.7) / 0.3;
        }
      }
    },
    dispose() {
      if (swelled) mesh.scale.setScalar(restScale());
      burst.dispose();
      for (const { item, spark } of coins) {
        item.dispose();
        spark.dispose();
      }
      if (label) label.material.dispose();
    },
  };
}
