// Cartes et pouvoirs (combinaisons de cartes). Module pur.
// 4 familles de cartes (Foudre, Élan, Bouclier, Joker), 10 pouvoirs.
// Une carte n'a pas de nom propre : elle se résume à sa famille et à sa valeur (« Foudre 5 »).

export const CardType = {
  BOLT: 'bolt',     // Foudre : gêner les adversaires
  DASH: 'dash',     // Élan : avancer plus loin
  SHIELD: 'shield', // Bouclier : se protéger, choisir sa route
  JOKER: 'joker',
};

export const CARD_TYPE_LABELS = {
  [CardType.BOLT]: 'Foudre',
  [CardType.DASH]: 'Élan',
  [CardType.SHIELD]: 'Bouclier',
  [CardType.JOKER]: 'Joker',
};

// Ce que la famille permet, en une phrase (écran des règles, bulle d'une carte)
export const CARD_TYPE_ROLES = {
  [CardType.BOLT]: 'Gêne les adversaires.',
  [CardType.DASH]: 'Fait avancer plus loin.',
  [CardType.SHIELD]: 'Protège et laisse choisir sa route.',
  [CardType.JOKER]: 'Tente la chance. Ne se pose pas sur une parcelle.',
};

// Valeurs que l'on peut piocher dans chaque famille. C'est une table de tirage : une valeur
// écrite deux fois sort deux fois plus souvent. L'ordre compte, il fixe le hasard d'une graine.
const CARD_VALUES = [
  [CardType.BOLT, [2, 3, 4, 5, 6, 7, 2, 4, 3, 6]],
  [CardType.DASH, [2, 2, 2, 3, 2, 2]],
  [CardType.SHIELD, [3, 2, 4, 5]],
  [CardType.JOKER, [0]],
];

function cardOf(type, value) {
  const joker = type === CardType.JOKER;
  return {
    id: joker ? type : `${type}${value}`,
    name: joker ? CARD_TYPE_LABELS[type] : `${CARD_TYPE_LABELS[type]} ${value}`,
    type,
    value,
  };
}

export const CARD_DEFINITIONS = CARD_VALUES.flatMap(([type, values]) => values.map(value => cardOf(type, value)));

// === Pouvoirs ===
// Les identifiants datent d'avant le changement de vocabulaire ; ils restent tels quels
// (journaux de partie, statistiques).

export const HandType = {
  STUN: 'stun',
  TWO_DICE: 'two_dice',
  GP_PROTECTOR: 'gp_protector',
  NAVIGATOR: 'navigator',
  THREE_DICE: 'three_dice',
  CONFUSE: 'confuse',
  DOUBLE_TOLL: 'double_toll',
  GP_MAGNET: 'gp_magnet',
  JOKERS_FORTUNE: 'jokers_fortune',
  GOLDEN_CHANCE: 'golden_chance',
};

export const HAND_DEFINITIONS = [
  {
    type: HandType.STUN,
    name: 'Étourdir',
    description: 'Un adversaire passe son prochain tour.',
    requiredCards: [{ type: CardType.BOLT, count: 1 }],
    needsTarget: true,
  },
  {
    type: HandType.TWO_DICE,
    name: '2 dés',
    description: 'Lancez 2 dés (de 2 à 12 cases).',
    requiredCards: [{ type: CardType.DASH, count: 1 }],
    needsTarget: false,
  },
  {
    type: HandType.GP_PROTECTOR,
    name: 'Bouclier',
    description: 'Bloque votre prochaine perte de pièces (péage, dégâts…). Cumulable.',
    requiredCards: [{ type: CardType.SHIELD, count: 1 }],
    needsTarget: false,
  },
  {
    type: HandType.NAVIGATOR,
    name: 'Boussole',
    description: 'Ce tour, partez dans la direction de votre choix, même en arrière.',
    requiredCards: [{ type: CardType.SHIELD, count: 2 }],
    needsTarget: false,
  },
  {
    type: HandType.THREE_DICE,
    name: '3 dés',
    description: 'Lancez 3 dés (de 3 à 18 cases).',
    requiredCards: [{ type: CardType.DASH, count: 2 }],
    needsTarget: false,
  },
  {
    type: HandType.CONFUSE,
    name: 'Confusion',
    description: 'Pendant 3 tours, les adversaires partent au hasard aux croisements.',
    requiredCards: [{ type: CardType.BOLT, count: 2 }],
    needsTarget: false,
  },
  {
    type: HandType.DOUBLE_TOLL,
    name: 'Péage ×2',
    description: 'Les péages de vos parcelles sont doublés pendant 5 tours.',
    requiredCards: [{ type: CardType.BOLT, count: 3 }],
    needsTarget: false,
  },
  {
    type: HandType.GP_MAGNET,
    name: 'Aimant',
    description: 'Rapporte des pièces pour chaque parcelle possédée par les adversaires.',
    requiredCards: [
      { type: CardType.BOLT, count: 1 },
      { type: CardType.DASH, count: 1 },
      { type: CardType.SHIELD, count: 1 },
    ],
    needsTarget: false,
  },
  {
    type: HandType.JOKERS_FORTUNE,
    name: 'Roulette',
    description: 'Un effet au hasard, ou la capture d\'une parcelle libre.',
    requiredCards: [{ type: CardType.JOKER, count: 1 }],
    needsTarget: false,
  },
  {
    type: HandType.GOLDEN_CHANCE,
    name: 'Jackpot',
    description: 'Un effet puissant au hasard, ou la capture d\'une zone entière.',
    requiredCards: [{ type: CardType.JOKER, count: 3 }],
    needsTarget: false,
  },
];

export function getHandDef(handType) {
  return HAND_DEFINITIONS.find(h => h.type === handType) || null;
}

export function canFormHand(hand, handDef) {
  const typeCounts = {};
  for (const card of hand) {
    typeCounts[card.type] = (typeCounts[card.type] || 0) + 1;
  }
  return handDef.requiredCards.every(req => (typeCounts[req.type] || 0) >= req.count);
}

export function getAvailableHands(hand) {
  return HAND_DEFINITIONS.filter(handDef => canFormHand(hand, handDef));
}

// Vérifie qu'une liste de cartes correspond exactement à ce qu'exige le pouvoir
function matchesRequirement(cards, handDef) {
  const total = handDef.requiredCards.reduce((n, req) => n + req.count, 0);
  if (cards.length !== total) return false;
  return handDef.requiredCards.every(req => cards.filter(c => c.type === req.type).length === req.count);
}

// Cartes dépensées pour jouer un pouvoir.
// `preferredIds` : cartes choisies par le joueur ; si elles ne conviennent pas (ou sont absentes),
// on prend les cartes de plus faible valeur, pour garder les meilleures à poser sur les parcelles.
export function selectCardsForHand(hand, handDef, preferredIds = null) {
  if (preferredIds && preferredIds.length > 0) {
    const chosen = hand.filter(c => preferredIds.includes(c.instanceId));
    if (matchesRequirement(chosen, handDef)) return chosen;
  }

  const selected = [];
  for (const req of handDef.requiredCards) {
    const candidates = hand
      .filter(c => c.type === req.type)
      .sort((a, b) => a.value - b.value);
    if (candidates.length < req.count) return null;
    selected.push(...candidates.slice(0, req.count));
  }
  return selected;
}

export function canPlaceOnTile(card) {
  return card.type !== CardType.JOKER;
}

// === Création et pioche ===
// `nextId` : fonction qui fournit un identifiant d'instance unique dans la partie.

export function createCard(type, value, nextId) {
  const def = CARD_DEFINITIONS.find(c => c.type === type && c.value === value);
  if (!def) return null;
  return { ...def, instanceId: nextId() };
}

// Cartes de départ : 2 Foudre, 1 Élan, 1 Bouclier, 1 Joker
const STARTING_HAND = [
  [CardType.BOLT, 2], [CardType.BOLT, 3], [CardType.DASH, 2], [CardType.SHIELD, 3], [CardType.JOKER, 0],
];

export function createStartingHand(nextId) {
  return STARTING_HAND.map(([type, value]) => createCard(type, value, nextId));
}

const DRAW_WEIGHTS = [
  [CardType.BOLT, 0.40],
  [CardType.DASH, 0.25],
  [CardType.SHIELD, 0.20],
  [CardType.JOKER, 0.15],
];

export function drawRandomCards(count, rng, nextId) {
  const cards = [];
  for (let i = 0; i < count; i++) {
    let roll = rng.next();
    let type = DRAW_WEIGHTS[DRAW_WEIGHTS.length - 1][0];
    for (const [t, weight] of DRAW_WEIGHTS) {
      if (roll < weight) { type = t; break; }
      roll -= weight;
    }
    const def = rng.pick(CARD_DEFINITIONS.filter(c => c.type === type));
    cards.push({ ...def, instanceId: nextId() });
  }
  return cards;
}

export const DIE_FACES = 6;

export function rollDie(rng) {
  return rng.int(DIE_FACES) + 1;
}
