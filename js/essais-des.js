// Banc d'essai (essais-des.html) : les façons proposées de lancer les dés en 3D, côte à côte,
// sans avoir à lancer une partie.
//
// Le nombre tiré vient du hasard à graine du moteur (createRng, rollDie), comme en partie ; le
// lancer, lui, est tiré au hasard à chaque fois. Avec « Graine : toujours la même », chaque
// lancer est différent mais donne le même résultat. Sous chaque vue, le tirage du moteur, puis
// ce que montrent les dés une fois arrêtés.
//
// Chaque vue est la vraie vue 3D du jeu (Renderer3D) sur un vrai plateau, avec une partie
// factice : le joueur dont c'est le tour attend sur une case à l'écart.
//   - Grand écran : une vue par style, côte à côte.
//   - Petit écran (téléphone) : une seule vue, et un onglet par style.
// Page provisoire, à retirer une fois le style choisi.

import { Game } from './engine/game.js';
import { TileType } from './engine/board.js';
import { PLAYER_COLORS } from './engine/player.js';
import { createRng, randomSeed } from './engine/rng.js';
import { rollDie } from './engine/cards.js';
import { Renderer3D } from './renderer3dThree.js';
import { ROLL_STYLES, buildDiceRoll } from './diceRollFx.js';

// Deux joueurs : le premier reste sur la case Départ, le second lance, sur une case à l'écart
const SUBJECT = 1;
const DURATION = 2400; // durée d'un lancer à vitesse ×1, en millisecondes, résultat montré compris
const FIXED_SEED = 2026;

const STYLES = Object.keys(ROLL_STYLES);
const SHORT = { sky: 'Ciel', front: 'Premier plan', drawn: 'Sans physique' };
const NOTES = {
  sky: 'Les dés tombent du ciel sur la case du joueur, rebondissent, roulent autour de lui et s’arrêtent sur le résultat, puis sautent vers lui. Vraie physique.',
  front: 'De gros dés sont lancés depuis le bas de l’écran, au-dessus du plateau et vus sous le même angle que lui, s’arrêtent au milieu de la zone libre, puis filent vers le joueur. Vraie physique.',
  drawn: 'Comme le 1, mais la chute et les rebonds sont dessinés : le dé tourne de moins en moins vite et se pose sur le résultat. Sans bibliothèque de physique.',
};

const PLAYERS = ['Joueur 2', 'Joueur 1'].map((name, i) => ({ name, isHuman: false, color: PLAYER_COLORS[i] }));
const SKY_SHARE = 0.4; // part du haut de la vue laissée au ciel : le pion est cadré dessous
const SMALL_SCREEN = window.matchMedia('(max-width: 900px), (max-height: 500px)');

const state = { ambiance: 'Verger', speed: 1, mode: 'turns', style: STYLES[0], count: '2', seed: 'fixed' };

// Vue 3D du jeu, qui dessine en plus, par-dessus le plateau, les scènes des dés au premier plan
class BenchRenderer extends Renderer3D {
  overlays = [];

  _animate() {
    super._animate();
    if (!this.overlays.length) return;
    const gl = this.webglRenderer;
    gl.autoClear = false;
    for (const overlay of this.overlays) {
      overlay.sync();
      gl.clearDepth();
      gl.render(overlay.scene, overlay.camera);
    }
    gl.autoClear = true;
  }
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const bench = document.getElementById('bench');
bench.style.setProperty('--count', STYLES.length);

let boards = null;
let single = false;   // petit écran : seule la première vue sert, son style change avec l'onglet
let building = false;
let rebuild = false;  // l'écran a changé de taille pendant une construction : à refaire
let run = 0;          // numéro de la lecture en boucle : en changer arrête la précédente

const views = STYLES.map(() => {
  const el = document.createElement('section');
  el.className = 'view';
  el.innerHTML = '<header><h2><span class="num"></span><span class="name"></span></h2>'
    + '<button type="button">▶ Relancer</button><p></p><div class="draw"></div></header><div class="stage"></div>';
  bench.append(el);
  const view = { style: null, el, stage: el.querySelector('.stage'), renderer: null, game: null, spot: null, playing: false };
  el.querySelector('button').addEventListener('click', () => play(view));
  new ResizeObserver(() => frame(view)).observe(view.stage);
  return view;
});

const shown = () => (single ? views.slice(0, 1) : views);

function assign(view, style) {
  view.style = style;
  view.el.querySelector('.num').textContent = `${STYLES.indexOf(style) + 1} · `;
  view.el.querySelector('.name').textContent = ROLL_STYLES[style];
  view.el.querySelector('p').textContent = NOTES[style];
  view.el.querySelector('.draw').textContent = '';
}

// Cadre le pion dans le bas de la vue : il reste du ciel au-dessus de lui
function frame(view) {
  if (!view.renderer) return;
  view.renderer.setViewInsets({ top: Math.round(view.stage.clientHeight * SKY_SHARE), right: 0, bottom: 0, left: 0 }, true);
}

// Case ordinaire la plus proche du milieu du plateau : le joueur y est seul, bien en vue
function quietTile(game, renderer) {
  const centers = Object.values(renderer.tileCenters);
  const mid = {
    x: centers.reduce((sum, c) => sum + c.x, 0) / centers.length,
    z: centers.reduce((sum, c) => sum + c.z, 0) / centers.length,
  };
  let best = game.startTileId;
  let bestGap = Infinity;
  for (const tile of Object.values(game.tiles)) {
    const center = renderer.tileCenters[tile.id];
    if (tile.type !== TileType.NORMAL || !center) continue;
    const gap = (center.x - mid.x) ** 2 + (center.z - mid.z) ** 2;
    if (gap < bestGap) {
      best = tile.id;
      bestGap = gap;
    }
  }
  return best;
}

async function buildView(view) {
  const game = new Game({ boardEntry: boards[state.ambiance], boardName: state.ambiance, players: PLAYERS, seed: 1 });
  const renderer = new BenchRenderer();
  renderer.init(view.stage);
  view.renderer = renderer;
  frame(view);
  await renderer.generateBoard(game.boardData);

  view.spot = quietTile(game, renderer);
  game.players[SUBJECT].position = view.spot;
  game.currentPlayerIndex = SUBJECT;
  view.game = game;
  renderer.sync(game);
  renderer.focusTile(view.spot); // la caméra s'y pose et ne suit plus personne
}

async function build() {
  if (building) {
    rebuild = true;
    return;
  }
  building = true;
  run += 1;
  setEnabled('ambiance', false);
  single = SMALL_SCREEN.matches;
  document.body.classList.toggle('single', single);
  views.forEach((view, i) => {
    if (view.renderer) view.renderer.dispose();
    view.renderer = null;
    view.playing = false;
    view.el.classList.remove('playing');
    view.stage.replaceChildren();
    assign(view, single && i === 0 ? state.style : STYLES[i]);
  });
  try {
    await Promise.all(shown().map(buildView));
  } finally {
    building = false;
    setEnabled('ambiance', true);
  }
  if (rebuild) {
    rebuild = false;
    build();
  } else {
    loop();
  }
}

// Tirage du moteur : la graine décide de tout
function draw() {
  const seed = state.seed === 'fixed' ? FIXED_SEED : randomSeed() % 100000; // court, pour la lecture
  const rng = createRng(seed);
  const rolls = Array.from({ length: Number(state.count) }, () => rollDie(rng));
  return { seed, rolls };
}

const sumText = rolls => (rolls.length > 1 ? `${rolls.join(' + ')} = ${rolls.reduce((a, b) => a + b, 0)}` : String(rolls[0]));

// Lance les dés dans une vue ; la promesse se termine avec le lancer
async function play(view) {
  const { renderer } = view;
  if (!renderer || building || view.playing) return;
  view.playing = true;
  view.el.classList.add('playing');
  const { seed, rolls } = draw();
  const line = view.el.querySelector('.draw');
  line.innerHTML = `Graine ${seed} : le moteur tire <b>${sumText(rolls)}</b>`;

  const durationMs = DURATION / state.speed;
  const stage = view.stage;
  const { style } = view;
  const effect = buildDiceRoll(style, {
    rolls,
    durationMs,
    gradientMap: renderer._toonGradient,
    token: renderer.tokens[SUBJECT],
    center: renderer.tileCenters[view.spot],
    view: {
      camera: renderer.camera,
      target: renderer.controls.target,
      width: stage.clientWidth,
      height: stage.clientHeight,
      insets: { ...renderer._insetsGoal },
      lights: { ambient: renderer.ambientLight, sun: renderer.dirLight },
    },
  });
  // Ce que montreront les dés une fois arrêtés : la vérification que la graine est respectée
  const shownFaces = effect.check();
  const same = shownFaces.every((value, i) => value === rolls[i]);
  if (effect.group) renderer.fxGroup.add(effect.group);
  if (effect.overlay) renderer.overlays.push(effect.overlay);
  await renderer._tween(durationMs, k => effect.update(k));
  if (effect.group) renderer.fxGroup.remove(effect.group);
  if (effect.overlay) renderer.overlays.splice(renderer.overlays.indexOf(effect.overlay), 1);
  effect.dispose();
  if (view.renderer !== renderer) return; // vue reconstruite entre-temps
  view.playing = false;
  view.el.classList.remove('playing');
  if (view.style !== style) return;       // onglet changé pendant le lancer : sa ligne est à l'autre style
  line.innerHTML += same
    ? ` · <span class="ok">les dés montrent ${sumText(shownFaces)} ✓</span>`
    : ` · <span class="bad">les dés montrent ${sumText(shownFaces)} ✗</span>`;
  if (!same) console.error('Dés différents du tirage', style, rolls, shownFaces);
}

async function loop() {
  run += 1;
  const mine = run;
  const current = () => mine === run && !building;
  await pause(500);
  while (current()) {
    if (single) {
      await play(views[0]);
    } else if (state.mode === 'manual') {
      return;
    } else if (state.mode === 'together') {
      await Promise.all(views.map(play));
    } else {
      for (const view of views) {
        if (!current() || state.mode !== 'turns') break;
        await play(view);
        await pause(450);
      }
    }
    await pause(single ? 900 : 700);
  }
}

// --- Barre de réglages ---

function setEnabled(setting, enabled) {
  for (const button of document.querySelectorAll(`.seg[data-setting="${setting}"] button`)) button.disabled = !enabled;
}

const styleTabs = document.querySelector('.seg[data-setting="style"]');
STYLES.forEach((style, i) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.value = style;
  button.textContent = `${i + 1} ${SHORT[style]}`;
  styleTabs.append(button);
});

const applied = {
  ambiance: build,
  mode: loop,
  speed() {},
  count() {}, // pris en compte au prochain lancer
  seed() {},
  style() {
    if (!single) return;
    assign(views[0], state.style);
    loop();
  },
};

for (const group of document.querySelectorAll('.seg')) {
  const { setting } = group.dataset;
  const mark = () => {
    for (const button of group.children) button.classList.toggle('active', button.dataset.value === String(state[setting]));
  };
  mark();
  group.addEventListener('click', (e) => {
    const button = e.target.closest('button');
    if (!button || button.dataset.value === String(state[setting])) return;
    state[setting] = setting === 'speed' ? Number(button.dataset.value) : button.dataset.value;
    mark();
    applied[setting]();
  });
}

// Pour les vérifications automatiques (planche d'images clés)
window.banc = { views, buildDiceRoll, draw, SUBJECT };

SMALL_SCREEN.addEventListener('change', () => {
  if (boards) build();
});

// --- Démarrage ---

try {
  const response = await fetch('boards.json');
  boards = await response.json();
  await build();
} catch (e) {
  console.error(e);
  const error = document.getElementById('error');
  error.textContent = 'Impossible de préparer les vues. Cette page doit être ouverte par le même serveur que le jeu (pas en double-cliquant sur le fichier).';
  error.hidden = false;
}
