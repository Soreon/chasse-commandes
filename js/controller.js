// Chef d'orchestre d'une partie dans le navigateur : fait avancer le moteur, joue les
// animations au bon rythme, interroge l'humain ou l'IA, et sauvegarde à chaque début de tour.
//
// L'interface est fournie sous la forme d'un objet `ui` :
//   sync(game)                      rafraîchit l'affichage à partir de l'état du moteur
//   log(message, style)             ajoute une ligne au journal
//   notif(icon, text, style)        affiche une notification brève
//   gain(gain, ms)                  une case verse des pièces à un joueur : elles en jaillissent
//                                   vers lui (la partie n'attend pas)
//   rollDice(effect, ms)            -> Promise, lance les dés à l'écran et montre leur total
//   animateMove(effect, ms)         -> Promise, déplacement d'une case à la suivante
//   animateTeleport(effect, ms)     -> Promise, saut d'une case à une autre
//   animateCubeBreak(effect, ms)    -> Promise, une Tirelire se brise et paie son cavalier
//   announce(event, ms, tileMs)     -> Promise, annonce un pouvoir ou une capture, puis montre les parcelles gagnées
//   ask(request, game)              -> Promise<choix>, décision d'un joueur humain
//   cancelAsk()                     retire la décision posée (en ligne : le choix est arrivé d'ailleurs)
//   showMessage(text)               -> Promise, message à valider
//   showVictory(game)               écran de fin
//   persistJournal()                conserve le journal détaillé (appelé à chaque début de tour)
//   replaceGame(game, reason)       en ligne : la partie affichée a été reconstruite
//   onlineFailure(reason)           en ligne : ce poste ne peut pas suivre la partie
//
// En ligne (option `online`), les choix viennent de l'arbitre par le poste (js/online/client.js),
// y compris ceux du joueur de cet appareil, une fois diffusés. Rien n'est sauvegardé : c'est
// l'arbitre qui tient la partie. Le contrôleur vérifie chaque début de tour, et reconstruit la
// partie à partir de la liste des choix si elle s'est écartée de celle de l'arbitre, ou pour
// rattraper son retard (onglet resté en arrière-plan).

import { decide } from './engine/ai.js';
import { Game, SAVE_VERSION } from './engine/game.js';
import { fromWire, rebuild, stateHash } from './online/sync.js';

const SAVE_KEY = 'chasseCommandes.partie';

// Durées de base en millisecondes (divisées par la vitesse choisie)
export const TIMING = {
  step: 400,
  dice: 2400,         // les dés roulent, s'arrêtent, puis filent vers le joueur
  betweenTurns: 800,
  aiThink: 500,
  teleport: 700,
  cubeBreak: 900,
  announce: 2200,     // annonce d'un pouvoir et son effet visuel
  roulette: 3200,     // roulette du Joker ou machine à sous, puis l'effet obtenu
  spotlight: 1700,    // arrivée d'un propriétaire sur une case gagnée à distance
  coins: 1600,        // pièces qui jaillissent d'une case vers le joueur (la partie n'attend pas)
};

// Gains versés par une case, réunis quand le même joueur en reçoit plusieurs de la même case en
// même temps (passage au Départ et bonus de tour) : une seule gerbe de pièces, pour la somme
export function mergeGains(events) {
  const merged = [];
  for (const event of events) {
    if (event.type !== 'gain') continue;
    const same = merged.find(g => g.playerId === event.playerId && g.tileId === event.tileId);
    if (same) same.amount += event.amount;
    else merged.push({ playerId: event.playerId, tileId: event.tileId, amount: event.amount });
  }
  return merged;
}

export function hasSavedGame() {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    return !!raw && JSON.parse(raw).version === SAVE_VERSION;
  } catch {
    return false;
  }
}

// Résumé de la partie sauvegardée, pour le menu : { boardName, turn, names } ou null
export function savedGameSummary() {
  try {
    const data = JSON.parse(localStorage.getItem(SAVE_KEY) || 'null');
    if (!data || data.version !== SAVE_VERSION) return null;
    return { boardName: data.boardName, turn: data.turnNumber, names: (data.players || []).map(p => p.name) };
  } catch {
    return null;
  }
}

export function loadSavedGame() {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    return raw ? Game.restore(JSON.parse(raw)) : null;
  } catch (e) {
    console.warn('Sauvegarde illisible, ignorée :', e);
    return null;
  }
}

export function clearSavedGame() {
  try {
    localStorage.removeItem(SAVE_KEY);
  } catch { /* stockage indisponible */ }
}

// Partie en ligne prête à être affichée, reconstruite à partir de ce que le poste a reçu : arrêtée
// au début du dernier tour atteint par l'arbitre. -> { game, n, turnIndex } ou null si ce poste
// n'obtient pas la même partie que l'arbitre (version du jeu différente).
export function onlineGame(client) {
  const result = rebuild(client.setup, client.choices, {
    untilTurn: Math.max(0, client.latestTurn), hashes: client.hashes, journal: true,
  });
  return result.mismatch === null ? result : null;
}

export class GameController {
  // online : { client, n, turnIndex } pour une partie en ligne, telle que onlineGame() l'a rendue
  constructor(game, ui, { speed = 1, online = null } = {}) {
    this.game = game;
    this.ui = ui;
    this.speed = speed;
    this.paused = false;
    this.aborted = false;
    this._resumeWaiters = [];
    this._firstTurn = true;

    this.online = online ? { client: online.client } : null;
    this._n = online ? online.n : 0;                  // prochain choix de la liste
    this._turnIndex = online ? online.turnIndex : 0;  // prochain début de tour
    this._rebuildReason = null;                       // reconstruction demandée, et pourquoi
    this._catchUp = false;                            // rattraper le retard au prochain début de tour
  }

  setSpeed(speed) {
    this.speed = speed;
  }

  setPaused(paused) {
    if (this.online) return; // les autres joueurs n'attendraient pas
    this.paused = paused;
    if (!paused) this._releaseWaiters();
  }

  // Arrête la partie en cours (retour au menu) : plus rien ne sera joué ni affiché
  abort() {
    this.aborted = true;
    this._releaseWaiters();
  }

  // En ligne : reconstruire la partie au prochain arrêt (écart constaté, liste de choix contredite)
  requestRebuild(reason) {
    if (this.online) this._rebuildReason = reason;
  }

  // En ligne : si l'arbitre a de l'avance, sauter au dernier tour au lieu de tout rejouer à l'écran
  // (après un passage en arrière-plan ou une reconnexion)
  requestCatchUp() {
    if (this.online) this._catchUp = true;
  }

  _releaseWaiters() {
    const waiters = this._resumeWaiters;
    this._resumeWaiters = [];
    for (const resolve of waiters) resolve();
  }

  ms(base) {
    return base / this.speed;
  }

  // Attend `base` ms (à la vitesse courante), puis tant que la partie est en pause. Une attente de
  // moins d'une milliseconde n'en est pas une (et un minuteur durerait davantage).
  async wait(base) {
    const ms = this.ms(base);
    if (ms >= 1) await new Promise(resolve => setTimeout(resolve, ms));
    while (this.paused && !this.aborted) {
      await new Promise(resolve => this._resumeWaiters.push(resolve));
    }
  }

  // Transmet journal, notifications et gains ; retourne les annonces à jouer à l'écran, dans l'ordre
  _flushEvents() {
    const announcements = [];
    const events = this.game.takeEvents();
    for (const event of events) {
      if (event.type === 'log') this.ui.log(event.message, event.style);
      else if (event.type === 'notif') this.ui.notif(event.icon, event.text, event.style);
      else if (event.type === 'announce') announcements.push(event);
    }
    for (const gain of mergeGains(events)) this.ui.gain(gain, this.ms(TIMING.coins));
    return announcements;
  }

  _save() {
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify(this.game.serialize()));
    } catch (e) {
      console.warn('Sauvegarde impossible :', e);
    }
  }

  // Ce joueur décide-t-il sur cet appareil ?
  _isLocal(playerId) {
    return this.online ? this.online.client.inControl(playerId) : this.game.players[playerId].isHuman;
  }

  // Remplace la partie affichée par celle que donne la liste des choix. Retourne false si ce poste
  // ne retrouve pas la partie de l'arbitre : il ne peut plus la suivre.
  _rebuild() {
    const reason = this._rebuildReason;
    this._rebuildReason = null;
    const result = onlineGame(this.online.client);
    if (!result) {
      this.ui.onlineFailure('version');
      this.abort();
      return false;
    }
    this.game = result.game;
    this._n = result.n;
    this._turnIndex = result.turnIndex;
    this.ui.replaceGame(this.game, reason);
    this.online.client.ready();
    return true;
  }

  async run() {
    if (!this.game.pending) this.game.start();

    while (!this.aborted) {
      if (this._rebuildReason && !this._rebuild()) return;
      const { game, ui } = this;

      const announcements = this._flushEvents();
      ui.sync(game);
      // Mains jouées, captures : annonce et effet visuel, pour comprendre ce qui se passe
      for (const announcement of announcements) {
        const duration = announcement.fx?.type === 'roulette' ? TIMING.roulette : TIMING.announce;
        await ui.announce(announcement, this.ms(duration), this.ms(TIMING.spotlight));
        await this.wait(0);
        if (this.aborted) return;
      }

      const request = game.pending;
      if (!request) break;

      let choice;
      let received = null;
      if (request.kind === 'effect') {
        await this._playEffect(request);
        if (request.type === 'gameOver') return;
      } else if (this.online) {
        received = await this._onlineChoice(request);
      } else {
        const player = game.players[request.playerId];
        if (player.isHuman) {
          choice = await ui.ask(request, game);
        } else {
          if (request.type === 'turn') await this.wait(TIMING.aiThink);
          choice = decide(game, request);
        }
      }

      await this.wait(0);
      if (this.aborted) return;
      // Reconstruction demandée entre-temps : ce qui était en cours appartient à l'ancienne partie
      if (this._rebuildReason) continue;
      if (received) {
        // Le hasard tel que l'arbitre l'a laissé : l'IA en consomme pour décider
        game.rng.setState(received.r);
        choice = fromWire(received.v);
        this._n++;
      }
      game.resume(choice);
    }
  }

  // Le choix suivant de la liste, posé d'abord au joueur si c'est à lui. -> { n, v, r }
  async _onlineChoice(request) {
    const { client } = this.online;
    if (request.type === 'turn' && !client.inControl(request.playerId)) await this.wait(TIMING.aiThink);
    return client.decide(this._n, request, {
      // Une question fermée parce qu'on quitte la partie ne doit pas partir comme une réponse
      ask: r => this.ui.ask(r, this.game).then(value => (this.aborted ? new Promise(() => {}) : value)),
      cancel: () => this.ui.cancelAsk(),
    });
  }

  async _playEffect(effect) {
    const { game, ui } = this;
    switch (effect.type) {
      case 'turnStart':
        if (this.online) {
          if (!this._checkTurn()) return;
        } else {
          // Seul moment où tout l'état tient dans les données : on sauvegarde ici
          this._save();
        }
        ui.persistJournal();
        if (!this._firstTurn) await this.wait(TIMING.betweenTurns);
        this._firstTurn = false;
        break;
      case 'dice':
        await Promise.all([ui.rollDice(effect, this.ms(TIMING.dice)), this.wait(TIMING.dice)]);
        break;
      case 'move':
        await ui.animateMove(effect, this.ms(TIMING.step));
        break;
      case 'teleport':
        await ui.animateTeleport(effect, this.ms(TIMING.teleport));
        break;
      case 'cubeBreak':
        await ui.animateCubeBreak(effect, this.ms(TIMING.cubeBreak));
        break;
      case 'message':
        if (this._isLocal(effect.playerId)) await ui.showMessage(effect.text);
        break;
      case 'gameOver':
        if (!this.online) clearSavedGame();
        ui.persistJournal();
        ui.showVictory(game);
        break;
    }
  }

  // En ligne, au début d'un tour : compare l'état à celui de l'arbitre, et saute au dernier tour
  // s'il faut rattraper un retard. Retourne false si une reconstruction est demandée.
  _checkTurn() {
    const { client } = this.online;
    client.checkTurn(this._turnIndex, stateHash(this.game)); // un écart demande une reconstruction
    if (this._catchUp) {
      this._catchUp = false;
      if (client.latestTurn > this._turnIndex) this._rebuildReason = 'retard';
    }
    if (this._rebuildReason) return false;
    this._turnIndex++;
    return true;
  }
}
