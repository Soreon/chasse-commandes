// Point d'entrée : écrans, barre d'état, fenêtres de décision. Les règles sont dans js/engine/,
// le rythme de la partie dans js/controller.js.

import { Game } from './engine/game.js';
import { randomSeed } from './engine/rng.js';
import { RULES } from './engine/config.js';
import { TILE_TYPE_NAMES, countOwnedInZone, countTilesInZone, intrinsicValue } from './engine/board.js';
import { CardType, CARD_TYPE_LABELS, CARD_TYPE_ROLES, HAND_DEFINITIONS, getHandDef, selectCardsForHand } from './engine/cards.js';
import { PLAYER_COLORS, AI_NAMES } from './engine/player.js';
import { GameController, hasSavedGame, loadSavedGame, clearSavedGame, onlineGame, savedGameSummary } from './controller.js';
import { createOnlineSession } from './online/session.js';
import { broadcastHost, broadcastClient } from './online/broadcast.js';
import { openRoom, joinRoom, inviteLink, codeFromHash, normalizeCode, failureMessage } from './online/peer.js';
import { MAX_PLAYERS } from './online/referee.js';
import { newToken } from './online/client.js';
import { engineFingerprint } from './online/sync.js';
import { Renderer3D } from './renderer3dThree.js';
import { MapBuilder } from './mapBuilder.js';
import { escapeHtml, tileTooltipHTML, showTooltip, hideTooltip } from './tooltip.js';
import { SessionLog, hasStoredJournal, downloadStoredJournal } from './sessionLog.js';
import { coveredInsets } from './viewInsets.js';
import { icon, iconForEmoji } from './icons.js';
import { ZONE_IDS, ZONE_COLORS } from './zones.js';

const $ = id => document.getElementById(id);
// Milliers séparés par une espace insécable ordinaire : la police pixel n'a pas l'espace fine
const gp = n => n.toLocaleString('fr-FR').replace(/ /g, ' ');

// Icône pixel de chaque famille de cartes (js/icons.js)
const CARD_TYPE_ICONS = {
  [CardType.BOLT]: 'bolt',
  [CardType.DASH]: 'speed',
  [CardType.SHIELD]: 'shield',
  [CardType.JOKER]: 'crown',
};

// Couleurs du jeu propres à chaque thème : jauge et courbe de chaque joueur
const PLAYER_SHADES = { '#4a9eff': 'bleu', '#ff6b6b': 'rouge', '#50e890': 'vert' };
const gaugeColor = color => (PLAYER_SHADES[color] ? `var(--cc-joueur-${PLAYER_SHADES[color]}-jauge)` : color);
const curveColor = color => (PLAYER_SHADES[color] ? `var(--cc-courbe-${PLAYER_SHADES[color]})` : color);

// Icônes pixel des éléments marqués data-icon (taille : data-size, 14 px par défaut)
function hydrateIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach((el) => {
    if (el.firstElementChild) return;
    el.innerHTML = icon(el.dataset.icon, Number(el.dataset.size) || 14);
  });
}
hydrateIcons();

// Choix segmenté : des boutons à la place d'une liste déroulante, qui reste la référence
// (le code lit et écoute toujours la liste ; data-short donne un libellé court)
function refreshSegmented(select) {
  const group = document.querySelector(`.segmented[data-select="${select.id}"]`);
  if (!group) return;
  const options = [...select.options];
  if (group.children.length !== options.length || options.some((o, i) => group.children[i].dataset.value !== o.value)) {
    group.innerHTML = '';
    group.setAttribute('role', 'radiogroup');
    for (const option of options) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('role', 'radio');
      btn.dataset.value = option.value;
      btn.textContent = option.dataset.short || option.textContent;
      if (group.dataset.unit) btn.insertAdjacentHTML('beforeend', ` <small>${group.dataset.unit}</small>`);
      btn.addEventListener('click', () => {
        if (select.value === option.value) return;
        select.value = option.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        refreshSegmented(select);
      });
      group.appendChild(btn);
    }
  }
  [...group.children].forEach((btn, i) => {
    const checked = options[i].value === select.value;
    btn.setAttribute('aria-checked', String(checked));
    btn.tabIndex = checked ? 0 : -1;
    btn.disabled = options[i].disabled;
  });
}
document.querySelectorAll('.segmented[data-select]').forEach((group) => {
  const select = $(group.dataset.select);
  select.addEventListener('change', () => refreshSegmented(select));
  // Flèches du clavier : d'une option à l'autre, comme des boutons radio
  group.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const buttons = [...group.children].filter(b => !b.disabled);
    const index = buttons.indexOf(document.activeElement);
    const next = buttons[(index + step + buttons.length) % buttons.length];
    next?.click();
    next?.focus();
  });
  refreshSegmented(select);
});

// Curseurs : la piste se remplit jusqu'au pouce
function paintRange(input) {
  const min = Number(input.min) || 0;
  const max = Number(input.max) || 100;
  input.style.setProperty('--fill', `${((Number(input.value) - min) / (max - min)) * 100}%`);
}

const SPEEDS = [1, 2, 4];
const SETTINGS_KEY = 'chasseCommandes.reglages';
const MAX_LOG_ENTRIES = 300; // lignes gardées dans l'historique (☰)

// Partie affichée : { id, game, controller, renderer3d, log, cancelAsk, pick, relabel, online }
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
  const saved = hasSavedGame() ? savedGameSummary() : null;
  $('btn-resume').hidden = !hasSavedGame();
  $('resume-sub').textContent = saved
    ? [saved.boardName, `tour ${saved.turn}`, saved.names.join(', ')].filter(Boolean).join(' · ')
    : '';
  $('btn-last-journal').hidden = !hasStoredJournal();
  showScreen('main-menu');
}

// Nom du joueur : compteur de caractères
function refreshNameCount() {
  const input = $('player-name');
  $('player-name-count').textContent = `${input.value.length}/${input.maxLength}`;
}
$('player-name').addEventListener('input', refreshNameCount);
refreshNameCount();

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
    initBuilderControls();
    builderInitialized = true;
  }
  builder.activate();
  showScreen('builder-screen');
});
$('btn-back-menu').addEventListener('click', showMenu);
$('btn-setup-head-back').addEventListener('click', showMenu);
$('btn-back-rules').addEventListener('click', showMenu);
$('btn-rules-head-back').addEventListener('click', showMenu);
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
    players.push({ name: $('player-name').value.trim() || 'Joueur 1', isHuman: true });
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

  const renderer3d = new Renderer3D();
  try {
    renderer3d.init($('board-3d-wrapper'));
  } catch (e) {
    // Pas de WebGL (accélération graphique coupée, carte graphique refusée) : retour au menu,
    // qui dit quoi faire, plutôt qu'un écran de jeu vide
    console.error(e);
    if (online) leaveOnline();
    else keepScreenAwake(false);
    $('no-3d').hidden = false;
    showMenu();
    return false;
  }
  renderer3d.setFollow(settings.follow);
  renderer3d.setEnvironmentVisible(settings.scenery);
  $('opt-scenery').checked = settings.scenery;
  $('debug-tilt').value = renderer3d.cameraTilt;
  $('debug-tilt-val').textContent = renderer3d.cameraTilt;
  $('debug-pan').value = 0;
  $('debug-pan-val').textContent = 0;
  paintRange($('debug-tilt'));
  paintRange($('debug-pan'));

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
    id: ++sessionCounter, game, controller, renderer3d, log, cancelAsk: null, pick: null, relabel: null, online: !!online,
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

  // Les deux rangées de l'interface dès maintenant : la vue 3D se cadre sur ce qu'elles laissent libre
  updateHUD(game);
  refreshControlButtons();
  updateViewInsets(true);

  // Le plateau 3D lit d'abord les images des cases, puis la partie démarre
  const mine = session;
  renderer3d.generateBoard(game.boardData)
    .then(() => (session === mine ? controller.run() : null)) // sinon : partie quittée entre-temps
    .catch((e) => {
      console.error(e);
      log.error('boucle de jeu', e.message, { stack: e.stack, pending: game.pending });
      addLogEntry(`Erreur : ${e.message}`, 'negative');
      // La partie ne peut plus avancer : on le dit, l'historique n'étant plus affiché en permanence
      if (session === mine) showMessage('Le jeu a rencontré une erreur. Le journal détaillé en garde la trace : ☰, puis Historique.');
    });
  return true;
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
  ended.renderer3d.dispose();
  closeModal();
  closeBanner();
  hideTooltip($('tile-tooltip'));
  setHudMenu(false);
  setPlayerSheet(null);
  setHandOpen(false);
  $('history-overlay').classList.add('hidden');
  $('quit-overlay').classList.add('hidden');
  $('announce-banner').classList.add('hidden');
}

// === Commandes de la partie (volet du bouton ☰) : menu, pause, vitesse, historique, caméra ===

// Bouton du volet : icône et libellé, suivis d'une puce éventuelle (ex. « ×2 »)
function setHudButton(id, iconName, label, chip = '') {
  const btn = $(id);
  const html = `${icon(iconName)}<span class="hud-label">${label}</span>${chip ? `<span class="hud-chip">${chip}</span>` : ''}`;
  if (btn.innerHTML !== html) btn.innerHTML = html;
}

function refreshControlButtons() {
  setHudButton('btn-speed', 'speed', 'Vitesse', `×${settings.speed}`);
  $('btn-follow').classList.toggle('active', settings.follow);
  $('btn-follow').setAttribute('aria-pressed', String(settings.follow));
  $('btn-recenter').classList.toggle('hidden', settings.follow);
  const paused = !!session?.controller.paused;
  setHudButton('btn-pause', paused ? 'play' : 'pause', paused ? 'Reprendre' : 'Pause');
  $('btn-pause').classList.toggle('active', paused);
  // En ligne : ni pause ni vitesse (les autres n'attendraient pas, et c'est l'hôte qui règle
  // la vitesse) ; à la place, laisser l'IA jouer le temps de s'absenter
  const online = !!session?.online;
  $('btn-pause').hidden = online;
  $('btn-speed').hidden = online;
  const seat = online ? localSeat() : null;
  $('btn-autopilot').hidden = !seat;
  setHudButton('btn-autopilot', seat?.ai ? 'play' : 'robot', seat?.ai ? 'Reprendre la main' : 'Laisser jouer l\'IA');
  $('btn-autopilot').classList.toggle('active', !!seat?.ai);
  const fullscreen = !!document.fullscreenElement;
  $('btn-fullscreen').hidden = !document.fullscreenEnabled;
  setHudButton('btn-fullscreen', 'full', fullscreen ? 'Quitter le plein écran' : 'Plein écran');
  $('btn-fullscreen').classList.toggle('active', fullscreen);
}

// Les commandes sont repliées derrière le bouton ☰
function setHudMenu(open) {
  $('hud-top').classList.toggle('menu-open', open);
  $('btn-hud-menu').setAttribute('aria-expanded', String(open));
}
$('btn-hud-menu').addEventListener('click', () => setHudMenu(!$('hud-top').classList.contains('menu-open')));
$('btn-controls-close').addEventListener('click', () => setHudMenu(false));

// Historique : les dernières lignes notées par le jeu, et le journal détaillé à télécharger
function setHistory(open) {
  $('history-overlay').classList.toggle('hidden', !open);
  if (open) $('message-log').scrollTop = $('message-log').scrollHeight; // les plus récentes sont en bas
}
$('btn-history').addEventListener('click', () => {
  setHudMenu(false);
  setHistory(true);
});
$('btn-history-close').addEventListener('click', () => setHistory(false));
$('history-overlay').addEventListener('click', (e) => { if (e.target === e.currentTarget) setHistory(false); });

// Échap referme ce qui est ouvert, le plus en avant d'abord
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!$('history-overlay').classList.contains('hidden')) setHistory(false);
  else if ($('hud-top').classList.contains('menu-open')) setHudMenu(false);
  else if (playerSheetId !== null) setPlayerSheet(null);
  else if (handOpen) setHandOpen(false);
});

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
// Faire glisser le plateau coupe le suivi : ce bouton, posé sur le plateau, y revient d'un appui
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

// === Place prise par l'interface sur le plateau ===

const compactLayout = window.matchMedia('(max-width: 720px), (max-height: 500px)');
// Éléments posés sur le plateau, et le bord qu'ils occupent ('auto' : selon leur forme). Les
// volets ouverts (commandes, fiche d'un joueur, main) ne comptent pas : ils sont de passage.
const BOARD_COVERS = [['hud-top', 'top'], ['hud-bottom', 'bottom'], ['modal-content', 'auto']];
const MIN_FREE_SHARE = 0.4; // part de la largeur et de la hauteur du plateau qui reste toujours libre
// Écran bas (téléphone en paysage) : la vue vise un peu plus bas encore, pour que les annonces
// affichées en haut ne tombent pas sur le pion suivi
const lowScreen = window.matchMedia('(max-height: 500px)');
const ANNOUNCE_ROOM = 36;

// Mesure ce que l'interface recouvre sur chaque bord du plateau. La vue 3D vise alors le centre
// de la zone libre, et les bandeaux s'y centrent (variables CSS --inset-*).
function updateViewInsets(immediate = false) {
  const container = $('board-container');
  const box = container.getBoundingClientRect();
  // Sur grand écran, la fenêtre de décision est étroite mais monte du bas, comme sur téléphone
  const covers = BOARD_COVERS.map(([id, side]) => ({
    rect: $(id).getBoundingClientRect(),
    side: !compactLayout.matches && id === 'modal-content' ? 'bottom' : side,
  }));
  const insets = coveredInsets(box, covers, MIN_FREE_SHARE);

  for (const side of Object.keys(insets)) container.style.setProperty(`--inset-${side}`, `${Math.round(insets[side])}px`);
  // Bas de la rangée du haut : la marge du haut peut être plus courte (fenêtre ouverte), les
  // bandeaux et les notifications, eux, restent sous les fiches des joueurs
  const topRow = $('hud-top').getBoundingClientRect();
  container.style.setProperty('--top-row-bottom', `${Math.round(Math.max(0, topRow.bottom - box.top))}px`);
  noteBannerBottom();
  if (session) {
    const top = insets.top + (compactLayout.matches && lowScreen.matches ? ANNOUNCE_ROOM : 0);
    session.renderer3d.setViewInsets({ ...insets, top }, immediate);
  }
}

// Bas du bandeau affiché en haut du plateau (choix ou annonce) : les notifications et le total des
// dés passent dessous (--banner-bottom). Mesuré sans les animations d'entrée.
function noteBannerBottom() {
  const container = $('board-container');
  let bottom = 0;
  for (const id of ['choice-banner', 'announce-banner']) {
    // Écran bas : le bandeau de choix est en bas du plateau (voir le CSS), il ne gêne rien en haut
    if (id === 'choice-banner' && lowScreen.matches) continue;
    const banner = $(id);
    if (banner.offsetHeight > 0) bottom = Math.max(bottom, banner.offsetTop + banner.offsetHeight);
  }
  container.style.setProperty('--banner-bottom', `${Math.round(bottom)}px`);
  placeDice();
}
const bannerObserver = new ResizeObserver(noteBannerBottom);
for (const id of ['choice-banner', 'announce-banner']) bannerObserver.observe($(id));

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
  // Un appui ailleurs referme le volet ouvert : commandes, fiche d'un joueur, main
  if (!e.target.closest('#hud-controls, #btn-hud-menu')) setHudMenu(false);
  if (playerSheetId !== null && !e.target.closest('#player-sheet, .chip')) setPlayerSheet(null);
  if (handOpen && !e.target.closest('#player-hand, #btn-hand')) setHandOpen(false);
  // Dans la main, un appui ailleurs que sur une carte ou ses pouvoirs repose la carte touchée
  // (sauf sur la croix : le volet rapetisserait sous le doigt avant qu'elle ne le ferme)
  else if (openCardId !== null && !e.target.closest('#card-bubble, #hand-cards .card, #btn-hand-close')) openCard(null);
}, true);

// Un appui sur un élément de la fiche détaillée d'un joueur affiche l'explication que la souris
// montre au survol (attribut title)
document.addEventListener('click', (e) => {
  if (lastPointerType !== 'touch') return;
  const el = e.target.closest('#player-sheet [title]');
  if (!el) return;
  const rect = el.getBoundingClientRect();
  showTooltip($('tile-tooltip'), `<div class="tt-text">${escapeHtml(el.title)}</div>`, rect.left + rect.width / 2, rect.top + 14, true);
});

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
  paintRange(e.target);
  if (session) session.renderer3d.setCameraTilt(val);
});
$('debug-pan').addEventListener('input', (e) => {
  const val = Number(e.target.value);
  $('debug-pan-val').textContent = val;
  paintRange(e.target);
  if (session) session.renderer3d.setCameraPan(val);
});

// === Cartes ===

// Pouvoir qu'une carte joue seule, par famille : son nom est écrit au pied des cartes de la main
const SOLO_POWER = Object.fromEntries(HAND_DEFINITIONS
  .filter(h => h.requiredCards.length === 1 && h.requiredCards[0].count === 1)
  .map(h => [h.requiredCards[0].type, h]));

// Prix d'une parcelle achetée avec cette carte (c'est aussi la valeur qu'elle lui donne)
const cardTileGP = card => RULES.baseTileCost + card.value * RULES.cardValueGP;

// Carte : bandeau de la famille (ce qui compte pour jouer un pouvoir) et valeur en grand (ce qui
// compte pour acheter une parcelle). `price` ajoute le prix de l'achat, dans les fenêtres d'achat.
// `inHand` : carte de la main, qu'on touche pour ouvrir ses pouvoirs ; son pied est un bouton au
// nom du pouvoir qu'elle joue seule.
function cardElement(card, { price = '', isNew = false, inHand = false } = {}) {
  const placeable = card.type !== CardType.JOKER;
  const el = document.createElement('div');
  el.className = `card type-${card.type}`;
  el.dataset.instanceId = card.instanceId;
  if (inHand) {
    el.setAttribute('role', 'button');
    el.tabIndex = 0;
  } else {
    el.title = placeable
      ? `${card.name}. ${CARD_TYPE_ROLES[card.type]} Posée sur une parcelle, elle la fait valoir ${gp(cardTileGP(card))} pièces.`
      : `${card.name}. ${CARD_TYPE_ROLES[card.type]}`;
  }

  const body = placeable ? `<span class="card-value">${card.value}</span>` : `<span class="card-value none">${icon(CARD_TYPE_ICONS[card.type], 28)}</span>`;
  let foot;
  let footClass = '';
  if (inHand) {
    foot = escapeHtml(SOLO_POWER[card.type]?.name || '');
    footClass = ' power';
  } else if (price) {
    foot = `<span class="card-foot-label">Prix</span><span class="card-price">${price}</span>`;
    footClass = ' priced';
  } else foot = `<span class="card-foot-label">${placeable ? 'Valeur' : 'Sans valeur'}</span>`;

  el.innerHTML = `
    <div class="card-head">${icon(CARD_TYPE_ICONS[card.type])}<span class="card-type">${CARD_TYPE_LABELS[card.type] || card.type}</span></div>
    <div class="card-body">${body}</div>
    <div class="card-foot${footClass}">${foot}</div>
    <span class="card-check">${icon('check')}</span>
    ${isNew ? '<span class="card-new">Nouvelle</span>' : ''}
  `;
  return el;
}

// Puce de la famille de cartes (icône de 7 px sur la couleur de la famille)
function typeChip(type) {
  return `<span class="type-chip ${type}" title="${CARD_TYPE_LABELS[type] || type}">${icon(CARD_TYPE_ICONS[type], 7)}</span>`;
}

function requirementIcons(handDef) {
  return handDef.requiredCards.map(req => typeChip(req.type).repeat(req.count)).join('');
}

// « 1 Foudre », « 2 Élan », « 1 Foudre + 1 Élan + 1 Bouclier »…
function requirementText(handDef) {
  return handDef.requiredCards.map(req => `${req.count} ${CARD_TYPE_LABELS[req.type] || req.type}`).join(' + ');
}

// === Affichage de l'état ===

// États en cours d'un joueur : [{ kind, icon, text, num }]. `text` dit ce que l'état fait, `num`
// ce qu'il en reste. La petite fiche du joueur n'en montre que l'icône, sa fiche détaillée tout.
function playerEffects(game, player) {
  const effects = [];
  const add = (kind, iconName, text, num = '') => effects.push({ kind, icon: iconName, text, num });
  const turns = n => `${n} tour${n > 1 ? 's' : ''}`;
  if (player.stunned) add('stun', 'bolt', 'Étourdi : passera son prochain tour');
  if (player.confusedTurns > 0) add('confuse', 'spiral', 'Confus : part au hasard aux croisements', turns(player.confusedTurns));
  if (player.gpProtector > 0) add('shield', 'shield', 'Bouclier : prochaine perte de pièces bloquée', player.gpProtector > 1 ? `×${player.gpProtector}` : '');
  if (player.doubleTollTurns > 0) add('toll', 'coin', 'Péages doublés', turns(player.doubleTollTurns));
  if (player.starTurns > 0) add('good', 'star', 'Bonne étoile : des pièces en plus à chaque tour', turns(player.starTurns));
  if (player.catTurns > 0) add('bad', 'cat', 'Chat noir : des pièces en moins à chaque tour', turns(player.catTurns));
  const cube = game.cubeOf(player.id);
  if (cube) add('cube', 'die', `Sur une Tirelire : elle se brise et paie ${gp(cube.accumulatedGP)} pièces ou plus`, `dans ${cube.counter} pas`);
  if (game.magpieEffect && game.magpieEffect.playerId === player.id) add('good', 'gem', 'La pie voleuse prend des pièces aux adversaires', turns(game.magpieEffect.turnsLeft));
  if (player.boosterPercent > RULES.boosterStart) add('boost', 'boost', 'Multiplicateur du Booster', `${player.boosterPercent} %`);
  return effects;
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

// Étiquettes posées sur le bandeau d'un joueur, en ligne : sa propre place, un siège qui ne
// répond plus, un siège confié à l'IA
function playerTags(game, p) {
  const tags = [];
  if (session?.online && p.id === localPlayerId(game)) tags.push('<span class="p-tag you">vous</span>');
  const seat = seatOf(p.id);
  if (p.isHuman && seat) {
    if (!seat.connected) tags.push('<span class="p-tag away" title="La connexion avec ce joueur est coupée">absent</span>');
    else if (seat.silent) tags.push('<span class="p-tag away" title="Ce joueur ne donne plus signe de vie">muet</span>');
    if (seat.ai === 'self') tags.push('<span class="p-tag" title="Ce joueur laisse l\'IA jouer à sa place">IA</span>');
    if (seat.ai === 'host') tags.push('<span class="p-tag" title="L\'hôte a confié cette place à l\'IA">IA</span>');
  }
  return tags.join('');
}

// Siège d'une partie en ligne dont le joueur ne répond plus
function isAway(p) {
  const seat = seatOf(p.id);
  return !!seat && (!seat.connected || seat.silent);
}

// Hôte d'une partie en ligne : confier à l'IA la place d'un joueur qui ne répond plus, ou la lui
// rendre (boutons de la fiche détaillée du joueur)
function hostActions(p) {
  const seat = seatOf(p.id);
  if (!seat || onlinePlay?.role !== 'host' || p.eliminated) return '';
  if (seat.ai === null && (!seat.connected || seat.silent)) {
    return `<div class="p-actions"><button class="btn small" data-act="take-over" data-player="${p.id}" title="L'IA joue à sa place jusqu'à son retour">${icon('robot')}Faire jouer l'IA</button></div>`;
  }
  if (seat.ai === 'host' && seat.connected && !seat.silent) {
    return `<div class="p-actions"><button class="btn small" data-act="hand-back" data-player="${p.id}" title="Lui rendre sa place">${icon('again')}Rendre sa place</button></div>`;
  }
  return '';
}

// Gain ou perte de pièces : la petite fiche du joueur le montre un moment sur son bandeau
const GAIN_MS = 1500;
let gainTimer = null;
function noteGains(game) {
  if (!session) return {};
  const gains = session.gains || (session.gains = {});
  const now = performance.now();
  for (const p of game.players) {
    const last = gains[p.id];
    if (!last) gains[p.id] = { gp: p.gp, delta: 0, until: 0 };
    else if (last.gp !== p.gp) {
      gains[p.id] = { gp: p.gp, delta: p.gp - last.gp, until: now + GAIN_MS };
      clearTimeout(gainTimer);
      const mine = session;
      gainTimer = setTimeout(() => { if (session === mine) updateHUD(mine.game); }, GAIN_MS + 50);
    }
  }
  return gains;
}

// Réécrit le contenu d'un élément seulement s'il change : un appui en cours garde sa cible
const writtenHTML = new WeakMap();
function setHTML(el, html) {
  if (writtenHTML.get(el) === html) return;
  writtenHTML.set(el, html);
  el.innerHTML = html;
}

const CHECKPOINT_NAMES = { red: 'rouge', blue: 'bleu', yellow: 'jaune', green: 'vert' };
const checkpointSquares = p => Object.keys(CHECKPOINT_NAMES).map(c => `<i class="p-cp ${c}${p.checkpoints[c] ? ' active' : ''}"></i>`).join('');
// Part de l'objectif qu'atteint la fortune d'un joueur, en %
const fortuneShare = (game, p) => Math.max(0, Math.min(100, Math.round(game.netWorth(p) / game.gpGoal * 100)));

// Petite fiche d'un joueur, dans la rangée du haut : son nom, ses pièces en poche, ses états en
// cours (l'icône seule), ses checkpoints à droite et la jauge de sa fortune. Le cadre doré
// désigne celui qui joue. Le reste est dans sa fiche détaillée (playerSheetHTML).
function chipHTML(game, p, gain, now) {
  const isCurrent = p.id === game.currentPlayer.id && !game.over;
  const effects = playerEffects(game, p);
  const cash = gp(p.gp);
  // À partir de 10 000 pièces, des chiffres plus petits (voir .chip-cash) et moins de place pour les états
  const cashSize = cash.length > 6 ? ' huge' : cash.length > 5 ? ' long' : '';
  const iconSize = effects.length > 1 || cashSize ? 7 : 14;
  // Par colonnes de deux : une colonne qui n'a pas la place disparaît en entier (voir .chip-fx)
  const fxColumns = [];
  for (let i = 0; i < effects.length; i += 2) fxColumns.push(effects.slice(i, i + 2));
  const fxWidth = iconSize === 14 ? 14 : fxColumns.length * 9 - 2;
  const fx = effects.length
    ? `<span class="chip-fx" style="--w:${fxWidth}px">${fxColumns.map(column =>
      `<span class="fx-col">${column.map(e => `<span class="fx-${e.kind}">${icon(e.icon, iconSize)}</span>`).join('')}</span>`).join('')}</span>`
    : '';
  const gainTag = gain && gain.until > now && gain.delta !== 0
    ? `<span class="chip-gain ${gain.delta > 0 ? 'up' : 'down'}">${gain.delta > 0 ? '+' : '−'}${gp(Math.abs(gain.delta))}</span>`
    : '';
  const summary = p.eliminated
    ? `${p.name} : faillite`
    : `${p.name} : ${gp(p.gp)} pièces en poche, fortune de ${gp(game.netWorth(p))} pièces sur ${gp(game.gpGoal)}`;
  const body = p.eliminated ? `<span class="chip-out">${icon('warn')}Faillite</span>` : `
      <span class="chip-cash${cashSize}">${cash}</span>${fx}
      <span class="chip-cps">${checkpointSquares(p)}</span>`;
  return `<button class="chip${isCurrent ? ' active' : ''}${p.eliminated ? ' eliminated' : ''}${isAway(p) ? ' away' : ''}"
      style="--pc:${escapeHtml(p.color)};--pc-bar:${escapeHtml(gaugeColor(p.color))}" data-player="${p.id}" title="${escapeHtml(summary)}">
    <span class="chip-head"><span class="chip-name">${escapeHtml(p.name)}</span>${playerTags(game, p)}${gainTag}</span>
    <span class="chip-body">${body}</span>
    <span class="chip-bar"><i style="width:${fortuneShare(game, p)}%"></i></span>
  </button>`;
}

// Fiche détaillée d'un joueur, ouverte en touchant sa petite fiche : tout y est en toutes lettres
let playerSheetId = null;

function playerSheetHTML(game, p) {
  const owned = game.tiles.filter(t => t.owner === p.id).length;
  const done = Object.keys(CHECKPOINT_NAMES).filter(c => p.checkpoints[c]).map(c => CHECKPOINT_NAMES[c]);
  const body = p.eliminated ? `<div class="chip-out">${icon('warn')}Faillite</div>` : `
    <div class="ps-rows">
      <span>Pièces en poche</span><span class="v">${gp(p.gp)}</span>
      <span>Fortune<small>pièces + parcelles</small></span><span class="v">${gp(game.netWorth(p))} / ${gp(game.gpGoal)}</span>
      <div class="ps-gauge"><i style="width:${fortuneShare(game, p)}%"></i></div>
      <span>Parcelles</span><span class="v">${owned}</span>
      <span>Cartes en main</span><span class="v">${p.hand.length}</span>
      <span title="Les 4 checkpoints donnent le bonus de tour.">Checkpoints<small>${done.length ? done.join(', ') : 'aucun'}</small></span><span class="ps-cps">${checkpointSquares(p)}</span>
    </div>
    ${playerEffects(game, p).map(e => `<div class="ps-fx fx-${e.kind}">${icon(e.icon)}<span>${escapeHtml(e.text)}</span>${e.num ? `<span class="num">${e.num}</span>` : ''}</div>`).join('')}`;
  return `<div class="ps-head"><span class="ps-name">${escapeHtml(p.name)}</span>${playerTags(game, p)}
      <button class="sheet-x" data-act="close" aria-label="Fermer la fiche">${icon('close')}</button></div>
    ${body}${hostActions(p)}`;
}

function setPlayerSheet(playerId) {
  playerSheetId = playerId;
  if (session) refreshPlayerSheet(session.game);
  else $('player-sheet').classList.add('hidden');
}

// Met la fiche détaillée en accord avec l'état du jeu (appelé à chaque rafraîchissement)
function refreshPlayerSheet(game) {
  const sheet = $('player-sheet');
  const p = playerSheetId === null ? null : game.players[playerSheetId] || null;
  if (!p) playerSheetId = null;
  sheet.classList.toggle('hidden', !p);
  for (const chip of $('players-list').children) chip.setAttribute('aria-expanded', String(!!p && Number(chip.dataset.player) === p.id));
  setHTML(sheet, p ? playerSheetHTML(game, p) : '');
  if (!p) return;
  sheet.classList.toggle('away', isAway(p));
  sheet.style.setProperty('--pc', p.color);
  sheet.style.setProperty('--pc-bar', gaugeColor(p.color));
  // Sous la petite fiche touchée, sans dépasser de la rangée
  const row = $('hud-top');
  const chip = $('players-list').querySelector(`[data-player="${p.id}"]`);
  const left = chip ? chip.getBoundingClientRect().left - row.getBoundingClientRect().left : 0;
  sheet.style.left = `${Math.max(0, Math.min(left, row.clientWidth - sheet.offsetWidth))}px`;
}
window.addEventListener('resize', () => { if (session && playerSheetId !== null) refreshPlayerSheet(session.game); });

$('players-list').addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  const playerId = Number(chip.dataset.player);
  setPlayerSheet(playerSheetId === playerId ? null : playerId);
});
$('player-sheet').addEventListener('click', (e) => {
  if (e.target.closest('[data-act=close]')) {
    setPlayerSheet(null);
    return;
  }
  const button = e.target.closest('button[data-act]');
  if (!button || onlinePlay?.role !== 'host') return;
  const playerId = Number(button.dataset.player);
  const { referee } = onlinePlay.session;
  if (button.dataset.act === 'take-over') referee.takeOver(playerId);
  else referee.handBack(playerId);
  session?.log.ui(button.dataset.act, { playerId });
});

// Tout ce qui dépend de l'état du jeu : les petites fiches des joueurs, la fiche détaillée
// ouverte, la rangée du bas et la main
function updateHUD(game) {
  $('turn-number').textContent = game.turnNumber;

  const gains = noteGains(game);
  const now = performance.now();
  setHTML($('players-list'), game.players.map(p => chipHTML(game, p, gains[p.id], now)).join(''));
  refreshPlayerSheet(game);
  refreshHand(game);
}

// Une ligne de plus dans l'historique (☰)
function addLogEntry(message, style) {
  const container = $('log-entries');
  const log = $('message-log');
  // Historique ouvert et lu plus haut : on ne ramène pas le lecteur en bas
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 24;
  const entry = document.createElement('div');
  const turnLine = !style && message.startsWith('— ');
  entry.className = `log-entry${style ? ` ${style}` : ''}${turnLine ? ' turn' : ''}`;
  entry.textContent = message;
  container.appendChild(entry);
  while (container.children.length > MAX_LOG_ENTRIES) container.removeChild(container.firstChild);
  if (atBottom) log.scrollTop = log.scrollHeight;
}

// Montants en pièces mis en avant dans un texte (échappé)
function highlightGP(text) {
  return escapeHtml(text).replace(/([+−-]?\d[\d   ]*\s?pièces?)/g, '<b>$1</b>');
}

// `emoji` : celui que donne le moteur (ou un nom d'icône) ; l'icône pixel du même sens s'affiche
function showNotif(emoji, text, style = 'info') {
  const stack = $('notif-stack');
  const toast = document.createElement('div');
  toast.className = `notif-toast ${style}`;
  toast.innerHTML = `<span class="notif-icon">${icon(iconForEmoji(emoji))}</span><span class="notif-text">${highlightGP(text)}</span>`;
  stack.appendChild(toast);
  while (stack.children.length > 4) stack.removeChild(stack.firstChild);
  setTimeout(() => toast.remove(), 2200);
  placeDice();
}

// Le total des dés ne doit pas cacher les notifications (téléphone : les deux sont en haut du plateau).
// Il passe dessous s'il reste la place au-dessus de la rangée du bas, sinon à côté, du côté libre.
// Il ne revient pas à sa place tant qu'il est affiché.
function placeDice(reset = false) {
  const display = $('dice-display');
  if (reset) {
    display.style.top = '';
    display.style.left = '';
  }
  if (display.classList.contains('hidden') || !display.offsetParent) return;
  const dice = display.getBoundingClientRect();
  const toasts = [...$('notif-stack').children].map(t => t.getBoundingClientRect())
    .filter(r => r.right > dice.left && r.left < dice.right && r.bottom > dice.top - 8 && r.top < dice.bottom);
  if (toasts.length === 0) return;
  const parent = display.offsetParent;
  const area = parent.getBoundingClientRect();
  const inset = side => parseFloat(getComputedStyle(parent).getPropertyValue(`--inset-${side}`)) || 0;

  // Dessous, s'il reste de la place au-dessus de la rangée du bas
  const below = Math.max(...toasts.map(r => r.bottom)) + 8;
  const floor = area.bottom - inset('bottom');
  if (below + dice.height <= floor - 8) {
    display.style.top = `${below - area.top}px`;
    return;
  }
  // À côté : à gauche des notifications si elles sont à droite, et inversement
  const left = Math.min(...toasts.map(r => r.left));
  const right = Math.max(...toasts.map(r => r.right));
  const onRight = left + right > area.left + area.right;
  const center = onRight ? left - 8 - dice.width / 2 : right + 8 + dice.width / 2;
  const fits = onRight
    ? center - dice.width / 2 >= area.left + inset('left') + 8
    : center + dice.width / 2 <= area.right - inset('right') - 8;
  if (fits) display.style.left = `${center - area.left}px`;
}

// Faces de dé : cases allumées d'une grille de 3 × 3
const DIE_PIPS = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };

// `faces` : dessiner les dés à plat au-dessus du total ; inutile quand ils viennent de rouler en 3D
let diceTimer = null;
function showDice(rolls, ms, { faces = true } = {}) {
  const display = $('dice-display');
  const row = faces ? `<div class="dice-row">${rolls.map((r) => {
    const pips = DIE_PIPS[r];
    if (!pips) return `<div class="die number">${r}</div>`;
    return `<div class="die" role="img" aria-label="${r}">${Array.from({ length: 9 }, (_, i) => `<i${pips.includes(i) ? ' class="on"' : ''}></i>`).join('')}</div>`;
  }).join('')}</div>` : '';
  const total = rolls.reduce((a, b) => a + b, 0);
  const sum = rolls.length > 1 ? `${rolls.join(' + ')} = <b>${total}</b>` : `<b>${total}</b>`;
  display.innerHTML = `${row}<div class="dice-sum">${sum} pas</div>`;
  display.classList.remove('hidden');
  placeDice(true);
  clearTimeout(diceTimer);
  diceTimer = setTimeout(() => display.classList.add('hidden'), ms);
}

// En dessous, un lancer de dés en 3D ne vaut pas la peine (vitesse de jeu très élevée)
const MIN_ROLL_MS = 300;
const MIN_COINS_MS = 300; // pareil pour les pièces qu'une case verse au joueur
const SHOW_TOTAL_MS = 900; // durée minimale d'affichage du total des dés

// Dés du joueur lancés en 3D ; seul leur total s'affiche, quand ils s'arrêtent. Sans lancer en 3D
// (bibliothèque de physique pas encore chargée, effet trop bref), les dés à plat et le total
// s'affichent tout de suite.
function rollDice(effect, ms) {
  const mine = session;
  if (!mine) return Promise.resolve();
  const roll = ms >= MIN_ROLL_MS
    ? mine.renderer3d.rollDice(effect.rolls, effect.playerId, ms, (left) => {
      // Assez longtemps pour être lu, même si l'écran rame et que l'arrêt des dés arrive tard
      if (session === mine) showDice(effect.rolls, Math.max(left, SHOW_TOTAL_MS), { faces: false });
    })
    : null;
  if (roll) return roll;
  showDice(effect.rolls, ms - 100);
  return Promise.resolve();
}

// === Fenêtre de décision et bandeau de choix ===

function openModal(html) {
  const content = $('modal-content');
  content.innerHTML = html;
  hydrateIcons(content);
  $('modal-overlay').classList.remove('hidden');
  content.scrollTop = 0;
  return content;
}

function closeModal() {
  $('modal-overlay').classList.add('hidden');
  $('modal-content').innerHTML = '';
}

// En-tête d'une fenêtre : carré de couleur avec l'icône, titre (et étiquette au-dessus)
function sheetHead(iconName, title, { chip = 'var(--cc-or)', kicker = '', loss = false } = {}) {
  return `<div class="sheet-head${loss ? ' loss' : ''}">
    <span class="title-chip${loss ? ' loss' : ''}"${loss ? '' : ` style="--chip:${chip}"`}>${icon(iconName, 21)}</span>
    <div>${kicker ? `<span class="label sheet-kicker">${escapeHtml(kicker)}</span>` : ''}<h3>${escapeHtml(title)}</h3></div>
  </div>`;
}

// « En poche 936 pièces → 686 pièces »
function moneyLine(before, after, label = 'En poche') {
  const changes = after !== null && after !== before;
  return `<div class="money-line">${icon('coin')}<span>${label}</span><span class="amount">${gp(before)}${changes ? '' : ' pièces'}</span>`
    + (changes ? `<span class="arrow-ic">${icon('arrow', 7)}</span><span class="amount ${after < 0 ? 'bad' : 'after'}">${gp(after)} pièces</span>` : '')
    + '</div>';
}

function zoneOf(game, tile) {
  if (!tile.zone) return null;
  const def = game.boardData.zones?.find(z => z.id === tile.zone);
  return { name: def?.name || tile.zone, color: def?.color || 'var(--cc-zone-b)' };
}

// Encart d'une case : numéro, type, zone ; et, pour `player`, ses parcelles dans la zone
function tilePlate(game, tile, player = null, { strip = '', extra = '' } = {}) {
  const zone = zoneOf(game, tile);
  let html = `<div class="info-plate">${strip}
    <div class="tile-line"><span class="tag">Case ${tile.id}</span><b>${TILE_TYPE_NAMES[tile.type] || tile.type}</b>
    ${zone ? `<span class="zone-chip" style="--zc:${zone.color}">${escapeHtml(zone.name)}</span>` : ''}</div>`;
  if (zone && player) {
    const zoneTiles = game.tiles.filter(t => t.zone === tile.zone);
    const owned = countOwnedInZone(game.tiles, tile.zone, player.id);
    const squares = zoneTiles.map((t) => {
      const cls = t.owner === player.id ? 'mine' : t.owner !== null ? 'other' : '';
      return `<i class="${cls}"></i>`;
    }).join('');
    html += `<div class="zone-own" style="--zc:${zone.color}"><span class="zone-squares">${squares}</span>
      <span>Vous y possédez ${owned} parcelle${owned > 1 ? 's' : ''} sur ${countTilesInZone(game.tiles, tile.zone)}</span></div>`;
  }
  return `${html}${extra}</div>`;
}

function levelPips(level, next = null) {
  return `<span class="level-pips" aria-label="Niveau ${level} sur ${RULES.maxLevel}">${Array.from({ length: RULES.maxLevel }, (_, i) => {
    const cls = i < level ? 'on' : (next !== null && i < next ? 'next' : '');
    return `<i class="${cls}"></i>`;
  }).join('')}</span>`;
}

// `hint` : précision affichée sous la question (sauf sur téléphone en paysage, où la place manque)
// `steps` : pas restants (choix de direction) ; `iconName` : carré d'icône à gauche
function openBanner(text, hint = '', { steps = null, iconName = null } = {}) {
  $('choice-text').textContent = text;
  $('choice-hint').textContent = hint;
  $('choice-steps').hidden = steps === null;
  $('choice-steps-n').textContent = steps ?? '';
  const chip = $('choice-icon');
  chip.hidden = !iconName;
  chip.innerHTML = iconName ? icon(iconName, 21) : '';
  $('choice-buttons').innerHTML = '';
  $('choice-banner').classList.remove('hidden');
  return $('choice-buttons');
}

function closeBanner() {
  $('choice-banner').classList.add('hidden');
  $('choice-buttons').innerHTML = '';
}

// === Rangée du bas et main de cartes ===
// Le bouton des cartes montre la main en miniature et ouvre son volet ; y toucher une carte liste
// les pouvoirs qu'elle permet. À côté : le dé quand on attend notre lancer, sinon le nom de celui
// qui joue.

// Volet de la main ouvert, carte touchée, et début de tour en attente de réponse sur cet appareil
let handOpen = false;
let openCardId = null;
let turnAsk = null; // { request, game, player, finish }
let shownCardId = null; // carte dont les pouvoirs sont déjà à l'écran
const coarsePointer = window.matchMedia('(pointer: coarse)');

function setHandOpen(open) {
  handOpen = open;
  if (!open) openCardId = null;
  if (session) refreshHand(session.game);
  else $('player-hand').classList.add('hidden');
}

// Touche une carte de la main (son volet s'ouvre s'il ne l'était pas), ou la repose (null)
function openCard(instanceId) {
  openCardId = instanceId;
  if (instanceId !== null) handOpen = true;
  if (session) refreshHand(session.game);
}

// « Foudre 5 », « Foudre 5 et Élan 3 », « Foudre 2, Foudre 5 et Élan 3 »
const listFr = items => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} et ${items[items.length - 1]}`);

// Cartes dépensées pour ce pouvoir si on le joue depuis cette carte : les plus faibles, la carte
// touchée prenant la place d'une carte de sa famille
function cardsForPower(hand, handDef, card) {
  const picked = selectCardsForHand(hand, handDef);
  if (!picked || picked.includes(card)) return picked;
  const swap = picked.find(c => c.type === card.type);
  return picked.map(c => (c === swap ? card : c));
}

function cardBubbleHTML(card, viewer) {
  const ask = turnAsk && turnAsk.request.playerId === viewer.id ? turnAsk : null;
  const counts = {};
  for (const c of viewer.hand) counts[c.type] = (counts[c.type] || 0) + 1;
  const rows = HAND_DEFINITIONS.filter(h => h.requiredCards.some(req => req.type === card.type)).map((handDef) => {
    const missing = handDef.requiredCards
      .map(req => [req.type, req.count - (counts[req.type] || 0)])
      .filter(([, n]) => n > 0)
      .map(([type, n]) => (type === CardType.JOKER ? `${n} Joker${n > 1 ? 's' : ''}` : `${n} carte${n > 1 ? 's' : ''} ${CARD_TYPE_LABELS[type]}`));
    const playable = !!ask && ask.request.hands.includes(handDef.type);
    let note;
    if (missing.length > 0) note = `Il manque ${listFr(missing)}.`;
    else {
      const others = cardsForPower(viewer.hand, handDef, card).filter(c => c !== card).map(c => c.name);
      note = handDef.description + (others.length > 0 ? ` Avec ${listFr(others)}.` : '');
    }
    return `<button class="bubble-opt${missing.length > 0 ? ' missing' : ''}" data-hand="${handDef.type}"${playable ? '' : ' disabled'}>
      <span class="hand-req">${requirementIcons(handDef)}</span>
      <span class="txt"><b>${escapeHtml(handDef.name)}</b><small>${escapeHtml(note)}</small></span>
      ${playable ? `<span class="chev">${icon('chev', 7)}</span>` : ''}</button>`;
  }).join('');

  let wait = '';
  if (!ask) wait = 'Les pouvoirs se jouent au début de votre tour, avant de lancer le dé.';
  else if (ask.request.hands.length === 0) wait = 'Vous avez déjà joué un pouvoir ce tour-ci.';
  const keep = card.type === CardType.JOKER
    ? 'Le Joker ne se pose pas sur une parcelle.'
    : `Ou gardez-la : posée sur une parcelle libre, elle l'achète pour ${gp(cardTileGP(card))} pièces.`;
  return `${wait ? `<div class="bubble-wait">${wait}</div>` : ''}
    ${rows}
    <div class="bubble-keep">${keep}</div>`;
}

// Carte en miniature, sur le bouton des cartes : la couleur de sa famille et sa valeur
const miniCardHTML = card => `<span class="mini type-${card.type}"><span>${card.type === CardType.JOKER ? icon(CARD_TYPE_ICONS[card.type], 7) : card.value}</span></span>`;

// Met la rangée du bas et le volet de la main en accord avec l'état du jeu (appelé à chaque
// rafraîchissement)
function refreshHand(game) {
  const current = game.currentPlayer;
  const viewerId = localPlayerId(game);
  const viewer = viewerId === null ? null : game.players[viewerId];
  // Main affichée : celle du joueur de cet appareil, tant qu'il est en jeu (même pendant le tour des autres)
  const hand = viewer && !viewer.eliminated ? viewer.hand : null;
  const playable = turnAsk && viewer && turnAsk.request.playerId === viewer.id ? turnAsk.request.hands.length : 0;

  // Le dé quand on attend notre lancer, sinon qui joue
  const dice = turnAsk ? turnAsk.request.diceCount : 1;
  const myTurn = !game.over && decidesHere(game, current.id);
  $('hud-bottom').classList.toggle('my-roll', !!turnAsk);
  $('btn-roll').hidden = !turnAsk;
  $('roll-btn-title').textContent = dice > 1 ? `Lancer ${dice} dés` : 'Lancer le dé';
  $('turn-plate').hidden = !!turnAsk;
  $('turn-plate').classList.toggle('mine', myTurn);
  $('turn-dot').style.background = current.color;
  $('turn-who').textContent = myTurn ? 'À vous de jouer' : `${current.name} joue…`;

  // Bouton des cartes : la main en miniature, et ce qu'on peut en faire quand c'est notre tour
  const handBtn = $('btn-hand');
  handBtn.hidden = !hand;
  handBtn.disabled = !hand || hand.length === 0;
  if (handBtn.disabled) handOpen = false;
  setHTML($('hand-minis'), hand ? hand.map(miniCardHTML).join('') : '');
  let label = '';
  if (hand && hand.length === 0) label = 'Aucune carte';
  else if (turnAsk) label = playable > 0 ? 'Jouer une carte' : 'Vos cartes';
  $('hand-btn-label').textContent = label;
  handBtn.setAttribute('aria-label', label || 'Vos cartes');
  handBtn.setAttribute('aria-expanded', String(handOpen));

  // Volet de la main
  const sheet = $('player-hand');
  const handEl = $('hand-cards');
  sheet.classList.toggle('hidden', !handOpen);
  setHTML(handEl, hand ? hand.map(card => cardElement(card, { inHand: true }).outerHTML).join('') : '');
  handEl.classList.toggle('waiting', playable === 0);
  $('hand-count').textContent = hand ? `${hand.length} / ${RULES.maxHandSize}` : '';

  const card = hand && handOpen ? hand.find(c => String(c.instanceId) === openCardId) : null;
  if (!card) openCardId = null;
  $('hand-hint').textContent = playable > 0 && !card ? `${coarsePointer.matches ? 'Touchez' : 'Cliquez sur'} une carte pour la jouer` : '';
  for (const el of handEl.querySelectorAll('.card')) {
    const open = !!card && el.dataset.instanceId === openCardId;
    el.classList.toggle('open', open);
    el.setAttribute('aria-expanded', String(open));
  }
  const bubble = $('card-bubble');
  bubble.classList.toggle('hidden', !card);
  bubble.setAttribute('aria-label', card ? `Pouvoirs de la carte ${card.name}` : '');
  setHTML(bubble, card ? cardBubbleHTML(card, viewer) : '');
  // Carte que l'on vient de toucher : si le volet est plus haut que l'écran, ses cartes restent en
  // vue et les pouvoirs défilent au-dessus
  if (card && shownCardId !== openCardId) sheet.scrollTop = sheet.scrollHeight;
  shownCardId = card ? openCardId : null;
}

$('btn-hand').addEventListener('click', () => setHandOpen(!handOpen));
$('btn-hand-close').addEventListener('click', () => setHandOpen(false));
$('hand-cards').addEventListener('click', (e) => {
  const el = e.target.closest('.card');
  if (el) openCard(openCardId === el.dataset.instanceId ? null : el.dataset.instanceId);
});
$('hand-cards').addEventListener('keydown', (e) => {
  if ((e.key !== 'Enter' && e.key !== ' ') || !e.target.classList.contains('card')) return;
  e.preventDefault();
  e.target.click();
});
$('card-bubble').addEventListener('click', (e) => {
  const opt = e.target.closest('.bubble-opt:not(:disabled)');
  if (!opt || !turnAsk) return;
  const { request, game, player, finish } = turnAsk;
  const cardId = openCardId;
  setHandOpen(false); // la fenêtre du pouvoir prend la suite ; son bouton « Retour » rouvre la main
  openHandDetail(getHandDef(opt.dataset.hand), player, request, game, finish, cardId);
});

// Clic sur une case du plateau parmi `tileIds`
function pickTile(tileIds, arrowsFrom = null) {
  const mine = session;
  return new Promise((resolve) => {
    let done = false;
    const finish = (tileId) => {
      if (done) return;
      done = true;
      mine.pick = null;
      mine.renderer3d.cancelPick();
      resolve(tileId);
    };
    mine.pick = { finish };
    mine.renderer3d.pickTile({ tileIds, arrowsFrom }).then((tileId) => {
      if (tileId !== null) finish(tileId);
    });
  });
}

// Flèche à l'écran -> rotation de l'icône « flèche vers la droite »
const ARROW_ROTATION = { '→': '0deg', '↗': '-45deg', '↑': '-90deg', '↖': '-135deg', '←': '180deg', '↙': '135deg', '↓': '90deg', '↘': '45deg' };

// Ligne secondaire d'une case : zone et propriétaire
function tileSub(game, tile) {
  const parts = [];
  const zone = zoneOf(game, tile);
  if (zone) parts.push(zone.name);
  if (tile.owner !== null) parts.push(game.players[tile.owner].name);
  return parts.join(' • ');
}

// Avant et après une amélioration : valeur et péage (bonus de zone compris)
function upgradePreview(tile) {
  const mult = intrinsicValue(tile) > 0 ? tile.currentValue / intrinsicValue(tile) : 1;
  const value = Math.floor(intrinsicValue(tile, tile.level + 1) * mult);
  return { value, toll: Math.floor(value * (RULES.tollRates[tile.level + 1] || 0)) };
}

// Chaque fonction met en place l'interface d'une décision, appelle `finish(choix)` quand le
// joueur a répondu, et retourne de quoi tout refermer.
const ASKERS = {
  // Début de tour : jouer un pouvoir (depuis la main), puis lancer le dé
  turn(request, game, finish) {
    const player = game.players[request.playerId];
    $('btn-roll').onclick = () => finish({ action: 'roll' });
    turnAsk = { request, game, player, finish };
    refreshHand(game);
    return () => {
      turnAsk = null;
      $('btn-roll').onclick = null;
      handOpen = false;
      openCardId = null;
      closeModal();
      refreshHand(game);
    };
  },

  // Intersection : flèches cliquables sur le plateau, doublées de boutons
  direction(request, game, finish) {
    const player = game.players[request.playerId];
    const steps = request.stepsRemaining;
    const buttons = openBanner('Choisissez une direction', 'Touchez une flèche sur le plateau ou ici.', { steps });

    const relabel = () => {
      buttons.querySelectorAll('button').forEach((btn) => {
        const tileId = Number(btn.dataset.tileId);
        const arrow = session ? session.renderer3d.screenArrow(player.position, tileId) : '';
        btn.querySelector('.dir-arrow').style.setProperty('--rot', ARROW_ROTATION[arrow] || '0deg');
      });
    };
    for (const move of request.moves) {
      const tile = game.tiles[move.tileId];
      const btn = document.createElement('button');
      btn.className = 'dir-btn';
      btn.dataset.tileId = move.tileId;
      btn.innerHTML = `<span class="dir-arrow">${icon('arrow', 21)}</span><span class="dir-text"><span class="dir-label"></span><span class="dir-sub"></span></span>`;
      btn.querySelector('.dir-label').textContent = (TILE_TYPE_NAMES[tile.type] || tile.type) + (move.isLink ? ' · téléporteur' : '');
      btn.querySelector('.dir-sub').textContent = tileSub(game, tile);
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
    const content = openModal(`
      ${sheetHead('tile', 'Acheter cette parcelle ?', { chip: 'var(--cc-zone-e)' })}
      ${tilePlate(game, tile, player)}
      <div class="sheet-section">
        <div class="sheet-label"><span class="label">Carte à poser</span><span class="hint">Elle fixe le prix et la valeur de la parcelle.</span></div>
        <div class="card-row" id="buy-cards"></div>
      </div>
      <div id="buy-money">${moneyLine(player.gp, null)}</div>
      <div class="sheet-actions">
        <button class="btn" data-act="skip">Passer</button>
        <button class="btn btn-gold" data-act="ok" disabled>Choisissez une carte</button>
      </div>
    `);

    let selected = null;
    const okBtn = content.querySelector('[data-act=ok]');
    const row = content.querySelector('#buy-cards');
    const options = new Map(request.options.map(o => [o.cardId, o]));
    // Les cartes qui ne peuvent pas être posées restent visibles, grisées, après les autres
    const cards = [...player.hand].sort((a, b) => {
      const oa = options.get(a.instanceId);
      const ob = options.get(b.instanceId);
      if (!oa || !ob) return oa ? -1 : ob ? 1 : 0;
      return oa.cost - ob.cost;
    });
    for (const card of cards) {
      const option = options.get(card.instanceId);
      const el = cardElement(card, option ? { price: gp(option.cost) } : {});
      if (!option) {
        el.classList.add('unusable');
        el.title = card.type === CardType.JOKER ? 'Un Joker ne se pose pas sur une parcelle.' : 'Cette carte ne peut pas être posée ici.';
      } else {
        el.addEventListener('click', () => {
          row.querySelectorAll('.card').forEach(c => c.classList.remove('selected'));
          el.classList.add('selected');
          selected = option;
          okBtn.disabled = false;
          okBtn.textContent = `Acheter · ${gp(option.cost)} pièces`;
          content.querySelector('#buy-money').innerHTML = moneyLine(player.gp, player.gp - option.cost);
          hydrateIcons(content);
        });
      }
      row.appendChild(el);
    }
    okBtn.addEventListener('click', () => selected && finish({ cardId: selected.cardId }));
    content.querySelector('[data-act=skip]').addEventListener('click', () => finish(null));
    return closeModal;
  },

  upgrade(request, game, finish) {
    const player = game.players[request.playerId];
    const tile = game.tiles[request.tileId];
    const after = upgradePreview(tile);
    const content = openModal(`
      ${sheetHead('up', 'Améliorer cette parcelle ?', { chip: 'var(--cc-succes)' })}
      ${tilePlate(game, tile, null, {
        extra: `<div class="tile-line"><span class="label">Niveau</span><b>${request.level} → ${request.level + 1}</b>${levelPips(request.level, request.level + 1)}</div>`,
      })}
      <div class="info-plate well compare-rows">
        <span class="k">Valeur</span><span class="v">${gp(tile.currentValue)}</span><span>${icon('arrow', 7)}</span><span class="v new">${gp(after.value)} pièces</span>
        <span class="k">Péage</span><span class="v">${gp(tile.tollValue)}</span><span>${icon('arrow', 7)}</span><span class="v new">${gp(after.toll)} pièces</span>
      </div>
      ${moneyLine(player.gp, player.gp - request.cost)}
      <div class="sheet-actions">
        <button class="btn" data-act="skip">Passer</button>
        <button class="btn btn-gold" data-act="ok">Améliorer · ${gp(request.cost)} pièces</button>
      </div>
    `);
    content.querySelector('[data-act=ok]').addEventListener('click', () => finish({ upgrade: true }));
    content.querySelector('[data-act=skip]').addEventListener('click', () => finish({ upgrade: false }));
    return closeModal;
  },

  // N'est demandé que si le joueur a de quoi racheter la parcelle
  toll(request, game, finish) {
    const player = game.players[request.playerId];
    const owner = game.players[request.ownerId];
    const tile = game.tiles[request.tileId];
    const strip = `<div class="owner-strip" style="--pc:${owner.color}">Case de ${escapeHtml(owner.name)}<span class="label">Niveau ${tile.level}</span></div>`;
    const content = openModal(`
      ${sheetHead('coin', 'Péage !', { loss: true })}
      ${tilePlate(game, tile, null, { strip, extra: `<div class="tile-line">${levelPips(tile.level)}</div>` })}
      <div class="info-plate well">
        <div class="big-amount"><span class="label">À payer à ${escapeHtml(owner.name)}</span><span class="num">${gp(request.toll)}<small> pièces</small></span></div>
        ${moneyLine(player.gp, player.gp - request.toll)}
      </div>
      <p class="hint">Racheter la parcelle la ramène au niveau 1 et elle devient la vôtre.</p>
      <div class="sheet-actions">
        <button class="btn" data-act="buyout">Racheter · ${gp(request.buyoutCost)} pièces</button>
        <button class="btn btn-gold" data-act="pay">Payer ${gp(request.toll)} pièces</button>
      </div>
    `);
    content.querySelector('[data-act=pay]').addEventListener('click', () => finish({ action: 'pay' }));
    content.querySelector('[data-act=buyout]').addEventListener('click', () => finish({ action: 'buyout' }));
    return closeModal;
  },

  // Case Bonus : acheter la case, qui porte déjà une carte
  bonus(request, game, finish) {
    const player = game.players[request.playerId];
    const tile = game.tiles[request.tileId];
    const content = openModal(`
      ${sheetHead('gem', 'Acheter cette case Bonus ?', { chip: 'var(--cc-zone-b)' })}
      <p>Une carte y est déjà posée : vous ne dépensez aucune carte de votre main.</p>
      <div class="card-row static" id="bonus-card"></div>
      ${tilePlate(game, tile, player)}
      <div class="info-plate well">
        <div class="big-amount"><span class="label">Prix</span><span class="num" style="color:var(--cc-accent)">${gp(request.cost)}<small> pièces</small></span></div>
        ${moneyLine(player.gp, player.gp - request.cost)}
      </div>
      <div class="sheet-actions">
        <button class="btn" data-act="skip">Passer</button>
        <button class="btn btn-gold" data-act="ok">Acheter · ${gp(request.cost)} pièces</button>
      </div>
    `);
    content.querySelector('#bonus-card').appendChild(cardElement(request.card));
    content.querySelector('[data-act=ok]').addEventListener('click', () => finish({ buy: true }));
    content.querySelector('[data-act=skip]').addEventListener('click', () => finish({ buy: false }));
    return closeModal;
  },

  // Une parcelle à la fois : le moteur redemande tant que la dette n'est pas couverte
  forcedSale(request, game, finish) {
    const content = openModal(`
      ${sheetHead('warn', 'Vente forcée', { loss: true })}
      <p>Il vous manque <b style="color:var(--cc-erreur)">${gp(request.debt)} pièces</b> : choisissez une parcelle à vendre. Elle part pour sa valeur.</p>
      <div class="sheet-section">
        <div class="sheet-label"><span class="label">Vente choisie</span><span class="label" id="sale-count">0 / ${gp(request.debt)}</span></div>
        <div class="sale-gauge"><div id="sale-fill" style="width:0%"></div></div>
      </div>
      <div class="choice-list column" id="sale-tiles"></div>
      <div class="sheet-actions"><button class="btn btn-gold" data-act="ok" disabled>Choisissez une parcelle</button></div>
    `);
    const list = content.querySelector('#sale-tiles');
    const okBtn = content.querySelector('[data-act=ok]');
    let chosen = null;
    const owned = request.tileIds.map(id => game.tiles[id]).sort((a, b) => a.currentValue - b.currentValue);
    for (const tile of owned) {
      const zone = zoneOf(game, tile);
      const btn = document.createElement('button');
      btn.className = 'list-row';
      btn.setAttribute('aria-pressed', 'false');
      btn.innerHTML = `
        <span class="list-main"><strong>Case ${tile.id} · ${TILE_TYPE_NAMES[tile.type] || tile.type}</strong>
          <small>${zone ? escapeHtml(zone.name) : 'Sans zone'}</small></span>
        <span class="tag">Nv ${tile.level}</span>
        <span class="list-side"><span class="num">${gp(tile.currentValue)}</span><span class="label">pièces</span></span>`;
      btn.addEventListener('mouseenter', () => session?.renderer3d.focusTile(tile.id));
      btn.addEventListener('click', () => {
        chosen = tile;
        list.querySelectorAll('.list-row').forEach((b) => {
          b.classList.toggle('chosen', b === btn);
          b.setAttribute('aria-pressed', String(b === btn));
        });
        content.querySelector('#sale-count').textContent = `${gp(tile.currentValue)} / ${gp(request.debt)}`;
        content.querySelector('#sale-fill').style.width = `${Math.min(100, Math.round(tile.currentValue / request.debt * 100))}%`;
        okBtn.disabled = false;
        okBtn.textContent = `Vendre · ${gp(tile.currentValue)} pièces`;
        session?.renderer3d.focusTile(tile.id);
      });
      list.appendChild(btn);
    }
    okBtn.addEventListener('click', () => chosen && finish({ tileId: chosen.id }));
    return closeModal;
  },

  teleport(request, _game, finish) {
    openBanner('Choisissez où vous poser', 'Montgolfière : touchez une case. Faites glisser le plateau pour en voir d\'autres.', { iconName: 'portal' });
    pickTile(request.tileIds).then((tileId) => {
      if (tileId !== null) finish({ tileId });
    });
    return () => {
      if (session?.pick) session.pick.finish(null);
      closeBanner();
    };
  },

  gust(request, game, finish) {
    const targets = request.targetIds.map(id => game.players[id]);
    const chooseTile = (target) => {
      closeModal();
      openBanner(`Où envoyer ${target.name} ?`, 'Bourrasque : touchez une case. Faites glisser le plateau pour en voir d\'autres.', { iconName: 'target' });
      pickTile(request.tileIds).then((tileId) => {
        if (tileId !== null) finish({ targetId: target.id, tileId });
      });
    };

    if (targets.length === 1) {
      chooseTile(targets[0]);
    } else {
      const content = openModal(`
        ${sheetHead('target', 'Quel adversaire déplacer ?', { chip: 'var(--cc-zone-a)', kicker: 'Bourrasque' })}
        <div class="choice-list" id="gust-targets"></div>
      `);
      for (const target of targets) {
        content.querySelector('#gust-targets').appendChild(opponentRow(target, () => chooseTile(target)));
      }
    }
    return () => {
      if (session?.pick) session.pick.finish(null);
      closeBanner();
      closeModal();
    };
  },
};

// Ligne d'un adversaire à choisir : couleur, nom, pièces et position
function opponentRow(target, onClick) {
  const btn = document.createElement('button');
  btn.className = 'list-row';
  btn.dataset.id = target.id;
  btn.style.setProperty('--pc', target.color);
  btn.innerHTML = `<span class="list-swatch"></span>
    <span class="list-main"><strong></strong><small>Case ${target.position}${target.stunned ? ' · déjà étourdi' : ''}</small></span>
    <span class="list-side"><span class="num">${gp(target.gp)}</span><span class="label">pièces</span></span>`;
  btn.querySelector('strong').textContent = target.name;
  btn.addEventListener('click', onClick);
  return btn;
}

// Détail d'un pouvoir, ouvert depuis la main (pouvoirs de la carte touchée) : cartes dépensées
// (modifiables, celle qu'on a touchée en fait partie) et cible éventuelle
function openHandDetail(handDef, player, request, game, finish, cardId = null) {
  const opponents = game.opponentsOf(player);
  const candidates = player.hand.filter(c => handDef.requiredCards.some(req => req.type === c.type));
  const required = Object.fromEntries(handDef.requiredCards.map(req => [req.type, req.count]));
  const total = handDef.requiredCards.reduce((n, req) => n + req.count, 0);
  const hasChoice = candidates.length > total;
  const mainType = handDef.requiredCards[0]?.type;
  const chipColor = { [CardType.BOLT]: 'var(--cc-type-foudre)', [CardType.DASH]: 'var(--cc-type-elan)', [CardType.SHIELD]: 'var(--cc-type-bouclier)', [CardType.JOKER]: 'var(--cc-type-joker)' }[mainType];

  // Par défaut : la carte touchée, complétée par les cartes les plus faibles
  const touched = cardId === null ? null : player.hand.find(c => c.instanceId === cardId);
  let selected = (touched ? cardsForPower(player.hand, handDef, touched) : selectCardsForHand(player.hand, handDef)).map(c => c.instanceId);
  let targetId = handDef.needsTarget && opponents.length === 1 ? opponents[0].id : null;

  const content = openModal(`
    ${sheetHead(CARD_TYPE_ICONS[mainType] || 'hand', handDef.name, { chip: chipColor, kicker: 'Pouvoir' })}
    <p>${escapeHtml(handDef.description)}</p>
    <div class="sheet-section">
      <div class="sheet-label"><span class="label">Cartes utilisées · ${requirementText(handDef)}</span>${hasChoice ? '<span class="hint">Touchez une carte pour changer.</span>' : ''}</div>
      <div class="card-row" id="hand-pick"></div>
    </div>
    ${handDef.needsTarget ? '<div class="sheet-section"><span class="label">Cible</span><div class="choice-list" id="hand-targets"></div></div>' : ''}
    <div class="sheet-actions">
      <button class="btn" data-act="back">${icon('back')}Retour</button>
      <button class="btn btn-gold" data-act="ok">Jouer</button>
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
    const target = targetId === null ? null : game.players[targetId];
    okBtn.textContent = target ? `Jouer ${handDef.name} sur ${target.name}` : (handDef.needsTarget ? 'Choisissez une cible' : `Jouer ${handDef.name}`);
    content.querySelectorAll('#hand-targets .list-row').forEach(btn => btn.classList.toggle('chosen', Number(btn.dataset.id) === targetId));
  };

  // Toute la main est montrée : les cartes qui ne servent pas à ce pouvoir sont grisées
  for (const card of player.hand) {
    const el = cardElement(card);
    const usable = candidates.includes(card);
    if (!usable) el.classList.add('unusable');
    else if (hasChoice) {
      el.addEventListener('click', () => {
        if (selected.includes(card.instanceId)) return;
        // Remplace la plus ancienne carte choisie de la même famille
        const sameType = selected.filter(id => player.hand.find(c => c.instanceId === id).type === card.type);
        if (sameType.length >= required[card.type]) selected = selected.filter(id => id !== sameType[0]);
        selected.push(card.instanceId);
        refresh();
      });
    }
    if (!usable || !hasChoice) el.style.cursor = 'default';
    row.appendChild(el);
  }

  if (handDef.needsTarget) {
    const targetsEl = content.querySelector('#hand-targets');
    for (const target of opponents) {
      targetsEl.appendChild(opponentRow(target, () => {
        targetId = target.id;
        refresh();
      }));
    }
  }

  okBtn.addEventListener('click', () => finish({
    action: 'hand', handType: handDef.type, targetId: targetId ?? undefined, cardIds: selected,
  }));
  content.querySelector('[data-act=back]').addEventListener('click', () => {
    closeModal();
    openCard(cardId);
  });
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

// Icône d'un message du moteur, d'après son contenu
const MESSAGE_ICONS = [
  [/Bouclier/, 'shield', 'var(--cc-effet-bouclier)'],
  [/Dégâts/, 'warn', null],
  [/Booster/, 'boost', 'var(--cc-effet-booster)'],
  [/chat noir/i, 'cat', null],
  [/bonne étoile/i, 'star', 'var(--cc-succes)'],
  [/Pie voleuse/, 'gem', 'var(--cc-succes)'],
  [/miel/i, 'coin', 'var(--cc-or)'],
];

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
    const [, iconName, chip] = MESSAGE_ICONS.find(([re]) => re.test(text)) || [null, 'quest', 'var(--cc-zone-a)'];
    const amount = text.match(/([+−-])\s?(\d[\d   ]*)\s?pièces?/);
    const down = amount && amount[1] !== '+';
    const content = openModal(`
      ${sheetHead(iconName, text, { chip: chip || undefined, loss: !chip })}
      ${amount ? `<div class="msg-gain ${down ? 'down' : 'up'}">${icon('coin', 21)}${amount[1] === '-' ? '−' : amount[1]}${amount[2].trim()} pièces</div>` : ''}
      <div class="sheet-actions"><button class="btn btn-gold" data-act="ok">OK</button></div>
    `);
    content.querySelector('[data-act=ok]').addEventListener('click', finish);
    content.querySelector('[data-act=ok]').focus({ preventScroll: true });
  });
}

// === Fin de partie ===

function showVictory(game) {
  const winner = game.players[game.winnerId];
  $('winner-name').textContent = winner.name;
  $('winner-swatch').style.setProperty('--pc', winner.color);
  $('winner-tag').hidden = winner.isHuman;
  $('winner-reason').textContent = game.winReason === 'lastStanding'
    ? 'Dernier joueur en lice : tous les autres ont fait faillite.'
    : `Objectif de ${gp(game.gpGoal)} pièces atteint au tour ${game.turnNumber}.`;

  const scoresEl = $('final-scores');
  scoresEl.innerHTML = '';
  game.getScores().forEach((score, i) => {
    const row = document.createElement('div');
    row.className = `final-score-row${score.eliminated ? ' out' : ''}`;
    row.style.setProperty('--pc', score.color);
    row.innerHTML = `
      <span class="rank">${i + 1}</span>
      <span class="swatch"></span>
      <span class="name"></span>
      <span class="score">${score.eliminated ? 'Faillite' : `${gp(score.netWorth)} pièces`}</span>
    `;
    row.querySelector('.name').textContent = score.name;
    scoresEl.appendChild(row);
  });

  renderFortuneChart(game);

  // En ligne : l'hôte peut relancer avec les mêmes joueurs ; les autres attendent sa revanche
  const role = session?.online && onlinePlay ? onlinePlay.role : null;
  $('btn-rematch').hidden = role !== 'host';
  $('victory-online-note').textContent = 'L\'hôte peut lancer une revanche : elle s\'ouvrira ici.';
  $('victory-online-note').hidden = role !== 'guest';

  showScreen('victory-screen');
}

// Courbe de la fortune de chaque joueur, tour après tour (relevés du journal de la partie),
// avec l'objectif en pointillés, le nom au bout de chaque courbe, une info au survol et un tableau
function renderFortuneChart(game) {
  const block = $('fortune-block');
  const chart = $('fortune-chart');
  const legend = $('fortune-legend');
  const points = game.journal.entries.filter(e => e.type === 'turn' && Array.isArray(e.players));
  const end = game.journal.entries.find(e => e.type === 'end')?.final;
  if (end) points.push(end);
  if (points.length < 2) {
    block.hidden = true;
    return;
  }
  block.hidden = false;

  const W = 480;
  const H = 200;
  const pad = { left: 52, right: 64, top: 12, bottom: 24 };
  const maxNet = Math.max(game.gpGoal, ...points.flatMap(p => p.players.map(q => q.net)));
  const top = Math.ceil(maxNet / 2500) * 2500;
  const x = i => pad.left + (i / (points.length - 1)) * (W - pad.left - pad.right);
  const y = v => pad.top + (1 - Math.max(0, v) / top) * (H - pad.top - pad.bottom);
  const ticks = [];
  for (let v = 0; v <= top; v += top <= 10000 ? 2500 : 5000) ticks.push(v);

  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Fortune des joueurs au fil des tours">`;
  for (const v of ticks) {
    svg += `<line class="grid" x1="${pad.left}" x2="${W - pad.right}" y1="${y(v)}" y2="${y(v)}"/>`;
    svg += `<text class="axis" x="${pad.left - 6}" y="${y(v) + 4}" text-anchor="end">${gp(v)}</text>`;
  }
  svg += `<line class="goal" x1="${pad.left}" x2="${W - pad.right}" y1="${y(game.gpGoal)}" y2="${y(game.gpGoal)}"/>`;
  svg += `<text class="goal-label" x="${pad.left + 4}" y="${y(game.gpGoal) - 5}">Objectif</text>`;
  svg += `<text class="axis" x="${pad.left}" y="${H - 6}">Tour ${points[0].turn}</text>`;
  svg += `<text class="axis" x="${W - pad.right}" y="${H - 6}" text-anchor="end">Tour ${points[points.length - 1].turn}</text>`;
  // Courbes en escalier : la fortune change d'un relevé à l'autre
  const labels = [];
  game.players.forEach((player) => {
    let d = '';
    points.forEach((pt, i) => {
      const net = pt.players.find(q => q.id === player.id)?.net ?? 0;
      d += i === 0 ? `M${x(i)} ${y(net)}` : `H${x(i)}V${y(net)}`;
    });
    svg += `<path class="series" d="${d}" style="stroke:${curveColor(player.color)}"/>`;
    const last = points[points.length - 1].players.find(q => q.id === player.id)?.net ?? 0;
    labels.push({ y: y(last), name: player.name });
  });
  // Noms au bout des courbes, écartés s'ils se chevauchent
  labels.sort((a, b) => a.y - b.y);
  for (let i = 1; i < labels.length; i++) labels[i].y = Math.max(labels[i].y, labels[i - 1].y + 13);
  for (const label of labels) svg += `<text class="axis" x="${W - pad.right + 6}" y="${label.y + 4}">${escapeHtml(label.name)}</text>`;
  svg += `<line class="hover-line" x1="0" x2="0" y1="${pad.top}" y2="${H - pad.bottom}" visibility="hidden" style="stroke:var(--cc-encre-pale);stroke-width:1"/>`;
  svg += '</svg>';
  chart.innerHTML = `${svg}<div class="chart-tip tile-tooltip hidden"></div>
    <button class="menu-link chart-table-btn" type="button">${icon('grid')}Voir en tableau</button>
    <div class="chart-table" hidden></div>`;

  legend.innerHTML = game.players.map(p => `<span style="--pc:${curveColor(p.color)}"><i></i>${escapeHtml(p.name)}</span>`).join('');

  // Survol : ligne verticale et valeurs de chacun à ce tour
  const svgEl = chart.querySelector('svg');
  const tip = chart.querySelector('.chart-tip');
  const line = chart.querySelector('.hover-line');
  svgEl.addEventListener('pointermove', (e) => {
    const rect = svgEl.getBoundingClientRect();
    const sx = (e.clientX - rect.left) * (W / rect.width);
    const i = Math.max(0, Math.min(points.length - 1, Math.round((sx - pad.left) / (W - pad.left - pad.right) * (points.length - 1))));
    line.setAttribute('x1', x(i));
    line.setAttribute('x2', x(i));
    line.setAttribute('visibility', 'visible');
    const rows = game.players.map((p) => {
      const net = points[i].players.find(q => q.id === p.id)?.net ?? 0;
      return `<span class="k"><span class="tt-swatch" style="--pc:${curveColor(p.color)}"></span> ${escapeHtml(p.name)}</span><span class="v num">${gp(net)} pièces</span>`;
    }).join('');
    showTooltip(tip, `<div class="tt-head plain"><span class="tt-title">Tour ${points[i].turn}</span></div><div class="tt-rows">${rows}</div>`, e.clientX, e.clientY, e.pointerType === 'touch');
  });
  svgEl.addEventListener('pointerleave', () => {
    line.setAttribute('visibility', 'hidden');
    hideTooltip(tip);
  });

  // Vue en tableau : une ligne par tour, avec le dernier relevé du tour (un par joueur sinon)
  const table = chart.querySelector('.chart-table');
  const perTurn = [...new Map(points.map(pt => [pt.turn, pt])).values()];
  table.innerHTML = `<table><thead><tr><th>Tour</th>${game.players.map(p => `<th>${escapeHtml(p.name)}</th>`).join('')}</tr></thead><tbody>${
    perTurn.map(pt => `<tr><td>${pt.turn}</td>${game.players.map(p => `<td>${gp(pt.players.find(q => q.id === p.id)?.net ?? 0)}</td>`).join('')}</tr>`).join('')
  }</tbody></table>`;
  const tableBtn = chart.querySelector('.chart-table-btn');
  tableBtn.addEventListener('click', () => {
    table.hidden = !table.hidden;
    tableBtn.lastChild.textContent = table.hidden ? 'Voir en tableau' : 'Masquer le tableau';
  });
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
    session.renderer3d.sync(game);
  },
  log: addLogEntry,
  notif: showNotif,
  // Pièces qui jaillissent de la case vers le joueur ; trop brèves à vitesse très élevée, on
  // s'en passe (le gain reste dans la notification et le journal)
  gain(gain, ms) {
    if (session && ms >= MIN_COINS_MS) session.renderer3d.coinGain(gain, ms);
  },
  rollDice,
  animateMove(effect, ms) {
    return session ? session.renderer3d.animateMove(effect, ms) : Promise.resolve();
  },
  animateTeleport(effect, ms) {
    return session ? session.renderer3d.animateTeleport(effect, ms) : Promise.resolve();
  },
  animateCubeBreak(effect, ms) {
    return session ? session.renderer3d.animateCubeBreak(effect, ms) : Promise.resolve();
  },
  // Annonce : qui joue quoi, avec quel effet. Si des parcelles changent de mains à distance, la caméra
  // s'y rend ensuite et le nouveau propriétaire y apparaît.
  async announce(event, ms, tileMs) {
    const mine = session;
    if (!mine) return;
    const player = mine.game.players[event.playerId];
    const tileIds = event.tileIds || [];

    const banner = $('announce-banner');
    banner.style.setProperty('--pc', player.color);
    banner.style.setProperty('--announce-ms', `${ms}ms`);
    $('announce-icon').innerHTML = icon(iconForEmoji(event.icon), 28);
    const isHand = HAND_DEFINITIONS.some(h => h.name === event.title);
    $('announce-who').textContent = isHand ? `${player.name} joue un pouvoir` : player.name;
    $('announce-title').textContent = event.title;
    $('announce-text').textContent = event.text;
    // La jauge repart de plein à chaque annonce
    const gauge = $('announce-gauge-fill');
    gauge.style.animation = 'none';
    void gauge.offsetWidth;
    gauge.style.animation = '';
    banner.classList.remove('hidden');

    // La plaque du nouveau propriétaire n'apparaîtra qu'à l'arrivée de la caméra
    if (tileIds.length > 0) mine.renderer3d.hideOwnership(tileIds);
    await Promise.all([
      new Promise(resolve => setTimeout(resolve, ms)),
      mine.renderer3d.playEffect(event.fx, event.playerId, ms),
    ]);

    if (session === mine && tileIds.length > 0) await mine.renderer3d.spotlight(tileIds, tileMs, player.color);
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
  const icons = { error: 'warn', info: 'info', success: 'check' };
  el.innerHTML = text ? `${icon(icons[kind] || 'info')}<span>${escapeHtml(text)}</span>` : '';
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
  const content = openModal(`
    ${sheetHead('warn', text, { loss: true })}
    <div class="sheet-actions"><button class="btn btn-gold" data-act="menu">${icon('home', 21)}Revenir au menu</button></div>
  `);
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
    if (!launch(built.game, { online: { client, n: built.n, turnIndex: built.turnIndex, speed: client.options.speed || 1 } })) return;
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
  $('online-title').textContent = play ? 'Salon' : 'Jouer en ligne';
  $('btn-online-back').innerHTML = play ? `${icon('exit')}Quitter le salon` : 'Retour';
  if (!play) {
    $('btn-online-start').hidden = true;
    $('lobby-wait').hidden = true;
    return;
  }

  const host = play.role === 'host';
  const lobby = play.lobby;
  $('room-code').textContent = play.local ? 'ESSAI' : play.code;
  $('btn-invite').hidden = play.local;

  const list = $('lobby-players');
  list.innerHTML = '';
  $('lobby-count').textContent = lobby ? `Joueurs · ${lobby.players.length} / ${MAX_PLAYERS}` : 'Joueurs';
  if (!lobby) {
    list.innerHTML = '<li class="empty">Connexion au salon…</li>';
  } else {
    lobby.players.forEach((p, i) => {
      const li = document.createElement('li');
      li.style.setProperty('--pc', PLAYER_COLORS[i % PLAYER_COLORS.length]);
      const note = !p.versionOk ? 'version différente' : !p.connected ? 'déconnecté' : p.silent ? 'ne répond plus' : '';
      li.innerHTML = '<span class="lp-swatch"></span><span class="lp-name"></span>'
        + (note ? `<span class="lp-note">${icon('warn')}${note}</span>` : '')
        + (i === lobby.you ? '<span class="tag gold">vous</span>' : '')
        + (i === 0 ? '<span class="tag">hôte</span>' : '');
      li.querySelector('.lp-name').textContent = p.name;
      list.appendChild(li);
    });
  }

  $('lobby-settings').hidden = !host;
  $('btn-online-start').hidden = !host;
  $('lobby-wait').hidden = host;
  $('lobby-host-settings').hidden = host || !lobby?.info;
  if (host) {
    // Pas plus de joueurs IA que de places libres
    const humans = lobby ? lobby.players.filter(p => p.connected).length : 1;
    const max = Math.max(0, MAX_PLAYERS - humans);
    const select = $('online-ai');
    const wanted = Math.min(Number(select.value) || 0, max);
    select.innerHTML = '';
    for (let n = 0; n <= max; n++) select.add(new Option(String(n), String(n)));
    select.value = String(wanted);
    refreshSegmented(select);
    refreshSegmented($('online-goal'));
    $('online-goal-hint').hidden = $('online-goal').value !== '3000';
    const problem = play.session.referee.startProblem({ aiPlayers: AI_NAMES.slice(0, wanted) });
    $('btn-online-start').disabled = !!problem;
    $('lobby-info').textContent = problem || 'Tout le monde est là ? Lancez la partie.';
  } else {
    const info = lobby?.info;
    if (info) {
      const rows = [['Plateau', info.plateau], ['Objectif', `${gp(info.objectif)} pièces`], ['Joueurs IA', String(info.ia)]];
      $('lobby-host-rows').innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${escapeHtml(v)}</dd>`).join('');
    }
    $('lobby-info').textContent = lobby ? 'L\'hôte choisit les réglages et lance la partie.' : '';
  }
  if (lobby && lobby.players[lobby.you]?.versionOk === false) {
    setOnlineMessage('Votre version du jeu diffère de celle de l\'hôte : rechargez la page. Juste après une'
      + ' mise à jour du jeu, il peut falloir attendre quelques minutes.', 'error');
  }
}

// Le nom du joueur, retenu pour la prochaine fois. Vide, l'hôte lui donne « Joueur 1 », « Joueur 2 »…
// selon l'ordre d'arrivée dans le salon.
function onlineName() {
  const name = $('online-name').value.trim();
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
// La flèche de l'en-tête fait comme le bouton du bas (quitter le salon, ou revenir au menu)
$('btn-online-head-back').addEventListener('click', () => $('btn-online-back').click());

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
      await navigator.share({ title: 'Chasse-Commandes', text: `Rejoins ma partie de Chasse-Commandes (salon ${onlinePlay.code})`, url: link });
      return;
    }
    await navigator.clipboard.writeText(link);
    setOnlineMessage('Lien d\'invitation copié : envoyez-le aux autres joueurs.', 'success');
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

// === Éditeur de plateaux : palette, zones, taille ===
// L'éditeur (js/mapBuilder.js) lit toujours ses listes déroulantes : ces boutons les règlent.

const BUILDER_ELEMENTS = {
  empty: ['Vide', 'Efface la case touchée.'],
  redCheckpoint: ['CP rouge', 'Un seul checkpoint par couleur.'],
  blueCheckpoint: ['CP bleu', 'Un seul checkpoint par couleur.'],
  yellowCheckpoint: ['CP jaune', 'Un seul checkpoint par couleur.'],
  greenCheckpoint: ['CP vert', 'Un seul checkpoint par couleur.'],
  dice: ['Tirelire', 'Départ de la piste de dégâts.'],
  damagePanel: ['Dégâts', 'Case de la piste de la Tirelire.'],
  horizontalTeleporter: ['Télép. horiz.', 'Relie deux cases sur une même ligne.'],
  verticalTeleporter: ['Télép. vert.', 'Relie deux cases sur une même colonne.'],
  bonusPanel: ['Bonus', 'Case qui porte déjà une carte.'],
  commandPanel: ['Parcelle', 'Case à acheter : choisissez sa zone dessous.'],
  gpBoosterPanel: ['Booster', 'Son pourcentage monte à chaque passage.'],
  specialPanel: ['Événement', 'Tire un événement au hasard.'],
  startPanel: ['Départ', 'Une seule case Départ par plateau.'],
};

function initBuilderControls() {
  const select = $('builder-element');
  const palette = $('builder-palette');
  for (const option of select.querySelectorAll('option')) {
    const [short] = BUILDER_ELEMENTS[option.value] || [option.textContent];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'palette-btn';
    btn.dataset.value = option.value;
    btn.title = option.textContent;
    btn.innerHTML = option.value === 'empty' ? '<span class="empty-cell"></span>' : `<img src="images/${option.value}.png" alt="">`;
    btn.append(short);
    btn.addEventListener('click', () => {
      select.value = option.value;
      select.dispatchEvent(new Event('change'));
    });
    palette.appendChild(btn);
  }
  const syncPalette = () => {
    const current = select.value;
    palette.querySelectorAll('.palette-btn').forEach((btn) => {
      const option = select.querySelector(`option[value="${btn.dataset.value}"]`);
      btn.setAttribute('aria-pressed', String(btn.dataset.value === current));
      btn.disabled = !!option?.disabled;
    });
    const [, note] = BUILDER_ELEMENTS[current] || ['', ''];
    $('builder-current-name').textContent = select.selectedOptions[0]?.textContent || current;
    $('builder-current-note').textContent = note;
  };
  // L'éditeur change l'élément de lui-même (checkpoint posé : retour à « Vide ») et met
  // toujours l'aperçu à jour : on suit l'aperçu et les options désactivées
  new MutationObserver(syncPalette).observe($('builder-preview'), { attributes: true, attributeFilter: ['class'] });
  new MutationObserver(syncPalette).observe(select, { subtree: true, attributes: true, attributeFilter: ['disabled'] });
  select.addEventListener('change', syncPalette);
  syncPalette();

  // Zones des parcelles
  const zoneSelect = $('builder-zone');
  const zones = $('builder-zones');
  for (const option of zoneSelect.options) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `zone-btn${option.value ? '' : ' none'}`;
    btn.dataset.value = option.value;
    btn.title = option.textContent;
    btn.textContent = option.value || 'Aucune';
    if (option.value) btn.style.setProperty('--zc', ZONE_COLORS[ZONE_IDS.indexOf(option.value)]);
    btn.addEventListener('click', () => {
      zoneSelect.value = option.value;
      zoneSelect.dispatchEvent(new Event('change'));
    });
    zones.appendChild(btn);
  }
  const syncZones = () => zones.querySelectorAll('.zone-btn').forEach(btn => btn.setAttribute('aria-pressed', String(btn.dataset.value === zoneSelect.value)));
  zoneSelect.addEventListener('change', syncZones);
  syncZones();

  // Taille de la grille : − et +
  const sizeInput = $('builder-grid-size');
  const stepSize = (delta) => {
    const size = Math.max(Number(sizeInput.min), Math.min(Number(sizeInput.max), (Number(sizeInput.value) || 10) + delta));
    if (size === Number(sizeInput.value)) return;
    sizeInput.value = size;
    sizeInput.dispatchEvent(new Event('change'));
  };
  $('builder-size-minus').addEventListener('click', () => stepSize(-1));
  $('builder-size-plus').addEventListener('click', () => stepSize(1));

  // Génération : Petit, Moyen, Grand (le nombre de cases reste dans l'infobulle)
  const genSize = $('builder-gen-size');
  for (const option of genSize.options) option.dataset.short = option.textContent.split(' (')[0];
  refreshSegmented(genSize);
  document.querySelectorAll('.segmented[data-select="builder-gen-size"] button').forEach((btn, i) => { btn.title = genSize.options[i].textContent; });
}

// Sans WebGL, le plateau 3D ne peut pas s'afficher : le menu le dit dès l'ouverture
function webglAvailable() {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    gl?.getExtension('WEBGL_lose_context')?.loseContext(); // simple essai : rendre le contexte
    return !!gl;
  } catch {
    return false;
  }
}
$('no-3d').hidden = webglAvailable();

const boardsReady = loadBoards();
showMenu();
boardsReady.then(startOnline);
