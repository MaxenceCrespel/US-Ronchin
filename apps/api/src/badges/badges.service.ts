import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { UserBadge } from './entities/user-badge.entity';
import { GoalType, MatchEvent, MatchEventType } from '../matches/entities/match-event.entity';
import { MatchComposition } from '../matches/entities/match-composition.entity';
import { MatchMotmVote } from '../matches/entities/match-motm-vote.entity';
import { MatchDefenseBossVote } from '../matches/entities/match-defense-boss-vote.entity';
import {
  isMotmRevealed,
  computeMotmWinners,
  resolveWinnerUserIds,
  groupCompositionByUserIdPerMatch,
} from '../matches/motm-utils';
import { Match, MatchStatus } from '../matches/entities/match.entity';
import { MatchAttendance } from '../matches/entities/match-attendance.entity';
import { PlayerRating } from '../matches/entities/player-rating.entity';
import { Attendance, AttendanceStatus } from '../attendances/entities/attendance.entity';
import { User, UserStatus } from '../users/entities/user.entity';
import { TrainingSession } from '../trainings/entities/training-session.entity';
import { SessionKind } from '../trainings/entities/training.entity';
import {
  BADGE_DEFINITION_BY_KEY,
  BADGE_DEFINITIONS,
  BadgeCategory,
  BadgeDefinition,
  BadgeRarity,
  BadgeScope,
  SWISS_ARMY_FAMILIES_REQUIRED,
} from './badge-definitions';
import {
  Evaluation,
  evaluatePlayer,
  exactPostOf,
  KNOWN_BADGE_KEYS,
  MatchFact,
  PlayerHistory,
  seasonOf,
} from './badge-evaluator';
import { slotCodesFromLayout } from './formation-slots';
import { PushNotificationsService } from '../push-notifications/push-notifications.service';
import { getSeasonBounds } from '../stats/season.util';
import { NotificationCategory } from '../push-notifications/notification-category';
import { parisToday, parisWallTimeToDate } from '../common/utils/paris-time';

const RARITY_WEIGHT: Record<BadgeRarity, number> = {
  COMMON: 1,
  RARE: 3,
  EPIC: 8,
  LEGENDARY: 20,
};

export type AccountTier = 'BRONZE' | 'SILVER' | 'GOLD' | 'PLATINUM' | 'DIAMOND' | 'RUBY';

/** Points needed for each level, counted over ONE season (everyone starts the season back at
 * Bronze). Provisional — to be calibrated on real data before the tiered badges ship. */
const TIER_THRESHOLDS: { tier: AccountTier; minScore: number }[] = [
  { tier: 'BRONZE', minScore: 0 },
  { tier: 'SILVER', minScore: 5 },
  { tier: 'GOLD', minScore: 15 },
  { tier: 'PLATINUM', minScore: 30 },
  { tier: 'DIAMOND', minScore: 55 },
  { tier: 'RUBY', minScore: 90 },
];

/** A tier reached in a match more than this many days ago isn't news — it's the history being
 * (re)computed (first run of the tiered badges, a match entered late...), not a push-worthy
 * moment. */
const NOTIFY_WITHIN_DAYS = 3;

interface SeasonScore {
  career: number;
  season: number;
}

export interface AccountLevel {
  season: string;
  score: number;
  /** Part of `score` brought by the career badges held at the end of that season. */
  careerScore: number;
  /** Part of `score` brought by that season's own season badges. */
  seasonScore: number;
  tier: AccountTier;
  nextTier: AccountTier | null;
  nextTierScore: number | null;
}

export interface BadgeTierStatus {
  threshold: number | null;
  rarity: BadgeRarity;
  title: string;
  emoji: string;
  description: string;
  reachedAt: string | null;
}

export interface BadgeStatus {
  key: string;
  category: BadgeCategory;
  scope: BadgeScope;
  tiers: BadgeTierStatus[];
  /** Highest tier reached (-1: not earned yet). */
  tierIndex: number;
  /** Shown name, emoji, rarity and description: the tier reached, or the first one if none. */
  rarity: BadgeRarity;
  title: string;
  emoji: string;
  description: string;
  earned: boolean;
  earnedAt: string | null;
  /** Toward the next tier (or the badge itself for a one-off with a count), when meaningful. */
  progress: { current: number; target: number } | null;
}

/** A player's badges as seen for one season: career badges as they stand today, plus that
 * season's own badges and account level. */
export interface BadgeCard {
  season: string;
  currentSeason: string;
  seasons: string[];
  level: AccountLevel;
  badges: BadgeStatus[];
}

export interface BadgeHolder {
  userId: string;
  firstName: string;
  lastName: string;
  tier: number;
  earnedAt: Date;
  manual: boolean;
}

export interface BadgeHolderGroup {
  key: string;
  category: BadgeCategory;
  scope: BadgeScope;
  /** Each tier with what it takes to reach it, so the admin knows what the badge rewards. */
  tiers: { threshold: number | null; rarity: BadgeRarity; title: string; emoji: string; description: string }[];
  /** Highest tier first, then who got there first, then by name. */
  holders: BadgeHolder[];
}

/** Everything the evaluation needs, loaded once — the club's whole history is small enough to
 * hold in memory, and the Dernier de Cordée compares every player anyway. */
interface BadgeContext {
  today: string;
  users: User[];
  histories: Map<string, PlayerHistory>;
}

/** Pre-tier badge keys → the evolving badge and tier they became (one-offs keeping their key
 * map to themselves). Only used to carry over badges an admin granted by hand. */
const LEGACY_BADGE_MAP: Record<string, [string, number]> = {
  first_goal: ['buteur', 0],
  sniper: ['buteur', 1],
  sharpshooter: ['buteur', 2],
  goat: ['buteur', 3],
  double: ['chapeau', 0],
  hat_trick: ['chapeau', 1],
  poker: ['chapeau', 2],
  first_assist: ['passeur', 0],
  playmaker: ['passeur', 1],
  elite_passer: ['passeur', 2],
  postman: ['passeur', 3],
  traiteur: ['traiteur', 0],
  altruiste: ['altruiste', 1],
  pere_noel: ['altruiste', 2],
  super_sub: ['supersub', 0],
  impact_immediat: ['supersub', 0],
  motm_first: ['motm', 0],
  motm_hero: ['motm', 1],
  motm_legend: ['motm', 2],
  diva: ['motm', 3],
  patron_first: ['patron', 0],
  patron_hero: ['patron', 1],
  patron_legend: ['patron', 2],
  patron_diva: ['patron', 3],
  streak_5: ['increvable', 0],
  streak_10: ['increvable', 1],
  streak_20: ['increvable', 2],
  terminator: ['increvable', 3],
  pillar: ['pilier', 0],
  lifetime_member: ['pilier', 1],
  vest_forever: ['pilier', 2],
  stakhanoviste: ['pilier', 3],
  mois_parfait: ['mois', 0],
  veteran: ['veteran', 0],
  road_captain: ['veteran', 1],
  centurion: ['veteran', 2],
  statue: ['veteran', 3],
  veteran_defense: ['defense', 0],
  cadre_defensif: ['defense', 1],
  legende_arriere_garde: ['defense', 2],
  historique: ['historique', 0],
  first_yellow: ['jaune', 0],
  hot_head: ['jaune', 1],
  card_collector: ['jaune', 2],
  first_red: ['rouge', 0],
  banned: ['rouge', 1],
  sang_froid: ['sangfroid', 1],
  clean_sheet: ['muraille', 0],
  roc: ['muraille', 1],
  forteresse: ['muraille', 2],
  inebranlable: ['muraille', 3],
  portier: ['mains', 0],
  mains_or: ['mains', 1],
  mains_diamant: ['mains', 2],
  mains_legendaires: ['mains', 3],
  cadenas: ['cadenas', 0],
  verrou: ['cadenas', 0],
  polyvalent: ['polyvalent', 0],
  metronome: ['metronome', 1],
};

const rowId = (key: string, season: string, tier: number) => `${key}|${season}|${tier}`;
const dateToTimestamp = (date: string) => new Date(`${date}T12:00:00Z`);
const timestampToDate = (d: Date) => new Date(d).toISOString().slice(0, 10);

function shiftDate(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** What actually happened at training, not what the player declared beforehand — a past
 * session nobody answered for counts as absent. */
function wasPresent(a: Attendance | undefined): boolean {
  return (a?.actualStatus ?? a?.status ?? null) === AttendanceStatus.PRESENT;
}

function voteWinners(
  votes: { matchId: string; votedForId: string | null; votedForGuestId: string | null; createdAt: Date }[],
  compositions: MatchComposition[],
): Map<string, Set<string>> {
  const votesByMatch = new Map<string, typeof votes>();
  for (const v of votes) votesByMatch.set(v.matchId, [...(votesByMatch.get(v.matchId) ?? []), v]);
  const playersByMatch = new Map<string, number>();
  for (const c of compositions) {
    if (c.userId) playersByMatch.set(c.matchId, (playersByMatch.get(c.matchId) ?? 0) + 1);
  }
  const compositionById = new Map(compositions.map((c) => [c.id, c]));
  const compositionByUserIdByMatch = groupCompositionByUserIdPerMatch(compositions);
  const winners = new Map<string, Set<string>>();
  for (const [matchId, matchVotes] of votesByMatch) {
    if (!isMotmRevealed(matchVotes, playersByMatch.get(matchId) ?? 0)) continue;
    const ids = resolveWinnerUserIds(
      computeMotmWinners(matchVotes, compositionByUserIdByMatch.get(matchId) ?? new Map()),
      compositionById,
    );
    winners.set(matchId, new Set(ids));
  }
  return winners;
}

@Injectable()
export class BadgesService implements OnApplicationBootstrap {
  private readonly logger = new Logger(BadgesService.name);

  constructor(
    @InjectRepository(UserBadge)
    private readonly badgesRepository: Repository<UserBadge>,
    @InjectRepository(MatchEvent)
    private readonly eventsRepository: Repository<MatchEvent>,
    @InjectRepository(MatchComposition)
    private readonly compositionsRepository: Repository<MatchComposition>,
    @InjectRepository(Attendance)
    private readonly attendancesRepository: Repository<Attendance>,
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,
    @InjectRepository(TrainingSession)
    private readonly sessionsRepository: Repository<TrainingSession>,
    @InjectRepository(MatchMotmVote)
    private readonly motmVotesRepository: Repository<MatchMotmVote>,
    @InjectRepository(MatchDefenseBossVote)
    private readonly defenseBossVotesRepository: Repository<MatchDefenseBossVote>,
    @InjectRepository(Match)
    private readonly matchesRepository: Repository<Match>,
    @InjectRepository(MatchAttendance)
    private readonly matchAttendancesRepository: Repository<MatchAttendance>,
    @InjectRepository(PlayerRating)
    private readonly ratingsRepository: Repository<PlayerRating>,
    private readonly pushNotificationsService: PushNotificationsService,
  ) {}

  /** The boot-time legacy conversion — every read or write of badge rows waits for it, so a
   * player opening the app during those few seconds neither sees an empty card nor gets
   * notified for tiers the silent recompute is about to write anyway. */
  private conversion: Promise<unknown> = Promise.resolve();

  /** Converts the pre-tier badges in the background the first time this version boots — not
   * awaited, so the API starts answering right away (badge requests wait on `conversion`). */
  onApplicationBootstrap() {
    this.conversion = this.convertLegacyBadges().catch((err) =>
      this.logger.error('Legacy badge conversion failed', err instanceof Error ? err.stack : err),
    );
  }

  /** One-time switch to the tiered badges: every computed row is dropped and recomputed from
   * the history (silently — nobody gets 30 notifications for badges they already had), badges
   * that no longer exist simply go away, and the ones an admin granted by hand are carried over
   * to the tier they became. Does nothing once no legacy key is left. */
  async convertLegacyBadges(): Promise<boolean> {
    const rows = await this.badgesRepository.find();
    if (!rows.some((r) => !KNOWN_BADGE_KEYS.has(r.badgeKey))) return false;

    const carried = new Map<string, Partial<UserBadge>>();
    for (const r of rows.filter((row) => row.manual)) {
      const [key, tier] = LEGACY_BADGE_MAP[r.badgeKey] ?? (KNOWN_BADGE_KEYS.has(r.badgeKey) ? [r.badgeKey, 0] : [null, 0]);
      const def = key ? BADGE_DEFINITION_BY_KEY.get(key) : undefined;
      if (!def) continue;
      const season = def.scope === 'SEASON' ? seasonOf(timestampToDate(r.earnedAt)) : '';
      carried.set(`${r.userId}|${rowId(key!, season, tier)}`, {
        userId: r.userId,
        badgeKey: key!,
        season,
        tier,
        manual: true,
        earnedAt: r.earnedAt,
      });
    }

    // One transaction: once the DELETE commits no legacy key is left, so a crash between it and
    // the INSERT would lose the manual grants for good (the next boot sees nothing to convert).
    await this.badgesRepository.manager.transaction(async (manager) => {
      await manager.createQueryBuilder().delete().from(UserBadge).execute();
      if (carried.size > 0) {
        await manager.createQueryBuilder().insert().into(UserBadge).values([...carried.values()]).orIgnore().execute();
      }
    });
    const { userCount } = await this.syncAll({ silent: true });
    this.logger.log(`Converted ${rows.length} legacy badge rows to tiered badges for ${userCount} players`);
    return true;
  }

  private async loadContext(): Promise<BadgeContext> {
    const today = parisToday();
    const now = Date.now();
    const [
      users,
      matches,
      compositions,
      events,
      sessions,
      attendances,
      matchAttendances,
      motmVotes,
      defenseVotes,
      ratings,
    ] = await Promise.all([
      this.usersRepository.find(),
      this.matchesRepository.find(),
      this.compositionsRepository.find(),
      this.eventsRepository.find(),
      // Fives never count toward a badge — presence, streak or guest ones (see SessionKind).
      this.sessionsRepository.find({ where: { kind: SessionKind.TRAINING } }),
      this.attendancesRepository.find(),
      this.matchAttendancesRepository.find(),
      this.motmVotesRepository.find(),
      this.defenseBossVotesRepository.find(),
      this.ratingsRepository.find(),
    ]);

    const matchById = new Map(matches.map((m) => [m.id, m]));
    const played = (m: Match | undefined): m is Match => !!m && m.status === MatchStatus.PLAYED;
    const motmWinners = voteWinners(motmVotes, compositions);
    const patronWinners = voteWinners(defenseVotes, compositions);
    const motmVoted = new Set(motmVotes.map((v) => `${v.matchId}|${v.voterId}`));
    const ratingsByUserMatch = new Map<string, number[]>();
    for (const r of ratings) {
      if (!r.ratedUserId) continue;
      const k = `${r.ratedUserId}|${r.matchId}`;
      ratingsByUserMatch.set(k, [...(ratingsByUserMatch.get(k) ?? []), r.rating]);
    }

    // Exact post of every starter: the stored slot code, else rebuilt from the saved layout.
    const slotCodeByComposition = new Map<string, string>();
    const startersByMatch = new Map<string, MatchComposition[]>();
    for (const c of compositions) {
      if (c.isStarter && !c.isSpectator) startersByMatch.set(c.matchId, [...(startersByMatch.get(c.matchId) ?? []), c]);
    }
    for (const starters of startersByMatch.values()) {
      const rebuilt = slotCodesFromLayout(starters.map((c) => ({ id: c.id, x: c.formationX, y: c.formationY })));
      for (const c of starters) {
        const code = c.slotCode ?? rebuilt.get(c.id);
        if (code) slotCodeByComposition.set(c.id, code);
      }
    }

    const sessionById = new Map(sessions.map((s) => [s.id, s]));
    const pastSessions = sessions
      .filter((s) => !s.cancelled && parisWallTimeToDate(s.date, s.endTime).getTime() <= now)
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    const attendanceByUserSession = new Map<string, Attendance>();
    for (const a of attendances) {
      if (sessionById.has(a.trainingSessionId)) attendanceByUserSession.set(`${a.userId}|${a.trainingSessionId}`, a);
    }
    const presentOnSheet = new Set(
      matchAttendances.filter((a) => a.userId && a.status === AttendanceStatus.PRESENT).map((a) => `${a.userId}|${a.matchId}`),
    );
    const playedMatches = matches.filter((m) => played(m));

    const histories = new Map<string, PlayerHistory>();
    for (const user of users) {
      const myEvents = events.filter((e) => e.userId === user.id || e.assistUserId === user.id);
      const goalsByMatch = new Map<string, number>();
      const assistsByMatch = new Map<string, number>();
      const cardsByMatch = new Map<string, number>();
      const redsByMatch = new Map<string, number>();
      const bump = (map: Map<string, number>, matchId: string) => map.set(matchId, (map.get(matchId) ?? 0) + 1);
      const goals: PlayerHistory['goals'] = [];
      const assists: PlayerHistory['assists'] = [];
      const yellows: PlayerHistory['yellows'] = [];
      const reds: PlayerHistory['reds'] = [];
      for (const e of myEvents) {
        const date = matchById.get(e.matchId)?.date;
        if (!date) continue;
        if (e.type === MatchEventType.GOAL) {
          // A CSC isn't a scoring feat — never counted as a goal for its author.
          if (e.userId === user.id && e.goalType !== GoalType.OWN_GOAL) {
            bump(goalsByMatch, e.matchId);
            goals.push({ date, minute: e.minute ?? 0, penalty: e.goalType === GoalType.PENALTY });
          }
          if (e.assistUserId === user.id) {
            bump(assistsByMatch, e.matchId);
            assists.push({ date, minute: e.minute ?? 0 });
          }
        } else if (e.userId === user.id && e.type === MatchEventType.YELLOW_CARD) {
          bump(cardsByMatch, e.matchId);
          yellows.push({ date });
        } else if (e.userId === user.id && e.type === MatchEventType.RED_CARD) {
          bump(cardsByMatch, e.matchId);
          bump(redsByMatch, e.matchId);
          reds.push({ date });
        }
      }

      // A spectator was at the match without playing — never counts toward a badge or streak.
      const facts: MatchFact[] = [];
      for (const c of compositions) {
        if (c.userId !== user.id || c.isSpectator) continue;
        const m = matchById.get(c.matchId);
        if (!played(m)) continue;
        const known = m.scoreHome != null && m.scoreAway != null;
        const home = m.homeAway === 'HOME';
        const closed = m.motmRevealedNotifiedAt !== null;
        const notes = ratingsByUserMatch.get(`${user.id}|${m.id}`) ?? [];
        const slot = c.isStarter ? slotCodeByComposition.get(c.id) ?? null : null;
        facts.push({
          matchId: m.id,
          date: m.date,
          homeAway: home ? 'HOME' : 'AWAY',
          scoreFor: known ? (home ? m.scoreHome! : m.scoreAway!) : null,
          scoreAgainst: known ? (home ? m.scoreAway! : m.scoreHome!) : null,
          isStarter: c.isStarter,
          line: c.position ?? null,
          post: c.isStarter ? exactPostOf(slot, c.formationX, c.formationY) : null,
          goals: goalsByMatch.get(m.id) ?? 0,
          assists: assistsByMatch.get(m.id) ?? 0,
          cards: cardsByMatch.get(m.id) ?? 0,
          reds: redsByMatch.get(m.id) ?? 0,
          motm: motmWinners.get(m.id)?.has(user.id) ?? false,
          patron: patronWinners.get(m.id)?.has(user.id) ?? false,
          ratingAvg: closed && notes.length > 0 ? notes.reduce((s, n) => s + n, 0) / notes.length : null,
          voteClosed: closed,
          votedMotm: motmVoted.has(`${m.id}|${user.id}`),
        });
      }

      histories.set(user.id, {
        userId: user.id,
        birthDate: user.birthDate ?? null,
        today,
        matches: facts,
        goals,
        assists,
        yellows,
        reds,
        trainings: pastSessions.map((s) => {
          const a = attendanceByUserSession.get(`${user.id}|${s.id}`);
          return {
            sessionId: s.id,
            date: s.date,
            present: wasPresent(a),
            declared: a?.status ?? null,
            actual: a?.actualStatus ?? null,
          };
        }),
        sessions: sessions.map((s) => ({ id: s.id, date: s.date, cancelled: s.cancelled })),
        validatedPresentSessionIds: new Set(
          attendances
            .filter((a) => a.userId === user.id && a.actualStatus === AttendanceStatus.PRESENT)
            .map((a) => a.trainingSessionId),
        ),
        teamMatches: playedMatches.map((m) => ({
          id: m.id,
          date: m.date,
          presentOnSheet: presentOnSheet.has(`${user.id}|${m.id}`),
        })),
        dernierDeCordeeSeasons: [],
      });
    }

    this.assignDernierDeCordee(histories, playedMatches, today);
    return { today, users, histories };
  }

  /** Le Dernier de Cordée, for every finished season: among the players who played at least
   * half of the team's matches that season (and got rated), the lowest season average. */
  private assignDernierDeCordee(histories: Map<string, PlayerHistory>, playedMatches: Match[], today: string) {
    const seasons = new Set(playedMatches.map((m) => seasonOf(m.date)));
    for (const season of seasons) {
      if (getSeasonBounds(season).end >= today) continue;
      const teamCount = playedMatches.filter((m) => seasonOf(m.date) === season).length;
      const averages: { userId: string; avg: number }[] = [];
      for (const h of histories.values()) {
        const inSeason = h.matches.filter((m) => seasonOf(m.date) === season);
        const rated = inSeason.filter((m) => m.ratingAvg !== null);
        if (inSeason.length * 2 < teamCount || rated.length === 0) continue;
        averages.push({ userId: h.userId, avg: rated.reduce((s, m) => s + m.ratingAvg!, 0) / rated.length });
      }
      if (averages.length === 0) continue;
      const lowest = Math.min(...averages.map((a) => a.avg));
      for (const a of averages) {
        if (a.avg - lowest < 1e-9) histories.get(a.userId)!.dernierDeCordeeSeasons.push(season);
      }
    }
  }

  /** Recomputes one player's badges from their history and brings the stored rows in line:
   * new tiers are written (and announced when recent), rows the history no longer supports
   * (a corrected score, a removed goal) are dropped — except an admin's manual grants. */
  private async syncUser(ctx: BadgeContext, userId: string, { silent = false } = {}): Promise<Evaluation | null> {
    const history = ctx.histories.get(userId);
    if (!history) return null;
    const evaluation = evaluatePlayer(history);

    const rows = await this.badgesRepository.find({ where: { userId } });
    const rowIds = new Set(rows.map((r) => rowId(r.badgeKey, r.season, r.tier)));
    const awardIds = new Set(evaluation.awards.map((a) => rowId(a.key, a.season, a.tier)));

    const toCreate = evaluation.awards.filter((a) => !rowIds.has(rowId(a.key, a.season, a.tier)));
    const toDelete = rows.filter((r) => !r.manual && !awardIds.has(rowId(r.badgeKey, r.season, r.tier)));

    if (toDelete.length > 0) await this.badgesRepository.delete(toDelete.map((r) => r.id));
    // Only the tiers THIS call actually wrote get announced: two syncs of the same player
    // running side by side (the new MOTM opening their badge card on two screens right after
    // the reveal, the admin looking at it, the nightly sync) all compute the same
    // toCreate from the same rows, but ON CONFLICT DO NOTHING lets exactly one of them insert
    // each row — announcing toCreate itself sent the same "Badge débloqué !" once per sync.
    let inserted: typeof toCreate = [];
    if (toCreate.length > 0) {
      const result = await this.badgesRepository
        .createQueryBuilder()
        .insert()
        .values(
          toCreate.map((a) => ({
            userId,
            badgeKey: a.key,
            season: a.season,
            tier: a.tier,
            manual: false,
            earnedAt: dateToTimestamp(a.reachedAt),
          })),
        )
        .orIgnore()
        .returning('badge_key, season, tier')
        .updateEntity(false)
        .execute();
      const insertedIds = new Set(
        (result.raw as { badge_key: string; season: string; tier: number }[]).map((r) =>
          rowId(r.badge_key, r.season, r.tier),
        ),
      );
      inserted = toCreate.filter((a) => insertedIds.has(rowId(a.key, a.season, a.tier)));
    }

    if (!silent && inserted.length > 0) {
      await this.announce(userId, rows.filter((r) => !toDelete.includes(r)), inserted, ctx.today);
    }
    return evaluation;
  }

  /** One push per badge that moved: "Badge débloqué !" for a first tier, "Badge amélioré !"
   * with the old and new names when it went up — only for tiers reached in the last few days. */
  private async announce(
    userId: string,
    keptRows: UserBadge[],
    created: { key: string; season: string; tier: number; reachedAt: string }[],
    today: string,
  ) {
    const since = shiftDate(today, -NOTIFY_WITHIN_DAYS);
    const before = new Map<string, number>();
    for (const r of keptRows) {
      const k = `${r.badgeKey}|${r.season}`;
      before.set(k, Math.max(before.get(k) ?? -1, r.tier));
    }
    const reached = new Map<string, number>();
    for (const a of created) {
      if (a.reachedAt < since) continue;
      const k = `${a.key}|${a.season}`;
      reached.set(k, Math.max(reached.get(k) ?? -1, a.tier));
    }
    for (const [k, tier] of reached) {
      const def = BADGE_DEFINITION_BY_KEY.get(k.split('|')[0]);
      if (!def) continue;
      const previous = before.get(k);
      if (previous !== undefined && previous >= tier) continue;
      const upgraded = previous !== undefined;
      await this.pushNotificationsService.sendToUser(userId, {
        title: upgraded ? 'Badge amélioré !' : 'Badge débloqué !',
        category: NotificationCategory.BADGES,
        body: upgraded ? `${def.tiers[previous].title} → ${def.tiers[tier].title}` : def.tiers[tier].title,
        url: '/profile/badges',
      });
    }
  }

  private progressFor(
    def: BadgeDefinition,
    tierIndex: number,
    evaluation: Evaluation | null,
    seasonKey: string,
  ): BadgeStatus['progress'] {
    const value = evaluation?.progress.find((p) => p.key === def.key && p.season === seasonKey)?.value;
    if (value === undefined) return null;
    if (def.tiers.length > 1) {
      const next = def.tiers[tierIndex + 1];
      return next ? { current: Math.round(value * 100) / 100, target: next.threshold! } : null;
    }
    if (tierIndex >= 0) return null;
    if (def.key === 'specialiste') return { current: value, target: 3 };
    if (def.key === 'swiss_army') return { current: value, target: SWISS_ARMY_FAMILIES_REQUIRED };
    return null;
  }

  private buildBadges(rows: UserBadge[], season: string, evaluation: Evaluation | null, currentSeason: string): BadgeStatus[] {
    return BADGE_DEFINITIONS.map((def) => {
      const seasonKey = def.scope === 'CAREER' ? '' : season;
      const mine = rows.filter((r) => r.badgeKey === def.key && r.season === seasonKey);
      const reachedAt = def.tiers.map((_, i) => {
        const dates = mine.filter((r) => r.tier === i).map((r) => timestampToDate(r.earnedAt));
        return dates.length > 0 ? dates.sort()[0] : null;
      });
      const tierIndex = mine.reduce((max, r) => Math.max(max, r.tier), -1);
      const shown = def.tiers[Math.max(tierIndex, 0)];
      const live = def.scope === 'CAREER' || season === currentSeason;
      return {
        key: def.key,
        category: def.category,
        scope: def.scope,
        tiers: def.tiers.map((tier, i) => ({ ...tier, reachedAt: reachedAt[i] })),
        tierIndex,
        rarity: shown.rarity,
        title: shown.title,
        emoji: shown.emoji,
        description: shown.description,
        earned: tierIndex >= 0,
        earnedAt: tierIndex >= 0 ? reachedAt[tierIndex] : null,
        progress: live ? this.progressFor(def, tierIndex, evaluation, seasonKey) : null,
      };
    });
  }

  private levelFromScore(season: string, { career, season: seasonal }: SeasonScore): AccountLevel {
    const score = career + seasonal;
    const sorted = [...TIER_THRESHOLDS].sort((a, b) => b.minScore - a.minScore);
    const currentIndex = sorted.findIndex((t) => score >= t.minScore);
    const current = sorted[currentIndex];
    const next = currentIndex > 0 ? sorted[currentIndex - 1] : null;
    return { season, score, careerScore: career, seasonScore: seasonal, tier: current.tier, nextTier: next?.tier ?? null, nextTierScore: next?.minScore ?? null };
  }

  /** A season's account level score: every badge counts once, for the points of the tier it
   * stands at (not the tiers below it) — career badges as they stood at the end of that season
   * (today for the season in progress), plus that season's own season badges, which start from
   * zero every August. */
  private scoreFor(rows: UserBadge[], season: string): SeasonScore {
    const { end } = getSeasonBounds(season);
    const topTier = new Map<string, number>();
    for (const r of rows) {
      const inScope = r.season === season || (r.season === '' && timestampToDate(r.earnedAt) <= end);
      if (inScope) topTier.set(r.badgeKey, Math.max(topTier.get(r.badgeKey) ?? -1, r.tier));
    }
    const score: SeasonScore = { career: 0, season: 0 };
    for (const [key, tier] of topTier) {
      const definition = BADGE_DEFINITION_BY_KEY.get(key);
      const rarity = definition?.tiers[tier]?.rarity;
      if (rarity) score[definition.scope === 'SEASON' ? 'season' : 'career'] += RARITY_WEIGHT[rarity];
    }
    return score;
  }

  async getForUser(userId: string, season?: string): Promise<BadgeCard> {
    await this.conversion;
    const ctx = await this.loadContext();
    const evaluation = await this.syncUser(ctx, userId);
    const rows = await this.badgesRepository.find({ where: { userId } });
    const currentSeason = seasonOf(ctx.today);
    const seasons = [
      ...new Set([currentSeason, ...(evaluation?.activeSeasons ?? []), ...rows.map((r) => r.season).filter(Boolean)]),
    ]
      .sort()
      .reverse();
    const shown = season && seasons.includes(season) ? season : currentSeason;
    return {
      season: shown,
      currentSeason,
      seasons,
      level: this.levelFromScore(shown, this.scoreFor(rows, shown)),
      badges: this.buildBadges(rows, shown, evaluation, currentSeason),
    };
  }

  /** The player's account level for the season in progress (badges brought up to date first). */
  async getAccountLevel(userId: string): Promise<AccountLevel> {
    return (await this.getForUser(userId)).level;
  }

  /** Same as getAccountLevel but for every user at once — used to ring avatars across the
   * roster/match sheet without one request per player. Reads the stored rows only (no
   * recompute), which is fine for a roster-wide glance. */
  async getAccountLevelsForAll(): Promise<Record<string, AccountLevel>> {
    await this.conversion;
    const [users, rows] = await Promise.all([this.usersRepository.find(), this.badgesRepository.find()]);
    const season = seasonOf(parisToday());
    const rowsByUser = new Map<string, UserBadge[]>();
    for (const r of rows) rowsByUser.set(r.userId, [...(rowsByUser.get(r.userId) ?? []), r]);
    const result: Record<string, AccountLevel> = {};
    for (const user of users) result[user.id] = this.levelFromScore(season, this.scoreFor(rowsByUser.get(user.id) ?? [], season));
    return result;
  }

  /** Admin-only reverse lookup — for every badge, who holds it and at which tier (career
   * badges as they stand, season badges for the season in progress). Reads the stored rows,
   * not a live recompute. Every badge appears even with no holder. */
  async getHolders(): Promise<BadgeHolderGroup[]> {
    await this.conversion;
    const rows = await this.badgesRepository.find({ relations: { user: true } });
    const currentSeason = seasonOf(parisToday());
    return BADGE_DEFINITIONS.map((def) => {
      const seasonKey = def.scope === 'CAREER' ? '' : currentSeason;
      const byUser = new Map<string, BadgeHolder>();
      for (const r of rows) {
        if (r.badgeKey !== def.key || r.season !== seasonKey || !r.user) continue;
        const known = byUser.get(r.userId);
        if (!known || r.tier > known.tier) {
          byUser.set(r.userId, {
            userId: r.userId,
            firstName: r.user.firstName,
            lastName: r.user.lastName,
            tier: r.tier,
            earnedAt: r.earnedAt,
            manual: r.manual || (known?.manual ?? false),
          });
        } else if (r.manual) {
          known.manual = true;
        }
      }
      return {
        key: def.key,
        category: def.category,
        scope: def.scope,
        tiers: def.tiers.map(({ threshold, rarity, title, emoji, description }) => ({
          threshold,
          rarity,
          title,
          emoji,
          description,
        })),
        holders: [...byUser.values()].sort(
          (a, b) =>
            b.tier - a.tier ||
            a.earnedAt.getTime() - b.earnedAt.getTime() ||
            `${a.lastName} ${a.firstName}`.localeCompare(`${b.lastName} ${b.firstName}`, 'fr'),
        ),
      };
    });
  }

  private definitionOrThrow(badgeKey: string): BadgeDefinition {
    const def = BADGE_DEFINITION_BY_KEY.get(badgeKey);
    if (!def) throw new BadRequestException(`Badge inconnu: ${badgeKey}`);
    return def;
  }

  /** Admin override — grants a tier outright (the player's next one when none is given),
   * bypassing the history: a one-off exceptional award, or undoing a wrong deletion. Season
   * badges are granted for the season in progress. */
  async grantManually(userId: string, badgeKey: string, tier?: number): Promise<void> {
    await this.conversion;
    const def = this.definitionOrThrow(badgeKey);
    const user = await this.usersRepository.findOne({ where: { id: userId } });
    if (!user) throw new NotFoundException('Joueur introuvable');
    const season = def.scope === 'CAREER' ? '' : seasonOf(parisToday());
    const existing = await this.badgesRepository.find({ where: { userId, badgeKey, season } });
    const next = Math.min(existing.reduce((max, r) => Math.max(max, r.tier), -1) + 1, def.tiers.length - 1);
    const target = tier ?? next;
    if (!Number.isInteger(target) || target < 0 || target >= def.tiers.length) {
      throw new BadRequestException('Palier inconnu');
    }
    const same = existing.find((r) => r.tier === target);
    if (same) {
      same.manual = true;
      await this.badgesRepository.save(same);
      return;
    }
    await this.badgesRepository.save(
      this.badgesRepository.create({ userId, badgeKey, season, tier: target, manual: true, earnedAt: new Date() }),
    );
  }

  /** Admin override — removes a badge (every tier) from one player, same "undo a mistake" use
   * as grantManually. A badge the history still supports comes back at the next sync. */
  async revokeManually(userId: string, badgeKey: string): Promise<void> {
    await this.conversion;
    const def = this.definitionOrThrow(badgeKey);
    const season = def.scope === 'CAREER' ? '' : seasonOf(parisToday());
    const result = await this.badgesRepository.delete({ userId, badgeKey, season });
    if (result.affected === 0) throw new NotFoundException("Ce joueur n'a pas ce badge");
  }

  /** Wipes a badge from every current holder at once — for the "ça s'est déclenché à tort pour
   * tout le monde" case. Returns how many players lost it. */
  async revokeFromEveryone(badgeKey: string): Promise<{ removedCount: number }> {
    await this.conversion;
    const def = this.definitionOrThrow(badgeKey);
    const season = def.scope === 'CAREER' ? '' : seasonOf(parisToday());
    const holders = await this.badgesRepository.find({ where: { badgeKey, season } });
    await this.badgesRepository.delete({ badgeKey, season });
    return { removedCount: new Set(holders.map((r) => r.userId)).size };
  }

  /** Recomputes every active player's badges right now (the nightly cron, or on demand after a
   * rule changed). One player's failure doesn't block the rest. */
  async syncAll({ silent = false } = {}): Promise<{ userCount: number }> {
    // The conversion itself runs a silent syncAll — waiting on it there would never resolve.
    if (!silent) await this.conversion;
    const ctx = await this.loadContext();
    const users = ctx.users.filter((u) => u.status === UserStatus.ACTIVE);
    for (const user of users) {
      try {
        await this.syncUser(ctx, user.id, { silent });
      } catch (err) {
        this.logger.error(`Badge sync failed for user ${user.id}`, err instanceof Error ? err.stack : err);
      }
    }
    return { userCount: users.length };
  }
}
