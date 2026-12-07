import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, LessThan, LessThanOrEqual, Not, Repository } from 'typeorm';
import { Match, MatchStatus } from '../matches/entities/match.entity';
import { MatchAttendance } from '../matches/entities/match-attendance.entity';
import { MatchComposition } from '../matches/entities/match-composition.entity';
import { MatchMotmVote } from '../matches/entities/match-motm-vote.entity';
import { MatchDefenseBossVote } from '../matches/entities/match-defense-boss-vote.entity';
import { isMotmRevealed } from '../matches/motm-utils';
import { TrainingSession, ofSession, sessionNoun } from '../trainings/entities/training-session.entity';
import { Attendance } from '../attendances/entities/attendance.entity';
import { User, UserRole, UserStatus } from '../users/entities/user.entity';
import { CoachPlayerRating } from '../users/entities/coach-player-rating.entity';
import { AttendancePollReminder, PollReminderKind } from './entities/attendance-poll-reminder.entity';
import { PushNotificationsService } from './push-notifications.service';
import { parisToday, parisWallTimeToDate } from '../common/utils/paris-time';
import { NotificationCategory } from './notification-category';

@Injectable()
export class PushNotificationsScheduler {
  private readonly logger = new Logger(PushNotificationsScheduler.name);

  constructor(
    @InjectRepository(Match)
    private readonly matchesRepository: Repository<Match>,
    @InjectRepository(MatchAttendance)
    private readonly matchAttendancesRepository: Repository<MatchAttendance>,
    @InjectRepository(MatchComposition)
    private readonly compositionsRepository: Repository<MatchComposition>,
    @InjectRepository(MatchMotmVote)
    private readonly motmVotesRepository: Repository<MatchMotmVote>,
    @InjectRepository(MatchDefenseBossVote)
    private readonly defenseBossVotesRepository: Repository<MatchDefenseBossVote>,
    @InjectRepository(TrainingSession)
    private readonly sessionsRepository: Repository<TrainingSession>,
    @InjectRepository(Attendance)
    private readonly attendancesRepository: Repository<Attendance>,
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,
    @InjectRepository(AttendancePollReminder)
    private readonly pollRemindersRepository: Repository<AttendancePollReminder>,
    @InjectRepository(CoachPlayerRating)
    private readonly coachRatingsRepository: Repository<CoachPlayerRating>,
    private readonly pushNotificationsService: PushNotificationsService,
  ) {}

  /** Role === PLAYER or a playing coach — matches the frontend's isRosterPlayer, i.e.
   * everyone actually expected to answer a presence poll. */
  private async findRosterPlayers(): Promise<User[]> {
    return this.usersRepository.find({
      where: [
        { role: UserRole.PLAYER, status: UserStatus.ACTIVE },
        { isPlayingCoach: true, status: UserStatus.ACTIVE },
      ],
    });
  }

  @Cron('0 0 9,21 * * *', { timeZone: 'Europe/Paris' })
  async handleMissingResultReminders() {
    const today = parisToday();
    const matches = await this.matchesRepository.find({
      where: {
        date: LessThan(today),
        status: MatchStatus.SCHEDULED,
        resultReminderSentAt: IsNull(),
      },
    });

    for (const match of matches) {
      try {
        await this.pushNotificationsService.sendToCoaches({
          title: 'Résultat manquant',
          category: NotificationCategory.COACH,
          body: `Le résultat du match contre ${match.opponent} du ${match.date} n'a pas encore été saisi.`,
          url: `/matches/${match.id}`,
        });
        match.resultReminderSentAt = new Date();
        await this.matchesRepository.save(match);
      } catch (error) {
        this.logger.warn(
          `Échec du rappel de résultat manquant pour le match ${match.id}: ${error instanceof Error ? error.message : error}`,
        );
      }
    }
  }

  @Cron('0 */15 * * * *', { timeZone: 'Europe/Paris' })
  async handleMissingAttendanceReminders() {
    const now = new Date();
    const today = parisToday();
    const candidateSessions = await this.sessionsRepository.find({
      where: {
        date: LessThanOrEqual(today),
        cancelled: false,
        attendanceReminderSentAt: IsNull(),
      },
    });

    for (const session of candidateSessions) {
      const sessionEnd = parisWallTimeToDate(session.date, session.endTime);
      if (sessionEnd.getTime() > now.getTime()) continue;

      try {
        const validatedCount = await this.attendancesRepository.count({
          where: { trainingSessionId: session.id, actualStatus: Not(IsNull()) },
        });
        if (validatedCount === 0) {
          await this.pushNotificationsService.sendToCoaches({
            title: 'Pointage à faire',
            category: NotificationCategory.COACH,
            body: `Le pointage réel ${ofSession(session.kind)} du ${session.date} n'a pas encore été fait.`,
            url: '/trainings',
          });
        }
        session.attendanceReminderSentAt = new Date();
        await this.sessionsRepository.save(session);
      } catch (error) {
        this.logger.warn(
          `Échec du rappel de pointage manquant pour la séance ${session.id}: ${error instanceof Error ? error.message : error}`,
        );
      }
    }
  }

  /** Nudges anyone who hasn't answered the presence poll once a training is within 3h of
   * kickoff — right before team-generation locks presence in, this is the last realistic
   * chance for a late answer to still count. One-shot per (session, player) via
   * AttendancePollReminder, so it doesn't repeat every 15 minutes inside that 3h window. */
  @Cron('0 */15 * * * *', { timeZone: 'Europe/Paris' })
  async handleTrainingResponseReminders() {
    const now = Date.now();
    const sessions = await this.sessionsRepository.find({ where: { cancelled: false } });

    for (const session of sessions) {
      const diffMinutes = (parisWallTimeToDate(session.date, session.startTime).getTime() - now) / 60000;
      if (diffMinutes <= 0 || diffMinutes > 180) continue;

      try {
        const [roster, responses, reminded] = await Promise.all([
          this.findRosterPlayers(),
          this.attendancesRepository.find({ where: { trainingSessionId: session.id } }),
          this.pollRemindersRepository.find({
            where: { kind: PollReminderKind.TRAINING, targetId: session.id },
          }),
        ]);
        const respondedIds = new Set(responses.map((a) => a.userId));
        const remindedIds = new Set(reminded.map((r) => r.userId));
        const targets = roster.filter((u) => !respondedIds.has(u.id) && !remindedIds.has(u.id));
        if (targets.length === 0) continue;

        await this.pushNotificationsService.sendToUsers(
          targets.map((u) => u.id),
          {
            title: 'Présence à confirmer',
            category: NotificationCategory.ATTENDANCE_REMINDERS,
            body: `Tu n'as pas encore répondu pour ${sessionNoun(session.kind)} du ${session.date} — les équipes vont bientôt être tirées.`,
            url: `/trainings?session=${session.id}`,
          },
        );
        await this.pollRemindersRepository.save(
          targets.map((u) =>
            this.pollRemindersRepository.create({
              kind: PollReminderKind.TRAINING,
              targetId: session.id,
              userId: u.id,
            }),
          ),
        );
      } catch (error) {
        this.logger.warn(
          `Échec du rappel de présence pour la séance ${session.id}: ${error instanceof Error ? error.message : error}`,
        );
      }
    }
  }

  /** Same idea as handleTrainingResponseReminders, one day out from a match instead of 3h
   * out from a training — checked at the same twice-daily cadence as the missing-result
   * reminder, since it only depends on the date, not the exact time. */
  @Cron('0 0 9,21 * * *', { timeZone: 'Europe/Paris' })
  async handleMatchResponseReminders() {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const tomorrowKey = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(tomorrow);

    const matches = await this.matchesRepository.find({
      where: { date: tomorrowKey, status: MatchStatus.SCHEDULED },
    });

    for (const match of matches) {
      try {
        const [roster, responses, reminded] = await Promise.all([
          this.findRosterPlayers(),
          this.matchAttendancesRepository.find({ where: { matchId: match.id } }),
          this.pollRemindersRepository.find({
            where: { kind: PollReminderKind.MATCH, targetId: match.id },
          }),
        ]);
        const respondedIds = new Set(responses.map((a) => a.userId));
        const remindedIds = new Set(reminded.map((r) => r.userId));
        const targets = roster.filter((u) => !respondedIds.has(u.id) && !remindedIds.has(u.id));
        if (targets.length === 0) continue;

        await this.pushNotificationsService.sendToUsers(
          targets.map((u) => u.id),
          {
            title: 'Présence à confirmer',
            category: NotificationCategory.ATTENDANCE_REMINDERS,
            body: `Tu n'as pas encore répondu pour le match contre ${match.opponent} demain.`,
            url: `/matches/${match.id}`,
          },
        );
        await this.pollRemindersRepository.save(
          targets.map((u) =>
            this.pollRemindersRepository.create({
              kind: PollReminderKind.MATCH,
              targetId: match.id,
              userId: u.id,
            }),
          ),
        );
      } catch (error) {
        this.logger.warn(
          `Échec du rappel de présence pour le match ${match.id}: ${error instanceof Error ? error.message : error}`,
        );
      }
    }
  }

  /** MOTM/patron de la défense reveal is computed live from votes (see motm-utils.ts), not
   * stored — this polls for the transition to revealed and fires a one-shot "come see the
   * result" push per match, tracked on Match itself since it's a single broadcast to the
   * whole composition rather than a per-player thing.
   *
   * Exactly once per vote, whatever overlaps: the markers are claimed under a row lock
   * BEFORE anything is sent (see claimRevealNotifications), so only the caller that actually
   * set one sends — an overlapping run (a tick still stuck on a slow push service when the
   * next one starts, a restart mid-send) finds it already claimed and stays quiet. The flip
   * side: a send that fails after the claim isn't retried (at most once, never twice).
   * And when both votes come out in the same pass — the usual case, everyone votes for both
   * at once — players get one combined push instead of two near-identical ones. */
  @Cron('0 */15 * * * *', { timeZone: 'Europe/Paris' })
  async handleVoteRevealedNotifications() {
    const candidates = await this.matchesRepository.find({
      where: [
        { status: MatchStatus.PLAYED, motmRevealedNotifiedAt: IsNull() },
        { status: MatchStatus.PLAYED, defenseBossRevealedNotifiedAt: IsNull() },
      ],
    });

    for (const match of candidates) {
      try {
        const composition = await this.compositionsRepository.find({ where: { matchId: match.id } });
        const totalPlayers = composition.filter((c) => c.userId).length;
        const recipientIds = [
          ...new Set(composition.map((c) => c.userId).filter((id): id is string => !!id)),
        ];

        const motmDue =
          !match.motmRevealedNotifiedAt &&
          isMotmRevealed(await this.motmVotesRepository.find({ where: { matchId: match.id } }), totalPlayers);
        const defenseBossDue =
          !match.defenseBossRevealedNotifiedAt &&
          isMotmRevealed(
            await this.defenseBossVotesRepository.find({ where: { matchId: match.id } }),
            totalPlayers,
          );
        if (!motmDue && !defenseBossDue) continue;

        const { motm, defenseBoss } = await this.claimRevealNotifications(match.id, motmDue, defenseBossDue);

        if (motm && defenseBoss) {
          await this.pushNotificationsService.sendToUsers(recipientIds, {
            title: 'Homme du match et patron de la défense révélés',
            category: NotificationCategory.MATCH_RESULTS,
            body: `Les résultats des votes homme du match et patron de la défense contre ${match.opponent} sont disponibles.`,
            url: `/matches/${match.id}`,
          });
        } else if (motm) {
          await this.pushNotificationsService.sendToUsers(recipientIds, {
            title: 'Homme du match révélé',
            category: NotificationCategory.MATCH_RESULTS,
            body: `Le résultat du vote homme du match contre ${match.opponent} est disponible.`,
            url: `/matches/${match.id}`,
          });
        } else if (defenseBoss) {
          await this.pushNotificationsService.sendToUsers(recipientIds, {
            title: 'Patron de la défense révélé',
            category: NotificationCategory.MATCH_RESULTS,
            body: `Le résultat du vote patron de la défense contre ${match.opponent} est disponible.`,
            url: `/matches/${match.id}`,
          });
        }
      } catch (error) {
        this.logger.warn(
          `Échec de la notification de révélation de vote pour le match ${match.id}: ${error instanceof Error ? error.message : error}`,
        );
      }
    }
  }

  /** Sets whichever of the two markers are due and still empty, and reports which ones THIS
   * call set — only those get announced. Both are claimed together under one row lock: a
   * plain read-then-save let two overlapping runs both see a marker still empty and both
   * send, and claiming them one by one could split a combined reveal across two runs (one
   * winning MOTM, the other the defense boss) and send two pushes after all. Also a targeted
   * write of just these columns, unlike the old save(match) of the whole row loaded at the
   * start of the pass, which could write stale values back over a coach's concurrent edit. */
  private claimRevealNotifications(
    matchId: string,
    motmDue: boolean,
    defenseBossDue: boolean,
  ): Promise<{ motm: boolean; defenseBoss: boolean }> {
    return this.matchesRepository.manager.transaction(async (manager) => {
      const current = await manager.findOne(Match, {
        where: { id: matchId },
        lock: { mode: 'pessimistic_write' },
      });
      const motm = motmDue && !!current && !current.motmRevealedNotifiedAt;
      const defenseBoss = defenseBossDue && !!current && !current.defenseBossRevealedNotifiedAt;
      if (motm || defenseBoss) {
        const now = new Date();
        await manager.update(
          Match,
          { id: matchId },
          {
            ...(motm && { motmRevealedNotifiedAt: now }),
            ...(defenseBoss && { defenseBossRevealedNotifiedAt: now }),
          },
        );
      }
      return { motm, defenseBoss };
    });
  }

  /** Once a day, notifies every other active member when it's someone's birthday, so the
   * whole club can wish them well — not just their teammates for a given match/session. */
  @Cron('0 0 9 * * *', { timeZone: 'Europe/Paris' })
  async handleBirthdayReminders() {
    const today = parisToday();
    const monthDay = today.slice(5, 10);
    const activeUsers = await this.usersRepository.find({ where: { status: UserStatus.ACTIVE } });
    const birthdayUsers = activeUsers.filter(
      (u) => u.birthDate?.slice(5, 10) === monthDay && u.lastBirthdayReminderSentOn !== today,
    );
    if (birthdayUsers.length === 0) return;

    for (const birthdayUser of birthdayUsers) {
      try {
        const recipientIds = activeUsers.filter((u) => u.id !== birthdayUser.id).map((u) => u.id);
        await this.pushNotificationsService.sendToUsers(recipientIds, {
          title: "🎂 C'est un anniversaire !",
          category: NotificationCategory.BIRTHDAYS,
          body: `${birthdayUser.firstName} ${birthdayUser.lastName} fête son anniversaire aujourd'hui — pense à lui souhaiter !`,
          url: '/',
        });
        birthdayUser.lastBirthdayReminderSentOn = today;
        await this.usersRepository.save(birthdayUser);
      } catch (error) {
        this.logger.warn(
          `Échec du rappel d'anniversaire pour ${birthdayUser.id}: ${error instanceof Error ? error.message : error}`,
        );
      }
    }
  }

  /** Once a day, nudges any coach/admin who still hasn't rated every active player — capped
   * at once every REMINDER_INTERVAL_DAYS so it doesn't nag daily while the same handful of
   * players stay unrated. The new-player case is handled separately and immediately, by
   * PlayerRatingsService.notifyCoachesOfNewPlayer right when an account is approved — this
   * cron only covers the "never got around to finishing" case. */
  @Cron('0 0 9 * * *', { timeZone: 'Europe/Paris' })
  async handlePlayerRatingsReminders() {
    const REMINDER_INTERVAL_DAYS = 7;
    const now = Date.now();

    const [coaches, ratablePlayers, allRatings] = await Promise.all([
      this.usersRepository.find({ where: { role: UserRole.COACH, status: UserStatus.ACTIVE } }),
      this.usersRepository.find({
        where: [
          { role: UserRole.PLAYER, status: UserStatus.ACTIVE },
          { isPlayingCoach: true, status: UserStatus.ACTIVE },
        ],
      }),
      this.coachRatingsRepository.find(),
    ]);
    if (coaches.length === 0 || ratablePlayers.length === 0) return;

    const ratedIdsByCoach = new Map<string, Set<string>>();
    for (const r of allRatings) {
      const set = ratedIdsByCoach.get(r.coachId) ?? new Set<string>();
      set.add(r.playerId);
      ratedIdsByCoach.set(r.coachId, set);
    }

    for (const coach of coaches) {
      const targetIds = ratablePlayers.map((p) => p.id).filter((id) => id !== coach.id);
      const rated = ratedIdsByCoach.get(coach.id) ?? new Set<string>();
      const missing = targetIds.filter((id) => !rated.has(id)).length;
      if (missing === 0) continue;

      const daysSinceLastReminder = coach.playerRatingsReminderSentAt
        ? (now - coach.playerRatingsReminderSentAt.getTime()) / 86_400_000
        : Infinity;
      if (daysSinceLastReminder < REMINDER_INTERVAL_DAYS) continue;

      try {
        await this.pushNotificationsService.sendToUsers([coach.id], {
          title: `${missing} joueur${missing > 1 ? 's' : ''} à noter`,
          category: NotificationCategory.COACH,
          body: `Tu as encore ${missing} joueur${missing > 1 ? 's' : ''} à noter. Ça prend quelques minutes.`,
          url: '/player-ratings',
        });
        coach.playerRatingsReminderSentAt = new Date();
        await this.usersRepository.save(coach);
      } catch (error) {
        this.logger.warn(
          `Échec du rappel de notation des joueurs pour ${coach.id}: ${error instanceof Error ? error.message : error}`,
        );
      }
    }
  }
}
