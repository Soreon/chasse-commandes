// Infobulle de case, partagée par la vue 3D et la minimap.

import { TileType, TILE_TYPE_NAMES, getUpgradeCost, getBuyCost } from './engine/board.js';
import { RULES } from './engine/config.js';

export function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

// Milliers séparés par une espace insécable ordinaire : la police pixel n'a pas l'espace fine
const gp = n => `${n.toLocaleString('fr-FR').replace(/ /g, ' ')} GP`;
const playerName = p => `<span class="tt-swatch" style="--pc:${p.color}"></span>${escapeHtml(p.name)}`;

// Contenu HTML de l'infobulle d'une case : bandeau (numéro, type, zone), puis ses chiffres
export function tileTooltipHTML(game, tileId) {
  const tile = game.tiles[tileId];
  if (!tile) return null;

  const zoneDef = tile.zone ? game.boardData.zones?.find(z => z.id === tile.zone) : null;
  const head = `<div class="tt-head${zoneDef?.color ? '' : ' plain'}"${zoneDef?.color ? ` style="--zc:${zoneDef.color}"` : ''}>
    <span class="tt-title">Case ${tile.id} · ${TILE_TYPE_NAMES[tile.type] || tile.type}</span>
    ${tile.zone ? `<span class="tt-zone">${escapeHtml(zoneDef?.name || tile.zone)}</span>` : ''}
  </div>`;

  const rows = [];
  const row = (key, value, cls = '') => rows.push(`<span class="k">${key}</span><span class="v ${cls}">${value}</span>`);
  const note = text => rows.push(`<span class="tt-note">${text}</span>`);

  if (tile.type === TileType.NORMAL || tile.type === TileType.BONUS) {
    if (tile.owner !== null) {
      const owner = game.players[tile.owner];
      const doubled = owner.doubleTollTurns > 0;
      row('Propriétaire', playerName(owner));
      row('Niveau', `${tile.level} / ${RULES.maxLevel}`, 'num');
      row('Valeur', gp(tile.currentValue), 'num');
      row('Péage', `${gp(tile.tollValue * (doubled ? 2 : 1))}${doubled ? ' ×2' : ''}`, 'num hl');
      if (tile.cardPlaced) row('Carte posée', `${escapeHtml(tile.cardPlaced.name)} (${tile.cardPlaced.value})`);
      if (tile.level < RULES.maxLevel) row('Amélioration', gp(getUpgradeCost(tile)), 'num');
    } else if (tile.type === TileType.BONUS) {
      const card = tile.presetCard;
      row('Propriétaire', 'Libre', 'good');
      row('Prix', gp(getBuyCost(tile, card)), 'num hl');
      row('Carte posée', `${escapeHtml(card.name)} (${card.value})`);
      note('Aucune carte à dépenser pour l\'acheter.');
    } else {
      row('Propriétaire', 'Libre', 'good');
      row('Prix', RULES.buyCostIncludesCard ? `${gp(tile.baseValue)} + carte` : gp(tile.baseValue), 'num hl');
      if (RULES.buyCostIncludesCard) note(`Plus ${RULES.cardValueGP} GP par point de la carte posée.`);
    }
  }

  for (const cube of game.prizeCubes.filter(c => c.tileId === tile.id)) {
    row('Prize Cube', gp(cube.accumulatedGP), 'num hl');
    row('Pas restants', String(cube.counter), 'num');
    if (cube.riderId !== null) row('Chevauché par', playerName(game.players[cube.riderId]));
  }

  if (game.honeyPots.some(p => p.tileId === tile.id)) note('Pot de miel à ramasser.');

  const here = game.players.filter(p => !p.eliminated && p.position === tile.id);
  if (here.length > 0) row('Ici', here.map(playerName).join(' '));

  return head + (rows.length ? `<div class="tt-rows">${rows.join('')}</div>` : '');
}

// Place l'infobulle près du pointeur sans sortir de l'écran. Au doigt (`touch`), elle se met
// au-dessus du point touché, centrée, pour ne pas rester cachée sous la main.
export function showTooltip(el, html, clientX, clientY, touch = false) {
  if (!html) {
    el.classList.add('hidden');
    return;
  }
  el.innerHTML = html;
  el.classList.remove('hidden');

  let x;
  let y;
  if (touch) {
    const gap = 26;
    x = Math.min(clientX - el.offsetWidth / 2, window.innerWidth - el.offsetWidth - 6);
    y = clientY - el.offsetHeight - gap;
    if (y < 4) y = clientY + gap;
  } else {
    const offset = 14;
    x = clientX + offset;
    y = clientY + offset;
    if (x + el.offsetWidth > window.innerWidth - 8) x = clientX - el.offsetWidth - offset;
    if (y + el.offsetHeight > window.innerHeight - 8) y = clientY - el.offsetHeight - offset;
  }
  el.style.left = `${Math.max(4, x)}px`;
  el.style.top = `${Math.max(4, y)}px`;
}

export function hideTooltip(el) {
  el.classList.add('hidden');
}
