// Point d'entrée : écrans, barre d'état, fenêtres de décision. Les règles sont dans js/engine/,
// le rythme de la partie dans js/controller.js.

import { Game } from './engine/game.js';
import { randomSeed } from './engine/rng.js';
import { RULES } from './engine/config.js';
import { TILE_TYPE_NAMES, countOwnedInZone, countTilesInZone } from './engine/board.js';
import { CardType, CARD_TYPE_LABELS, getHandDef, selectCardsForHand } from './engine/cards.js';
import { PLAYER_COLORS, AI_NAMES } from './engine/player.js';
import { GameController, hasSavedGame, loadSavedGame, clearSavedGame, onlineGame } from './controller.js';
import { createOnlineSession } from './online/session.js';
import { broadcastHost, broadcastClient } from './online/broadcast.js';
import { openRoom, joinRoom, inviteLink, codeFromHash, normalizeCode, failureMessage } from './online/peer.js';
import { MAX_PLAYERS } from './online/referee.js';
import { newToken } from './online/client.js';
import { engineFingerprint } from './online/sync.js';
import { Renderer } from './renderer.js';
import { Renderer3D } from './renderer3dThree.js';
import { MapBuilder } from './mapBuilder.js';
import { escapeHtml, tileTooltipHTML, showTooltip, hideTooltip } from './tooltip.js';
import { SessionLog, hasStoredJournal, downloadStoredJournal } from './sessionLog.js';
import { coveredInsets } from './viewInsets.js';

const $ = id => document.getElementById(id);
const gp = n => n.toLocaleString('fr-FR');

const CARD_TYPE_IMAGES = {
  [CardType.ATTACK]: 'images/attackCard.png',
  [CardType.MAGIC]: 'images/magicCard.png',
  [CardType.MISC]: 'images/miscCard.png',
  [CardType.JOKER]: 'images/jokerCard.png',
};

const SPEEDS = [1, 2, 4];
const SETTINGS_KEY = 'chasseCommandes.reglages';
const MAX_LOG_ENTRIES = 80;

// Partie affichée : { id, game, controller, renderer2d, renderer3d, log, cancelAsk, pick, relabel, online }
// (`online` : partie en ligne ; `game` peut alors être remplacée par une partie reconstruite)
let session = null;
// Partie en ligne : { role, session (js/online/session.js), seats, lobby, refusal } ; elle survit
// d'une partie affichée à l'autre (revanche)
let onlinePlay = null;
let sessionCounter = 0;
let boardsData = {};

const builder = new MapBuilder();
let builderInitialized = false;

// === Réglages conservés d'une partie à l'autre ===

function loadSettings() {
  const defaults = { speed: 1, follow: true, scenery: true };
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') };
  } catch {
    return defaults;
  }
}

const settings = loadSettings();

function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch { /* stockage indisponible */ }
}

// === Écrans ===

function showScreen(screenId) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  $(screenId).classList.add('active');
}

function showMenu() {
  $('btn-resume').hidden = !hasSavedGame();
  $('btn-last-journal').hidden = !hasStoredJournal();
  showScreen('main-menu');
}

function populateBoardSelect(select = $('board-select')) {
  const previous = select.value;
  select.innerHTML = '';

  for (const name of Object.keys(MapBuilder.getCustomBoards())) {
    const opt = document.createElement('option');
    opt.value = `custom:${name}`;
    opt.textContent = `Perso : ${name}`;
    select.appendChild(opt);
  }
  for (const name of Object.keys(boardsData).reverse()) {
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = name;
    select.appendChild(opt);
  }
  if ([...select.options].some(o => o.value === previous)) select.value = previous;
}

async function loadBoards() {
  try {
    const resp = await fetch('boards.json');
    boardsData = await resp.json();
    populateBoardSelect();
  } catch (e) {
    console.error('Erreur de chargement de boards.json :', e);
  }
}

$('btn-start').addEventListener('click', () => {
  enterFullscreenOnPhone();
  populateBoardSelect();
  $('setup-error').hidden = true;
  showScreen('setup-screen');
});
$('btn-online').addEventListener('click', () => {
  enterFullscreenOnPhone();
  showOnlineScreen();
});
$('btn-rules').addEventListener('click', () => showScreen('rules-screen'));
$('btn-builder').addEventListener('click', () => {
  if (!builderInitialized) {
    builder.init($('builder-screen'), boardsData);
    builderInitialized = true;
  }
  builder.activate();
  showScreen('builder-screen');
});
$('btn-back-menu').addEventListener('click', showMenu);
$('btn-back-rules').addEventListener('click', showMenu);
$('btn-back-builder').addEventListener('click', () => {
  builder.deactivate();
  showMenu();
});
$('btn-back-to-menu').addEventListener('click', () => {
  leaveOnline();
  endSession();
  showMenu();
});

// === Lancement, reprise et fin de partie ===

$('btn-play').addEventListener('click', () => {
  const selection = $('board-select').value;
  const isCustom = selection.startsWith('custom:');
  const boardName = isCustom ? selection.substring(7) : selection;
  const boardEntry = isCustom ? MapBuilder.getCustomBoards()[boardName] : boardsData[boardName];

  if (!boardEntry) {
    $('setup-error').textContent = 'Plateau introuvable.';
    $('setup-error').hidden = false;
    return;
  }

  const spectator = $('spectator-mode').checked;
  const opponentCount = parseInt($('opponent-count').value, 10);
  const players = [];
  if (!spectator) {
    players.push({ name: $('player-name').value.trim() || 'Ventus', isHuman: true });
  }
  const aiCount = spectator ? opponentCount + 1 : opponentCount;
  for (let i = 0; i < aiCount; i++) {
    players.push({ name: AI_NAMES[i] || `IA ${i + 1}`, isHuman: false });
  }
  players.forEach((p, i) => { p.color = PLAYER_COLORS[i % PLAYER_COLORS.length]; });

  try {
    const game = new Game({
      boardEntry,
      boardName,
      players,
      gpGoal: parseInt($('gp-goal').value, 10),
      seed: randomSeed(),
    });
    launch(game);
  } catch (e) {
    console.error(e);
    $('setup-error').textContent = 'Ce plateau ne peut pas être joué (vérifiez-le dans l\'éditeur).';
    $('setup-error').hidden = false;
  }
});

$('btn-resume').addEventListener('click', () => {
  const game = loadSavedGame();
  if (!game) {
    clearSavedGame();
    showMenu();
    return;
  }
  launch(game);
});

// online : { client, n, turnIndex, speed } pour une partie en ligne (voir onlineStarted)
function launch(game, { online = null } = {}) {
  endSession();
  showScreen('game-screen');
  enterFullscreenOnPhone();
  keepScreenAwake(true);

  $('goal-value').textContent = gp(game.gpGoal);
  $('hud-bottom').style.display = online || game.players.some(p => p.isHuman) ? '' : 'none';
  $('log-entries').innerHTML = '';
  $('notif-stack').innerHTML = '';
  $('dice-display').classList.add('hidden');
  setActionButtons(null);

  const renderer2d = new Renderer($('board-canvas'));
  renderer2d.loadImages();

  const renderer3d = new Renderer3D();
  renderer3d.init($('board-3d-wrapper'));
  renderer3d.setFollow(settings.follow);
  renderer3d.setEnvironmentVisible(settings.scenery);
  $('opt-scenery').checked = settings.scenery;
  $('debug-tilt').value = renderer3d.cameraTilt;
  $('debug-tilt-val').textContent = renderer3d.cameraTilt;
  $('debug-pan').value = 0;
  $('debug-pan-val').textContent = 0;

  // En ligne, la vitesse est celle de l'hôte : tout le monde voit la même chose au même moment
  const controller = new GameController(game, ui, { speed: online ? online.speed : settings.speed, online });
  // Journal détaillé : le moteur note le jeu, SessionLog y ajoute le versant technique
  const log = new SessionLog(game, {
    settings: { ...settings },
    getRenderInfo: () => {
      const info = renderer3d.webglRenderer?.info;
      return info ? { drawCalls: info.render.calls, triangles: info.render.triangles, textures: info.memory.textures, geometries: info.memory.geometries } : null;
    },
  });
  renderer3d.webglRenderer.domElement.addEventListener('webglcontextlost', () => log.error('3d', 'contexte WebGL perdu'));
  renderer3d.webglRenderer.domElement.addEventListener('webglcontextrestored', () => log.ui('contexte WebGL rétabli'));
  session = {
    id: ++sessionCounter, game, controller, renderer2d, renderer3d, log, cancelAsk: null, pick: null, relabel: null, online: !!online,
  };

  const tooltipEl = $('tile-tooltip');
  const hover = (tileId, x, y, pointerType) => {
    if (tileId === null || !session) hideTooltip(tooltipEl);
    else showTooltip(tooltipEl, tileTooltipHTML(session.game, tileId), x, y, pointerType === 'touch');
  };
  renderer3d.onTileHover = hover;
  renderer3d.onTileClick = hover; // au doigt, un appui sur une case affiche ses informations
  renderer3d.onViewChange = () => session?.relabel?.();
  renderer3d.onFollowChange = (follow) => {
    log.ui('suivi caméra coupé par un déplacement manuel');
    settings.follow = follow;
    saveSettings();
    refreshControlButtons();
  };
  renderer2d.onTileHover = hover;
  renderer2d.onTileClick = (tileId) => {
    if (!session) return;
    if (session.pick) {
      if (session.pick.ids.has(tileId)) session.pick.finish(tileId);
    } else {
      renderer3d.focusTile(tileId);
    }
  };

  refreshControlButtons();
  updateViewInsets(true);

  // Le plateau 3D lit d'abord les images des cases, puis la partie démarre
  const mine = session;
  renderer3d.generateBoard(game.boardData)
    .then(() => (session === mine ? controller.run() : null)) // sinon : partie quittée entre-temps
    .catch((e) => {
      console.error(e);
      log.error('boucle de jeu', e.message, { stack: e.stack, pending: game.pending });
      addLogEntry(`Erreur : ${e.message} (le journal de la partie en garde le détail)`, 'negative');
    });
}

// Arrête la partie affichée et libère tout ce qu'elle utilisait
function endSession() {
  if (!session) return;
  const ended = session;
  ended.controller.abort();
  if (ended.cancelAsk) ended.cancelAsk();
  if (ended.pick) ended.pick.finish(null);
  session = null;
  if (!onlinePlay) keepScreenAwake(false); // au salon (revanche), l'écran reste allumé
  ended.log.ui('fin de session', { over: ended.game.over, turn: ended.game.turnNumber });
  ended.log.dispose();
  ended.renderer2d.dispose();
  ended.renderer3d.dispose();
  closeModal();
  closeBanner();
  hideTooltip($('tile-tooltip'));
  setHudMenu(false);
  $('quit-overlay').classList.add('hidden');
  $('announce-banner').classList.add('hidden');
}

// === Barre du haut : menu, pause, vitesse, caméra ===

function refreshControlButtons() {
  $('btn-speed').textContent = `Vitesse ×${settings.speed}`;
  $('btn-follow').classList.toggle('active', settings.follow);
  $('btn-recenter').classList.toggle('hidden', settings.follow);
  const paused = !!session?.controller.paused;
  $('btn-pause').textContent = paused ? 'Reprendre' : 'Pause';
  $('btn-pause').classList.toggle('active', paused);
  // En ligne : ni pause ni vitesse (les autres n'attendraient pas, et c'est l'hôte qui règle
  // la vitesse) ; à la place, laisser l'IA jouer le temps de s'absenter
  const online = !!session?.online;
  $('btn-pause').hidden = online;
  $('btn-speed').hidden = online;
  const seat = online ? localSeat() : null;
  $('btn-autopilot').hidden = !seat;
  $('btn-autopilot').textContent = seat?.ai ? 'Reprendre la main' : 'Laisser jouer l\'IA';
  $('btn-autopilot').classList.toggle('active', !!seat?.ai);
  const fullscreen = !!document.fullscreenElement;
  $('btn-fullscreen').hidden = !document.fullscreenEnabled;
  $('btn-fullscreen').textContent = fullscreen ? 'Quitter le plein écran' : 'Plein écran';
  $('btn-fullscreen').classList.toggle('active', fullscreen);
}

// Sur téléphone, les commandes sont repliées derrière le bouton ☰
function setHudMenu(open) {
  $('hud-top').classList.toggle('menu-open', open);
  $('btn-hud-menu').setAttribute('aria-expanded', String(open));
}
$('btn-hud-menu').addEventListener('click', () => setHudMenu(!$('hud-top').classList.contains('menu-open')));

const QUIT_NOTES = {
  solo: 'La partie est sauvegardée au début de chaque tour : vous pourrez la reprendre depuis le menu.',
  host: 'Vous hébergez la partie : en la quittant, vous l\'arrêtez pour tous les joueurs.',
  guest: 'L\'IA jouera à votre place : la partie continue sans vous.',
  ended: 'L\'hôte a arrêté la partie.',
};

$('btn-quit').addEventListener('click', () => {
  setHudMenu(false);
  $('quit-note').textContent = QUIT_NOTES[session?.online ? onlinePlay?.role || 'ended' : 'solo'];
  $('quit-overlay').classList.remove('hidden');
});
$('btn-quit-cancel').addEventListener('click', () => $('quit-overlay').classList.add('hidden'));
$('btn-quit-confirm').addEventListener('click', () => {
  if (session) session.log.ui('retour au menu');
  leaveOnline();
  endSession();
  showMenu();
});

// En ligne : laisser l'IA jouer à sa place, ou reprendre la main
$('btn-autopilot').addEventListener('click', () => {
  setHudMenu(false);
  const seat = localSeat();
  if (!seat) return;
  onlinePlay.session.client.setAutopilot(seat.ai === null);
  session?.log.ui(seat.ai === null ? 'pilote automatique' : 'reprise en main');
});

// Journal détaillé : partie en cours, partie terminée, ou dernière partie conservée
$('btn-journal').addEventListener('click', () => session?.log.download());
$('btn-victory-journal').addEventListener('click', () => {
  if (session) session.log.download();
  else downloadStoredJournal();
});
$('btn-last-journal').addEventListener('click', () => downloadStoredJournal());

$('btn-pause').addEventListener('click', () => {
  if (!session) return;
  session.controller.setPaused(!session.controller.paused);
  session.log.ui(session.controller.paused ? 'pause' : 'reprise');
  refreshControlButtons();
});

$('btn-speed').addEventListener('click', () => {
  settings.speed = SPEEDS[(SPEEDS.indexOf(settings.speed) + 1) % SPEEDS.length];
  saveSettings();
  if (session) {
    session.controller.setSpeed(settings.speed);
    session.log.ui('vitesse', { speed: settings.speed });
  }
  refreshControlButtons();
});

function setFollowSetting(follow) {
  settings.follow = follow;
  saveSettings();
  if (session) {
    session.renderer3d.setFollow(settings.follow);
    session.log.ui('suivi caméra', { follow: settings.follow });
  }
  refreshControlButtons();
}
$('btn-follow').addEventListener('click', () => setFollowSetting(!settings.follow));
// Sur téléphone, faire glisser le plateau coupe le suivi : ce bouton y revient d'un appui
$('btn-recenter').addEventListener('click', () => setFollowSetting(true));

// === Plein écran et veille ===

// Téléphone : écran tactile dont le petit côté est étroit
const isPhone = () => window.matchMedia('(pointer: coarse)').matches && Math.min(window.screen.width, window.screen.height) <= 600;

function requestFullscreen() {
  if (!document.fullscreenEnabled || document.fullscreenElement) return;
  // Refusé hors d'un geste de l'utilisateur : sans gravité, le jeu reste dans sa fenêtre
  document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
}

// Sur téléphone, les barres du navigateur prennent une bonne part de l'écran : le jeu passe en
// plein écran dès qu'on lance ou prépare une partie (le bouton des commandes permet d'en sortir)
function enterFullscreenOnPhone() {
  if (isPhone()) requestFullscreen();
}

// Sur téléphone, le jeu se joue en portrait. Un navigateur ne laisse verrouiller l'orientation
// qu'en plein écran : dès qu'on y entre, l'affichage passe en portrait et y reste, même si
// l'appareil est tenu ou posé en paysage. Le verrou tombe de lui-même en quittant le plein écran ;
// la mise en page paysage sert alors de repli, comme sur les navigateurs qui ne savent pas verrouiller.
function lockPortraitOnPhone() {
  if (!isPhone() || !document.fullscreenElement) return;
  try {
    window.screen.orientation.lock('portrait').catch(() => {});
  } catch { /* verrouillage non pris en charge */ }
}

$('btn-fullscreen').addEventListener('click', () => {
  setHudMenu(false);
  if (document.fullscreenElement) document.exitFullscreen();
  else requestFullscreen();
});
document.addEventListener('fullscreenchange', () => {
  refreshControlButtons();
  lockPortraitOnPhone();
});

// Pendant une partie, l'écran ne se met pas en veille (les tours des adversaires se regardent
// sans toucher l'écran). En ligne, dès le salon : un téléphone en veille perd sa connexion, et
// chez l'hôte, la partie de tout le monde. Le verrou tombe quand la page passe à l'arrière-plan :
// on le reprend.
let wakeLock = null;
async function keepScreenAwake(on) {
  try {
    if (on && !wakeLock && 'wakeLock' in navigator && document.visibilityState === 'visible') {
      const lock = await navigator.wakeLock.request('screen');
      lock.addEventListener('release', () => { if (wakeLock === lock) wakeLock = null; });
      wakeLock = lock;
      if (!session && !onlinePlay) keepScreenAwake(false); // partie quittée pendant la demande
    } else if (!on && wakeLock) {
      const lock = wakeLock;
      wakeLock = null;
      await lock.release();
    }
  } catch { /* refusé (économie d'énergie, page masquée) : sans gravité */ }
}
// En ligne, un onglet resté en arrière-plan a pris du retard (plus d'animation) : à son retour,
// il saute au tour en cours plutôt que de rejouer tout ce qu'il a manqué
const CATCH_UP_AFTER_MS = 2000;
let hiddenSince = null;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    hiddenSince = Date.now();
    return;
  }
  if (session || onlinePlay) keepScreenAwake(true);
  if (session?.online && hiddenSince !== null && Date.now() - hiddenSince > CATCH_UP_AFTER_MS) {
    session.controller.requestCatchUp();
  }
  hiddenSince = null;
});

// === Place prise par l'interface sur le plateau (téléphone) ===

const compactLayout = window.matchMedia('(max-width: 720px), (max-height: 500px)');
// Éléments posés sur le plateau, et le bord qu'ils occupent ('auto' : selon leur forme)
const BOARD_COVERS = [['hud-top', 'top'], ['hud-bottom', 'bottom'], ['players-panel', 'auto'], ['modal-content', 'auto']];
const MIN_FREE_SHARE = 0.4; // part de la largeur et de la hauteur du plateau qui reste toujours libre
// Écran bas (téléphone en paysage) : la vue vise un peu plus bas encore, pour que les annonces
// affichées en haut ne tombent pas sur le pion suivi
const lowScreen = window.matchMedia('(max-height: 500px)');
const ANNOUNCE_ROOM = 36;

// Mesure ce que l'interface recouvre sur chaque bord du plateau. La vue 3D vise alors le centre
// de la zone libre, et les bandeaux s'y centrent (variables CSS --inset-*).
function updateViewInsets(immediate = false) {
  const container = $('board-container');
  const covers = compactLayout.matches
    ? BOARD_COVERS.map(([id, side]) => ({ rect: $(id).getBoundingClientRect(), side }))
    : [];
  const insets = coveredInsets(container.getBoundingClientRect(), covers, MIN_FREE_SHARE);

  for (const side of Object.keys(insets)) container.style.setProperty(`--inset-${side}`, `${Math.round(insets[side])}px`);
  if (session) {
    const top = insets.top + (compactLayout.matches && lowScreen.matches ? ANNOUNCE_ROOM : 0);
    session.renderer3d.setViewInsets({ ...insets, top }, immediate);
  }
}

let insetsQueued = false;
function queueViewInsets() {
  if (insetsQueued) return;
  insetsQueued = true;
  requestAnimationFrame(() => {
    insetsQueued = false;
    updateViewInsets();
  });
}
const insetObserver = new ResizeObserver(queueViewInsets);
for (const id of ['board-container', ...BOARD_COVERS.map(([id]) => id)]) insetObserver.observe($(id));
compactLayout.addEventListener('change', queueViewInsets);
lowScreen.addEventListener('change', queueViewInsets);

// === Au doigt : pas de survol ===

let lastPointerType = 'mouse';
document.addEventListener('pointerdown', (e) => {
  lastPointerType = e.pointerType;
  // Toucher l'écran referme l'infobulle affichée (un appui sur une case en rouvre une)
  if (e.pointerType === 'touch') hideTooltip($('tile-tooltip'));
  if (!e.target.closest('#hud-controls, #btn-hud-menu')) setHudMenu(false);
}, true);

// Un appui sur une carte de la main ou sur un élément d'une fiche de joueur affiche l'explication
// que la souris montre au survol (attribut title)
document.addEventListener('click', (e) => {
  if (lastPointerType !== 'touch') return;
  const el = e.target.closest('#hand-cards .card[title], .player-info-card [title]');
  if (!el) return;
  const rect = el.getBoundingClientRect();
  showTooltip($('tile-tooltip'), escapeHtml(el.title), rect.left + rect.width / 2, rect.top + 14, true);
});

// Fiches des joueurs réduites (téléphone) : un appui hors des éléments expliqués les déplie
$('players-list').addEventListener('click', (e) => {
  if (!compactLayout.matches || e.target.closest('[title]')) return;
  $('players-panel').classList.toggle('expanded');
});

$('debug-toggle').addEventListener('click', () => $('debug-panel').classList.toggle('hidden'));
$('opt-scenery').addEventListener('change', (e) => {
  settings.scenery = e.target.checked;
  saveSettings();
  if (session) {
    session.renderer3d.setEnvironmentVisible(settings.scenery);
    session.log.ui('décor', { visible: settings.scenery });
  }
});
$('debug-tilt').addEventListener('input', (e) => {
  const val = Number(e.target.value);
  $('debug-tilt-val').textContent = val;
  if (session) session.renderer3d.setCameraTilt(val);
});
$('debug-pan').addEventListener('input', (e) => {
  const val = Number(e.target.value);
  $('debug-pan-val').textContent = val;
  if (session) session.renderer3d.setCameraPan(val);
});

// === Cartes ===

// Carte : bandeau du type (ce qui compte pour former une main), nom, puis valeur (ce qui compte
// pour acheter une case). `footer` remplace la valeur par un prix dans les fenêtres d'achat.
function cardElement(card, { small = false, footer = '' } = {}) {
  const placeable = card.type !== CardType.JOKER;
  const tileGP = RULES.baseTileCost + card.value * RULES.cardValueGP;
  const el = document.createElement('div');
  el.className = `card type-${card.type}${small ? ' small' : ''}`;
  el.dataset.instanceId = card.instanceId;
  el.title = placeable
    ? `${card.description} Valeur ${card.value} : posée sur une case, elle la fait valoir ${gp(tileGP)} GP.`
    : card.description;

  let foot;
  if (footer) foot = `<span class="card-foot-label">Prix</span><span class="card-value">${footer}</span>`;
  else if (placeable) foot = `<span class="card-foot-label">Valeur</span><span class="card-value">${card.value}</span>`;
  else foot = '<span class="card-foot-label">Non posable</span>';

  el.innerHTML = `
    <div class="card-head">
      <img class="card-icon" src="${CARD_TYPE_IMAGES[card.type]}" alt="">
      <span class="card-type">${CARD_TYPE_LABELS[card.type] || card.type}</span>
    </div>
    <div class="card-name">${escapeHtml(card.name)}</div>
    <div class="card-foot">${foot}</div>
  `;
  return el;
}

function requirementIcons(handDef) {
  return handDef.requiredCards
    .map(req => `<img src="${CARD_TYPE_IMAGES[req.type]}" alt="${CARD_TYPE_LABELS[req.type]}" title="${CARD_TYPE_LABELS[req.type]}">`.repeat(req.count))
    .join('');
}

// === Affichage de l'état ===

function statusChips(game, player) {
  const chips = [];
  const chip = (text, title) => chips.push(`<span class="p-chip" title="${title}">${text}</span>`);
  if (player.stunned) chip('⚡', 'Étourdi : passera son prochain tour');
  if (player.confusedTurns > 0) chip(`❓${player.confusedTurns}`, 'Confus : part au hasard aux intersections');
  if (player.gpProtector > 0) chip(`🛡️${player.gpProtector}`, 'Protecteur GP : prochaine perte bloquée');
  if (player.doubleTollTurns > 0) chip(`×2 (${player.doubleTollTurns})`, 'Péages doublés');
  if (player.justiceTurns > 0) chip(`🦸${player.justiceTurns}`, 'Captain Justice : +GP à chaque tour');
  if (player.darkTurns > 0) chip(`🦹${player.darkTurns}`, 'Captain Dark : −GP à chaque tour');
  const cube = game.cubeOf(player.id);
  if (cube) chip(`🎲 ${cube.counter} pas`, `Sur un Prize Cube : il se brise et paie ${cube.accumulatedGP} GP ou plus dans ${cube.counter} pas`);
  if (game.sparkyEffect && game.sparkyEffect.playerId === player.id) chip(`⚡🐾${game.sparkyEffect.turnsLeft}`, 'Sparky vole des GP aux adversaires');
  if (player.boosterPercent > RULES.boosterStart) chip(`🚀${player.boosterPercent} %`, 'Multiplicateur du Booster');
  return chips.join('');
}

// === Joueur de cet appareil ===
// En solo, c'est le joueur humain (s'il y en a un). En ligne, c'est celui du poste, même quand
// l'IA joue à sa place : on continue de voir sa main.

function localPlayerId(game) {
  if (session?.online) return onlinePlay ? onlinePlay.session.client.playerId : null;
  return game.players.find(p => p.isHuman)?.id ?? null;
}

// En ligne : présence et contrôle d'un siège humain ({ connected, silent, ai }), sinon null
function seatOf(playerId) {
  if (!session?.online || !onlinePlay) return null;
  return onlinePlay.session.client.seats.find(s => s.playerId === playerId) || null;
}

function localSeat() {
  if (!session?.online || !onlinePlay) return null;
  return seatOf(onlinePlay.session.client.playerId);
}

// C'est à ce joueur de décider, sur cet appareil
function decidesHere(game, playerId) {
  if (session?.online) return !!onlinePlay && onlinePlay.session.client.inControl(playerId);
  return game.players[playerId].isHuman;
}

function playerTags(game, p, isCurrent) {
  const tags = [];
  if (isCurrent) tags.push('<span class="p-tag turn">joue</span>');
  if (session?.online && p.id === localPlayerId(game)) tags.push('<span class="p-tag you">vous</span>');
  const seat = seatOf(p.id);
  if (!p.isHuman) {
    if (!isCurrent) tags.push('<span class="p-tag">IA</span>');
  } else if (seat) {
    if (!seat.connected) tags.push('<span class="p-tag away" title="La connexion avec ce joueur est coupée">absent</span>');
    else if (seat.silent) tags.push('<span class="p-tag away" title="Ce joueur ne donne plus signe de vie">muet</span>');
    if (seat.ai === 'self') tags.push('<span class="p-tag" title="Ce joueur laisse l\'IA jouer à sa place">IA</span>');
    if (seat.ai === 'host') tags.push('<span class="p-tag" title="L\'hôte a confié cette place à l\'IA">IA</span>');
  }
  return tags.join('');
}

// Hôte d'une partie en ligne : confier à l'IA la place d'un joueur qui ne répond plus, ou la lui rendre
function hostActions(p) {
  const seat = seatOf(p.id);
  if (!seat || onlinePlay?.role !== 'host' || p.eliminated) return '';
  if (seat.ai === null && (!seat.connected || seat.silent)) {
    return `<div class="p-actions"><button data-act="take-over" data-player="${p.id}" title="L'IA joue à sa place jusqu'à son retour">Faire jouer l'IA</button></div>`;
  }
  if (seat.ai === 'host' && seat.connected && !seat.silent) {
    return `<div class="p-actions"><button data-act="hand-back" data-player="${p.id}" title="Lui rendre sa place">Rendre sa place</button></div>`;
  }
  return '';
}

$('players-list').addEventListener('click', (e) => {
  const button = e.target.closest('button[data-act]');
  if (!button || onlinePlay?.role !== 'host') return;
  const playerId = Number(button.dataset.player);
  const { referee } = onlinePlay.session;
  if (button.dataset.act === 'take-over') referee.takeOver(playerId);
  else referee.handBack(playerId);
  session?.log.ui(button.dataset.act, { playerId });
});

function updateHUD(game) {
  const current = game.currentPlayer;
  const myTurn = !game.over && decidesHere(game, current.id);

  // Barre du haut : numéro du tour et à qui c'est de jouer
  $('turn-number').textContent = game.turnNumber;
  $('turn-dot').style.background = current.color;
  const who = $('turn-who');
  who.textContent = myTurn ? 'À vous de jouer' : `${current.name} joue…`;
  who.style.color = myTurn ? '' : current.color;
  $('turn-status').classList.toggle('my-turn', myTurn);

  // Barre du bas : rappel au-dessus des boutons d'action
  $('action-status').textContent = myTurn ? 'À vous de jouer' : `Tour de ${current.name}`;
  $('action-panel').classList.toggle('my-turn', myTurn);

  // Main du joueur de cet appareil (toujours visible, même pendant le tour des autres)
  const viewerId = localPlayerId(game);
  const viewer = viewerId === null ? null : game.players[viewerId];
  const handEl = $('hand-cards');
  handEl.innerHTML = '';
  if (viewer) {
    if (viewer.eliminated) {
      handEl.innerHTML = '<span class="hand-note">Vous êtes en faillite : la partie continue sans vous.</span>';
    } else {
      for (const card of viewer.hand) handEl.appendChild(cardElement(card));
      if (viewer.hand.length === 0) handEl.innerHTML = '<span class="hand-note">Aucune carte en main.</span>';
    }
  }
  $('hand-count').textContent = viewer && !viewer.eliminated ? `${viewer.hand.length} / ${RULES.maxHandSize}` : '';

  const listEl = $('players-list');
  listEl.innerHTML = '';
  for (const p of game.players) {
    const net = game.netWorth(p);
    const ownedTiles = game.tiles.filter(t => t.owner === p.id).length;
    const isCurrent = p.id === current.id && !game.over;
    const div = document.createElement('div');
    div.className = `player-info-card${isCurrent ? ' active' : ''}${p.eliminated ? ' eliminated' : ''}`;
    div.style.setProperty('--pc', p.color);

    const checkpointNames = { red: 'rouge', blue: 'bleu', yellow: 'jaune', green: 'vert' };
    const checkpoints = Object.keys(checkpointNames)
      .map(c => `<span class="p-cp ${c}${p.checkpoints[c] ? ' active' : ''}" title="Checkpoint ${checkpointNames[c]} : ${p.checkpoints[c] ? 'activé' : 'à activer'}"></span>`)
      .join('');
    const progress = Math.max(0, Math.min(100, Math.round(net / game.gpGoal * 100)));
    div.innerHTML = `
      <div class="p-head"><span class="p-dot"></span><span class="p-name">${escapeHtml(p.name)}</span>${playerTags(game, p, isCurrent)}</div>
      ${p.eliminated ? '<div class="p-out">En faillite</div>' : `
        <div class="p-money"><span class="p-gp">${gp(p.gp)}</span><span class="p-unit">GP en poche</span></div>
        <div class="p-fortune" title="Fortune = GP en poche + valeur des cases. Objectif : ${gp(game.gpGoal)} GP">
          <div class="p-fortune-line"><span>Fortune</span><span><b>${gp(net)}</b> / ${gp(game.gpGoal)}</span></div>
          <div class="p-progress"><div style="width:${progress}%"></div></div>
        </div>
        <div class="p-stats">
          <div class="p-stat" title="Cases possédées"><b>${ownedTiles}</b><span>${ownedTiles > 1 ? 'cases' : 'case'}</span></div>
          <div class="p-stat" title="Cartes en main"><b>${p.hand.length}</b><span>${p.hand.length > 1 ? 'cartes' : 'carte'}</span></div>
          <div class="p-stat" title="Les 4 checkpoints à activer pour le bonus de tour"><span class="p-checkpoints">${checkpoints}</span><span>checkpoints</span></div>
        </div>
        <div class="p-status">${statusChips(game, p)}</div>
      `}
      ${hostActions(p)}
    `;
    listEl.appendChild(div);
  }
}

function addLogEntry(message, style) {
  const container = $('log-entries');
  const entry = document.createElement('div');
  entry.className = `log-entry${style ? ` ${style}` : ''}`;
  entry.textContent = message;
  container.appendChild(entry);
  while (container.children.length > MAX_LOG_ENTRIES) container.removeChild(container.firstChild);
  const log = $('message-log');
  log.scrollTop = log.scrollHeight;
}

function showNotif(icon, text, style = 'info') {
  const stack = $('notif-stack');
  const toast = document.createElement('div');
  toast.className = 'notif-toast';
  toast.innerHTML = `<span class="notif-icon"></span><span class="notif-text ${style}"></span>`;
  toast.querySelector('.notif-icon').textContent = icon;
  toast.querySelector('.notif-text').textContent = text;
  stack.appendChild(toast);
  while (stack.children.length > 4) stack.removeChild(stack.firstChild);
  setTimeout(() => toast.remove(), 2200);
}

let diceTimer = null;
function showDice(rolls, ms) {
  const display = $('dice-display');
  display.innerHTML = rolls.map(r => `<div class="dice">${r}</div>`).join('');
  display.classList.remove('hidden');
  clearTimeout(diceTimer);
  diceTimer = setTimeout(() => display.classList.add('hidden'), ms);
}

// Pion en mouvement sur la minimap, en même temps que dans la vue 3D
function animateMinimap(effect, ms) {
  const mine = session;
  return new Promise((resolve) => {
    const start = performance.now();
    const frame = (now) => {
      if (session !== mine) return resolve();
      const progress = Math.min(1, (now - start) / Math.max(ms, 1));
      mine.renderer2d.render(mine.game, {
        playerId: effect.playerId, from: effect.from, to: effect.to, progress, withCube: effect.cubeId !== null,
      });
      if (progress < 1) requestAnimationFrame(frame);
      else resolve();
    };
    requestAnimationFrame(frame);
  });
}

// === Fenêtre de décision et bandeau de choix ===

function openModal(html) {
  const content = $('modal-content');
  content.innerHTML = html;
  $('modal-overlay').classList.remove('hidden');
  return content;
}

function closeModal() {
  $('modal-overlay').classList.add('hidden');
  $('modal-content').innerHTML = '';
}

// `hint` : précision affichée à la suite, sauf sur téléphone où la place manque
function openBanner(text, hint = '') {
  const textEl = $('choice-text');
  textEl.textContent = text;
  if (hint) {
    const hintEl = document.createElement('span');
    hintEl.className = 'choice-hint';
    hintEl.textContent = ` ${hint}`;
    textEl.appendChild(hintEl);
  }
  $('choice-buttons').innerHTML = '';
  $('choice-banner').classList.remove('hidden');
  return $('choice-buttons');
}

function closeBanner() {
  $('choice-banner').classList.add('hidden');
  $('choice-buttons').innerHTML = '';
}

function setActionButtons(request) {
  const rollBtn = $('btn-roll');
  const handBtn = $('btn-play-hand');
  rollBtn.onclick = null;
  handBtn.onclick = null;
  rollBtn.disabled = !request;
  handBtn.disabled = !request || request.hands.length === 0;
  const dice = request ? request.diceCount : 1;
  $('roll-btn-title').textContent = dice > 1 ? `Lancer ${dice} dés` : 'Lancer le dé';
  const hands = request ? request.hands.length : 0;
  $('hand-btn-sub').textContent = !request ? '' : (hands > 0 ? `${hands} possible${hands > 1 ? 's' : ''}` : 'rien à jouer');
}

// Clic sur une case du plateau (vue 3D ou minimap) parmi `tileIds`
function pickTile(tileIds, arrowsFrom = null) {
  const mine = session;
  return new Promise((resolve) => {
    let done = false;
    const finish = (tileId) => {
      if (done) return;
      done = true;
      mine.pick = null;
      mine.renderer2d.setPickable(null);
      mine.renderer3d.cancelPick();
      resolve(tileId);
    };
    mine.pick = { ids: new Set(tileIds), finish };
    mine.renderer2d.setPickable(tileIds);
    mine.renderer3d.pickTile({ tileIds, arrowsFrom }).then((tileId) => {
      if (tileId !== null) finish(tileId);
    });
  });
}

function tileLabel(game, tileId) {
  const tile = game.tiles[tileId];
  let label = TILE_TYPE_NAMES[tile.type] || tile.type;
  if (tile.owner !== null) label += ` (${game.players[tile.owner].name})`;
  return label;
}

// Chaque fonction met en place l'interface d'une décision, appelle `finish(choix)` quand le
// joueur a répondu, et retourne de quoi tout refermer.
const ASKERS = {
  // Début de tour : jouer une main, puis lancer
  turn(request, game, finish) {
    const player = game.players[request.playerId];
    setActionButtons(request);
    $('btn-roll').onclick = () => finish({ action: 'roll' });
    $('btn-play-hand').onclick = () => openHandList(player, request, game, finish);
    return () => {
      setActionButtons(null);
      closeModal();
    };
  },

  // Intersection : flèches cliquables sur le plateau, doublées de boutons
  direction(request, game, finish) {
    const player = game.players[request.playerId];
    const steps = request.stepsRemaining;
    const buttons = openBanner(`Encore ${steps} pas — choisissez une direction`, '(flèche sur le plateau ou bouton)');

    const relabel = () => {
      buttons.querySelectorAll('button').forEach((btn) => {
        const tileId = Number(btn.dataset.tileId);
        const arrow = session ? session.renderer3d.screenArrow(player.position, tileId) : '';
        btn.querySelector('.dir-arrow').textContent = arrow;
      });
    };
    for (const move of request.moves) {
      const btn = document.createElement('button');
      btn.className = 'overlay-btn';
      btn.dataset.tileId = move.tileId;
      btn.innerHTML = '<span class="dir-arrow"></span> <span class="dir-label"></span>';
      btn.querySelector('.dir-label').textContent = tileLabel(game, move.tileId) + (move.isLink ? ' (téléporteur)' : '');
      btn.addEventListener('click', () => finish({ tileId: move.tileId }));
      buttons.appendChild(btn);
    }
    relabel();
    session.relabel = relabel;

    pickTile(request.moves.map(m => m.tileId), player.position).then((tileId) => {
      if (tileId !== null) finish({ tileId });
    });

    return () => {
      if (session) session.relabel = null;
      if (session?.pick) session.pick.finish(null);
      closeBanner();
    };
  },

  buy(request, game, finish) {
    const player = game.players[request.playerId];
    const tile = game.tiles[request.tileId];
    const zoneDef = game.boardData.zones?.find(z => z.id === tile.zone);
    const zoneLine = tile.zone
      ? `<p>Zone : ${escapeHtml(zoneDef?.name || tile.zone)} — vous y possédez ${countOwnedInZone(game.tiles, tile.zone, player.id)} case(s) sur ${countTilesInZone(game.tiles, tile.zone)}</p>`
      : '';
    const content = openModal(`
      <h3>Acheter cette case ?</h3>
      ${zoneLine}
      <p>Choisissez la carte à poser : elle fixe le prix et la valeur de la case.</p>
      <div class="card-row" id="buy-cards"></div>
      <div>
        <button class="overlay-btn confirm" data-act="ok" disabled>Acheter</button>
        <button class="overlay-btn" data-act="skip">Passer</button>
      </div>
    `);

    let selected = null;
    const okBtn = content.querySelector('[data-act=ok]');
    const row = content.querySelector('#buy-cards');
    const options = request.options
      .map(o => ({ ...o, card: player.hand.find(c => c.instanceId === o.cardId) }))
      .filter(o => o.card)
      .sort((a, b) => a.cost - b.cost);
    for (const option of options) {
      const el = cardElement(option.card, { small: true, footer: `${gp(option.cost)} GP` });
      el.addEventListener('click', () => {
        row.querySelectorAll('.card').forEach(c => c.classList.remove('selected'));
        el.classList.add('selected');
        selected = option;
        okBtn.disabled = false;
        okBtn.textContent = `Acheter (${gp(option.cost)} GP)`;
      });
      row.appendChild(el);
    }
    okBtn.addEventListener('click', () => selected && finish({ cardId: selected.cardId }));
    content.querySelector('[data-act=skip]').addEventListener('click', () => finish(null));
    return closeModal;
  },

  upgrade(request, _game, finish) {
    const content = openModal(`
      <h3>Améliorer cette case ?</h3>
      <p>Niveau ${request.level} → ${request.level + 1}</p>
      <p>Coût : <span class="gp-amount">${gp(request.cost)} GP</span></p>
      <div>
        <button class="overlay-btn confirm" data-act="ok">Améliorer</button>
        <button class="overlay-btn" data-act="skip">Passer</button>
      </div>
    `);
    content.querySelector('[data-act=ok]').addEventListener('click', () => finish({ upgrade: true }));
    content.querySelector('[data-act=skip]').addEventListener('click', () => finish({ upgrade: false }));
    return closeModal;
  },

  // N'est demandé que si le joueur a de quoi racheter la case
  toll(request, game, finish) {
    const owner = game.players[request.ownerId];
    const tile = game.tiles[request.tileId];
    const content = openModal(`
      <h3>Péage !</h3>
      <p>Case de <strong style="color:${owner.color}">${escapeHtml(owner.name)}</strong> (niveau ${tile.level})</p>
      <p>Péage : <span class="gp-amount">${gp(request.toll)} GP</span></p>
      <p>Racheter la case la ramène au niveau 1.</p>
      <div>
        <button class="overlay-btn danger" data-act="pay">Payer ${gp(request.toll)} GP</button>
        <button class="overlay-btn confirm" data-act="buyout">Racheter (${gp(request.buyoutCost)} GP)</button>
      </div>
    `);
    content.querySelector('[data-act=pay]').addEventListener('click', () => finish({ action: 'pay' }));
    content.querySelector('[data-act=buyout]').addEventListener('click', () => finish({ action: 'buyout' }));
    return closeModal;
  },

  // Case Bonus : acheter la case, qui porte déjà une carte
  bonus(request, game, finish) {
    const content = openModal(`
      <h3>Acheter cette case Bonus ?</h3>
      <p>Une carte y est déjà posée : vous ne dépensez aucune carte de votre main.</p>
      <div class="card-row static" id="bonus-card"></div>
      <p>La case devient la vôtre : elle rapporte un péage et peut être améliorée.</p>
      <div>
        <button class="overlay-btn confirm" data-act="ok">Acheter (${gp(request.cost)} GP)</button>
        <button class="overlay-btn" data-act="skip">Passer</button>
      </div>
    `);
    content.querySelector('#bonus-card').appendChild(cardElement(request.card, { small: true }));
    content.querySelector('[data-act=ok]').addEventListener('click', () => finish({ buy: true }));
    content.querySelector('[data-act=skip]').addEventListener('click', () => finish({ buy: false }));
    return closeModal;
  },

  forcedSale(request, game, finish) {
    const content = openModal(`
      <h3>Vente forcée</h3>
      <p>Il vous manque <span class="gp-amount negative">${gp(request.debt)} GP</span>. Choisissez une case à vendre :</p>
      <div class="choice-list" id="sale-tiles"></div>
    `);
    const list = content.querySelector('#sale-tiles');
    const owned = request.tileIds.map(id => game.tiles[id]).sort((a, b) => a.currentValue - b.currentValue);
    for (const tile of owned) {
      const btn = document.createElement('button');
      btn.className = 'overlay-btn danger';
      btn.innerHTML = `Case n° ${tile.id}<br><small>Niveau ${tile.level} — ${gp(tile.currentValue)} GP</small>`;
      btn.addEventListener('mouseenter', () => session?.renderer3d.focusTile(tile.id));
      btn.addEventListener('click', () => finish({ tileId: tile.id }));
      list.appendChild(btn);
    }
    return closeModal;
  },

  teleport(request, game, finish) {
    openBanner('Keyblade Glider : choisissez la case de destination', '(sur le plateau ou la minimap)');
    pickTile(request.tileIds).then((tileId) => {
      if (tileId !== null) finish({ tileId });
    });
    return () => {
      if (session?.pick) session.pick.finish(null);
      closeBanner();
    };
  },

  pixieDust(request, game, finish) {
    const targets = request.targetIds.map(id => game.players[id]);
    const chooseTile = (target) => {
      closeModal();
      openBanner(`Pixie Dust : choisissez la case où envoyer ${target.name}`);
      pickTile(request.tileIds).then((tileId) => {
        if (tileId !== null) finish({ targetId: target.id, tileId });
      });
    };

    if (targets.length === 1) {
      chooseTile(targets[0]);
    } else {
      const content = openModal('<h3>Pixie Dust</h3><p>Quel adversaire déplacer ?</p><div class="choice-list" id="pixie-targets"></div>');
      for (const target of targets) {
        const btn = document.createElement('button');
        btn.className = 'overlay-btn';
        btn.style.borderColor = target.color;
        btn.style.color = target.color;
        btn.textContent = target.name;
        btn.addEventListener('click', () => chooseTile(target));
        content.querySelector('#pixie-targets').appendChild(btn);
      }
    }
    return () => {
      if (session?.pick) session.pick.finish(null);
      closeBanner();
      closeModal();
    };
  },
};

// Liste des mains jouables
function openHandList(player, request, game, finish) {
  const content = openModal('<h3>Jouer une main</h3><div class="choice-list column" id="hand-list"></div><button class="overlay-btn" data-act="cancel">Annuler</button>');
  const list = content.querySelector('#hand-list');
  for (const handDef of request.hands.map(getHandDef)) {
    const btn = document.createElement('button');
    btn.className = 'overlay-btn hand-option';
    btn.innerHTML = `<span><strong>${handDef.name}</strong><br><small>${handDef.description}</small></span><span class="hand-req">${requirementIcons(handDef)}</span>`;
    btn.addEventListener('click', () => openHandDetail(handDef, player, request, game, finish));
    list.appendChild(btn);
  }
  content.querySelector('[data-act=cancel]').addEventListener('click', closeModal);
}

// Détail d'une main : cartes consommées (modifiables) et cible éventuelle
function openHandDetail(handDef, player, request, game, finish) {
  const opponents = game.opponentsOf(player);
  const candidates = player.hand.filter(c => handDef.requiredCards.some(req => req.type === c.type));
  const required = Object.fromEntries(handDef.requiredCards.map(req => [req.type, req.count]));
  const total = handDef.requiredCards.reduce((n, req) => n + req.count, 0);
  const hasChoice = candidates.length > total;

  // Par défaut : les cartes les plus faibles, dans l'ordre où elles ont été choisies
  let selected = selectCardsForHand(player.hand, handDef).map(c => c.instanceId);
  let targetId = handDef.needsTarget && opponents.length === 1 ? opponents[0].id : null;

  const content = openModal(`
    <h3>${handDef.name}</h3>
    <p>${handDef.description}</p>
    <p>${hasChoice ? 'Cartes utilisées (choisissez-en une autre pour en changer) :' : 'Cartes utilisées :'}</p>
    <div class="card-row" id="hand-pick"></div>
    ${handDef.needsTarget ? '<p>Cible :</p><div class="choice-list" id="hand-targets"></div>' : ''}
    <div>
      <button class="overlay-btn confirm" data-act="ok">Jouer</button>
      <button class="overlay-btn" data-act="back">Retour</button>
    </div>
  `);
  const okBtn = content.querySelector('[data-act=ok]');
  const row = content.querySelector('#hand-pick');

  const refresh = () => {
    row.querySelectorAll('.card').forEach(el => el.classList.toggle('selected', selected.includes(el.dataset.instanceId)));
    const counts = {};
    for (const id of selected) {
      const type = player.hand.find(c => c.instanceId === id).type;
      counts[type] = (counts[type] || 0) + 1;
    }
    const cardsOk = handDef.requiredCards.every(req => counts[req.type] === req.count) && selected.length === total;
    okBtn.disabled = !cardsOk || (handDef.needsTarget && targetId === null);
    content.querySelectorAll('#hand-targets button').forEach(btn => btn.classList.toggle('chosen', Number(btn.dataset.id) === targetId));
  };

  for (const card of (hasChoice ? candidates : candidates.filter(c => selected.includes(c.instanceId)))) {
    const el = cardElement(card, { small: true });
    if (hasChoice) {
      el.addEventListener('click', () => {
        if (selected.includes(card.instanceId)) return;
        // Remplace la plus ancienne carte choisie du même type
        const sameType = selected.filter(id => player.hand.find(c => c.instanceId === id).type === card.type);
        if (sameType.length >= required[card.type]) selected = selected.filter(id => id !== sameType[0]);
        selected.push(card.instanceId);
        refresh();
      });
    }
    row.appendChild(el);
  }

  if (handDef.needsTarget) {
    const targetsEl = content.querySelector('#hand-targets');
    for (const target of opponents) {
      const btn = document.createElement('button');
      btn.className = 'overlay-btn';
      btn.dataset.id = target.id;
      btn.style.borderColor = target.color;
      btn.style.color = target.color;
      btn.textContent = target.name;
      btn.addEventListener('click', () => {
        targetId = target.id;
        refresh();
      });
      targetsEl.appendChild(btn);
    }
  }

  okBtn.addEventListener('click', () => finish({
    action: 'hand', handType: handDef.type, targetId: targetId ?? undefined, cardIds: selected,
  }));
  content.querySelector('[data-act=back]').addEventListener('click', () => openHandList(player, request, game, finish));
  refresh();
}

// Pose une décision au joueur humain ; la promesse rend son choix (ou undefined si on quitte)
function askDecision(request, game) {
  const mine = session;
  return new Promise((resolve) => {
    let settled = false;
    let cleanup = null;
    const finish = (choice) => {
      if (settled) return;
      settled = true;
      if (cleanup) cleanup();
      if (mine) mine.cancelAsk = null;
      resolve(choice);
    };
    mine.cancelAsk = () => finish(undefined);
    const asker = ASKERS[request.type];
    cleanup = asker ? asker(request, game, finish) : null;
    if (!asker) finish(undefined);
  });
}

function showMessage(text) {
  const mine = session;
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      closeModal();
      if (mine) mine.cancelAsk = null;
      resolve();
    };
    mine.cancelAsk = finish;
    const content = openModal('<h3></h3><button class="overlay-btn" data-act="ok">OK</button>');
    content.querySelector('h3').textContent = text;
    content.querySelector('[data-act=ok]').addEventListener('click', finish);
  });
}

function showVictory(game) {
  const winner = game.players[game.winnerId];
  const winnerEl = $('winner-name');
  winnerEl.textContent = winner.name;
  winnerEl.style.color = winner.color;
  $('winner-reason').textContent = game.winReason === 'lastStanding'
    ? 'Dernier joueur en lice : tous les autres ont fait faillite.'
    : `Objectif de ${gp(game.gpGoal)} GP atteint au tour ${game.turnNumber}.`;

  const scoresEl = $('final-scores');
  scoresEl.innerHTML = '';
  game.getScores().forEach((score, i) => {
    const row = document.createElement('div');
    row.className = 'final-score-row';
    row.innerHTML = `
      <span class="rank">#${i + 1}</span>
      <span class="name" style="color:${score.color}"></span>
      <span class="score">${score.eliminated ? 'faillite' : `${gp(score.netWorth)} GP`}</span>
    `;
    row.querySelector('.name').textContent = score.name;
    scoresEl.appendChild(row);
  });

  // En ligne : l'hôte peut relancer avec les mêmes joueurs ; les autres attendent sa revanche
  const role = session?.online && onlinePlay ? onlinePlay.role : null;
  $('btn-rematch').hidden = role !== 'host';
  $('victory-online-note').textContent = 'L\'hôte peut lancer une revanche : elle s\'ouvrira ici.';
  $('victory-online-note').hidden = role !== 'guest';

  showScreen('victory-screen');
}

$('btn-rematch').addEventListener('click', () => {
  const referee = onlinePlay?.session.referee;
  if (!referee?.setup) return;
  const { boardEntry, boardName, gpGoal, players } = referee.setup;
  const result = referee.start({
    boardEntry, boardName, gpGoal,
    aiPlayers: players.filter(p => !p.isHuman).map(p => p.name),
    seed: randomSeed(),
    options: { speed: settings.speed },
  });
  if (!result.ok) $('victory-online-note').textContent = result.reason;
  $('victory-online-note').hidden = result.ok;
});

// Interface fournie au chef d'orchestre de la partie (js/controller.js)
const ui = {
  sync(game) {
    if (!session) return;
    updateHUD(game);
    session.renderer2d.render(game);
    session.renderer3d.sync(game);
  },
  log: addLogEntry,
  notif: showNotif,
  showDice,
  animateMove(effect, ms) {
    if (!session) return Promise.resolve();
    return Promise.all([session.renderer3d.animateMove(effect, ms), animateMinimap(effect, ms)]);
  },
  animateTeleport(effect, ms) {
    return session ? session.renderer3d.animateTeleport(effect, ms) : Promise.resolve();
  },
  animateCubeBreak(effect, ms) {
    return session ? session.renderer3d.animateCubeBreak(effect, ms) : Promise.resolve();
  },
  // Annonce : qui joue quoi, avec quel effet. Si des cases changent de mains à distance, la caméra
  // s'y rend ensuite et le nouveau propriétaire y apparaît.
  async announce(event, ms, tileMs) {
    const mine = session;
    if (!mine) return;
    const player = mine.game.players[event.playerId];
    const tileIds = event.tileIds || [];

    const banner = $('announce-banner');
    banner.style.setProperty('--pc', player.color);
    $('announce-icon').textContent = event.icon;
    $('announce-title').innerHTML = `<b>${escapeHtml(player.name)}</b> — ${escapeHtml(event.title)}`;
    $('announce-text').textContent = event.text;
    banner.classList.remove('hidden');

    // La plaque du nouveau propriétaire n'apparaîtra qu'à l'arrivée de la caméra
    if (tileIds.length > 0) mine.renderer3d.hideOwnership(tileIds);
    await Promise.all([
      new Promise(resolve => setTimeout(resolve, ms)),
      mine.renderer3d.playEffect(event.fx, event.playerId, ms),
    ]);

    if (session === mine && tileIds.length > 0) {
      if (!mine.pick) mine.renderer2d.setPickable(tileIds);
      await mine.renderer3d.spotlight(tileIds, tileMs, player.color);
      if (session === mine && !mine.pick) mine.renderer2d.setPickable(null);
    }
    banner.classList.add('hidden');
  },
  ask: askDecision,
  // En ligne : la décision a été prise ailleurs (l'IA a pris la place, ou l'hôte a tranché)
  cancelAsk() {
    if (session?.cancelAsk) session.cancelAsk();
  },
  showMessage,
  showVictory,
  persistJournal() {
    if (session) session.log.persist();
  },
  // En ligne : la partie affichée a été reconstruite à partir de la liste des choix
  replaceGame(game, reason) {
    if (!session) return;
    session.game = game;
    session.log.adopt(game, reason);
    if (reason === 'retard') showNotif('⏩', 'Retour au tour en cours');
    else showNotif('🔄', 'Partie resynchronisée avec l\'hôte', 'negative');
  },
  onlineFailure() {
    setOnlineStatus('Votre version du jeu diffère de celle de l\'hôte : rechargez la page pour continuer.');
  },
};

// === Partie en ligne ===
// Écran « Jouer en ligne » : créer un salon (on en devient l'hôte) ou en rejoindre un avec son code
// ou un lien d'invitation, puis la partie. Par le réseau (PeerJS, js/online/peer.js), ou, en local,
// entre deux onglets de ce navigateur (voir enLigneDev plus bas).
// Une page rechargée revient d'elle-même dans son salon, et l'hôte reprend sa partie.

const TOKEN_KEY = 'chasseCommandes.jeton';
const REFEREE_KEY = 'chasseCommandes.arbitre';
const ROOM_KEY = 'chasseCommandes.salon';    // salon de cet onglet : { role, code, name, local }
const LOCAL_CHANNEL = 'chasse-commandes-essai';
const RESUME_WAIT_MS = 30000;                // hôte qui recharge : le courtier peut tenir son code un moment

// Identité de cet onglet : elle survit au rechargement de la page (sessionStorage), ce qui permet
// de retrouver sa place ; deux onglets ont chacun la leur
function deviceToken() {
  try {
    let token = sessionStorage.getItem(TOKEN_KEY);
    if (!token) {
      token = newToken();
      sessionStorage.setItem(TOKEN_KEY, token);
    }
    return token;
  } catch {
    return newToken();
  }
}

// Partie tenue par l'arbitre de cet onglet, pour la reprendre si la page est rechargée
function storeReferee(state) {
  try {
    if (state) sessionStorage.setItem(REFEREE_KEY, JSON.stringify(state));
    else sessionStorage.removeItem(REFEREE_KEY);
  } catch { /* stockage indisponible : pas de reprise possible */ }
}

function storedReferee() {
  try {
    return JSON.parse(sessionStorage.getItem(REFEREE_KEY) || 'null');
  } catch {
    return null;
  }
}

// Salon où se trouve cet onglet, pour y revenir si la page est rechargée
function storeRoom(room) {
  try {
    if (room) sessionStorage.setItem(ROOM_KEY, JSON.stringify(room));
    else sessionStorage.removeItem(ROOM_KEY);
  } catch { /* stockage indisponible : pas de retour automatique */ }
}

function storedRoom() {
  try {
    return JSON.parse(sessionStorage.getItem(ROOM_KEY) || 'null');
  } catch {
    return null;
  }
}

// Empreinte du moteur, calculée une fois (une courte partie entre IA : ~0,1 s) sur un plateau
// que tout le monde a
let fingerprint = null;
function deviceFingerprint() {
  if (!fingerprint) {
    const boardName = boardsData.Moisson ? 'Moisson' : Object.keys(boardsData).sort()[0];
    fingerprint = engineFingerprint({ boardEntry: boardsData[boardName], boardName });
  }
  return fingerprint;
}

// État de la connexion : bandeau sur le plateau en partie, message de l'écran de salon sinon
function setOnlineStatus(text) {
  $('online-status').textContent = text || '';
  $('online-status').classList.toggle('hidden', !text);
  if (!session) setOnlineMessage(text, 'info');
}

function setOnlineMessage(text, kind = 'info') {
  const el = $('online-message');
  el.textContent = text || '';
  el.className = `online-message ${kind}`;
  el.hidden = !text;
}

// role 'host' : remote = transport des postes distants ; role 'guest' : connect = () => transport.
// code : celui du salon (null en local, entre deux onglets). keepTrying : voir session.js.
function openOnline({ role, name, code = null, local = false, remote = null, connect = null, restore = null, keepTrying = false }) {
  leaveOnline();
  const play = { role, name, code, local, session: null, seats: [], lobby: null, refusal: null };
  const current = () => onlinePlay === play;
  play.session = createOnlineSession({
    role, remote, connect, name, restore, keepTrying,
    token: deviceToken(),
    fingerprint: deviceFingerprint(),
    onSnapshot: state => storeReferee(state),
    on: {
      lobby: (lobby) => {
        if (!current()) return;
        play.lobby = lobby;
        renderOnline();
      },
      start: (info) => { if (current()) onlineStarted(play, info); },
      seats: (seats) => { if (current()) onlineSeats(play, seats); },
      refused: (reason, n) => {
        if (!current()) return;
        if (n !== undefined) {
          showNotif('⛔', reason, 'negative');
          return;
        }
        play.refusal = reason;
        onlineEnded(reason);
      },
      failed: (reason) => { if (current()) onlineEnded(failureMessage(reason)); },
      hostSilent: (silent) => {
        if (current() && play.lobby) setOnlineStatus(silent ? 'L\'hôte ne répond plus…' : '');
      },
      hostLeft: (reason) => {
        if (!current()) return;
        setOnlineStatus(reason === 'peer-unavailable'
          ? 'Salon introuvable pour l\'instant (l\'hôte recharge peut-être sa page) : nouvelle tentative…'
          : 'Connexion avec l\'hôte perdue : nouvelle tentative…');
      },
      reconnected: () => { if (current()) setOnlineStatus(''); },
      closed: () => {
        if (current()) onlineEnded(session ? 'L\'hôte a arrêté la partie.' : 'L\'hôte a fermé le salon.');
      },
      mismatch: () => { if (current() && session?.online) session.controller.requestRebuild('écart'); },
      playerMismatch: (playerId, turn) => session?.log.ui('écart chez un joueur', { playerId, turn }),
      error: (message) => { if (current()) setOnlineStatus(message); },
    },
  });
  onlinePlay = play;
  storeRoom({ role, code, name, local });
  if (role === 'host') play.session.referee.setInfo(lobbySettings());
  keepScreenAwake(true);
  renderOnline();
  return play;
}

// Quitter la partie en ligne : un invité laisse sa place à l'IA, l'hôte arrête la partie
function leaveOnline() {
  if (!onlinePlay) return;
  const play = onlinePlay;
  onlinePlay = null;
  play.session.leave();
  if (play.role === 'host') storeReferee(null);
  storeRoom(null);
  setOnlineStatus('');
  if (!session) keepScreenAwake(false);
}

// La partie en ligne s'arrête sans qu'on l'ait quittée : l'hôte l'a arrêtée, une place est
// refusée, la connexion a échoué. Au salon, on revient à l'entrée avec la raison ; en partie, on
// fige le plateau et on propose de revenir au menu.
function onlineEnded(text) {
  const play = onlinePlay;
  onlinePlay = null;
  play?.session.close();
  storeRoom(null);
  setOnlineStatus('');
  if (!session) {
    keepScreenAwake(false);
    renderOnline();
    setOnlineMessage(text, 'error');
    if (!$('online-screen').classList.contains('active')) showOnlineScreen();
    return;
  }
  session.log.ui('partie en ligne arrêtée', { text });
  if ($('victory-screen').classList.contains('active')) {
    $('victory-online-note').textContent = text;
    $('victory-online-note').hidden = false;
    return;
  }
  session.controller.abort();
  if (session.cancelAsk) session.cancelAsk();
  if (session.pick) session.pick.finish(null);
  closeBanner();
  setActionButtons(null);
  const content = openModal('<h3></h3><button class="overlay-btn" data-act="menu">Revenir au menu</button>');
  content.querySelector('h3').textContent = text;
  content.querySelector('[data-act=menu]').addEventListener('click', () => {
    endSession();
    showMenu();
  });
}

// La partie arrive : au début, à une revanche, ou au retour dans une partie en cours
function onlineStarted(play, { newGame, conflict }) {
  const { client } = play.session;
  if (newGame || !session?.online) {
    const built = onlineGame(client);
    if (!built) {
      ui.onlineFailure();
      return;
    }
    launch(built.game, { online: { client, n: built.n, turnIndex: built.turnIndex, speed: client.options.speed || 1 } });
    client.ready();
  } else if (conflict) {
    session.controller.requestRebuild('conflit');
  } else {
    // Retour dans la même partie : elle continue ; si elle a pris du retard, on saute au tour en cours
    client.ready();
    session.controller.requestCatchUp();
  }
}

// Présence et contrôle des sièges : prévenir de ce qui change, et rafraîchir l'affichage
function onlineSeats(play, seats) {
  const before = new Map(play.seats.map(s => [s.playerId, s]));
  play.seats = seats;
  if (!session?.online) return;
  const me = play.session.client.playerId;
  for (const seat of seats) {
    const was = before.get(seat.playerId);
    if (!was || seat.playerId === me) continue;
    const away = s => !s.connected || s.silent;
    if (away(seat) && !away(was)) showNotif('⚠️', `${seat.name} ne répond plus`, 'negative');
    if (!away(seat) && away(was)) showNotif('✅', `${seat.name} est de retour`);
    if (seat.ai !== was.ai) {
      if (seat.ai === 'host') showNotif('🤖', `L'IA joue pour ${seat.name}`);
      else if (seat.ai === 'self') showNotif('🤖', `${seat.name} laisse jouer l'IA`);
      else showNotif('🎮', `${seat.name} reprend la main`);
    }
  }
  updateHUD(session.game);
  refreshControlButtons();
}

// Lance la partie du salon (hôte). plateau : nom d'un plateau, ou « custom:nom » pour un plateau perso
function startOnlineGame({ plateau, objectif = 7500, ia = 0 } = {}) {
  const referee = onlinePlay?.session.referee;
  if (!referee) return { ok: false, reason: 'Seul l\'hôte lance la partie.' };
  const boardName = plateau || (boardsData.Moisson ? 'Moisson' : Object.keys(boardsData)[0]);
  const isCustom = boardName.startsWith('custom:');
  const name = isCustom ? boardName.substring(7) : boardName;
  const boardEntry = isCustom ? MapBuilder.getCustomBoards()[name] : boardsData[name];
  if (!boardEntry) return { ok: false, reason: 'Plateau introuvable.' };
  return referee.start({
    boardEntry, boardName: name, gpGoal: objectif,
    aiPlayers: AI_NAMES.slice(0, ia),
    seed: randomSeed(),
    options: { speed: settings.speed },
  });
}

// === Écran « Jouer en ligne » ===

let openingAttempt = 0; // numéro de l'ouverture de salon en cours : « Retour » l'annule en l'augmentant

function showOnlineScreen({ code = '' } = {}) {
  $('online-name').value = $('online-name').value || settings.onlineName || '';
  if (code) $('online-code').value = code;
  populateBoardSelect($('online-board'));
  if (!onlinePlay) setOnlineMessage('');
  renderOnline();
  showScreen('online-screen');
}

// Réglages choisis par l'hôte, tels que les invités les voient dans le salon
function lobbySettings() {
  const board = $('online-board');
  return {
    plateau: board.selectedOptions[0]?.textContent || board.value,
    objectif: Number($('online-goal').value),
    ia: Number($('online-ai').value) || 0,
  };
}

function renderOnline() {
  const play = onlinePlay;
  $('online-entry').hidden = !!play;
  $('online-lobby').hidden = !play;
  $('btn-online-back').textContent = play ? 'Quitter le salon' : 'Retour';
  if (!play) return;

  const host = play.role === 'host';
  const lobby = play.lobby;
  $('room-code').textContent = play.local ? 'ESSAI' : play.code;
  $('btn-invite').hidden = play.local;

  const list = $('lobby-players');
  list.innerHTML = '';
  if (!lobby) {
    list.innerHTML = '<li class="empty">Connexion au salon…</li>';
  } else {
    lobby.players.forEach((p, i) => {
      const li = document.createElement('li');
      li.style.setProperty('--pc', PLAYER_COLORS[i % PLAYER_COLORS.length]);
      const note = !p.versionOk ? 'version différente' : !p.connected ? 'déconnecté' : p.silent ? 'ne répond plus' : '';
      li.innerHTML = `<span class="lp-name"></span>${i === lobby.you ? '<span class="p-tag you">vous</span>' : ''}`
        + (note ? `<span class="lp-note">${note}</span>` : '');
      li.querySelector('.lp-name').textContent = p.name;
      list.appendChild(li);
    });
  }

  $('lobby-settings').hidden = !host;
  $('btn-online-start').hidden = !host;
  if (host) {
    // Pas plus de joueurs IA que de places libres
    const humans = lobby ? lobby.players.filter(p => p.connected).length : 1;
    const max = Math.max(0, MAX_PLAYERS - humans);
    const select = $('online-ai');
    const wanted = Math.min(Number(select.value) || 0, max);
    select.innerHTML = '';
    for (let n = 0; n <= max; n++) select.add(new Option(String(n), String(n)));
    select.value = String(wanted);
    const problem = play.session.referee.startProblem({ aiPlayers: AI_NAMES.slice(0, wanted) });
    $('btn-online-start').disabled = !!problem;
    $('lobby-info').textContent = problem || 'Tout le monde est là ? Lancez la partie.';
  } else {
    const info = lobby?.info;
    $('lobby-info').textContent = info
      ? `${info.plateau} · objectif ${gp(info.objectif)} GP · ${info.ia} joueur${info.ia > 1 ? 's' : ''} IA. En attente du lancement par l'hôte…`
      : (lobby ? 'En attente du lancement par l\'hôte…' : '');
  }
  if (lobby && lobby.players[lobby.you]?.versionOk === false) {
    setOnlineMessage('Votre version du jeu diffère de celle de l\'hôte : rechargez la page. Juste après une'
      + ' mise à jour du jeu, il peut falloir attendre quelques minutes.', 'error');
  }
}

// Le nom du joueur (retenu pour la prochaine fois), ou null avec un message s'il manque
function onlineName() {
  const name = $('online-name').value.trim();
  if (!name) {
    setOnlineMessage('Choisissez d\'abord votre nom.', 'error');
    $('online-name').focus();
    return null;
  }
  settings.onlineName = name;
  saveSettings();
  return name;
}

function onlineUnavailable() {
  return Object.keys(boardsData).length === 0 ? 'Les plateaux n\'ont pas pu être chargés : rechargez la page.' : null;
}

function setOnlineBusy(busy) {
  $('btn-host').disabled = busy;
  $('btn-join').disabled = busy;
}

// Ouvre le salon de l'hôte auprès du courtier, puis la partie en ligne. `code` : reprendre ce code.
async function hostRoom(name, { code = null, restore = null } = {}) {
  const attempt = ++openingAttempt;
  setOnlineBusy(true);
  setOnlineMessage(code ? 'Réouverture du salon…' : 'Ouverture du salon…', 'info');
  try {
    const room = await openRoom(code ? { code, waitForCode: RESUME_WAIT_MS } : {});
    if (attempt !== openingAttempt) {
      room.transport.close();
      return;
    }
    setOnlineMessage('');
    openOnline({ role: 'host', name, code: room.code, remote: room.transport, restore });
  } catch (error) {
    if (attempt !== openingAttempt) return;
    if (code) {
      storeRoom(null);
      storeReferee(null);
    }
    setOnlineMessage(error.message || failureMessage(), 'error');
  } finally {
    if (attempt === openingAttempt) setOnlineBusy(false);
  }
}

$('btn-host').addEventListener('click', async () => {
  const name = onlineName();
  if (!name) return;
  await boardsReady;
  const problem = onlineUnavailable();
  if (problem) {
    setOnlineMessage(problem, 'error');
    return;
  }
  hostRoom(name);
});

$('btn-join').addEventListener('click', async () => {
  const name = onlineName();
  if (!name) return;
  const code = normalizeCode($('online-code').value);
  if (!code) {
    setOnlineMessage('Le code du salon compte 4 caractères, lettres et chiffres.', 'error');
    $('online-code').focus();
    return;
  }
  await boardsReady;
  const problem = onlineUnavailable();
  if (problem) {
    setOnlineMessage(problem, 'error');
    return;
  }
  setOnlineMessage('');
  openOnline({ role: 'guest', name, code, connect: () => joinRoom(code) });
});
$('online-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('btn-join').click(); });

// Au salon : on le quitte et on revient à l'entrée. À l'entrée : retour au menu, en abandonnant
// un salon en cours d'ouverture.
$('btn-online-back').addEventListener('click', () => {
  if (onlinePlay) {
    leaveOnline();
    setOnlineMessage('');
    renderOnline();
    return;
  }
  openingAttempt++;
  storeRoom(null); // une reprise abandonnée ne recommencera pas au prochain chargement
  storeReferee(null);
  setOnlineBusy(false);
  setOnlineMessage('');
  showMenu();
});

for (const id of ['online-board', 'online-goal', 'online-ai']) {
  $(id).addEventListener('change', () => {
    if (onlinePlay?.role !== 'host') return;
    onlinePlay.session.referee.setInfo(lobbySettings());
    renderOnline();
  });
}

$('btn-online-start').addEventListener('click', () => {
  const result = startOnlineGame({
    plateau: $('online-board').value,
    objectif: Number($('online-goal').value),
    ia: Number($('online-ai').value) || 0,
  });
  if (!result.ok) setOnlineMessage(result.reason, 'error');
});

// Sur téléphone, la feuille de partage du système ; ailleurs, le presse-papiers. Le lien reste
// affiché dans les deux cas, à copier à la main si besoin.
$('btn-invite').addEventListener('click', async () => {
  if (!onlinePlay?.code) return;
  const link = inviteLink(onlinePlay.code);
  $('invite-link').textContent = link;
  $('invite-link').hidden = false;
  try {
    if (navigator.share && isPhone()) {
      await navigator.share({ title: 'Command Board', text: `Rejoins ma partie de Command Board (salon ${onlinePlay.code})`, url: link });
      return;
    }
    await navigator.clipboard.writeText(link);
    setOnlineMessage('Lien copié : envoyez-le aux autres joueurs.', 'info');
  } catch { /* partage annulé, presse-papiers refusé : le lien reste affiché */ }
});

// Au chargement de la page : retour dans le salon de cet onglet (page rechargée), ou invitation
function startOnline() {
  const room = storedRoom();
  if (room?.name) {
    resumeRoom(room);
    return;
  }
  openInvite();
}

// Lien d'invitation (#salon=CODE) : l'écran en ligne, code rempli. Le fragment est retiré de
// l'adresse, pour qu'un rechargement plus tard ne ramène pas à cette invitation.
function openInvite() {
  const code = codeFromHash(window.location.hash);
  if (!code) return;
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
  if (onlinePlay || session) return; // déjà en salon ou en partie : on n'interrompt rien
  showOnlineScreen({ code });
  setOnlineMessage(`Invitation au salon ${code} : choisissez votre nom, puis « Rejoindre ».`, 'info');
}
// Lien ouvert dans un onglet où le jeu l'est déjà : la page n'est pas rechargée
window.addEventListener('hashchange', openInvite);

function resumeRoom(room) {
  if (onlineUnavailable()) {
    storeRoom(null);
    return;
  }
  showOnlineScreen();
  if (room.role === 'guest') {
    // L'hôte peut être lui aussi en train de recharger sa page : on insiste
    const connect = room.local ? () => broadcastClient(LOCAL_CHANNEL) : () => joinRoom(room.code);
    openOnline({ role: 'guest', name: room.name, code: room.code, local: room.local, connect, keepTrying: true });
  } else if (room.local) {
    openOnline({ role: 'host', name: room.name, local: true, remote: broadcastHost(LOCAL_CHANNEL), restore: storedReferee() });
  } else {
    hostRoom(room.name, { code: room.code, restore: storedReferee() });
  }
}

// Essai entre deux onglets de ce navigateur, sans réseau, en local seulement. Dans la console :
//   onglet 1 : enLigneDev.heberger('Ana')      onglet 2 : enLigneDev.rejoindre('Bo')
// puis comme en ligne (écran de salon). enLigneDev.lancer({ ia: 1, objectif: 3000 }) lance depuis
// la console, enLigneDev.etat() résume la partie. Une page rechargée revient d'elle-même.
if (['localhost', '127.0.0.1'].includes(window.location.hostname)) {
  window.enLigneDev = {
    heberger(name = 'Hôte') {
      showOnlineScreen();
      openOnline({ role: 'host', name, local: true, remote: broadcastHost(LOCAL_CHANNEL) });
      return 'Salon ouvert : rejoignez-le depuis un autre onglet.';
    },
    rejoindre(name = 'Invité') {
      showOnlineScreen();
      openOnline({ role: 'guest', name, local: true, connect: () => broadcastClient(LOCAL_CHANNEL) });
      return 'Demande de place envoyée.';
    },
    lancer: options => startOnlineGame(options),
    etat() {
      if (!onlinePlay) return null;
      const { client, referee } = onlinePlay.session;
      return {
        role: onlinePlay.role,
        salon: onlinePlay.lobby?.players || null,
        refus: onlinePlay.refusal,
        partie: client.round,
        joueur: client.playerId,
        sieges: client.seats,
        choix: referee ? referee.choices.length : client.choices.length,
        tourArbitre: client.latestTurn,
      };
    },
    quitter() {
      leaveOnline();
      endSession();
      showMenu();
    },
  };
}

const boardsReady = loadBoards();
showMenu();
boardsReady.then(startOnline);
