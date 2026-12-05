import { getCurrentSeasonLabel } from '../stats/season.util';
import {
  BADGE_DEFINITION_BY_KEY,
  BADGE_DEFINITIONS,
  EVOLVING_BADGE_KEYS,
  SWISS_ARMY_FAMILIES_REQUIRED,
} from './badge-definitions';

/** The ten exact positions the Polyvalent counts — a winger and a wide midfielder on the
 * same side share one "couloir", the distinction between the two being too fine to matter. */
export type ExactPost = 'GB' | 'DG' | 'DC' | 'DD' | 'MDF' | 'MC' | 'MOC' | 'CG' | 'CD' | 'BU';

/** One match this player actually played (match PLAYED, not a spectator), in its own facts. */
export interface MatchFact {
  matchId: string;
  date: string;
  homeAway: 'HOME' | 'AWAY';
  /** Null when the final score isn't known — such a match never counts toward a result or a
   * clean sheet. */
  scoreFor: number | null;
  scoreAgainst: number | null;
  isStarter: boolean;
  line: 'GOALKEEPER' | 'DEFENDER' | 'MIDFIELDER' | 'FORWARD' | null;
  post: ExactPost | null;
  goals: number;
  assists: number;
  cards: number;
  reds: number;
  motm: boolean;
  patron: boolean;
  /** Set once the match's post-match voting is closed — the average of the notes received. */
  ratingAvg: number | null;
  voteClosed: boolean;
  votedMotm: boolean;
}

export interface TrainingFact {
  sessionId: string;
  date: string;
  /** Effective presence at a session that's over (no answer = absent). */
  present: boolean;
  declared: 'PRESENT' | 'ABSENT' | 'MAYBE' | null;
  actual: 'PRESENT' | 'ABSENT' | 'MAYBE' | null;
}

export interface PlayerHistory {
  userId: string;
  birthDate: string | null;
  today: string;
  matches: MatchFact[];
  /** Every goal (own goals excluded), assist and card of the player, with its match date —
   * from the events themselves, so they agree with the stats page. */
  goals: { date: string; minute: number; penalty: boolean }[];
  assists: { date: string; minute: number }[];
  yellows: { date: string }[];
  reds: { date: string }[];
  /** Past, finished, non-cancelled trainings (fives excluded), with the player's presence. */
  trainings: TrainingFact[];
  /** Every training session (cancelled included, fives excluded) — Survivant de l'Hiver and
   * Footballeur du Dimanche need the full calendar, not just the player's own sessions. */
  sessions: { id: string; date: string; cancelled: boolean }[];
  /** Sessions the coach pointed the player PRESENT at (actualStatus, not the declaration). */
  validatedPresentSessionIds: Set<string>;
  /** Team matches played (for the Intérimaire and Le Mois Parfait), with whether the player
   * was marked present on the match attendance sheet. */
  teamMatches: { id: string; date: string; presentOnSheet: boolean }[];
  /** Seasons this player finished last on Le Dernier de Cordée (computed across the squad). */
  dernierDeCordeeSeasons: string[];
}

export interface Award {
  key: string;
  /** '' for a career badge, the season label ("2026-2027") for a season one. */
  season: string;
  tier: number;
  reachedAt: string;
}

export interface Progress {
  key: string;
  season: string;
  value: number;
}

export interface Evaluation {
  awards: Award[];
  progress: Progress[];
  /** Seasons the player was active in (played or trained), most recent first. */
  activeSeasons: string[];
}

type Point = { date: string; value: number };

const byDate = <T extends { date: string }>(a: T, b: T) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);

export function seasonOf(date: string): string {
  return getCurrentSeasonLabel(new Date(`${date}T00:00:00`));
}

function daysBetween(a: string, b: string): number {
  return Math.abs(new Date(`${b}T00:00:00`).getTime() - new Date(`${a}T00:00:00`).getTime()) / 86_400_000;
}

function shiftDate(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function lastDayOfMonth(monthKey: string): string {
  const [y, m] = monthKey.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

function isWeekendDate(isoDate: string): boolean {
  const day = new Date(`${isoDate}T00:00:00`).getDay();
  return day === 0 || day === 6;
}

const BIRTHDAY_WINDOW_DAYS = 3;
function isNearBirthday(isoDate: string, birthDate: string): boolean {
  const year = Number(isoDate.slice(0, 4));
  const monthDay = birthDate.slice(5, 10);
  return [year - 1, year, year + 1].some((y) => daysBetween(isoDate, `${y}-${monthDay}`) <= BIRTHDAY_WINDOW_DAYS);
}

const MOIS_PARFAIT_MIN_OCCASIONS = 3;
const METRONOME_MIN_RATED_MATCHES = 10;

/** Running count: +1 at each item matching `when`. */
function countSeries<T extends { date: string }>(items: T[], when: (item: T) => boolean): Point[] {
  let n = 0;
  const out: Point[] = [];
  for (const item of items) {
    if (!when(item)) continue;
    n += 1;
    out.push({ date: item.date, value: n });
  }
  return out;
}

/** Running streak: +1 while `when` holds, back to 0 otherwise. `skip` items neither extend
 * nor break it. */
function streakSeries<T extends { date: string }>(items: T[], when: (item: T) => boolean, skip?: (item: T) => boolean): Point[] {
  let n = 0;
  const out: Point[] = [];
  for (const item of items) {
    if (skip?.(item)) continue;
    n = when(item) ? n + 1 : 0;
    out.push({ date: item.date, value: n });
  }
  return out;
}

/** First date each tier's threshold was reached — the best value so far only ever grows, so a
 * tier once reached stays reached (a streak that later breaks keeps its tier). */
function tierDates(series: Point[], thresholds: number[]): (string | null)[] {
  return thresholds.map((threshold) => series.find((p) => p.value >= threshold)?.date ?? null);
}

function bestValue(series: Point[]): number {
  return series.reduce((max, p) => Math.max(max, p.value), 0);
}

function resultOf(m: MatchFact): 'W' | 'D' | 'L' | null {
  if (m.scoreFor === null || m.scoreAgainst === null) return null;
  return m.scoreFor > m.scoreAgainst ? 'W' : m.scoreFor < m.scoreAgainst ? 'L' : 'D';
}

const isCleanSheet = (m: MatchFact) => m.scoreAgainst === 0 && m.scoreFor !== null;

function firstDate<T extends { date: string }>(items: T[], when: (item: T) => boolean): string | null {
  return items.find(when)?.date ?? null;
}

/** Metric series of every evolving badge judged on matches and trainings — run on the whole
 * history for the career badges, on one season's slice for the season badges. */
function metricSeries(h: PlayerHistory): Record<string, Point[]> {
  const matches = [...h.matches].sort(byDate);
  const withResult = matches.filter((m) => resultOf(m) !== null);
  const trainings = [...h.trainings].sort(byDate);

  // Distinct exact posts played as a starter, growing over time.
  const posts = new Set<ExactPost>();
  const polyvalent: Point[] = [];
  for (const m of matches) {
    if (!m.isStarter || !m.post || posts.has(m.post)) continue;
    posts.add(m.post);
    polyvalent.push({ date: m.date, value: posts.size });
  }

  // Distinct seasons in the squad, dated at the first activity of each new season.
  const activity = [
    ...matches.map((m) => m.date),
    ...trainings.filter((tr) => tr.present).map((tr) => tr.date),
  ].sort();
  const seasons = new Set<string>();
  const historique: Point[] = [];
  for (const date of activity) {
    const s = seasonOf(date);
    if (seasons.has(s)) continue;
    seasons.add(s);
    historique.push({ date, value: seasons.size });
  }

  return {
    chapeau: matches.map((m) => ({ date: m.date, value: m.goals })),
    traiteur: matches.map((m) => ({ date: m.date, value: m.assists })),
    altruiste: streakSeries(matches, (m) => m.assists >= 1 && m.goals === 0),
    motm: countSeries(matches, (m) => m.motm),
    patron: countSeries(matches, (m) => m.patron),
    increvable: streakSeries(trainings, (tr) => tr.present),
    pilier: countSeries(trainings, (tr) => tr.present),
    mois: perfectMonths(h),
    veteran: countSeries(matches, () => true),
    defense: countSeries(matches, (m) => m.isStarter && m.line === 'DEFENDER'),
    historique,
    sangfroid: streakSeries(matches, (m) => m.cards === 0),
    muraille: countSeries(matches, (m) => m.isStarter && m.line === 'DEFENDER' && isCleanSheet(m)),
    mains: countSeries(matches, (m) => m.isStarter && m.line === 'GOALKEEPER' && isCleanSheet(m)),
    cadenas: streakSeries(
      matches,
      (m) => m.isStarter && (m.line === 'DEFENDER' || m.line === 'GOALKEEPER') && isCleanSheet(m),
    ),
    polyvalent,
    supersub: countSeries(matches, (m) => !m.isStarter && (m.goals > 0 || m.assists > 0)),
    routard: countSeries(matches, (m) => m.homeAway === 'AWAY'),
    porte_bonheur: streakSeries(withResult, (m) => resultOf(m) === 'W'),
    chat_noir: streakSeries(withResult, (m) => resultOf(m) === 'L'),
  };
}

/** Le Mois Parfait — every training and team match of a finished calendar month attended
 * (training pointage, match attendance sheet), in a month with at least 3 occasions. Months
 * need not follow each other; each perfect month is dated on its last day. */
function perfectMonths(h: PlayerHistory): Point[] {
  const currentMonth = h.today.slice(0, 7);
  const byMonth = new Map<string, { total: number; present: number }>();
  const bump = (date: string, present: boolean) => {
    const key = date.slice(0, 7);
    const entry = byMonth.get(key) ?? { total: 0, present: 0 };
    entry.total += 1;
    if (present) entry.present += 1;
    byMonth.set(key, entry);
  };
  for (const tr of h.trainings) bump(tr.date, tr.present);
  for (const m of h.teamMatches) if (m.date <= h.today) bump(m.date, m.presentOnSheet);
  let n = 0;
  const out: Point[] = [];
  for (const [month, e] of [...byMonth.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (month >= currentMonth || e.total < MOIS_PARFAIT_MIN_OCCASIONS || e.present !== e.total) continue;
    n += 1;
    out.push({ date: lastDayOfMonth(month), value: n });
  }
  return out;
}

/** Season metric series for one season's slice of the history. */
function seasonSeries(h: PlayerHistory, season: string): Record<string, Point[]> {
  const inSeason = (date: string) => seasonOf(date) === season;
  const sortEvents = <T extends { date: string; minute?: number }>(items: T[]) =>
    [...items].filter((e) => inSeason(e.date)).sort((a, b) => byDate(a, b) || (a.minute ?? 0) - (b.minute ?? 0));

  const rated = h.matches.filter((m) => inSeason(m.date) && m.ratingAvg !== null).sort(byDate);
  const metronome: Point[] = [];
  let sum = 0;
  rated.forEach((m, i) => {
    sum += m.ratingAvg!;
    if (i + 1 >= METRONOME_MIN_RATED_MATCHES) metronome.push({ date: m.date, value: sum / (i + 1) });
  });

  return {
    buteur: countSeries(sortEvents(h.goals), () => true),
    passeur: countSeries(sortEvents(h.assists), () => true),
    jaune: countSeries(sortEvents(h.yellows), () => true),
    rouge: countSeries(sortEvents(h.reds), () => true),
    metronome,
    specialiste: countSeries(sortEvents(h.goals), (g) => g.penalty),
  };
}

/** One-off badges: the date each one first became true in the given history, or null. */
function singles(h: PlayerHistory): Record<string, string | null> {
  const matches = [...h.matches].sort(byDate);
  const trainings = [...h.trainings].sort(byDate);

  let silent: string | null = null;
  if (matches.length >= 10) {
    const firstTen = matches.slice(0, 10);
    if (firstTen.every((m) => m.goals === 0 && m.assists === 0 && m.cards === 0)) silent = firstTen[9].date;
  }

  let interimaire: string | null = null;
  const myMatchIds = new Set(matches.map((m) => m.matchId));
  const teamDatesWithoutMe = h.teamMatches.filter((m) => !myMatchIds.has(m.id)).map((m) => m.date);
  for (let i = 1; i < matches.length && !interimaire; i++) {
    const [before, after] = [matches[i - 1].date, matches[i].date];
    if (daysBetween(before, after) >= 30 && teamDatesWithoutMe.some((d) => d > before && d < after)) interimaire = after;
  }

  let taulier: string | null = null;
  let starters = 0;
  matches.forEach((m, i) => {
    if (m.isStarter) starters += 1;
    if (!taulier && i + 1 >= 10 && starters / (i + 1) >= 0.8) taulier = m.date;
  });

  const bench = tierDates(streakSeries(matches, (m) => !m.isStarter), [5])[0];

  const footballeur = firstDate(matches, (m) => {
    if (!isWeekendDate(m.date)) return false;
    const weekBefore = shiftDate(m.date, -7);
    const sessionsInWindow = h.sessions.filter((s) => !s.cancelled && s.date >= weekBefore && s.date < m.date);
    if (sessionsInWindow.length === 0) return false;
    return !trainings.some((tr) => tr.present && tr.date >= weekBefore && tr.date < m.date);
  });

  // Voted for the man of the match on at least 90% of the closed votes of matches played —
  // a standing, judged on the numbers of today (or of the season's last day, once it's over)
  // rather than a feat earned once and for all.
  const closed = matches.filter((m) => m.voteClosed);
  const fairPlay =
    closed.length >= 3 && closed.filter((m) => m.votedMotm).length / closed.length >= 0.9 ? h.today : null;

  return {
    cadeau_anniversaire: h.birthDate
      ? firstDate([...h.goals].sort(byDate), (g) => isNearBirthday(g.date, h.birthDate!))
      : null,
    incompris: firstDate(matches, (m) => m.motm && resultOf(m) === 'L'),
    fair_play: fairPlay,
    beau_parleur: firstDate(trainings, (tr) => tr.declared === 'PRESENT' && tr.actual === 'ABSENT'),
    invite_surprise: firstDate(trainings, (tr) => tr.declared !== 'PRESENT' && tr.actual === 'PRESENT'),
    silent_hero: silent,
    interimaire,
    taulier,
    garde_du_corps: bench,
    jekyll_hyde: firstDate(matches, (m) => m.goals > 0 && m.reds > 0),
    braquage: firstDate(
      matches,
      (m) => resultOf(m) === 'W' && m.scoreFor === 1 && m.scoreAgainst === 0 && m.goals > 0,
    ),
    footballeur_dimanche: footballeur,
    naufrage: firstDate(matches, (m) => resultOf(m) === 'L' && m.scoreAgainst! - m.scoreFor! >= 4),
  };
}

/** Le Survivant de l'Hiver for the winter falling in `season` (December + January), judged
 * only once that winter is over — the coach's pointage at every non-cancelled session. */
function survivedWinter(h: PlayerHistory, season: string): string | null {
  const winter = Number(season.slice(0, 4));
  const ids = h.sessions
    .filter((s) => !s.cancelled && (s.date.startsWith(`${winter}-12`) || s.date.startsWith(`${winter + 1}-01`)))
    .map((s) => s.id);
  if (ids.length === 0 || h.today < `${winter + 1}-02-01`) return null;
  return ids.every((id) => h.validatedPresentSessionIds.has(id)) ? `${winter + 1}-01-31` : null;
}

/** The player's history cut down to one season: a season badge is the same rule as ever,
 * judged on that season alone — counts start from zero and a streak stops on 31 July. */
function sliceHistory(h: PlayerHistory, season: string): PlayerHistory {
  const inSeason = (item: { date: string }) => seasonOf(item.date) === season;
  const lastDay = `${Number(season.slice(0, 4)) + 1}-07-31`;
  return {
    ...h,
    today: h.today < lastDay ? h.today : lastDay,
    matches: h.matches.filter(inSeason),
    goals: h.goals.filter(inSeason),
    assists: h.assists.filter(inSeason),
    yellows: h.yellows.filter(inSeason),
    reds: h.reds.filter(inSeason),
    trainings: h.trainings.filter(inSeason),
    sessions: h.sessions.filter(inSeason),
    teamMatches: h.teamMatches.filter(inSeason),
  };
}

const scopeOf = (key: string) => BADGE_DEFINITION_BY_KEY.get(key)?.scope;

export function evaluatePlayer(h: PlayerHistory): Evaluation {
  const awards: Award[] = [];
  const progress: Progress[] = [];
  const currentSeason = seasonOf(h.today);

  const pushTiers = (key: string, season: string, series: Point[], withProgress: boolean) => {
    const def = BADGE_DEFINITION_BY_KEY.get(key)!;
    tierDates(series, def.tiers.map((tier) => tier.threshold!)).forEach((date, tier) => {
      if (date) awards.push({ key, season, tier, reachedAt: date });
    });
    if (withProgress) progress.push({ key, season, value: bestValue(series) });
  };

  for (const [key, series] of Object.entries(metricSeries(h))) {
    if (scopeOf(key) === 'CAREER') pushTiers(key, '', series, true);
  }
  for (const [key, date] of Object.entries(singles(h))) {
    if (date && scopeOf(key) === 'CAREER') awards.push({ key, season: '', tier: 0, reachedAt: date });
  }

  const activeSeasons = new Set<string>([
    ...h.matches.map((m) => seasonOf(m.date)),
    ...h.trainings.filter((tr) => tr.present).map((tr) => seasonOf(tr.date)),
    ...h.goals.map((g) => seasonOf(g.date)),
    ...h.sessions.filter((s) => h.validatedPresentSessionIds.has(s.id)).map((s) => seasonOf(s.date)),
    ...h.dernierDeCordeeSeasons,
  ]);
  activeSeasons.add(currentSeason);

  for (const season of activeSeasons) {
    const slice = sliceHistory(h, season);
    const isCurrent = season === currentSeason;
    const series = { ...metricSeries(slice), ...seasonSeries(slice, season) };
    for (const [key, points] of Object.entries(series)) {
      if (scopeOf(key) === 'SEASON' && EVOLVING_BADGE_KEYS.includes(key)) pushTiers(key, season, points, isCurrent);
    }
    for (const [key, date] of Object.entries(singles(slice))) {
      if (date && scopeOf(key) === 'SEASON') awards.push({ key, season, tier: 0, reachedAt: date });
    }
    const thirdPenalty = series.specialiste.find((p) => p.value >= 3)?.date ?? null;
    if (thirdPenalty) awards.push({ key: 'specialiste', season, tier: 0, reachedAt: thirdPenalty });
    if (isCurrent) progress.push({ key: 'specialiste', season, value: bestValue(series.specialiste) });

    const winter = survivedWinter(h, season);
    if (winter) awards.push({ key: 'survivant_hiver', season, tier: 0, reachedAt: winter });

    if (h.dernierDeCordeeSeasons.includes(season)) {
      awards.push({ key: 'dernier_de_cordee', season, tier: 0, reachedAt: `${Number(season.slice(0, 4)) + 1}-07-31` });
    }

    // Le Couteau Suisse — at least one tier in 15 different evolving badges over the season:
    // that season's own badges, plus the career ones already held (counted from 1 August).
    // Dated on the day the 15th badge got its first tier.
    const seasonStart = `${season.slice(0, 4)}-08-01`;
    const firstTierDateByFamily = new Map<string, string>();
    for (const a of awards) {
      if (!EVOLVING_BADGE_KEYS.includes(a.key)) continue;
      if (a.season !== season && !(a.season === '' && seasonOf(a.reachedAt) <= season)) continue;
      const date = a.reachedAt < seasonStart ? seasonStart : a.reachedAt;
      const known = firstTierDateByFamily.get(a.key);
      if (!known || date < known) firstTierDateByFamily.set(a.key, date);
    }
    const familyDates = [...firstTierDateByFamily.values()].sort();
    if (familyDates.length >= SWISS_ARMY_FAMILIES_REQUIRED) {
      awards.push({ key: 'swiss_army', season, tier: 0, reachedAt: familyDates[SWISS_ARMY_FAMILIES_REQUIRED - 1] });
    }
    if (isCurrent) progress.push({ key: 'swiss_army', season, value: familyDates.length });
  }

  return {
    awards,
    progress,
    activeSeasons: [...activeSeasons].sort().reverse(),
  };
}

/** Exact post for a starter: the lineup slot's code when the coach picked a formation, else
 * guessed from where the player was placed on the pitch (x/y in %, goal at the bottom). */
export function exactPostOf(slotCode: string | null, x: number | null, y: number | null): ExactPost | null {
  const fromSlot: Record<string, ExactPost> = {
    GB: 'GB',
    DG: 'DG',
    DC: 'DC',
    DD: 'DD',
    MDF: 'MDF',
    MC: 'MC',
    MOC: 'MOC',
    MG: 'CG',
    AG: 'CG',
    MD: 'CD',
    AD: 'CD',
    BU: 'BU',
  };
  if (slotCode && fromSlot[slotCode]) return fromSlot[slotCode];
  if (x === null || y === null) return null;
  const side = x < 100 / 3 ? 'L' : x > 200 / 3 ? 'R' : 'C';
  if (y >= 85) return 'GB';
  if (y >= 65) return side === 'L' ? 'DG' : side === 'R' ? 'DD' : 'DC';
  if (side === 'L') return 'CG';
  if (side === 'R') return 'CD';
  if (y >= 52) return 'MDF';
  if (y >= 38) return 'MC';
  if (y >= 28) return 'MOC';
  return 'BU';
}

/** Every key the evaluator can award — used to tell a legacy (pre-tier) badge row apart. */
export const KNOWN_BADGE_KEYS = new Set(BADGE_DEFINITIONS.map((d) => d.key));
