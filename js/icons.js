// Icônes pixel du style Biseau : une grille de 7 × 7, affichée à 7, 14, 21 ou 28 px (jamais
// entre deux), dans la couleur du texte (currentColor). Module pur : des chaînes SVG.

export const ICONS = {
  menu: 'M0 1h7v1h-7zM0 3h7v1h-7zM0 5h7v1h-7z',
  sword: 'M5 0h2v1h-2zM4 1h3v1h-3zM3 2h3v1h-3zM1 3h4v1h-4zM2 4h2v1h-2zM1 5h1v1h-1zM3 5h1v1h-1zM0 6h1v1h-1z',
  magic: 'M3 0h1v2h-1zM2 2h3v1h-3zM0 3h7v1h-7zM2 4h3v1h-3zM3 5h1v2h-1z',
  star: 'M3 0h1v2h-1zM0 2h7v1h-7zM1 3h5v1h-5zM2 4h3v1h-3zM1 5h2v2h-2zM4 5h2v2h-2z',
  crown: 'M0 1h1v1h-1zM3 1h1v1h-1zM6 1h1v1h-1zM0 2h2v1h-2zM3 2h1v1h-1zM5 2h2v1h-2zM0 3h7v2h-7zM1 5h5v1h-5z',
  die: 'M1 0h5v1h-5zM0 1h7v5h-7zM1 6h5v1h-5zM1 1h1v1h-1zM5 1h1v1h-1zM3 3h1v1h-1zM1 5h1v1h-1zM5 5h1v1h-1z',
  boost: 'M3 0h1v1h-1zM2 1h3v1h-3zM1 2h2v1h-2zM4 2h2v1h-2zM3 3h1v1h-1zM2 4h3v1h-3zM1 5h2v1h-2zM4 5h2v1h-2z',
  bolt: 'M3 0h3v1h-3zM2 1h3v1h-3zM1 2h5v1h-5zM3 3h2v1h-2zM2 4h2v1h-2zM1 5h2v1h-2zM1 6h1v1h-1z',
  shield: 'M0 0h7v3h-7zM1 3h5v2h-5zM2 5h3v1h-3zM3 6h1v1h-1z',
  cat: 'M0 0h1v1h-1zM6 0h1v1h-1zM0 1h2v1h-2zM5 1h2v1h-2zM0 2h7v1h-7zM0 3h1v1h-1zM2 3h3v1h-3zM6 3h1v1h-1zM0 4h7v2h-7zM1 6h5v1h-5z',
  spiral: 'M0 0h7v1h-7zM0 1h1v6h-1zM6 1h1v4h-1zM2 5h5v1h-5zM2 2h1v3h-1zM3 2h2v1h-2zM4 3h1v1h-1z',
  coin: 'M2 0h3v1h-3zM1 1h5v1h-5zM0 2h7v3h-7zM1 5h5v1h-5zM2 6h3v1h-3zM3 2h1v3h-1z',
  card: 'M1 0h5v7h-5zM2 1h3v5h-3z',
  tile: 'M0 0h7v7h-7zM2 2h3v3h-3z',
  hand: 'M0 0h3v1h-2v4h2v1h-3zM3 1h4v6h-4z',
  check: 'M6 1h1v1h-1zM5 2h1v1h-1zM4 3h1v1h-1zM0 3h1v1h-1zM1 4h1v1h-1zM3 4h1v1h-1zM2 5h1v1h-1z',
  arrow: 'M4 0h1v1h-1zM4 1h2v1h-2zM0 2h7v3h-7zM4 5h2v1h-2zM4 6h1v1h-1z',
  target: 'M3 0h1v2h-1zM3 5h1v2h-1zM0 3h2v1h-2zM5 3h2v1h-2zM2 2h3v3h-3zM3 3h1v1h-1z',
  back: 'M2 0h1v1h-1zM1 1h2v1h-2zM0 2h7v3h-7zM1 5h2v1h-2zM2 6h1v1h-1z',
  left: 'M4 2h3v3h-3zM3 0h1v7h-1zM2 1h1v5h-1zM1 2h1v3h-1zM0 3h1v1h-1z',
  down: 'M2 0h3v3h-3zM0 3h7v1h-7zM1 4h5v1h-5zM2 5h3v1h-3zM3 6h1v1h-1z',
  warn: 'M3 0h1v1h-1zM2 1h3v2h-3zM1 3h5v2h-5zM0 5h7v2h-7zM3 2h1v2h-1zM3 5h1v1h-1z',
  info: 'M3 0h1v1h-1zM2 2h2v1h-2zM3 3h1v3h-1zM2 6h3v1h-3z',
  flag: 'M1 0h1v7h-1zM2 0h4v1h-4zM2 1h5v2h-5zM2 3h4v1h-4z',
  gem: 'M1 1h5v1h-5zM0 2h7v1h-7zM1 3h5v1h-5zM2 4h3v1h-3zM3 5h1v1h-1z',
  quest: 'M1 0h5v1h-5zM0 1h2v1h-2zM5 1h2v2h-2zM3 3h3v1h-3zM3 4h2v1h-2zM3 6h2v1h-2z',
  portal: 'M2 0h3v1h-3zM1 1h1v1h-1zM5 1h1v1h-1zM0 2h1v3h-1zM6 2h1v3h-1zM1 5h1v1h-1zM5 5h1v1h-1zM2 6h3v1h-3zM3 3h1v1h-1z',
  teleH: 'M0 3h7v1h-7zM1 2h1v1h-1zM1 4h1v1h-1zM5 2h1v1h-1zM5 4h1v1h-1z',
  teleV: 'M3 0h1v7h-1zM2 1h1v1h-1zM4 1h1v1h-1zM2 5h1v1h-1zM4 5h1v1h-1z',
  right: 'M0 2h3v3h-3zM3 0h1v7h-1zM4 1h1v5h-1zM5 2h1v3h-1zM6 3h1v1h-1z',
  up: 'M3 0h1v1h-1zM2 1h3v1h-3zM1 2h5v1h-5zM0 3h7v1h-7zM2 4h3v3h-3z',
  home: 'M3 0h1v1h-1zM2 1h3v1h-3zM1 2h5v1h-5zM0 3h7v1h-7zM1 4h5v3h-5zM3 5h1v2h-1z',
  close: 'M0 0h2v1h-2zM5 0h2v1h-2zM1 1h2v1h-2zM4 1h2v1h-2zM2 2h3v3h-3zM1 5h2v1h-2zM4 5h2v1h-2zM0 6h2v1h-2zM5 6h2v1h-2z',
  chev: 'M2 0h1v1h-1zM2 1h2v1h-2zM2 2h3v3h-3zM2 5h2v1h-2zM2 6h1v1h-1z',
  exit: 'M0 0h4v1h-3v5h3v1h-4zM4 3h3v1h-3zM5 2h1v1h-1zM5 4h1v1h-1z',
  enter: 'M3 0h4v7h-4zM4 1h2v5h-2zM0 3h3v1h-3zM2 2h1v1h-1zM2 4h1v1h-1z',
  online: 'M0 1h7v1h-7zM5 0h1v1h-1zM5 2h1v1h-1zM0 5h7v1h-7zM1 4h1v1h-1zM1 6h1v1h-1z',
  grid: 'M0 0h7v7h-7zM1 1h2v2h-2zM4 1h2v2h-2zM1 4h2v2h-2zM4 4h2v2h-2z',
  book: 'M0 0h3v7h-3zM4 0h3v7h-3zM1 1h1v1h-1zM5 1h1v1h-1zM1 3h1v1h-1zM5 3h1v1h-1z',
  play: 'M1 0h2v7h-2zM3 1h1v5h-1zM4 2h1v3h-1zM5 3h1v1h-1z',
  pause: 'M1 1h2v5h-2zM4 1h2v5h-2z',
  speed: 'M0 1h2v1h-2zM3 1h2v1h-2zM1 2h2v1h-2zM4 2h2v1h-2zM2 3h2v1h-2zM5 3h2v1h-2zM1 4h2v1h-2zM4 4h2v1h-2zM0 5h2v1h-2zM3 5h2v1h-2z',
  again: 'M1 0h5v1h-5zM0 1h1v3h-1zM6 1h1v1h-1zM5 2h2v1h-2zM6 3h1v3h-1zM1 6h5v1h-5zM0 4h2v1h-2zM0 5h1v1h-1z',
  robot: 'M3 0h1v1h-1zM1 1h5v4h-5zM2 2h1v1h-1zM4 2h1v1h-1zM0 2h1v2h-1zM6 2h1v2h-1zM2 5h1v2h-1zM4 5h1v2h-1z',
  log: 'M1 0h5v7h-5zM2 1h3v1h-3zM2 3h3v1h-3zM2 5h2v1h-2z',
  full: 'M0 0h3v1h-2v2h-1zM4 0h3v3h-1v-2h-2zM0 4h1v2h2v1h-3zM6 4h1v3h-3v-1h2z',
  gear: 'M2 0h3v1h-3zM1 1h5v5h-5zM0 2h1v3h-1zM6 2h1v3h-1zM2 6h3v1h-3zM3 3h1v1h-1z',
  plus: 'M3 0h1v3h-1zM0 3h7v1h-7zM3 4h1v3h-1z',
  minus: 'M0 3h7v1h-7z',
  caret: 'M0 2h7v1h-7zM1 3h5v1h-5zM2 4h3v1h-3zM3 5h1v1h-1z',
  save: 'M0 0h6v1h-6zM0 1h7v6h-7zM2 1h3v2h-3zM2 4h3v2h-3z',
  share: 'M5 0h2v2h-2zM0 2h2v3h-2zM5 5h2v2h-2zM2 3h1v1h-1zM3 2h1v1h-1zM4 1h1v1h-1zM3 4h1v1h-1zM4 5h1v1h-1z',
  dl: 'M3 0h1v4h-1zM1 2h1v1h-1zM5 2h1v1h-1zM2 3h1v1h-1zM4 3h1v1h-1zM0 5h1v2h-1zM6 5h1v2h-1zM1 6h5v1h-5z',
  trash: 'M2 0h3v1h-3zM0 1h7v1h-7zM1 2h5v5h-5zM2 3h1v3h-1zM4 3h1v3h-1z',
};

// size : 7, 14, 21 ou 28 (px)
export function icon(name, size = 14, className = 'ic') {
  const d = ICONS[name] || ICONS.info;
  return `<svg class="${className}" viewBox="0 0 7 7" width="${size}" height="${size}" fill="currentColor" shape-rendering="crispEdges" aria-hidden="true"><path fill-rule="evenodd" d="${d}"/></svg>`;
}

// Le moteur annonce ses notifications avec un émoji : l'interface montre l'icône pixel qui a le
// même sens (les étiquettes de la vue 3D gardent leurs émojis)
const EMOJI_ICONS = [
  ['🃏', 'card'], ['⚡', 'bolt'], ['🎲', 'die'], ['🛡', 'shield'], ['🧭', 'target'], ['❓', 'spiral'],
  ['💰', 'coin'], ['🧲', 'coin'], ['🎰', 'star'], ['💎', 'gem'], ['🚩', 'flag'], ['⭐', 'star'],
  ['🍯', 'coin'], ['🐝', 'warn'], ['🏠', 'tile'], ['⬆', 'up'], ['⚔', 'sword'], ['💥', 'warn'],
  ['🚀', 'boost'], ['🐈', 'cat'], ['💸', 'warn'], ['⏩', 'speed'], ['🔄', 'again'],
  ['⛔', 'warn'], ['⚠', 'warn'], ['✅', 'check'], ['🤖', 'robot'], ['🎮', 'play'], ['✨', 'star'],
  ['🌀', 'portal'], ['🔀', 'spiral'], ['🎁', 'gem'], ['🪄', 'magic'], ['👑', 'crown'], ['🏁', 'flag'],
];

export function iconForEmoji(emoji) {
  if (!emoji) return 'info';
  if (ICONS[emoji]) return emoji; // déjà un nom d'icône
  const found = EMOJI_ICONS.find(([e]) => emoji.includes(e));
  return found ? found[1] : 'star';
}
