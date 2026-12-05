export type BadgeCategory =
  | 'GOALS'
  | 'ASSISTS'
  | 'CLEAN_SHEETS'
  | 'POSITIONS'
  | 'RECOGNITION'
  | 'CONTEXT'
  | 'ATTENDANCE'
  | 'EXPERIENCE'
  | 'DISCIPLINE'
  | 'SPECIAL';

/** How hard a badge (or one of its tiers) is to earn — drives the reveal's visual intensity
 * (glow, particles, rarity tag) and what it's worth in the season's account level. */
export type BadgeRarity = 'COMMON' | 'RARE' | 'EPIC' | 'LEGENDARY';

/** CAREER badges accumulate forever (only what builds up over the years: matches played,
 * trainings attended, seasons in the squad); SEASON badges start from zero every August 1st
 * and each past season keeps its own card. */
export type BadgeScope = 'CAREER' | 'SEASON';

export interface BadgeTier {
  /** Value the badge's metric must reach — null for a one-off badge (single tier). */
  threshold: number | null;
  rarity: BadgeRarity;
  /** The badge is shown under the name and emoji of the tier reached, not a fixed name. */
  title: string;
  emoji: string;
  description: string;
}

export interface BadgeDefinition {
  key: string;
  category: BadgeCategory;
  scope: BadgeScope;
  /** One tier for a one-off badge, up to four (Commun → Légendaire) for an evolving one. */
  tiers: BadgeTier[];
}

export const BADGE_CATEGORY_LABELS: Record<BadgeCategory, string> = {
  GOALS: 'Buts',
  ASSISTS: 'Passes décisives',
  CLEAN_SHEETS: 'Clean sheets',
  POSITIONS: 'Polyvalence',
  RECOGNITION: 'Reconnaissance',
  CONTEXT: 'Contexte',
  ATTENDANCE: 'Assiduité',
  EXPERIENCE: 'Expérience',
  DISCIPLINE: 'Discipline',
  SPECIAL: 'Spécial',
};

export const BADGE_RARITY_LABELS: Record<BadgeRarity, string> = {
  COMMON: 'Commun',
  RARE: 'Rare',
  EPIC: 'Épique',
  LEGENDARY: 'Légendaire',
};

const t = (threshold: number, rarity: BadgeRarity, title: string, emoji: string, description: string): BadgeTier => ({
  threshold,
  rarity,
  title,
  emoji,
  description,
});

const single = (
  key: string,
  category: BadgeCategory,
  scope: BadgeScope,
  rarity: BadgeRarity,
  title: string,
  emoji: string,
  description: string,
): BadgeDefinition => ({ key, category, scope, tiers: [{ threshold: null, rarity, title, emoji, description }] });

export const BADGE_DEFINITIONS: BadgeDefinition[] = [
  // Buts
  {
    key: 'buteur',
    category: 'GOALS',
    scope: 'SEASON',
    tiers: [
      t(1, 'COMMON', 'Premier but', '⚽', 'Marquer ton premier but de la saison'),
      t(10, 'RARE', 'Serial Buteur', '💥', '10 buts dans la saison'),
      t(20, 'EPIC', 'Canonnier', '🎯', '20 buts dans la saison'),
      t(50, 'LEGENDARY', 'La Légende (G.O.A.T.)', '🐐', '50 buts dans la saison — bon courage'),
    ],
  },
  {
    key: 'chapeau',
    category: 'GOALS',
    scope: 'SEASON',
    tiers: [
      t(2, 'COMMON', 'Le Doublé', '🥅', 'Marquer 2 buts dans un même match'),
      t(3, 'RARE', 'Le Coup du Chapeau', '🎩', 'Marquer 3 buts dans un même match'),
      t(4, 'EPIC', "Poker d'As", '🃏', 'Marquer 4 buts dans un même match'),
      t(5, 'LEGENDARY', 'La Manita', '🖐️', 'Marquer 5 buts dans un même match'),
    ],
  },
  single('specialiste', 'GOALS', 'SEASON', 'RARE', 'Le Spécialiste', '🥶', '3 penaltys transformés dans la saison'),
  single(
    'cadeau_anniversaire',
    'GOALS',
    'SEASON',
    'EPIC',
    "Le Cadeau d'Anniversaire",
    '🎂',
    'Marquer un but dans la semaine de ton anniversaire',
  ),

  // Passes décisives
  {
    key: 'passeur',
    category: 'ASSISTS',
    scope: 'SEASON',
    tiers: [
      t(1, 'COMMON', 'Premier caviar', '🅰️', 'Délivrer ta première passe décisive de la saison'),
      t(5, 'RARE', 'Meneur de jeu', '🧠', '5 passes décisives dans la saison'),
      t(10, 'EPIC', "Passeur d'élite", '🎁', '10 passes décisives dans la saison'),
      t(15, 'LEGENDARY', 'Le Facteur', '📬', '15 passes décisives dans la saison — toujours la bonne adresse'),
    ],
  },
  {
    key: 'traiteur',
    category: 'ASSISTS',
    scope: 'SEASON',
    tiers: [
      t(2, 'RARE', 'Le Traiteur', '🍽️', '2 passes décisives dans un même match'),
      t(3, 'EPIC', 'Le Chef Étoilé', '👨‍🍳', '3 passes décisives dans un même match'),
      t(4, 'LEGENDARY', 'Le Trois Étoiles', '⭐', '4 passes décisives dans un même match'),
    ],
  },
  {
    key: 'altruiste',
    category: 'ASSISTS',
    scope: 'SEASON',
    tiers: [
      t(2, 'RARE', 'Le Bon Samaritain', '😇', "2 matchs d'affilée avec une passe décisive, sans marquer toi-même"),
      t(3, 'EPIC', "L'Altruiste", '🤐', "3 matchs d'affilée avec une passe décisive, sans marquer toi-même"),
      t(5, 'LEGENDARY', 'Le Père Noël', '🎅', "5 matchs d'affilée avec une passe décisive, sans marquer — que des cadeaux"),
    ],
  },

  // Reconnaissance
  {
    key: 'motm',
    category: 'RECOGNITION',
    scope: 'SEASON',
    tiers: [
      t(1, 'COMMON', 'Homme du match', '👑', 'Être élu homme du match'),
      t(3, 'RARE', 'Légende du terrain', '🏆', '3 fois homme du match dans la saison'),
      t(5, 'EPIC', 'Idole du vestiaire', '🌟', '5 fois homme du match dans la saison'),
      t(10, 'LEGENDARY', 'Chouchou du vestiaire', '💅', '10 fois homme du match dans la saison — le trophée a ton nom gravé dessus'),
    ],
  },
  {
    key: 'patron',
    category: 'RECOGNITION',
    scope: 'SEASON',
    tiers: [
      t(1, 'COMMON', 'Patron de la défense', '🦁', 'Être élu patron de la défense'),
      t(3, 'RARE', 'Chef de la garnison', '🛡️', '3 fois élu patron de la défense dans la saison'),
      t(5, 'EPIC', 'Général de la défense', '⚔️', '5 fois élu patron de la défense dans la saison'),
      t(10, 'LEGENDARY', 'Seigneur de la défense', '🤴', '10 fois élu patron de la défense dans la saison'),
    ],
  },
  single('incompris', 'RECOGNITION', 'SEASON', 'RARE', "L'Incompris", '🤷', "Être élu homme du match lors d'une défaite de l'équipe"),
  single(
    'fair_play',
    'RECOGNITION',
    'SEASON',
    'COMMON',
    'Le Fair-Play',
    '🗳️',
    "Voter pour l'homme du match sur au moins 90% des matchs où tu as toi-même joué (à partir de 3 matchs joués)",
  ),

  // Assiduité
  {
    key: 'increvable',
    category: 'ATTENDANCE',
    scope: 'SEASON',
    tiers: [
      t(5, 'COMMON', 'Increvable', '🔥', "5 entraînements d'affilée sans absence"),
      t(10, 'RARE', 'Machine de guerre', '⚡', "10 entraînements d'affilée sans absence"),
      t(20, 'EPIC', 'Robocop', '🚀', "20 entraînements d'affilée sans absence"),
      t(30, 'LEGENDARY', 'Terminator', '🤖', "30 entraînements d'affilée sans absence — tu reviendras"),
    ],
  },
  {
    key: 'pilier',
    category: 'ATTENDANCE',
    scope: 'CAREER',
    tiers: [
      t(20, 'COMMON', 'Pilier du groupe', '🏛️', '20 présences aux entraînements'),
      t(50, 'RARE', 'Membre à vie', '🏅', '50 présences aux entraînements'),
      t(75, 'EPIC', 'Chasuble à vie', '🦺', '75 présences aux entraînements'),
      t(100, 'LEGENDARY', 'Le Stakhanoviste', '⚙️', '100 présences aux entraînements — la productivité incarnée'),
    ],
  },
  {
    key: 'mois',
    category: 'ATTENDANCE',
    scope: 'SEASON',
    tiers: [
      t(1, 'RARE', 'Le Mois Parfait', '📅', '100% de présence, entraînements et matchs confondus, sur un mois (au moins 3 occasions)'),
      t(3, 'EPIC', 'Le Bon Élève', '📚', '3 mois parfaits dans la saison'),
      t(6, 'LEGENDARY', "L'Exemplaire", '🎓', '6 mois parfaits dans la saison'),
    ],
  },
  single('beau_parleur', 'ATTENDANCE', 'SEASON', 'COMMON', 'Le Beau Parleur', '🤥', "Se déclarer présent à un entraînement... et ne jamais y avoir mis les pieds"),
  single(
    'invite_surprise',
    'ATTENDANCE',
    'SEASON',
    'COMMON',
    "L'Invité Surprise",
    '👻',
    "Se déclarer absent (ou ne pas répondre) et débarquer quand même à l'entraînement",
  ),
  single(
    'survivant_hiver',
    'ATTENDANCE',
    'SEASON',
    'EPIC',
    "Le Survivant de l'Hiver",
    '🥵',
    "100% de présence validée par le coach aux entraînements de décembre et janvier (attribué à la fin de l'hiver)",
  ),

  // Expérience
  {
    key: 'veteran',
    category: 'EXPERIENCE',
    scope: 'CAREER',
    tiers: [
      t(15, 'COMMON', 'Vétéran', '🎖️', '15 matchs joués'),
      t(30, 'RARE', 'Capitaine de route', '🚌', '30 matchs joués'),
      t(50, 'EPIC', 'Le Demi-Siècle', '🏟️', '50 matchs joués'),
      t(100, 'LEGENDARY', 'Le Centurion', '🗿', '100 matchs joués — on va te mettre une plaque'),
    ],
  },
  {
    key: 'defense',
    category: 'EXPERIENCE',
    scope: 'CAREER',
    tiers: [
      t(15, 'RARE', 'Le Vétéran de la Défense', '🪖', '15 titularisations en défense'),
      t(30, 'EPIC', 'Le Cadre Défensif', '🏗️', '30 titularisations en défense'),
      t(50, 'LEGENDARY', "La Légende de l'Arrière-Garde", '🦾', '50 titularisations en défense'),
    ],
  },
  {
    key: 'historique',
    category: 'EXPERIENCE',
    scope: 'CAREER',
    tiers: [
      t(3, 'RARE', "L'Historique", '📜', "Avoir fait partie de l'effectif sur 3 saisons différentes"),
      t(5, 'EPIC', 'Le Monument', '🗽', "Avoir fait partie de l'effectif sur 5 saisons différentes"),
      t(8, 'LEGENDARY', 'La Mémoire du Club', '📖', "Avoir fait partie de l'effectif sur 8 saisons différentes"),
    ],
  },
  single('silent_hero', 'EXPERIENCE', 'SEASON', 'RARE', 'Le Silencieux', '🤫', '10 matchs joués sans un seul but, passe ou carton — le taulier de l’ombre'),
  single(
    'interimaire',
    'EXPERIENCE',
    'SEASON',
    'RARE',
    "L'Intérimaire",
    '💼',
    "Jouer un match, être absent plus d'un mois complet pendant que l'équipe continue de jouer, puis revenir sur la feuille de match",
  ),
  single('taulier', 'EXPERIENCE', 'SEASON', 'RARE', 'Le Taulier', '🧷', 'Être titulaire dans au moins 80% de tes matchs joués (minimum 10 matchs)'),
  single('garde_du_corps', 'EXPERIENCE', 'SEASON', 'RARE', 'Le Garde du Corps', '🪑', 'Être nommé remplaçant 5 matchs consécutifs'),

  // Discipline
  {
    key: 'jaune',
    category: 'DISCIPLINE',
    scope: 'SEASON',
    tiers: [
      t(1, 'COMMON', 'Carton facile', '🟨', 'Écoper de ton premier carton jaune de la saison'),
      t(5, 'RARE', 'Chaud bouillant', '🌶️', '5 cartons jaunes dans la saison'),
      t(10, 'EPIC', 'Abonné du carton', '📇', '10 cartons jaunes dans la saison — carte de fidélité offerte'),
    ],
  },
  {
    key: 'rouge',
    category: 'DISCIPLINE',
    scope: 'SEASON',
    tiers: [
      t(1, 'RARE', 'Voyou du club', '🟥', 'Écoper de ton premier carton rouge de la saison'),
      t(2, 'EPIC', 'Interdit de stade', '🚫', '2 cartons rouges dans la saison'),
    ],
  },
  {
    key: 'sangfroid',
    category: 'DISCIPLINE',
    scope: 'SEASON',
    tiers: [
      t(10, 'RARE', 'Le Calme Olympien', '🧘', "10 matchs d'affilée sans le moindre carton"),
      t(20, 'EPIC', 'Sang-Froid', '🧊', "20 matchs d'affilée sans le moindre carton"),
      t(30, 'LEGENDARY', "L'Iceberg", '🏔️', "30 matchs d'affilée sans le moindre carton"),
    ],
  },
  single('jekyll_hyde', 'DISCIPLINE', 'SEASON', 'EPIC', 'Jekyll & Hyde', '🎭', 'Marquer un but ET recevoir un carton rouge dans le même match — du héros au hors-jeu'),

  // Clean sheets
  {
    key: 'muraille',
    category: 'CLEAN_SHEETS',
    scope: 'SEASON',
    tiers: [
      t(1, 'COMMON', 'La Muraille de Ronchin', '🧱', 'Titulaire en défense lors d’une rencontre terminée sans encaisser de but'),
      t(2, 'RARE', 'Le Roc', '🪨', '2 rencontres titulaire en défense sans encaisser de but dans la saison'),
      t(5, 'EPIC', 'La Forteresse', '🏰', '5 rencontres titulaire en défense sans encaisser de but dans la saison'),
      t(7, 'LEGENDARY', 'L’Inébranlable', '⛰️', '7 rencontres titulaire en défense sans encaisser de but dans la saison'),
    ],
  },
  {
    key: 'mains',
    category: 'CLEAN_SHEETS',
    scope: 'SEASON',
    tiers: [
      t(1, 'COMMON', 'Le Portier', '🧤', 'Titulaire au poste de gardien lors d’une rencontre terminée sans encaisser de but'),
      t(2, 'RARE', "Les Mains d'Or", '🥇', '2 rencontres titulaire gardien sans encaisser de but dans la saison'),
      t(5, 'EPIC', 'Les Mains de Diamant', '💎', '5 rencontres titulaire gardien sans encaisser de but dans la saison'),
      t(7, 'LEGENDARY', 'Les Mains Légendaires', '✨', '7 rencontres titulaire gardien sans encaisser de but dans la saison'),
    ],
  },
  {
    key: 'cadenas',
    category: 'CLEAN_SHEETS',
    scope: 'SEASON',
    tiers: [
      t(2, 'RARE', 'Le Cadenas', '🔒', "2 rencontres d'affilée titulaire en défense ou au but sans encaisser de but"),
      t(3, 'EPIC', 'Le Coffre-Fort', '🔐', "3 rencontres d'affilée titulaire en défense ou au but sans encaisser de but"),
      t(5, 'LEGENDARY', 'Fort Knox', '🏦', "5 rencontres d'affilée titulaire en défense ou au but sans encaisser de but"),
    ],
  },

  // Polyvalence
  {
    key: 'polyvalent',
    category: 'POSITIONS',
    scope: 'SEASON',
    tiers: [
      t(3, 'COMMON', 'Le Dépanneur', '🩹', 'Titulaire à 3 postes différents dans la saison'),
      t(4, 'RARE', 'Le Touche-à-Tout', '🔀', 'Titulaire à 4 postes différents dans la saison'),
      t(5, 'EPIC', "L'Homme à Tout Faire", '🛠️', 'Titulaire à 5 postes différents dans la saison'),
      t(6, 'LEGENDARY', 'Le Caméléon', '🦎', 'Titulaire à 6 postes différents dans la saison'),
    ],
  },

  // Contexte
  {
    key: 'supersub',
    category: 'CONTEXT',
    scope: 'SEASON',
    tiers: [
      t(1, 'RARE', 'Le Super Sub', '🔄', 'Entrer en cours de jeu et marquer ou faire une passe décisive'),
      t(3, 'EPIC', "L'Impact Immédiat", '💫', '3 matchs décisif (but ou passe) après être entré en cours de jeu, dans la saison'),
      t(5, 'LEGENDARY', 'Le Joker', '🤹', '5 matchs décisif (but ou passe) après être entré en cours de jeu, dans la saison'),
    ],
  },
  {
    key: 'routard',
    category: 'CONTEXT',
    scope: 'SEASON',
    tiers: [
      t(5, 'COMMON', 'Le Routard', '🧳', 'Jouer 5 matchs à l’extérieur dans la saison'),
      t(10, 'RARE', 'Le Globe-Trotteur', '🌍', 'Jouer 10 matchs à l’extérieur dans la saison'),
      t(15, 'EPIC', 'Le Nomade', '🐪', 'Jouer 15 matchs à l’extérieur dans la saison'),
      t(20, 'LEGENDARY', 'Le Roi de la Route', '🛣️', 'Jouer 20 matchs à l’extérieur dans la saison'),
    ],
  },
  {
    key: 'porte_bonheur',
    category: 'CONTEXT',
    scope: 'SEASON',
    tiers: [
      t(3, 'COMMON', 'Le Porte-Bonheur', '🍀', "Gagner 3 de tes matchs d'affilée (titulaire ou remplaçant)"),
      t(5, 'RARE', 'Le Trèfle à Quatre Feuilles', '☘️', "Gagner 5 de tes matchs d'affilée"),
      t(8, 'EPIC', 'La Baraka', '🌈', "Gagner 8 de tes matchs d'affilée"),
    ],
  },
  {
    key: 'chat_noir',
    category: 'CONTEXT',
    scope: 'SEASON',
    tiers: [
      t(3, 'RARE', 'Le Chat Noir', '🐈‍⬛', "Perdre 3 de tes matchs d'affilée (titulaire ou remplaçant)"),
      t(5, 'EPIC', 'Le Vendredi 13', '📆', "Perdre 5 de tes matchs d'affilée"),
      t(8, 'LEGENDARY', 'La Malédiction', '💀', "Perdre 8 de tes matchs d'affilée"),
    ],
  },
  single('braquage', 'CONTEXT', 'SEASON', 'EPIC', 'Le Braquage', '🥷', 'Être l’unique buteur lors d’une victoire 1-0'),
  single(
    'footballeur_dimanche',
    'CONTEXT',
    'SEASON',
    'RARE',
    'Le Footballeur du Dimanche',
    '🏖️',
    'Jouer un match le week-end sans avoir mis les pieds à un seul entraînement dans la semaine précédente',
  ),
  single('naufrage', 'CONTEXT', 'SEASON', 'RARE', 'Le Naufragé', '🤕', 'Être titulaire ou remplaçant lors d’une défaite par au moins 4 buts d’écart — la fameuse valise de D6'),

  // Spécial
  {
    key: 'metronome',
    category: 'SPECIAL',
    scope: 'SEASON',
    tiers: [
      t(6, 'COMMON', 'Le Régulier', '🎵', 'Note moyenne d’au moins 6/10 sur la saison (10 matchs notés minimum)'),
      t(6.5, 'RARE', 'Le Métronome', '🎻', 'Note moyenne d’au moins 6,5/10 sur la saison (10 matchs notés minimum)'),
      t(7, 'EPIC', "Le Chef d'Orchestre", '🎼', 'Note moyenne d’au moins 7/10 sur la saison (10 matchs notés minimum)'),
      t(7.5, 'LEGENDARY', 'La Partition Parfaite', '🎹', 'Note moyenne d’au moins 7,5/10 sur la saison (10 matchs notés minimum)'),
    ],
  },
  single(
    'dernier_de_cordee',
    'SPECIAL',
    'SEASON',
    'EPIC',
    'Le Dernier de Cordée',
    '🐢',
    "Fin de saison : la note moyenne la plus basse parmi les joueurs ayant joué au moins la moitié des matchs de l'équipe",
  ),
  single('swiss_army', 'SPECIAL', 'SEASON', 'LEGENDARY', 'Le Couteau Suisse', '🔧', 'Atteindre au moins un palier dans 15 badges évolutifs différents sur une même saison'),
];

export const BADGE_DEFINITION_BY_KEY = new Map(BADGE_DEFINITIONS.map((d) => [d.key, d]));

/** Evolving badges — the ones the Couteau Suisse counts. */
export const EVOLVING_BADGE_KEYS = BADGE_DEFINITIONS.filter((d) => d.tiers.length > 1).map((d) => d.key);

export const SWISS_ARMY_FAMILIES_REQUIRED = 15;
