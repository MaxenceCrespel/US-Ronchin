import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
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
import { Match } from '../matches/entities/match.entity';
import { MatchAttendance } from '../matches/entities/match-attendance.entity';
import { PlayerRating } from '../matches/entities/player-rating.entity';
import { Attendance, AttendanceStatus } from '../attendances/entities/attendance.entity';
import { PlayerPosition, User, UserStatus } from '../users/entities/user.entity';
import { TrainingSession } from '../trainings/entities/training-session.entity';
import { SessionKind } from '../trainings/entities/training.entity';
import { BADGE_DEFINITIONS, BadgeCategory, BadgeRarity } from './badge-definitions';
import { StatsService } from '../stats/stats.service';
import { PushNotificationsService } from '../push-notifications/push-notifications.service';
import { getCurrentSeasonLabel, getSeasonBounds, isInSeason, previousSeasonLabel } from '../stats/season.util';
import { NotificationCategory } from '../push-notifications/notification-category';
import { parisToday } from '../common/utils/paris-time';
import { survivedAWinter } from './survivant-hiver';

/** What actually happened at training, not what the player declared beforehand. */
function effectiveStatus(a: Attendance): AttendanceStatus | null {
  return a.actualStatus ?? a.status;
}

function isWeekendDate(isoDate: string): boolean {
  const day = new Date(`${isoDate}T00:00:00`).getDay();
  return day === 0 || day === 6;
}

function shiftDate(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00`);
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function daysBetween(isoDateA: string, isoDateB: string): number {
  const a = new Date(`${isoDateA}T00:00:00`).getTime();
  const b = new Date(`${isoDateB}T00:00:00`).getTime();
  return Math.abs(b - a) / 86_400_000;
}

const BIRTHDAY_WINDOW_DAYS = 3; // ±3 days = the week of the birthday, not just the exact day

/** Whether `isoDate` falls within `BIRTHDAY_WINDOW_DAYS` of the given birth date's month-day,
 * in any year — checks the birthday's occurrence in the surrounding years too so a birthday near
 * Dec 31/Jan 1 doesn't lose its window across the year boundary. */
function isNearBirthday(isoDate: string, birthDate: string): boolean {
  const year = Number(isoDate.slice(0, 4));
  const monthDay = birthDate.slice(5, 10);
  return [year - 1, year, year + 1].some(
    (y) => daysBetween(isoDate, `${y}-${monthDay}`) <= BIRTHDAY_WINDOW_DAYS,
  );
}

/** Minimum number of training+match "occasions" within a calendar month for Le Mois Parfait
 * to be meaningful — a month with just one session shouldn't count as a perfect month. */
const MOIS_PARFAIT_MIN_OCCASIONS = 3;

/** Badges taken back automatically once they stop being true. Two kinds:
 * - standings (a comparative "currently true" title, or "voted on every match so far") —
 *   deleted the moment they stop holding, so they don't pile up on whoever briefly held the
 *   record or skipped a single vote after having earned it once;
 * - feats computed purely from the recorded history (who played, results, scores, goals,
 *   cards, votes, attendance), counted over the player's whole career — if that data is
 *   corrected afterwards (a spectator entry, a forfeit, a changed score, a removed goal),
 *   the badge it rested on goes away at the next re-evaluation instead of staying wrongly
 *   forever.
 * Deliberately NOT in here, and so kept forever once earned: the season-scoped badges
 * (sniper, sharpshooter, goat, playmaker, elite_passer, postman, hot_head, card_collector,
 * banned, aigle_des_surfaces, specialiste — their condition resets every season), the ones
 * that can legitimately stop being true through normal play (presence streaks and
 * terminator are a CURRENT run, silent_hero ends with the first goal, taulier is a ratio)
 * and swiss_army, which is derived from the
 * eligibility of all the others. A badge an admin granted by hand (UserBadge.manual) is
 * never revoked here either way. */
const REVOCABLE_BADGE_KEYS = new Set([
  // standings
  'dernier_de_cordee',
  'fair_play',
  'metronome',
  // goals, assists, cards
  'first_goal',
  'hat_trick',
  'poker',
  'fox_in_the_box',
  'double',
  'cadeau_anniversaire',
  'first_assist',
  'traiteur',
  'pere_noel',
  'altruiste',
  'freres_darmes',
  'jekyll_hyde',
  'braquage',
  'box_to_box',
  'first_yellow',
  'first_red',
  'sang_froid',
  'panne_seche',
  // recognition (votes)
  'motm_first',
  'motm_hero',
  'motm_legend',
  'diva',
  'incompris',
  'patron_first',
  'patron_hero',
  'patron_legend',
  'patron_diva',
  // attendance and career length
  'pillar',
  'lifetime_member',
  'vest_forever',
  'stakhanoviste',
  'beau_parleur',
  'invite_surprise',
  'mois_parfait',
  // Only ever judged on a finished winter now — revocable so the ones handed out after the
  // first December session (when it was still judged on the winter so far) go away.
  'survivant_hiver',
  'veteran',
  'road_captain',
  'centurion',
  'statue',
  'historique',
  // defence and goalkeeping
  'clean_sheet',
  'roc',
  'forteresse',
  'inebranlable',
  'cadenas',
  'verrou',
  'portier',
  'mains_or',
  'mains_diamant',
  'mains_legendaires',
  'veteran_defense',
  'cadre_defensif',
  'legende_arriere_garde',
  // match context
  'super_sub',
  'duo_magique',
  'impact_immediat',
  'garde_du_corps',
  'porte_bonheur',
  'chat_noir',
  'routard',
  'footballeur_dimanche',
  'naufrage',
  'equilibriste',
  'interimaire',
  'polyvalent',
]);

const RARITY_WEIGHT: Record<BadgeRarity, number> = {
  COMMON: 1,
  RARE: 3,
  EPIC: 8,
  LEGENDARY: 20,
};

export type AccountTier = 'BRONZE' | 'SILVER' | 'GOLD' | 'PLATINUM' | 'DIAMOND' | 'RUBY';

const TIER_THRESHOLDS: { tier: AccountTier; minScore: number }[] = [
  { tier: 'BRONZE', minScore: 0 },
  { tier: 'SILVER', minScore: 5 },
  { tier: 'GOLD', minScore: 15 },
  { tier: 'PLATINUM', minScore: 30 },
  { tier: 'DIAMOND', minScore: 55 },
  { tier: 'RUBY', minScore: 90 },
];

export interface AccountLevel {
  score: number;
  tier: AccountTier;
  nextTier: AccountTier | null;
  nextTierScore: number | null;
}

export interface BadgeStatus {
  key: string;
  category: BadgeCategory;
  rarity: BadgeRarity;
  title: string;
  description: string;
  emoji: string;
  earned: boolean;
  earnedAt: Date | null;
  count: number;
  /** Only set for badges with a simple numeric threshold — lets the UI show "14/20". */
  progress: { current: number; target: number } | null;
}

export interface BadgeHolder {
  userId: string;
  firstName: string;
  lastName: string;
  count: number;
  earnedAt: Date;
}

export interface BadgeHolderGroup {
  key: string;
  category: BadgeCategory;
  rarity: BadgeRarity;
  title: string;
  emoji: string;
  holders: BadgeHolder[];
}

@Injectable()
export class BadgesService {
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
    private readonly statsService: StatsService,
    private readonly pushNotificationsService: PushNotificationsService,
  ) {}

  async getForUser(userId: string): Promise<BadgeStatus[]> {
    const currentSeasonLabel = getCurrentSeasonLabel();
    const seasonBounds = getSeasonBounds(currentSeasonLabel);
    const [allStats, seasonStatsAll, prevSeasonStatsAll] = await Promise.all([
      this.statsService.getPlayerStats(),
      this.statsService.getPlayerStats(currentSeasonLabel),
      this.statsService.getPlayerStats(previousSeasonLabel(currentSeasonLabel)),
    ]);
    const stats = allStats.find((p) => p.userId === userId);
    let progressByKey: Record<string, { current: number; target: number }> = {};

    if (stats) {
      // Badges whose description says "dans la saison" (sniper, goat, hot_head...) read
      // from this instead of `stats` above — same shape, just scoped to the season in
      // progress. getPlayerStats always returns one row per existing user regardless of
      // season, so this is guaranteed to be found whenever `stats` was.
      const seasonStats = seasonStatsAll.find((p) => p.userId === userId)!;
      // All events involving this user, either as the actor (userId) or as the
      // assist provider (assistUserId) — badges like "Duo Magique" need both.
      const [
        eventsAsActor,
        eventsAsAssist,
        myComposition,
        myAttendances,
        me,
        allSessions,
        myMatchAttendances,
        myRatings,
        allMatches,
      ] = await Promise.all([
        this.eventsRepository.find({ where: { userId }, relations: { match: true } }),
        this.eventsRepository.find({ where: { assistUserId: userId }, relations: { match: true } }),
        // A spectator was at the match without playing — never counts toward a badge or streak.
        this.compositionsRepository.find({
          where: { userId, isSpectator: false },
          relations: { match: true },
        }),
        // Fives never count toward a badge — presence, streak or guest ones (see SessionKind).
        this.attendancesRepository.find({
          where: { userId, trainingSession: { kind: SessionKind.TRAINING } },
          relations: { trainingSession: true },
        }),
        this.usersRepository.findOne({ where: { id: userId } }),
        this.sessionsRepository.find({ where: { kind: SessionKind.TRAINING } }),
        this.matchAttendancesRepository.find({ where: { userId } }),
        this.ratingsRepository.find({ where: { ratedUserId: userId }, relations: { match: true } }),
        this.matchesRepository.find(),
      ]);

      const myMatchIds = myComposition.map((c) => c.matchId);
      const [motmVotesForMyMatches, compositionsForMyMatches] =
        myMatchIds.length > 0
          ? await Promise.all([
              this.motmVotesRepository.find({ where: { matchId: In(myMatchIds) } }),
              this.compositionsRepository.find({ where: { matchId: In(myMatchIds) } }),
            ])
          : [[], []];

      const goalsByMatch = new Map<string, number>();
      const yellowMatches = new Set<string>();
      const redMatches = new Set<string>();
      // Season-scoped separately from goalsByMatch/yellowMatches/redMatches below — those
      // feed all-time badges (hat-trick, poker...), but "3 headers/penalties dans la
      // saison" needs only this season's goals, not the player's career total.
      const goalTypeCountsInSeason = new Map<GoalType, number>();
      for (const event of eventsAsActor) {
        if (event.type === MatchEventType.GOAL) {
          // A CSC isn't a scoring feat — never counted toward hat-trick/poker.
          if (event.goalType !== GoalType.OWN_GOAL) {
            goalsByMatch.set(event.matchId, (goalsByMatch.get(event.matchId) ?? 0) + 1);
          }
          if (event.goalType && event.match && isInSeason(event.match.date, seasonBounds)) {
            goalTypeCountsInSeason.set(
              event.goalType,
              (goalTypeCountsInSeason.get(event.goalType) ?? 0) + 1,
            );
          }
        } else if (event.type === MatchEventType.YELLOW_CARD) {
          yellowMatches.add(event.matchId);
        } else if (event.type === MatchEventType.RED_CARD) {
          redMatches.add(event.matchId);
        }
      }
      const hasAigleDesSurfaces = (goalTypeCountsInSeason.get(GoalType.HEAD) ?? 0) >= 3;
      const hasSpecialiste = (goalTypeCountsInSeason.get(GoalType.PENALTY) ?? 0) >= 3;
      const hatTrickCount = [...goalsByMatch.values()].filter((c) => c >= 3).length;
      const hasHatTrick = hatTrickCount > 0;
      const pokerCount = [...goalsByMatch.values()].filter((c) => c >= 4).length;
      const hasPoker = pokerCount > 0;
      const jekyllHydeCount = [...goalsByMatch.keys()].filter((matchId) => redMatches.has(matchId)).length;
      const hasJekyllHyde = jekyllHydeCount > 0;

      // Titulaire ATTAQUANT specifically (Box-to-Box below is the midfielder equivalent of
      // the same goal+assist feat) — the two used to have no position split at all and fired
      // together on the same match for a scoring, passing midfielder, double-counting one
      // feat as two badges. A player can't start as both FORWARD and MIDFIELDER in the same
      // match, so this makes them mutually exclusive instead.
      const assistMatchIds = new Set(eventsAsAssist.map((e) => e.matchId));
      const duoMagiqueCount = [...goalsByMatch.keys()]
        .filter((matchId) => assistMatchIds.has(matchId))
        .filter((matchId) => {
          const comp = myComposition.find((c) => c.matchId === matchId);
          return comp?.isStarter && comp.position === PlayerPosition.FORWARD;
        }).length;
      const hasDuoMagique = duoMagiqueCount > 0;

      const cleanSheetCount = myComposition.filter((c) => {
        const m = c.match;
        if (!m || m.status !== 'PLAYED' || m.scoreHome == null || m.scoreAway == null) return false;
        if (!c.isStarter || c.position !== PlayerPosition.DEFENDER) return false;
        const concededByUs = m.homeAway === 'HOME' ? m.scoreAway : m.scoreHome;
        return concededByUs === 0;
      }).length;
      const hasCleanSheet = cleanSheetCount > 0;
      // Thresholds lowered from 5/10/20 — a clean sheet is genuinely rare at this club (~2 in
      // 30+ matches a season, high-scoring games being the norm), so the original milestones
      // were effectively multi-season, near-unreachable goals rather than real ones.
      const hasRoc = cleanSheetCount >= 2;
      const hasForteresse = cleanSheetCount >= 5;
      const hasInebranlable = cleanSheetCount >= 7;

      const goalkeeperCleanSheetCount = myComposition.filter((c) => {
        const m = c.match;
        if (!m || m.status !== 'PLAYED' || m.scoreHome == null || m.scoreAway == null) return false;
        if (!c.isStarter || c.position !== PlayerPosition.GOALKEEPER) return false;
        const concededByUs = m.homeAway === 'HOME' ? m.scoreAway : m.scoreHome;
        return concededByUs === 0;
      }).length;
      const hasPortier = goalkeeperCleanSheetCount > 0;
      // Same lowered thresholds as hasRoc/hasForteresse/hasInebranlable above, same reason.
      const hasMainsOr = goalkeeperCleanSheetCount >= 2;
      const hasMainsDiamant = goalkeeperCleanSheetCount >= 5;
      const hasMainsLegendaires = goalkeeperCleanSheetCount >= 7;

      const defenderStartCount = myComposition.filter(
        (c) => c.isStarter && c.position === PlayerPosition.DEFENDER && c.match?.status === 'PLAYED',
      ).length;
      const hasVeteranDefense = defenderStartCount >= 15;
      const hasCadreDefensif = defenderStartCount >= 30;
      const hasLegendeArriereGarde = defenderStartCount >= 50;

      const starterMatchCount = myComposition.filter(
        (c) => c.isStarter && c.match?.status === 'PLAYED',
      ).length;
      // Matches actually played — a convocation for an upcoming (or postponed) match isn't a
      // match played yet. stats.matchesPlayed counts every composition, so the match-count
      // badges (vétéran, taulier, routard, polyvalent...) read this instead.
      const myPlayedCompositions = myComposition.filter((c) => c.match?.status === 'PLAYED');
      const matchesPlayedCount = myPlayedCompositions.length;

      const positionsPlayed = new Set(
        myPlayedCompositions.map((c) => c.position).filter((p): p is PlayerPosition => !!p),
      );
      const hasPolyvalent = positionsPlayed.size >= 3;

      const superSubCount = myComposition.filter(
        (c) => !c.isStarter && (goalsByMatch.get(c.matchId) ?? 0) > 0,
      ).length;
      const hasSuperSub = superSubCount > 0;

      const impactImmediatCount = myComposition.filter(
        (c) => !c.isStarter && assistMatchIds.has(c.matchId),
      ).length;
      const hasImpactImmediat = impactImmediatCount > 0;

      const awayCount = myPlayedCompositions.filter((c) => c.match?.homeAway === 'AWAY').length;

      // A month or more between two of the player's matches only counts as an absence if the
      // team actually played without him in between — a gap in the calendar itself (no match
      // for anyone) isn't him being away.
      const myPlayedMatchIds = new Set(myPlayedCompositions.map((c) => c.matchId));
      const teamMatchDatesWithoutMe = allMatches
        .filter((m) => m.status === 'PLAYED' && !myPlayedMatchIds.has(m.id))
        .map((m) => m.date);
      const appearanceDates = myPlayedCompositions.map((c) => c.match!.date).sort();
      let hasInterimaire = false;
      for (let i = 1; i < appearanceDates.length; i++) {
        const [before, after] = [appearanceDates[i - 1], appearanceDates[i]];
        if (
          daysBetween(before, after) >= 30 &&
          teamMatchDatesWithoutMe.some((d) => d > before && d < after)
        ) {
          hasInterimaire = true;
          break;
        }
      }

      const today = new Date().toISOString().slice(0, 10);
      const hasSurvivantHiver = survivedAWinter(
        allSessions,
        new Set(
          myAttendances
            .filter((a) => a.actualStatus === AttendanceStatus.PRESENT)
            .map((a) => a.trainingSessionId),
        ),
        parisToday(),
      );

      const hasBeauParleur = myAttendances.some(
        (a) => a.status === AttendanceStatus.PRESENT && a.actualStatus === AttendanceStatus.ABSENT,
      );
      const hasInviteSurprise = myAttendances.some(
        (a) => a.status !== AttendanceStatus.PRESENT && a.actualStatus === AttendanceStatus.PRESENT,
      );

      const weekendMatches = myComposition
        .map((c) => c.match)
        .filter((m): m is Match => !!m && m.status === 'PLAYED' && isWeekendDate(m.date));
      const hasFootballeurDimanche = weekendMatches.some((m) => {
        const weekBefore = shiftDate(m.date, -7);
        // Only a real "skipped training" if a session actually existed in that window —
        // otherwise every player picking up their very first match of the season (before
        // any training had even happened yet) would wrongly earn this.
        const sessionsInWindow = allSessions.filter(
          (s) => !s.cancelled && s.date >= weekBefore && s.date < m.date,
        );
        if (sessionsInWindow.length === 0) return false;
        return !myAttendances.some(
          (a) =>
            a.trainingSession &&
            a.trainingSession.date >= weekBefore &&
            a.trainingSession.date < m.date &&
            effectiveStatus(a) === AttendanceStatus.PRESENT,
        );
      });

      const resultOf = (m: Match): 'W' | 'D' | 'L' => {
        const us = m.homeAway === 'HOME' ? m.scoreHome! : m.scoreAway!;
        const them = m.homeAway === 'HOME' ? m.scoreAway! : m.scoreHome!;
        return us > them ? 'W' : us < them ? 'L' : 'D';
      };
      const playedMatches = myComposition
        .map((c) => c.match)
        .filter((m): m is Match => !!m && m.status === 'PLAYED' && m.scoreHome != null && m.scoreAway != null)
        .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

      let maxWinStreak = 0;
      let maxLossStreak = 0;
      let curWin = 0;
      let curLoss = 0;
      for (const m of playedMatches) {
        const result = resultOf(m);
        curWin = result === 'W' ? curWin + 1 : 0;
        curLoss = result === 'L' ? curLoss + 1 : 0;
        maxWinStreak = Math.max(maxWinStreak, curWin);
        maxLossStreak = Math.max(maxLossStreak, curLoss);
      }

      const doubleCount = [...goalsByMatch.values()].filter((c) => c >= 2).length;
      const hasDouble = doubleCount > 0;

      const isMatchWin = (m: Match) =>
        m.status === 'PLAYED' &&
        m.scoreHome != null &&
        m.scoreAway != null &&
        (m.homeAway === 'HOME' ? m.scoreHome > m.scoreAway : m.scoreAway > m.scoreHome);
      const birthdayGoalCount = me?.birthDate
        ? eventsAsActor.filter(
            (e) =>
              e.type === MatchEventType.GOAL &&
              e.goalType !== GoalType.OWN_GOAL &&
              e.match &&
              isNearBirthday(e.match.date, me.birthDate!),
          ).length
        : 0;
      const hasBirthdayGoal = birthdayGoalCount > 0;

      const assistsByMatch = new Map<string, number>();
      for (const e of eventsAsAssist) {
        assistsByMatch.set(e.matchId, (assistsByMatch.get(e.matchId) ?? 0) + 1);
      }
      const traiteurCount = [...assistsByMatch.values()].filter((c) => c >= 2).length;
      const hasTraiteur = traiteurCount > 0;

      // Chronological timeline of goal contributions — longest run of assists
      // uninterrupted by a goal, across matches.
      const contributions = [
        ...eventsAsActor
          .filter((e) => e.type === MatchEventType.GOAL && e.goalType !== GoalType.OWN_GOAL && e.match)
          .map((e) => ({ date: e.match!.date, minute: e.minute ?? 0, type: 'GOAL' as const })),
        ...eventsAsAssist
          .filter((e) => e.match)
          .map((e) => ({ date: e.match!.date, minute: e.minute ?? 0, type: 'ASSIST' as const })),
      ].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.minute - b.minute));

      let assistStreak = 0;
      let maxAssistStreak = 0;
      for (const c of contributions) {
        assistStreak = c.type === 'ASSIST' ? assistStreak + 1 : 0;
        maxAssistStreak = Math.max(maxAssistStreak, assistStreak);
      }
      const hasPereNoel = maxAssistStreak >= 5;

      let altruisteStreak = 0;
      let maxAltruisteStreak = 0;
      let noCardStreak = 0;
      let maxNoCardStreak = 0;
      let panneSecheStreak = 0;
      let maxPanneSecheStreak = 0;
      let cadenasStreak = 0;
      let maxCadenasStreak = 0;
      let gkCadenasStreak = 0;
      let maxGkCadenasStreak = 0;
      let benchStreak = 0;
      let maxBenchStreak = 0;
      let hasEquilibriste = false;
      let boxToBoxCount = 0;
      for (let i = 0; i < playedMatches.length; i++) {
        const m = playedMatches[i];
        const goalsInMatch = goalsByMatch.get(m.id) ?? 0;
        const assistsInMatch = assistsByMatch.get(m.id) ?? 0;
        const hasCard = yellowMatches.has(m.id) || redMatches.has(m.id);
        const concededByUs = m.homeAway === 'HOME' ? m.scoreAway! : m.scoreHome!;
        const comp = myComposition.find((c) => c.matchId === m.id);

        altruisteStreak = assistsInMatch >= 1 && goalsInMatch === 0 ? altruisteStreak + 1 : 0;
        maxAltruisteStreak = Math.max(maxAltruisteStreak, altruisteStreak);

        noCardStreak = hasCard ? 0 : noCardStreak + 1;
        maxNoCardStreak = Math.max(maxNoCardStreak, noCardStreak);

        panneSecheStreak = goalsInMatch === 0 && assistsInMatch === 0 ? panneSecheStreak + 1 : 0;
        maxPanneSecheStreak = Math.max(maxPanneSecheStreak, panneSecheStreak);

        const startedAsDefender = comp?.isStarter && comp.position === PlayerPosition.DEFENDER;
        cadenasStreak = startedAsDefender && concededByUs === 0 ? cadenasStreak + 1 : 0;
        maxCadenasStreak = Math.max(maxCadenasStreak, cadenasStreak);

        const startedAsGoalkeeper = comp?.isStarter && comp.position === PlayerPosition.GOALKEEPER;
        gkCadenasStreak = startedAsGoalkeeper && concededByUs === 0 ? gkCadenasStreak + 1 : 0;
        maxGkCadenasStreak = Math.max(maxGkCadenasStreak, gkCadenasStreak);

        const startedAsMidfielder = comp?.isStarter && comp.position === PlayerPosition.MIDFIELDER;
        if (startedAsMidfielder && goalsInMatch > 0 && assistsInMatch > 0) boxToBoxCount += 1;

        const isBench = comp ? !comp.isStarter : false;
        benchStreak = isBench ? benchStreak + 1 : 0;
        maxBenchStreak = Math.max(maxBenchStreak, benchStreak);

        if (i + 2 < playedMatches.length) {
          const results = new Set([
            resultOf(m),
            resultOf(playedMatches[i + 1]),
            resultOf(playedMatches[i + 2]),
          ]);
          if (results.size === 3) hasEquilibriste = true;
        }
      }
      const hasAltruiste = maxAltruisteStreak >= 3;
      const hasSangFroid = maxNoCardStreak >= 20;
      const hasPanneSeche = maxPanneSecheStreak >= 10;
      const hasCadenas = maxCadenasStreak >= 2;
      const hasVerrou = maxGkCadenasStreak >= 2;
      const hasBoxToBox = boxToBoxCount > 0;
      const hasGardeDuCorps = maxBenchStreak >= 5;

      const braquageCount = playedMatches.filter(
        (m) => isMatchWin(m) && m.scoreHome! + m.scoreAway! === 1 && goalsByMatch.has(m.id),
      ).length;
      const hasBraquage = braquageCount > 0;

      const hasNaufrage = playedMatches.some(
        (m) => resultOf(m) === 'L' && Math.abs(m.scoreHome! - m.scoreAway!) >= 4,
      );

      const scorerMatchesByAssistTarget = new Map<string, Set<string>>();
      for (const e of eventsAsAssist) {
        if (!e.userId) continue; // scorer not a registered account — no partner to track
        const set = scorerMatchesByAssistTarget.get(e.userId) ?? new Set<string>();
        set.add(e.matchId);
        scorerMatchesByAssistTarget.set(e.userId, set);
      }
      const hasFreresDarmes = [...scorerMatchesByAssistTarget.values()].some((s) => s.size >= 2);

      const votesByMatch = new Map<string, MatchMotmVote[]>();
      for (const v of motmVotesForMyMatches) {
        const list = votesByMatch.get(v.matchId) ?? [];
        list.push(v);
        votesByMatch.set(v.matchId, list);
      }
      const playersByMatch = new Map<string, number>();
      for (const c of compositionsForMyMatches) {
        if (!c.userId) continue; // guest, can't vote
        playersByMatch.set(c.matchId, (playersByMatch.get(c.matchId) ?? 0) + 1);
      }
      // computeMotmWinners returns MatchComposition ids, not User ids — resolve them back.
      const compositionByIdForMyMatches = new Map(compositionsForMyMatches.map((c) => [c.id, c]));
      const compositionByUserIdByMatchForMyMatches = groupCompositionByUserIdPerMatch(
        compositionsForMyMatches,
      );
      const hasIncompris = playedMatches.some((m) => {
        if (resultOf(m) !== 'L') return false;
        const matchVotes = votesByMatch.get(m.id) ?? [];
        const totalPlayers = playersByMatch.get(m.id) ?? 0;
        if (!isMotmRevealed(matchVotes, totalPlayers)) return false;
        // A tie counts too — being one of several joint MOTM winners still qualifies.
        const compositionByUserId = compositionByUserIdByMatchForMyMatches.get(m.id) ?? new Map();
        const winnerUserIds = resolveWinnerUserIds(
          computeMotmWinners(matchVotes, compositionByUserId),
          compositionByIdForMyMatches,
        );
        return winnerUserIds.includes(userId);
      });

      // A season-end recap, not a live standing — evaluated on the season that just
      // finished (prevSeasonStatsAll), so it only ever reflects a completed season rather
      // than flip-flopping as matches happen and whoever's "unluckiest so far" changes.
      // Meant to single out ONE unlucky player — with a small squad, several players often
      // tie on matches played, and awarding it to everyone tied made it common rather than
      // the rare, singular badge its EPIC rarity and description promise. Only stands when
      // exactly one player holds that max.
      const prevSeasonStats = prevSeasonStatsAll.find((p) => p.userId === userId);
      const zeroMotmPlayersPrevSeason = prevSeasonStatsAll.filter(
        (p) => p.motmCount === 0 && p.matchesPlayed > 0,
      );
      const maxZeroMotmMatchesPrevSeason =
        zeroMotmPlayersPrevSeason.length > 0
          ? Math.max(...zeroMotmPlayersPrevSeason.map((p) => p.matchesPlayed))
          : 0;
      const playersAtMaxZeroMotmPrevSeason = zeroMotmPlayersPrevSeason.filter(
        (p) => p.matchesPlayed === maxZeroMotmMatchesPrevSeason,
      );
      const hasDernierDeCordee =
        !!prevSeasonStats &&
        prevSeasonStats.motmCount === 0 &&
        prevSeasonStats.matchesPlayed > 0 &&
        prevSeasonStats.matchesPlayed === maxZeroMotmMatchesPrevSeason &&
        playersAtMaxZeroMotmPrevSeason.length === 1;

      const myMotmVoteMatchIds = new Set(
        motmVotesForMyMatches.filter((v) => v.voterId === userId).map((v) => v.matchId),
      );
      // Only matches whose vote is actually closed count, in both the numerator and the
      // denominator — same motmRevealedNotifiedAt boundary as getPendingRatingTargets. A
      // match played yesterday, still open for voting, isn't a missed vote yet; counting it
      // against the player made the badge flicker off every time a new match was played,
      // then back on once they got around to voting, rather than tracking genuine misses.
      const closedVoteMatches = playedMatches.filter((m) => m.motmRevealedNotifiedAt !== null);
      const votedMatchCount = closedVoteMatches.filter((m) => myMotmVoteMatchIds.has(m.id)).length;
      // 90% rather than every single match — now that this is revocable, requiring 100%
      // meant one missed vote (ever) permanently wiped it out until earning it back from
      // zero, which felt punitive for what's meant to be a "generally reliable" badge.
      const hasFairPlay =
        closedVoteMatches.length >= 3 && votedMatchCount / closedVoteMatches.length >= 0.9;

      const hasTaulier = matchesPlayedCount >= 10 && starterMatchCount / matchesPlayedCount >= 0.8;

      const seasonsActive = new Set<string>();
      for (const m of playedMatches) {
        seasonsActive.add(getCurrentSeasonLabel(new Date(`${m.date}T00:00:00`)));
      }
      for (const a of myAttendances) {
        if (effectiveStatus(a) === AttendanceStatus.PRESENT && a.trainingSession) {
          seasonsActive.add(getCurrentSeasonLabel(new Date(`${a.trainingSession.date}T00:00:00`)));
        }
      }
      const hasHistorique = seasonsActive.size >= 3;

      // "Note moyenne sur l'ensemble de tes matchs notés" — the per-match average (not each
      // individual note, so a match rated by many teammates doesn't outweigh one rated by
      // few) of every fully-rated match, not just the last 3: a short recent window mostly
      // punished a good career average for a bad patch that came right before the check ran,
      // rather than rewarding genuine consistency. At least 3 rated matches are still
      // required so 1-2 generous notes early on can't unlock it.
      //
      // Only counts a match once its whole post-match voting ritual is closed for good
      // (motmRevealedNotifiedAt set — same boundary hasFairPlay/closedVoteMatches uses above,
      // and the one getPendingRatingTargets itself treats as "nothing pending any more").
      // Without this, a match's average was included the moment its FIRST rating landed — 1-2
      // generous teammates could tip the career average over the threshold and unlock the
      // badge hours before the rest of the squad had even rated, on a number nowhere near
      // what the match would actually average once everyone's in. Unlike most badges this one
      // IS revocable (see REVOCABLE_BADGE_KEYS) specifically so a late harsh note on an
      // otherwise-open match can still pull it back under the threshold before that match
      // counts for real.
      const ratingsByMatch = new Map<string, { date: string; ratings: number[] }>();
      for (const r of myRatings) {
        if (!r.match || r.match.status !== 'PLAYED' || r.match.motmRevealedNotifiedAt === null) continue;
        const entry = ratingsByMatch.get(r.matchId) ?? { date: r.match.date, ratings: [] };
        entry.ratings.push(r.rating);
        ratingsByMatch.set(r.matchId, entry);
      }
      const allRatedMatchAverages = [...ratingsByMatch.values()].map(
        (entry) => entry.ratings.reduce((sum, v) => sum + v, 0) / entry.ratings.length,
      )
      const METRONOME_TARGET = 6.5;
      const careerRatingAverage =
        allRatedMatchAverages.length > 0
          ? allRatedMatchAverages.reduce((sum, avg) => sum + avg, 0) / allRatedMatchAverages.length
          : null;
      const hasMetronome = allRatedMatchAverages.length >= 3 && careerRatingAverage! >= METRONOME_TARGET;

      // Le Mois Parfait — 100% présence (entraînements + matchs) sur un mois calendaire donné,
      // un mois avec trop peu d'occasions ne compte pas. Non-réponse = absent, comme partout
      // ailleurs dans l'app : un joueur qui n'a jamais répondu ne doit pas être compté par défaut.
      const myTrainingAttendanceBySession = new Map(myAttendances.map((a) => [a.trainingSessionId, a]));
      const myMatchAttendanceByMatch = new Map(myMatchAttendances.map((a) => [a.matchId, a]));
      const monthOccasions = new Map<string, { total: number; present: number }>();
      const bumpMonth = (isoDate: string, present: boolean) => {
        const key = isoDate.slice(0, 7);
        const entry = monthOccasions.get(key) ?? { total: 0, present: 0 };
        entry.total += 1;
        if (present) entry.present += 1;
        monthOccasions.set(key, entry);
      };
      for (const s of allSessions) {
        if (s.cancelled || s.date > today) continue;
        const attendance = myTrainingAttendanceBySession.get(s.id);
        const status = attendance ? effectiveStatus(attendance) : null;
        bumpMonth(s.date, status === AttendanceStatus.PRESENT);
      }
      for (const m of allMatches) {
        if (m.status !== 'PLAYED' || m.date > today) continue;
        bumpMonth(m.date, myMatchAttendanceByMatch.get(m.id)?.status === AttendanceStatus.PRESENT);
      }
      // The current, still-running month is excluded: monthOccasions only ever counts
      // occasions up to `today`, so a mid-month streak (e.g. 2 Tuesdays + 1 Thursday, all
      // attended, by the 8th) would otherwise look "complete" and award the badge — even
      // though later sessions that same month can still be missed. Only a month that has
      // fully finished can be judged perfect.
      const currentMonthKey = today.slice(0, 7);
      const hasMoisParfait = [...monthOccasions.entries()].some(
        ([key, e]) =>
          key !== currentMonthKey && e.total >= MOIS_PARFAIT_MIN_OCCASIONS && e.present === e.total,
      );

      const eligibility: Record<string, boolean> = {
        first_goal: stats.goals >= 1,
        hat_trick: hasHatTrick,
        poker: hasPoker,
        fox_in_the_box: goalsByMatch.size >= 5,
        sniper: seasonStats.goals >= 10,
        sharpshooter: seasonStats.goals >= 20,
        goat: seasonStats.goals >= 50,
        first_assist: stats.assists >= 1,
        playmaker: seasonStats.assists >= 5,
        elite_passer: seasonStats.assists >= 10,
        postman: seasonStats.assists >= 15,
        motm_first: stats.motmCount >= 1,
        motm_hero: stats.motmCount >= 3,
        motm_legend: stats.motmCount >= 5,
        diva: stats.motmCount >= 10,
        streak_5: stats.presenceStreak >= 5,
        streak_10: stats.presenceStreak >= 10,
        streak_20: stats.presenceStreak >= 20,
        terminator: stats.presenceStreak >= 30,
        pillar: stats.trainingsPresent >= 20,
        lifetime_member: stats.trainingsPresent >= 50,
        vest_forever: stats.trainingsPresent >= 75,
        veteran: matchesPlayedCount >= 15,
        road_captain: matchesPlayedCount >= 30,
        centurion: matchesPlayedCount >= 50,
        statue: matchesPlayedCount >= 100,
        first_yellow: stats.yellowCards >= 1,
        hot_head: seasonStats.yellowCards >= 5,
        card_collector: seasonStats.yellowCards >= 10,
        first_red: stats.redCards >= 1,
        banned: seasonStats.redCards >= 2,
        silent_hero:
          matchesPlayedCount >= 10 &&
          stats.goals === 0 &&
          stats.assists === 0 &&
          stats.yellowCards === 0 &&
          stats.redCards === 0,
        clean_sheet: hasCleanSheet,
        roc: hasRoc,
        forteresse: hasForteresse,
        inebranlable: hasInebranlable,
        portier: hasPortier,
        super_sub: hasSuperSub,
        duo_magique: hasDuoMagique,
        porte_bonheur: maxWinStreak >= 3,
        chat_noir: maxLossStreak >= 3,
        routard: awayCount >= 5,
        beau_parleur: hasBeauParleur,
        invite_surprise: hasInviteSurprise,
        footballeur_dimanche: hasFootballeurDimanche,
        double: hasDouble,
        cadeau_anniversaire: hasBirthdayGoal,
        traiteur: hasTraiteur,
        altruiste: hasAltruiste,
        pere_noel: hasPereNoel,
        jekyll_hyde: hasJekyllHyde,
        sang_froid: hasSangFroid,
        stakhanoviste: stats.trainingsPresent >= 100,
        dernier_de_cordee: hasDernierDeCordee,
        aigle_des_surfaces: hasAigleDesSurfaces,
        specialiste: hasSpecialiste,
        impact_immediat: hasImpactImmediat,
        freres_darmes: hasFreresDarmes,
        panne_seche: hasPanneSeche,
        interimaire: hasInterimaire,
        survivant_hiver: hasSurvivantHiver,
        cadenas: hasCadenas,
        naufrage: hasNaufrage,
        incompris: hasIncompris,
        equilibriste: hasEquilibriste,
        garde_du_corps: hasGardeDuCorps,
        braquage: hasBraquage,
        mains_or: hasMainsOr,
        mains_diamant: hasMainsDiamant,
        mains_legendaires: hasMainsLegendaires,
        verrou: hasVerrou,
        veteran_defense: hasVeteranDefense,
        cadre_defensif: hasCadreDefensif,
        legende_arriere_garde: hasLegendeArriereGarde,
        patron_first: stats.patronDefenseCount >= 1,
        patron_hero: stats.patronDefenseCount >= 3,
        patron_legend: stats.patronDefenseCount >= 5,
        patron_diva: stats.patronDefenseCount >= 10,
        box_to_box: hasBoxToBox,
        fair_play: hasFairPlay,
        taulier: hasTaulier,
        historique: hasHistorique,
        mois_parfait: hasMoisParfait,
        polyvalent: hasPolyvalent,
        metronome: hasMetronome,
      };

      // Only the badges with a simple "count vs threshold" shape get a progress readout —
      // the underlying numbers already exist as local values above, this just pairs each
      // with the threshold from its own eligibility check.
      progressByKey = {
        sniper: { current: seasonStats.goals, target: 10 },
        sharpshooter: { current: seasonStats.goals, target: 20 },
        goat: { current: seasonStats.goals, target: 50 },
        fox_in_the_box: { current: goalsByMatch.size, target: 5 },
        playmaker: { current: seasonStats.assists, target: 5 },
        elite_passer: { current: seasonStats.assists, target: 10 },
        postman: { current: seasonStats.assists, target: 15 },
        motm_hero: { current: stats.motmCount, target: 3 },
        motm_legend: { current: stats.motmCount, target: 5 },
        diva: { current: stats.motmCount, target: 10 },
        streak_5: { current: stats.presenceStreak, target: 5 },
        streak_10: { current: stats.presenceStreak, target: 10 },
        streak_20: { current: stats.presenceStreak, target: 20 },
        terminator: { current: stats.presenceStreak, target: 30 },
        pillar: { current: stats.trainingsPresent, target: 20 },
        lifetime_member: { current: stats.trainingsPresent, target: 50 },
        vest_forever: { current: stats.trainingsPresent, target: 75 },
        stakhanoviste: { current: stats.trainingsPresent, target: 100 },
        veteran: { current: matchesPlayedCount, target: 15 },
        road_captain: { current: matchesPlayedCount, target: 30 },
        centurion: { current: matchesPlayedCount, target: 50 },
        statue: { current: matchesPlayedCount, target: 100 },
        hot_head: { current: seasonStats.yellowCards, target: 5 },
        card_collector: { current: seasonStats.yellowCards, target: 10 },
        banned: { current: seasonStats.redCards, target: 2 },
        roc: { current: cleanSheetCount, target: 2 },
        forteresse: { current: cleanSheetCount, target: 5 },
        inebranlable: { current: cleanSheetCount, target: 7 },
        mains_or: { current: goalkeeperCleanSheetCount, target: 2 },
        mains_diamant: { current: goalkeeperCleanSheetCount, target: 5 },
        mains_legendaires: { current: goalkeeperCleanSheetCount, target: 7 },
        veteran_defense: { current: defenderStartCount, target: 15 },
        cadre_defensif: { current: defenderStartCount, target: 30 },
        legende_arriere_garde: { current: defenderStartCount, target: 50 },
        patron_hero: { current: stats.patronDefenseCount, target: 3 },
        patron_legend: { current: stats.patronDefenseCount, target: 5 },
        patron_diva: { current: stats.patronDefenseCount, target: 10 },
        historique: { current: seasonsActive.size, target: 3 },
        routard: { current: awayCount, target: 5 },
        garde_du_corps: { current: maxBenchStreak, target: 5 },
        aigle_des_surfaces: { current: goalTypeCountsInSeason.get(GoalType.HEAD) ?? 0, target: 3 },
        specialiste: { current: goalTypeCountsInSeason.get(GoalType.PENALTY) ?? 0, target: 3 },
        altruiste: { current: maxAltruisteStreak, target: 3 },
        pere_noel: { current: maxAssistStreak, target: 5 },
        sang_froid: { current: maxNoCardStreak, target: 20 },
        panne_seche: { current: maxPanneSecheStreak, target: 10 },
        cadenas: { current: maxCadenasStreak, target: 2 },
        verrou: { current: maxGkCadenasStreak, target: 2 },
        chat_noir: { current: maxLossStreak, target: 3 },
        porte_bonheur: { current: maxWinStreak, target: 3 },
        polyvalent: { current: positionsPlayed.size, target: 3 },
        freres_darmes: {
          current: Math.max(0, ...[...scorerMatchesByAssistTarget.values()].map((s) => s.size)),
          target: 2,
        },
        // Ratio-based, on a 0-100 scale — the underlying condition is a percentage (starter
        // rate, vote rate), not a raw count, so current/target here read as "63/80" meaning
        // 63% of the way to the 80% bar, not 63 of 80 matches.
        taulier: {
          current: matchesPlayedCount > 0 ? Math.round((starterMatchCount / matchesPlayedCount) * 100) : 0,
          target: 80,
        },
        fair_play: {
          current:
            closedVoteMatches.length > 0 ? Math.round((votedMatchCount / closedVoteMatches.length) * 100) : 0,
          target: 90,
        },
      };
      // Only shown once at least one match has been rated — before that there's nothing
      // meaningful to bar-chart (careerRatingAverage is null). Rounded to 2 decimals purely
      // for display (e.g. 6.47); the eligibility check above uses the exact value.
      if (careerRatingAverage !== null) {
        progressByKey.metronome = {
          current: Math.round(careerRatingAverage * 100) / 100,
          target: METRONOME_TARGET,
        };
      }

      // Every badge is earned once and for all, never re-stacked on a later repeat of the
      // same feat (a second hat-trick doesn't outweigh a first one in the account-level
      // score) — simpler to reason about than a mix of one-off and cumulative badges, and it
      // stops a handful of frequently-repeatable feats from silently dwarfing rarer ones.
      // CLEAN_SHEETS is left out — genuinely out of reach for a player who never lines up
      // in defense or goal, unlike every category here (POSITIONS included: 'polyvalent'
      // alone, open to anyone, is enough to satisfy it without ever doing a box-to-box or a
      // duo magique).
      const otherCategories: BadgeCategory[] = [
        'GOALS',
        'ASSISTS',
        'ATTENDANCE',
        'EXPERIENCE',
        'DISCIPLINE',
        'RECOGNITION',
        'CONTEXT',
        'POSITIONS',
      ];
      eligibility.swiss_army = otherCategories.every((category) =>
        BADGE_DEFINITIONS.some((d) => d.category === category && eligibility[d.key]),
      );

      const existing = await this.badgesRepository.find({ where: { userId } });
      const existingByKey = new Map(existing.map((b) => [b.badgeKey, b]));

      const toCreate: UserBadge[] = [];
      const notifications: { title: string }[] = [];

      for (const d of BADGE_DEFINITIONS) {
        if (!eligibility[d.key] || existingByKey.has(d.key)) continue;
        toCreate.push(this.badgesRepository.create({ userId, badgeKey: d.key, count: 1 }));
        notifications.push({ title: d.title });
      }

      if (toCreate.length > 0) {
        await this.badgesRepository.save(toCreate);
        for (const notif of notifications) {
          await this.pushNotificationsService.sendToUser(userId, {
            title: 'Badge débloqué !',
            category: NotificationCategory.BADGES,
            body: notif.title,
            url: '/profile',
          });
        }
      }

      const toRevoke = [...existingByKey.entries()]
        .filter(([key, row]) => REVOCABLE_BADGE_KEYS.has(key) && !eligibility[key] && !row.manual)
        .map(([, row]) => row.id);
      if (toRevoke.length > 0) {
        await this.badgesRepository.delete(toRevoke);
      }
    }

    const earned = await this.badgesRepository.find({ where: { userId } });
    const earnedMap = new Map(earned.map((b) => [b.badgeKey, b]));

    return BADGE_DEFINITIONS.map((d) => {
      const row = earnedMap.get(d.key);
      return {
        ...d,
        earned: !!row,
        earnedAt: row?.earnedAt ?? null,
        count: row?.count ?? 0,
        progress: progressByKey[d.key] ?? null,
      };
    });
  }

  private levelFromScore(score: number): AccountLevel {
    const sorted = [...TIER_THRESHOLDS].sort((a, b) => b.minScore - a.minScore);
    const currentIndex = sorted.findIndex((t) => score >= t.minScore);
    const current = sorted[currentIndex];
    const next = currentIndex > 0 ? sorted[currentIndex - 1] : null;

    return {
      score,
      tier: current.tier,
      nextTier: next?.tier ?? null,
      nextTierScore: next?.minScore ?? null,
    };
  }

  /** Overall account level, derived from earned badges weighted by rarity — mirrors the
   * ring shown around a player's avatar (Bronze → Silver → Gold → Platinum → Diamond → Ruby). */
  async getAccountLevel(userId: string): Promise<AccountLevel> {
    const badges = await this.getForUser(userId);
    const score = badges
      .filter((b) => b.earned)
      .reduce((sum, b) => sum + RARITY_WEIGHT[b.rarity] * b.count, 0);
    return this.levelFromScore(score);
  }

  /** Same as getAccountLevel but for every user at once — used to ring avatars across
   * the roster/match sheet without one request per player. Reads already-persisted
   * badges only (no live eligibility recompute), which is fine for a roster-wide glance. */
  async getAccountLevelsForAll(): Promise<Record<string, AccountLevel>> {
    const [users, allBadges] = await Promise.all([
      this.usersRepository.find(),
      this.badgesRepository.find(),
    ]);
    const rarityByKey = new Map(BADGE_DEFINITIONS.map((d) => [d.key, d.rarity]));
    const scoreByUser = new Map<string, number>();
    for (const b of allBadges) {
      const rarity = rarityByKey.get(b.badgeKey) ?? 'COMMON';
      scoreByUser.set(b.userId, (scoreByUser.get(b.userId) ?? 0) + RARITY_WEIGHT[rarity] * b.count);
    }

    const result: Record<string, AccountLevel> = {};
    for (const user of users) {
      result[user.id] = this.levelFromScore(scoreByUser.get(user.id) ?? 0);
    }
    return result;
  }

  /** Admin-only reverse lookup — for every badge, who currently holds it. Reads
   * already-persisted badges (same as getAccountLevelsForAll), not a live eligibility
   * recompute: showing this list is about "who was awarded X", not "who could be right
   * now". Every badge appears even with zero holders, so the admin UI can show the full
   * roster of badges rather than only the ones someone has actually earned. */
  async getHolders(): Promise<BadgeHolderGroup[]> {
    const rows = await this.badgesRepository.find({ relations: { user: true } });
    const holdersByKey = new Map<string, BadgeHolder[]>();
    for (const row of rows) {
      if (!row.user) continue; // defensive — CASCADE delete should make this impossible
      const list = holdersByKey.get(row.badgeKey) ?? [];
      list.push({
        userId: row.userId,
        firstName: row.user.firstName,
        lastName: row.user.lastName,
        count: row.count,
        earnedAt: row.earnedAt,
      });
      holdersByKey.set(row.badgeKey, list);
    }

    return BADGE_DEFINITIONS.map((d) => ({
      key: d.key,
      category: d.category,
      rarity: d.rarity,
      title: d.title,
      emoji: d.emoji,
      holders: (holdersByKey.get(d.key) ?? []).sort((a, b) =>
        `${a.lastName} ${a.firstName}`.localeCompare(`${b.lastName} ${b.firstName}`),
      ),
    }));
  }

  /** Admin override — grants a badge outright, bypassing every eligibility check above.
   * For the rare case a badge fired wrongly and got manually deleted (see the "Mois
   * Parfait" mid-month bug), or a one-off exceptional award a coach wants to hand out.
   * Idempotent on an existing (userId, badgeKey) row: bumps `count` by one rather than
   * erroring, same "already has it, they got it again" semantics normal eligibility
   * re-runs use for repeatable badges. */
  async grantManually(userId: string, badgeKey: string): Promise<void> {
    const definition = BADGE_DEFINITIONS.find((d) => d.key === badgeKey);
    if (!definition) {
      throw new BadRequestException(`Badge inconnu: ${badgeKey}`);
    }
    const user = await this.usersRepository.findOne({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('Joueur introuvable');
    }
    const existing = await this.badgesRepository.findOne({ where: { userId, badgeKey } });
    if (existing) {
      existing.count += 1;
      existing.manual = true;
      await this.badgesRepository.save(existing);
      return;
    }
    await this.badgesRepository.save(
      this.badgesRepository.create({ userId, badgeKey, count: 1, manual: true }),
    );
  }

  /** Admin override — removes a badge entirely (not a decrement), same "undo a mistake"
   * use case as grantManually above. */
  async revokeManually(userId: string, badgeKey: string): Promise<void> {
    const result = await this.badgesRepository.delete({ userId, badgeKey });
    if (result.affected === 0) {
      throw new NotFoundException("Ce joueur n'a pas ce badge");
    }
  }

  /** Wipes a badge from every current holder at once — for the "ça s'est déclenché à tort
   * pour tout le monde" case (like the Mois Parfait mid-month bug), instead of revoking one
   * by one. Same delete-by-badgeKey as revokeManually, just without the userId filter;
   * returns how many rows were removed so the UI can confirm what actually happened. */
  async revokeFromEveryone(badgeKey: string): Promise<{ removedCount: number }> {
    const definition = BADGE_DEFINITIONS.find((d) => d.key === badgeKey);
    if (!definition) {
      throw new BadRequestException(`Badge inconnu: ${badgeKey}`);
    }
    const result = await this.badgesRepository.delete({ badgeKey });
    return { removedCount: result.affected ?? 0 };
  }

  /** Re-runs getForUser() for every active player right now, instead of waiting for the
   * 4am cron (BadgesScheduler) — for when a badge's eligibility rule itself just changed
   * (e.g. the Métronome switching from "last 3 matches" to a career average) and players
   * who'd now qualify shouldn't have to wait for the nightly sync, or visit their own
   * profile, to actually receive it. Same one-user-failure-doesn't-block-the-rest handling
   * as the scheduler. */
  async syncAll(): Promise<{ userCount: number }> {
    const users = await this.usersRepository.find({ where: { status: UserStatus.ACTIVE } });
    for (const user of users) {
      try {
        await this.getForUser(user.id);
      } catch (err) {
        this.logger.error(`Badge sync failed for user ${user.id}`, err instanceof Error ? err.stack : err);
      }
    }
    return { userCount: users.length };
  }
}
