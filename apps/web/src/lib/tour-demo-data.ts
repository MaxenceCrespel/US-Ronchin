import { addDays, endOfWeek, format, startOfWeek } from 'date-fns'
import { badgeCardKey } from '@/features/badges/api'
import type {
  Attendance,
  BadgeCard,
  BadgeStatus,
  Match,
  MonthlyChallenges,
  PlayerStats,
  TeamStats,
  TrainingSession,
  User,
} from './types'

/** Query cache entries injected while the onboarding tour is open, so the real pages have
 * something rich to show even on a brand-new club — swapped back out for real data on close. */
export interface DemoEntry {
  key: unknown[]
  data: unknown
}

const iso = (d: Date) => format(d, 'yyyy-MM-dd')

function fakeUser(overrides: Partial<User> & Pick<User, 'id' | 'firstName' | 'lastName'>): User {
  return {
    email: `${overrides.firstName.toLowerCase()}@exemple.fr`,
    role: 'PLAYER',
    isPlayingCoach: false,
    status: 'ACTIVE',
    isLicensed: true,
    licenseNumber: null,
    seniorityTier: null,
    positions: [],
    jerseyNumber: null,
    preferredFoot: null,
    birthDate: null,
    avatarUrl: null,
    accountActivated: true,
    hasSeenOnboarding: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  }
}

export function buildTourDemoData(currentUser: User): DemoEntry[] {
  const today = new Date()
  const todayKey = iso(today)
  const in3WeeksKey = iso(addDays(today, 21))
  const weekStart = startOfWeek(today, { weekStartsOn: 1 })
  const weekEnd = endOfWeek(weekStart, { weekStartsOn: 1 })

  const fabien = fakeUser({ id: 'demo-fabien', firstName: 'Fabien', lastName: 'Caboche', jerseyNumber: 6, positions: ['CENTER_BACK'] })
  const vincent = fakeUser({ id: 'demo-vincent', firstName: 'Vincent', lastName: 'Ringalle', jerseyNumber: 9, positions: ['STRIKER'] })
  const mehdi = fakeUser({ id: 'demo-mehdi', firstName: 'Mehdi', lastName: 'Choloux', jerseyNumber: 4, positions: ['CENTER_BACK'] })
  const yann = fakeUser({
    id: 'demo-yann',
    firstName: 'Yann',
    lastName: 'Cuisinier',
    role: 'COACH',
    isPlayingCoach: true,
    jerseyNumber: 11,
    positions: ['STRIKER'],
  })
  const me: User = { ...currentUser }

  const session: TrainingSession = {
    id: 'demo-session',
    trainingId: null,
    date: todayKey,
    startTime: '19:00:00',
    endTime: '20:30:00',
    location: 'Stade Delory',
    kind: 'TRAINING',
    cancelled: false,
    cancellationNote: null,
    scoreTeam0: null,
    scoreTeam1: null,
    trainingType: null,
    maxPresentPlayers: null,
  }

  const matches: Match[] = [
    {
      id: 'demo-match-1',
      source: 'OFFICIAL_FFF',
      fffMatchId: null,
      date: iso(addDays(today, -9)),
      kickOffTime: '15:00:00',
      opponent: 'FC Emmerin',
      homeAway: 'HOME',
      competition: 'Championnat',
      venue: 'Stade Delory',
      surface: null,
      homeLogo: null,
      awayLogo: null,
      scoreHome: 3,
      scoreAway: 1,
      status: 'PLAYED',
      resultConfirmedAt: null,
      convocationAnnouncedAt: null,
      createdBy: me.id,
    },
    {
      id: 'demo-match-2',
      source: 'OFFICIAL_FFF',
      fffMatchId: null,
      date: iso(addDays(today, -16)),
      kickOffTime: '15:00:00',
      opponent: 'US Deûlémont',
      homeAway: 'AWAY',
      competition: 'Coupe',
      venue: 'Stade Deûlémont',
      surface: null,
      homeLogo: null,
      awayLogo: null,
      scoreHome: 1,
      scoreAway: 1,
      status: 'PLAYED',
      resultConfirmedAt: null,
      convocationAnnouncedAt: null,
      createdBy: me.id,
    },
    {
      id: 'demo-match-3',
      source: 'FRIENDLY',
      fffMatchId: null,
      date: iso(addDays(today, -23)),
      kickOffTime: '15:00:00',
      opponent: 'ES Wattignies',
      homeAway: 'HOME',
      competition: null,
      venue: 'Stade Delory',
      surface: null,
      homeLogo: null,
      awayLogo: null,
      scoreHome: 4,
      scoreAway: 0,
      status: 'PLAYED',
      resultConfirmedAt: null,
      convocationAnnouncedAt: null,
      createdBy: me.id,
    },
    {
      id: 'demo-match-4',
      source: 'OFFICIAL_FFF',
      fffMatchId: null,
      date: iso(addDays(today, 12)),
      kickOffTime: '15:00:00',
      opponent: 'Wavrin Don JS',
      homeAway: 'AWAY',
      competition: 'Championnat',
      venue: 'Stade Wavrin',
      surface: null,
      homeLogo: null,
      awayLogo: null,
      scoreHome: null,
      scoreAway: null,
      status: 'SCHEDULED',
      resultConfirmedAt: null,
      convocationAnnouncedAt: null,
      createdBy: me.id,
    },
  ]

  const playerStats: PlayerStats[] = [
    { userId: me.id, firstName: me.firstName, lastName: me.lastName, matchesPlayed: 9, goals: 6, ownGoals: 0, assists: 3, yellowCards: 1, redCards: 0, trainingsPresent: 12, trainingsResponded: 13, trainingAttendanceRate: 0.92, averageRating: 6.8, ratingsCount: 9, motmCount: 2, patronDefenseCount: 0, presenceStreak: 11, defensiveMatchesStarted: 0, cleanSheets: 0, goalsConceded: 0, skillScore: 68, trainingLevel: 60 },
    { userId: fabien.id, firstName: fabien.firstName, lastName: fabien.lastName, matchesPlayed: 10, goals: 9, ownGoals: 0, assists: 2, yellowCards: 2, redCards: 0, trainingsPresent: 14, trainingsResponded: 14, trainingAttendanceRate: 1, averageRating: 7.1, ratingsCount: 10, motmCount: 3, patronDefenseCount: 1, presenceStreak: 14, defensiveMatchesStarted: 0, cleanSheets: 0, goalsConceded: 0, skillScore: 74, trainingLevel: 66 },
    { userId: vincent.id, firstName: vincent.firstName, lastName: vincent.lastName, matchesPlayed: 8, goals: 2, ownGoals: 0, assists: 8, yellowCards: 0, redCards: 0, trainingsPresent: 11, trainingsResponded: 12, trainingAttendanceRate: 0.92, averageRating: 6.5, ratingsCount: 8, motmCount: 1, patronDefenseCount: 2, presenceStreak: 3, defensiveMatchesStarted: 0, cleanSheets: 0, goalsConceded: 0, skillScore: 62, trainingLevel: 54 },
    { userId: mehdi.id, firstName: mehdi.firstName, lastName: mehdi.lastName, matchesPlayed: 6, goals: 0, ownGoals: 0, assists: 1, yellowCards: 1, redCards: 0, trainingsPresent: 9, trainingsResponded: 11, trainingAttendanceRate: 0.82, averageRating: 5.9, ratingsCount: 6, motmCount: 0, patronDefenseCount: 0, presenceStreak: 0, defensiveMatchesStarted: 0, cleanSheets: 0, goalsConceded: 0, skillScore: 51, trainingLevel: 43 },
    { userId: yann.id, firstName: yann.firstName, lastName: yann.lastName, matchesPlayed: 10, goals: 4, ownGoals: 0, assists: 5, yellowCards: 0, redCards: 0, trainingsPresent: 13, trainingsResponded: 13, trainingAttendanceRate: 1, averageRating: 7.4, ratingsCount: 10, motmCount: 4, patronDefenseCount: 0, presenceStreak: 13, defensiveMatchesStarted: 0, cleanSheets: 0, goalsConceded: 0, skillScore: 79, trainingLevel: 71 },
  ]

  const teamStats: TeamStats = {
    topScorers: [...playerStats].sort((a, b) => b.goals - a.goals).slice(0, 3),
    topAssists: [...playerStats].sort((a, b) => b.assists - a.assists).slice(0, 3),
    mostDecisive: [...playerStats].sort((a, b) => b.goals + b.assists - (a.goals + a.assists)).slice(0, 3),
    mostPresent: [...playerStats].sort((a, b) => b.trainingsPresent - a.trainingsPresent).slice(0, 3),
    topRated: [...playerStats].filter((p) => p.ratingsCount >= 3).sort((a, b) => (b.averageRating ?? 0) - (a.averageRating ?? 0)).slice(0, 3),
    mostMotm: [...playerStats].filter((p) => p.motmCount > 0).sort((a, b) => b.motmCount - a.motmCount).slice(0, 3),
    mostPatronDefense: [...playerStats].filter((p) => p.patronDefenseCount > 0).sort((a, b) => b.patronDefenseCount - a.patronDefenseCount).slice(0, 3),
    totalGoals: playerStats.reduce((sum, p) => sum + p.goals, 0),
    totalAssists: playerStats.reduce((sum, p) => sum + p.assists, 0),
    bestDuos: [
      { scorerId: fabien.id, scorerName: 'Fabien Caboche', assistId: vincent.id, assistName: 'Vincent Ringalle', count: 3 },
    ],
    allBestDuos: [
      { scorerId: fabien.id, scorerName: 'Fabien Caboche', assistId: vincent.id, assistName: 'Vincent Ringalle', count: 3 },
    ],
    record: { played: 10, wins: 6, draws: 2, losses: 2, goalsFor: 24, goalsAgainst: 15 },
  }

  const monthlyChallenges: MonthlyChallenges = {
    topScorers: [{ userId: fabien.id, firstName: fabien.firstName, lastName: fabien.lastName, value: 4 }],
    mostPresentPlayers: [{ userId: yann.id, firstName: yann.firstName, lastName: yann.lastName, value: 4 }],
  }

  const players: User[] = [me, fabien, vincent, mehdi, yann]

  const attendances: Attendance[] = [
    { id: 'demo-att-1', trainingSessionId: session.id, userId: fabien.id, user: fabien, status: 'PRESENT', actualStatus: null, guestCount: 0, guests: [], respondedAt: new Date().toISOString(), confirmed: true, confirmedGuestCount: 0 },
    { id: 'demo-att-2', trainingSessionId: session.id, userId: vincent.id, user: vincent, status: 'PRESENT', actualStatus: null, guestCount: 1, guests: [{ id: 'demo-guest-1', firstName: 'Léo', lastName: null, position: null }], respondedAt: new Date().toISOString(), confirmed: true, confirmedGuestCount: 1 },
    { id: 'demo-att-3', trainingSessionId: session.id, userId: mehdi.id, user: mehdi, status: 'MAYBE', actualStatus: null, guestCount: 0, guests: [], respondedAt: new Date().toISOString(), confirmed: true, confirmedGuestCount: 0 },
  ]

  const seasonStart = today.getMonth() >= 7 ? today.getFullYear() : today.getFullYear() - 1
  const season = `${seasonStart}-${seasonStart + 1}`
  type Tier = BadgeStatus['tiers'][number]
  const tier = (threshold: number | null, rarity: Tier['rarity'], title: string, emoji: string, description: string, reachedDaysAgo?: number): Tier => ({
    threshold, rarity, title, emoji, description, reachedAt: reachedDaysAgo === undefined ? null : iso(addDays(today, -reachedDaysAgo)),
  })
  const badge = (key: string, category: BadgeStatus['category'], scope: BadgeStatus['scope'], tiers: Tier[], progress: BadgeStatus['progress'] = null): BadgeStatus => {
    const tierIndex = tiers.reduce((max, t, i) => (t.reachedAt ? i : max), -1)
    const shown = tiers[Math.max(tierIndex, 0)]
    return {
      key, category, scope, tiers, tierIndex, progress,
      rarity: shown.rarity, title: shown.title, emoji: shown.emoji, description: shown.description,
      earned: tierIndex >= 0, earnedAt: tierIndex >= 0 ? tiers[tierIndex].reachedAt : null,
    }
  }
  const badges: BadgeCard = {
    season,
    currentSeason: season,
    seasons: [season],
    level: { season, score: 12, careerScore: 9, seasonScore: 3, tier: 'SILVER', nextTier: 'GOLD', nextTierScore: 15 },
    badges: [
      badge('buteur', 'GOALS', 'SEASON', [
        tier(1, 'COMMON', 'Premier but', '⚽', 'Marquer ton premier but de la saison', 60),
        tier(10, 'RARE', 'Serial Buteur', '💥', '10 buts dans la saison'),
        tier(20, 'EPIC', 'Canonnier', '🎯', '20 buts dans la saison'),
        tier(50, 'LEGENDARY', 'La Légende (G.O.A.T.)', '🐐', '50 buts dans la saison — bon courage'),
      ], { current: 6, target: 10 }),
      badge('chapeau', 'GOALS', 'SEASON', [
        tier(2, 'COMMON', 'Le Doublé', '🥅', 'Marquer 2 buts dans un même match', 45),
        tier(3, 'RARE', 'Le Coup du Chapeau', '🎩', 'Marquer 3 buts dans un même match', 30),
        tier(4, 'EPIC', "Poker d'As", '🃏', 'Marquer 4 buts dans un même match'),
        tier(5, 'LEGENDARY', 'La Manita', '🖐️', 'Marquer 5 buts dans un même match'),
      ], { current: 3, target: 4 }),
      badge('veteran', 'EXPERIENCE', 'CAREER', [
        tier(15, 'COMMON', 'Vétéran', '🎖️', '15 matchs joués', 30),
        tier(30, 'RARE', 'Capitaine de route', '🚌', '30 matchs joués'),
        tier(50, 'EPIC', 'Le Demi-Siècle', '🏟️', '50 matchs joués'),
        tier(100, 'LEGENDARY', 'Le Centurion', '🗿', '100 matchs joués — on va te mettre une plaque'),
      ], { current: 18, target: 30 }),
      badge('pilier', 'ATTENDANCE', 'CAREER', [
        tier(20, 'COMMON', 'Pilier du groupe', '🏛️', '20 présences aux entraînements', 40),
        tier(50, 'RARE', 'Membre à vie', '🏅', '50 présences aux entraînements', 3),
        tier(75, 'EPIC', 'Chasuble à vie', '🦺', '75 présences aux entraînements'),
        tier(100, 'LEGENDARY', 'Le Stakhanoviste', '⚙️', '100 présences aux entraînements — la productivité incarnée'),
      ], { current: 52, target: 75 }),
      badge('increvable', 'ATTENDANCE', 'SEASON', [
        tier(5, 'COMMON', 'Increvable', '🔥', "5 entraînements d'affilée sans absence", 20),
        tier(10, 'RARE', 'Machine de guerre', '⚡', "10 entraînements d'affilée sans absence", 5),
        tier(20, 'EPIC', 'Robocop', '🚀', "20 entraînements d'affilée sans absence"),
        tier(30, 'LEGENDARY', 'Terminator', '🤖', "30 entraînements d'affilée sans absence — tu reviendras"),
      ], { current: 10, target: 20 }),
      badge('motm', 'RECOGNITION', 'SEASON', [
        tier(1, 'COMMON', 'Homme du match', '👑', 'Être élu homme du match', 9),
        tier(3, 'RARE', 'Légende du terrain', '🏆', '3 fois homme du match'),
        tier(5, 'EPIC', 'Idole du vestiaire', '🌟', '5 fois homme du match'),
        tier(10, 'LEGENDARY', 'Chouchou du vestiaire', '💅', '10 fois homme du match'),
      ], { current: 1, target: 3 }),
      badge('porte_bonheur', 'CONTEXT', 'SEASON', [
        tier(3, 'COMMON', 'Le Porte-Bonheur', '🍀', "Gagner 3 de tes matchs d'affilée (titulaire ou remplaçant)"),
        tier(5, 'RARE', 'Le Trèfle à Quatre Feuilles', '☘️', "Gagner 5 de tes matchs d'affilée"),
        tier(8, 'EPIC', 'La Baraka', '🌈', "Gagner 8 de tes matchs d'affilée"),
      ], { current: 1, target: 3 }),
      badge('sangfroid', 'DISCIPLINE', 'SEASON', [
        tier(10, 'RARE', 'Le Calme Olympien', '🧘', "10 matchs d'affilée sans le moindre carton"),
        tier(20, 'EPIC', 'Sang-Froid', '🧊', "20 matchs d'affilée sans le moindre carton"),
        tier(40, 'LEGENDARY', "L'Iceberg", '🏔️', "40 matchs d'affilée sans le moindre carton"),
      ], { current: 4, target: 10 }),
      badge('specialiste', 'GOALS', 'SEASON', [tier(null, 'RARE', 'Le Spécialiste', '🥶', '3 penaltys transformés dans la saison')], { current: 1, target: 3 }),
    ],
  }

  return [
    { key: ['training-sessions', todayKey, in3WeeksKey], data: [session] },
    { key: ['training-sessions', iso(weekStart), iso(weekEnd)], data: [session] },
    { key: ['matches'], data: matches },
    { key: ['stats', 'players'], data: playerStats },
    { key: ['stats', 'team'], data: teamStats },
    { key: ['monthly-challenges'], data: monthlyChallenges },
    { key: ['players'], data: players },
    { key: [...badgeCardKey(currentUser.id)], data: badges },
    { key: ['attendances', session.id], data: attendances },
    { key: ['teams', session.id], data: [] },
  ]
}
