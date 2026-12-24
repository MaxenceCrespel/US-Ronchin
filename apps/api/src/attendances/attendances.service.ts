import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import { Attendance, AttendanceStatus } from './entities/attendance.entity';
import { AttendanceGuest } from './entities/attendance-guest.entity';
import { AttendanceStatusChange } from './entities/attendance-status-change.entity';
import { TrainingSession } from '../trainings/entities/training-session.entity';
import { TrainingTeamAssignment } from '../team-balancing/entities/training-team-assignment.entity';
import { PlayerSubPosition, User } from '../users/entities/user.entity';
import { BAND_BY_SUBPOSITION } from '../team-balancing/bands';
import { PlayerSeparationRule } from '../users/entities/player-separation-rule.entity';
import { SessionLockService } from '../trainings/session-lock.service';
import {
  assignmentLevels,
  pickRebalanceMove,
  pickRebalanceSwap,
  pickTeamForNewcomer,
  separatedPartnersOf,
  teamsForNewcomer,
} from '../team-balancing/team-placement';
import { StatsService } from '../stats/stats.service';
import {
  guestLabelFor,
  isEffectivelyPresent,
  orderedGuests,
  pickNextWaitlisted,
  pickRowToLoseAGuest,
  priorityRank,
} from './attendance-cap';
import { parisWallTimeToDate } from '../common/utils/paris-time';

/** Level assumed for the team tie-breaks when nobody in the session has a known one. */
const DEFAULT_LEVEL = 50;

export interface GuestNameInput {
  firstName: string;
  lastName?: string;
  position?: PlayerSubPosition;
}

/** Headcount one row currently holds against the cap — the player's own confirmed slot
 * (only while PRESENT) plus however many of their guests are confirmed. Guests count
 * regardless of the inviter's own status (see team-balancing: a guest can still show up
 * even if the inviter ends up absent), so this is the one place both concerns are unified. */
type HeadcountRow = Pick<Attendance, 'status' | 'confirmed' | 'confirmedGuestCount'> & {
  actualStatus?: AttendanceStatus | null;
};

/** Whether the player's own place counts against the cap: a confirmed PRESENT — unless the
 * coach has since marked them absent for real (taking them off a team does exactly that),
 * which gives the place back. */
function holdsPlace(a: Pick<HeadcountRow, 'status' | 'confirmed' | 'actualStatus'>): boolean {
  return (
    a.status === AttendanceStatus.PRESENT &&
    a.confirmed &&
    a.actualStatus !== AttendanceStatus.ABSENT
  );
}

function headcount(a: HeadcountRow): number {
  return (holdsPlace(a) ? 1 : 0) + a.confirmedGuestCount;
}

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class AttendancesService {
  constructor(
    @InjectRepository(Attendance)
    private readonly attendancesRepository: Repository<Attendance>,
    @InjectRepository(AttendanceGuest)
    private readonly attendanceGuestsRepository: Repository<AttendanceGuest>,
    @InjectRepository(AttendanceStatusChange)
    private readonly statusChangesRepository: Repository<AttendanceStatusChange>,
    @InjectRepository(TrainingSession)
    private readonly sessionsRepository: Repository<TrainingSession>,
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,
    @InjectRepository(TrainingTeamAssignment)
    private readonly assignmentsRepository: Repository<TrainingTeamAssignment>,
    @InjectRepository(PlayerSeparationRule)
    private readonly separationRulesRepository: Repository<PlayerSeparationRule>,
    private readonly lock: SessionLockService,
    private readonly statsService: StatsService,
  ) {}

  /** The same service, bound to a transaction: every repository goes through `manager`, so
   * everything done through the returned instance commits or rolls back together (see
   * SessionLockService). Its private methods never lock again — only the public entry points
   * below do, once. */
  private within(manager: EntityManager): AttendancesService {
    return new AttendancesService(
      manager.getRepository(Attendance),
      manager.getRepository(AttendanceGuest),
      manager.getRepository(AttendanceStatusChange),
      manager.getRepository(TrainingSession),
      manager.getRepository(User),
      manager.getRepository(TrainingTeamAssignment),
      manager.getRepository(PlayerSeparationRule),
      this.lock,
      this.statsService,
    );
  }

  /** Whether anything at all is recorded against a session — an answer from a player, or a
   * team slot. Used before retiring a session that fell off its training's schedule. */
  async sessionHasActivity(sessionId: string): Promise<boolean> {
    const [answers, slots] = await Promise.all([
      this.attendancesRepository.count({ where: { trainingSessionId: sessionId } }),
      this.assignmentsRepository.count({ where: { trainingSessionId: sessionId } }),
    ]);
    return answers + slots > 0;
  }

  findBySession(trainingSessionId: string): Promise<Attendance[]> {
    return this.attendancesRepository.find({
      where: { trainingSessionId },
      relations: { user: true, guests: true },
    });
  }

  /** Chronological trail of every declared-status change for a session — see
   * AttendanceStatusChange. Coach-only, for clearing up a "I never touched it" dispute. */
  findStatusHistory(trainingSessionId: string): Promise<AttendanceStatusChange[]> {
    return this.statusChangesRepository.find({
      where: { trainingSessionId },
      relations: { user: true, changer: true },
      order: { createdAt: 'ASC' },
    });
  }

  setAttendance(
    trainingSessionId: string,
    userId: string,
    status: AttendanceStatus,
    guests: GuestNameInput[] = [],
    bypassLock = false,
    changedBy: string = userId,
  ): Promise<Attendance> {
    return this.lock.run(trainingSessionId, (manager) =>
      this.within(manager).applyAttendance(
        trainingSessionId,
        userId,
        status,
        guests,
        bypassLock,
        changedBy,
      ),
    );
  }

  private async applyAttendance(
    trainingSessionId: string,
    userId: string,
    status: AttendanceStatus,
    guests: GuestNameInput[] = [],
    // Coach-only correction (see coachSetAttendance below) — a mistaken declaration ("said
    // Present, isn't coming") needs fixing regardless of the lock, since the whole point is
    // to fix it before regenerating teams. A player editing their own answer never sets this.
    bypassLock = false,
    // Who actually performed this change — the player themselves by default, or the coach's
    // id when called via setForPlayer. Logged on the history row (see AttendanceStatusChange)
    // so a disputed change can be traced back to who really made it.
    changedBy: string = userId,
  ): Promise<Attendance> {
    const session = await this.sessionsRepository.findOne({
      where: { id: trainingSessionId },
      relations: { training: true },
    });
    if (!session) {
      throw new NotFoundException('Séance introuvable');
    }

    let attendance = await this.attendancesRepository.findOne({
      where: { trainingSessionId, userId },
    });

    if (session.cancelled) {
      throw new BadRequestException('Cet entraînement est annulé');
    }
    // Taken before anything below can touch the teams: a guest dropped from the list, a
    // lower-ranked player bumped to the waitlist, or someone promoted from it all change the
    // lineup just as much as this player's own answer does.
    const lineupBefore = await this.lineupSignature(trainingSessionId);

    // Locked once the session starts. Teams are auto-generated earlier (1h30 before), but a
    // late declaration still has to work: a player turning PRESENT after that is placed on a
    // team (or waitlisted if the cap is full) by syncTeamMembership below, and turning
    // ABSENT/INCERTAIN takes them back off it — so nothing here needs the status frozen
    // ahead of kickoff. A +1 is still allowed past the lock as long as the status itself
    // isn't changing.
    // Paris wall time, not the server's: the API runs in UTC, where a naive
    // `new Date('…T20:30:00')` is 20:30 UTC — an hour (winter) or two (summer) after the real
    // kickoff, which let players keep changing their answer well into the session.
    const lockAt = parisWallTimeToDate(session.date, session.startTime).getTime();
    // Once the session is over nothing about who came may change any more — not even a guest
    // list, which the lock above deliberately leaves open while it's under way (a friend
    // turning up late): the teams, the pointage and the ranking are built on it.
    const startsAt = parisWallTimeToDate(session.date, session.startTime).getTime();
    let endsAt = parisWallTimeToDate(session.date, session.endTime).getTime();
    if (endsAt <= startsAt) endsAt += ONE_DAY_MS;
    if (!bypassLock && Date.now() >= endsAt) {
      throw new BadRequestException("L'entraînement est terminé, tu ne peux plus modifier ta réponse");
    }
    const statusChanged = !attendance || attendance.status !== status;
    if (!bypassLock && Date.now() >= lockAt && statusChanged) {
      throw new BadRequestException(
        "L'entraînement a commencé, tu ne peux plus modifier ta présence",
      );
    }

    // Captured before this row is mutated — used below to log what actually changed (see
    // AttendanceStatusChange) and to decide whether the player's own slot is up for
    // re-evaluation (sticky: only on a genuine new PRESENT arrival, see below).
    const previousStatus = attendance?.status ?? null;
    const previousConfirmed = attendance?.confirmed ?? true;
    const previousConfirmedGuestCount = attendance?.confirmedGuestCount ?? 0;
    const previousActualStatus = attendance?.actualStatus ?? null;
    const wasConfirmedPresent = previousStatus === AttendanceStatus.PRESENT && previousConfirmed;

    if (!attendance) {
      attendance = this.attendancesRepository.create({
        trainingSessionId,
        userId,
        status,
        guestCount: guests.length,
        respondedAt: new Date(),
      });
    } else {
      // respondedAt is the player's place in the queue (waitlist order, who is bumped first),
      // so only an actual change of answer moves it — re-submitting the same PRESENT (to add a
      // guest, say) must not send a waitlisted player to the back of the line.
      if (attendance.status !== status) attendance.respondedAt = new Date();
      attendance.status = status;
      attendance.guestCount = guests.length;
    }

    // Headcount allocation against the cap — the player's own slot (sticky: decided once,
    // on a genuine new PRESENT arrival, never re-evaluated by re-declaring) plus this row's
    // guest slots (recomputed on every call, since a guest list is freshly redeclared each
    // time). Both draw from the SAME pool — a confirmed player couldn't otherwise blow past
    // the cap by piling on guests. Cap enforcement never blocks the write itself, only these
    // flags — see the entity doc.
    const cap = session.maxPresentPlayersOverride ?? session.training?.maxPresentPlayers ?? null;
    if (cap == null) {
      if (status !== AttendanceStatus.PRESENT) {
        attendance.confirmed = true;
      } else if (!wasConfirmedPresent) {
        attendance.confirmed = true;
      }
      attendance.confirmedGuestCount = guests.length;
    } else {
      const others = await this.attendancesRepository.find({
        where: { trainingSessionId },
        relations: { user: true, guests: true },
      });
      let otherHeadcount = others
        .filter((a) => a.userId !== userId)
        .reduce((sum, a) => sum + headcount(a), 0);

      if (status !== AttendanceStatus.PRESENT) {
        attendance.confirmed = true;
      } else if (!wasConfirmedPresent) {
        if (otherHeadcount < cap) {
          attendance.confirmed = true;
        } else {
          // Full. A confirmed GUEST always gives way first: a player with an account outranks
          // any guest, whoever brought them (see pickRowToLoseAGuest) — so if a guest holds a
          // place, that's the one the arriving player takes, without touching any player.
          if (await this.evictGuest(trainingSessionId, others, userId)) {
            otherHeadcount -= 1;
            attendance.confirmed = true;
          } else {
            // No guest to bump — an arriving player who outranks the lowest-priority
            // confirmed player still bumps them back to the waitlist instead of joining it
            // themselves (see evictLowerPriority) — not just "licensed bumps non-licensed"
            // but the full 3-tier priority (licensed, then seniority bracket). Two players of
            // equal rank fighting over the same last slot still just waitlists the later one.
            const arrivingUser = await this.usersRepository.findOne({ where: { id: userId } });
            const evicted = arrivingUser
              ? await this.evictLowerPriority(trainingSessionId, others, userId, arrivingUser)
              : null;
            if (evicted) {
              otherHeadcount -= evicted.freedHeadcount;
              attendance.confirmed = true;
            } else {
              attendance.confirmed = false;
            }
          }
        }
      }
      const selfSlot = holdsPlace({
        status,
        confirmed: attendance.confirmed,
        actualStatus: attendance.actualStatus,
      })
        ? 1
        : 0;
      const remainingForGuests = cap - otherHeadcount - selfSlot;
      attendance.confirmedGuestCount = Math.max(0, Math.min(guests.length, remainingForGuests));
    }

    attendance = await this.attendancesRepository.save(attendance);

    await this.statusChangesRepository.save(
      this.statusChangesRepository.create({
        trainingSessionId,
        userId,
        changedBy,
        previousStatus,
        newStatus: attendance.status!,
        previousConfirmed,
        newConfirmed: attendance.confirmed,
        previousConfirmedGuestCount,
        newConfirmedGuestCount: attendance.confirmedGuestCount,
      }),
    );

    await this.persistGuests(attendance, guests);

    if (cap != null) {
      const freed =
        headcount({
          status: previousStatus,
          confirmed: previousConfirmed,
          confirmedGuestCount: previousConfirmedGuestCount,
          actualStatus: previousActualStatus,
        }) - headcount(attendance);
      if (freed > 0) {
        await this.promoteWaitlist(trainingSessionId, cap);
      }
    }

    await this.syncTeamMembership(trainingSessionId, userId, attendance);
    await this.syncGuestTeamMembership(trainingSessionId, attendance);
    // Only while the teams are still a plan: once the session has started they are what was
    // actually played (pointage, score, ranking), and only the coach moves anyone. And only
    // when this answer actually changed who is on the teams — never reshuffling on its own a
    // split nobody touched.
    if (Date.now() < lockAt && (await this.lineupSignature(trainingSessionId)) !== lineupBefore) {
      await this.rebalanceTeams(trainingSessionId);
    }

    return attendance;
  }

  /** Writes the declared guest list WITHOUT recreating the rows: a guest who is still in the
   * list keeps their id (matched by name), so the team slot that points at them (see
   * TrainingTeamAssignment.attendanceGuestId) stays valid. Wiping and re-inserting the whole
   * list on every save gave every guest a new id each time, orphaning their team slot — and
   * removing them later from the teams screen then freed nothing. A guest dropped from the
   * list loses their team slot with them. */
  private async persistGuests(attendance: Attendance, incoming: GuestNameInput[]): Promise<void> {
    const nameKey = (g: { firstName: string; lastName?: string | null }) =>
      `${g.firstName.trim().toLowerCase()}|${(g.lastName ?? '').trim().toLowerCase()}`;
    const existing = orderedGuests({
      guests: await this.attendanceGuestsRepository.find({ where: { attendanceId: attendance.id } }),
    });
    const unmatched = new Map<string, AttendanceGuest[]>();
    for (const g of existing) unmatched.set(nameKey(g), [...(unmatched.get(nameKey(g)) ?? []), g]);

    const toSave = incoming.map((g, index) => {
      const match = unmatched.get(nameKey(g))?.shift();
      if (!match) {
        return this.attendanceGuestsRepository.create({
          attendanceId: attendance.id,
          firstName: g.firstName,
          lastName: g.lastName ?? null,
          position: g.position ?? null,
          sortOrder: index,
        });
      }
      match.firstName = g.firstName;
      match.lastName = g.lastName ?? null;
      // The client re-sends names only for guests already on the list — absent means
      // "unchanged", not "no position".
      if (g.position !== undefined) match.position = g.position;
      match.sortOrder = index;
      return match;
    });

    const removed = [...unmatched.values()].flat();
    if (removed.length > 0) {
      const removedIds = removed.map((g) => g.id);
      await this.attendanceGuestsRepository.delete(removedIds);
      await this.assignmentsRepository.delete({
        trainingSessionId: attendance.trainingSessionId,
        attendanceGuestId: In(removedIds),
      });
    }
    attendance.guests = toSave.length > 0 ? await this.attendanceGuestsRepository.save(toSave) : [];
  }

  /** Keeps the team split in step with a declared status once teams exist for the session.
   * Effectively present — a confirmed PRESENT (not waitlisted), or the coach's pointage réel
   * when there is one, exactly as generateTeams reads it — and not yet on a team: placed on
   * whichever team is currently smallest. No longer effectively present (turned ABSENT /
   * INCERTAIN, or bumped to the waitlist): their slot is taken off the team, which the
   * waitlist promotion that follows can then hand to the next person. No-op when no teams
   * exist yet. */
  private async syncTeamMembership(
    trainingSessionId: string,
    userId: string,
    attendance: Pick<Attendance, 'status' | 'confirmed' | 'actualStatus'>,
  ): Promise<void> {
    if (!isEffectivelyPresent(attendance)) {
      await this.assignmentsRepository.delete({ trainingSessionId, userId });
      return;
    }

    const existingAssignments = await this.assignmentsRepository.find({
      where: { trainingSessionId },
    });
    if (existingAssignments.length === 0) return;
    if (existingAssignments.some((a) => a.userId === userId)) return;

    const teamCount = Math.max(2, Math.max(...existingAssignments.map((a) => a.teamIndex)) + 1);
    const partners = separatedPartnersOf(userId, await this.separationRulesRepository.find());
    const levels = await this.levelsOf(existingAssignments);
    const teamIndex = teamsForNewcomer(existingAssignments, teamCount, partners, (a) => levels.get(a.id)!);

    await this.assignmentsRepository.save(
      this.assignmentsRepository.create({
        trainingSessionId,
        userId,
        guestLabel: null,
        teamIndex,
      }),
    );
  }

  /** Called by TrainingsService whenever a session's effective cap might have just gone up
   * — raising the training template's maxPresentPlayers, or setting a higher per-session
   * override, never touches any Attendance row on its own, so anyone already waitlisted
   * stayed waitlisted even though there's now room. Promotes as many as now fit, same
   * priority as a slot freeing up naturally (see promoteWaitlist) — and everyone left on the
   * waitlist when the cap is removed altogether. No-op when nothing changed. */
  syncCapPromotions(trainingSessionId: string): Promise<void> {
    return this.lock.run(trainingSessionId, (manager) =>
      this.within(manager).promoteForSession(trainingSessionId),
    );
  }

  private async promoteForSession(trainingSessionId: string): Promise<void> {
    const session = await this.sessionsRepository.findOne({
      where: { id: trainingSessionId },
      relations: { training: true },
    });
    if (!session) return;
    const cap = session.maxPresentPlayersOverride ?? session.training?.maxPresentPlayers ?? null;
    // No cap any more is just "room for everyone": same promotion with an unlimited ceiling,
    // so removing the limit clears the waitlist instead of leaving people stuck behind a cap
    // that no longer exists.
    const lineupBefore = await this.lineupSignature(trainingSessionId);
    await this.promoteWaitlist(trainingSessionId, cap ?? Number.POSITIVE_INFINITY);
    const lockAt = parisWallTimeToDate(session.date, session.startTime).getTime();
    if (Date.now() < lockAt && (await this.lineupSignature(trainingSessionId)) !== lineupBefore) {
      await this.rebalanceTeams(trainingSessionId);
    }
  }

  /** Headcount just freed up — fills it as far as it goes, one unit of demand at a time:
   * first any waitlisted PLAYER (licensed, then longest-waiting — see pickNextWaitlisted),
   * one place each and WITHOUT their guests; only once no waitlisted player is left does the
   * remaining room go to unmet guest demand (oldest declaration first). A guest ranks below
   * every player with an account (see pickRowToLoseAGuest), so no guest gets a place while a
   * player is still waiting — not even the guest of the very player being promoted.
   * Nobody "did" any of this — it's a side effect of someone else's headcount shrinking — so
   * changedBy is always the promoted row's own userId. */
  private async promoteWaitlist(trainingSessionId: string, cap: number): Promise<void> {
    for (;;) {
      // Not filtered to status: PRESENT — a guest counts against the cap regardless of
      // whether the inviting player themselves ends up Absent/Incertain (see headcount() and
      // Attendance.confirmedGuestCount's own doc comment), so an Absent row with unpromoted
      // guests still needs to be visible here, or the room they'd fit in silently vanishes.
      const rows = await this.attendancesRepository.find({
        where: { trainingSessionId },
        relations: { user: true, guests: true },
      });
      const used = rows.reduce((sum, a) => sum + headcount(a), 0);
      const room = cap - used;
      if (room <= 0) return;

      // Safe against the wider row set above: setAttendance always forces confirmed=true
      // for any non-PRESENT status, so only a genuinely waitlisted PRESENT row ever has
      // confirmed=false — an Absent/Incertain row never ends up in here.
      const waitlisted = rows.filter((a) => !a.confirmed);
      const nextPlayer = pickNextWaitlisted(waitlisted);
      if (nextPlayer) {
        const previousConfirmed = nextPlayer.confirmed;
        const previousConfirmedGuestCount = nextPlayer.confirmedGuestCount;
        nextPlayer.confirmed = true;
        await this.attendancesRepository.save(nextPlayer);
        await this.statusChangesRepository.save(
          this.statusChangesRepository.create({
            trainingSessionId,
            userId: nextPlayer.userId,
            changedBy: nextPlayer.userId,
            previousStatus: AttendanceStatus.PRESENT,
            newStatus: AttendanceStatus.PRESENT,
            previousConfirmed,
            newConfirmed: true,
            previousConfirmedGuestCount,
            newConfirmedGuestCount: nextPlayer.confirmedGuestCount,
          }),
        );
        await this.syncTeamMembership(trainingSessionId, nextPlayer.userId, nextPlayer);
        continue;
      }

      const withShortfall = rows
        .filter((a) => a.confirmed && a.guestCount > a.confirmedGuestCount)
        .sort((a, b) => a.respondedAt.getTime() - b.respondedAt.getTime());
      const next = withShortfall[0];
      if (!next) return;
      const previousConfirmedGuestCount = next.confirmedGuestCount;
      next.confirmedGuestCount = Math.min(next.guestCount, previousConfirmedGuestCount + room);
      await this.attendancesRepository.save(next);
      await this.statusChangesRepository.save(
        this.statusChangesRepository.create({
          trainingSessionId,
          userId: next.userId,
          changedBy: next.userId,
          // The bringer's own status here isn't necessarily PRESENT any more (that's the
          // whole point of the fix above) — only their guest count is changing, so log
          // their real, unchanged status rather than assuming PRESENT.
          previousStatus: next.status!,
          newStatus: next.status!,
          previousConfirmed: true,
          newConfirmed: true,
          previousConfirmedGuestCount,
          newConfirmedGuestCount: next.confirmedGuestCount,
        }),
      );
      await this.syncGuestTeamMembership(trainingSessionId, next);
    }
  }

  /** Level of each assignment for the team tie-breaks (see assignmentLevels). */
  private async levelsOf(assignments: { id: string; userId: string | null }[]): Promise<Map<string, number>> {
    return assignmentLevels(assignments, await this.trainingLevels(), DEFAULT_LEVEL);
  }

  /** Training level per player. getPlayerStats() goes over every session, so it runs at most
   * once per request: each request works on its own instance (see within), and the levels it
   * needs don't change while it runs. */
  private trainingLevelsOnce: Promise<Map<string, number>> | null = null;
  private trainingLevels(): Promise<Map<string, number>> {
    this.trainingLevelsOnce ??= this.statsService
      .getPlayerStats()
      .then((stats) => new Map(stats.map((p) => [p.userId, p.trainingLevel])));
    return this.trainingLevelsOnce;
  }

  /** Who is on which team, as one comparable string — to tell whether an answer changed the teams. */
  private async lineupSignature(trainingSessionId: string): Promise<string> {
    const assignments = await this.assignmentsRepository.find({ where: { trainingSessionId } });
    return assignments
      .map((a) => `${a.id}:${a.teamIndex}`)
      .sort()
      .join(',');
  }

  /** After the teams changed: first the headcounts are brought back within one player by moving
   * as few people as possible (see pickRebalanceMove) — a drop-out no longer leaves 6 against 4;
   * then, if the averages are still clearly apart (a strong late arrival who had to join the
   * stronger side), one swap of two players of the same line evens them out (see
   * pickRebalanceSwap). No-op when no teams exist or they are already balanced. */
  private async rebalanceTeams(trainingSessionId: string): Promise<void> {
    const assignments = await this.assignmentsRepository.find({
      where: { trainingSessionId },
      relations: { user: true },
    });
    if (assignments.length === 0) return;
    const teamCount = Math.max(2, Math.max(...assignments.map((a) => a.teamIndex)) + 1);
    const rules = await this.separationRulesRepository.find();
    const levels = await this.levelsOf(assignments);
    const candidate = (a: TrainingTeamAssignment) => ({
      id: a.id,
      userId: a.userId,
      teamIndex: a.teamIndex,
      level: levels.get(a.id)!,
      goalkeeper:
        a.guestPosition === PlayerSubPosition.GOALKEEPER ||
        (a.user?.positions ?? []).includes(PlayerSubPosition.GOALKEEPER),
      joinedAt: a.teamJoinedAt ? new Date(a.teamJoinedAt).getTime() : 0,
    });
    // The line of their main (first-listed) position, the guest's declared one for a guest.
    const bandOf = (a: TrainingTeamAssignment) => {
      const main = a.guestPosition ?? a.user?.positions?.[0];
      return main ? BAND_BY_SUBPOSITION[main] : null;
    };
    // One drop-out opens a gap of two at most, so a single move is the normal case; the bound
    // only guards against a loop on inconsistent data.
    for (let i = 0; i < assignments.length; i++) {
      const move = pickRebalanceMove(assignments.map(candidate), teamCount, rules);
      if (!move) break;
      const moved = assignments.find((a) => a.id === move.id)!;
      moved.teamIndex = move.toTeam;
      moved.teamJoinedAt = new Date();
      await this.assignmentsRepository.save(moved);
    }

    const swap = pickRebalanceSwap(
      assignments.map((a) => ({ ...candidate(a), band: bandOf(a) })),
      teamCount,
      rules,
    );
    if (!swap) return;
    for (const [id, teamIndex] of [
      [swap.a, swap.aToTeam],
      [swap.b, swap.bToTeam],
    ] as const) {
      const swapped = assignments.find((a) => a.id === id)!;
      swapped.teamIndex = teamIndex;
      swapped.teamJoinedAt = new Date();
      await this.assignmentsRepository.save(swapped);
    }
  }

  /** Brings one row's guests in line with the teams, once teams exist: every guest holding a
   * place (the first `confirmedGuestCount` of the declared list) has a team slot, placed on
   * the currently smallest team like a late-arriving player, and a guest who no longer holds
   * one (bumped by an arriving player, waitlisted along with their inviter) loses it. Covers
   * every way that count moves after generation — a waitlist promotion, an eviction, the
   * player editing their own list. A slot is matched to its guest by id; slots from before
   * ids were kept stable carry the id of a row that no longer exists, and are re-linked by
   * label rather than duplicated. No-op when no teams exist yet. */
  private async syncGuestTeamMembership(
    trainingSessionId: string,
    attendance: Pick<Attendance, 'confirmedGuestCount' | 'guests' | 'user'>,
  ): Promise<void> {
    const existingAssignments = await this.assignmentsRepository.find({
      where: { trainingSessionId },
    });
    if (existingAssignments.length === 0) return;

    const guests = orderedGuests(attendance);
    const holding = guests.slice(0, attendance.confirmedGuestCount);
    const holdingIds = new Set(holding.map((g) => g.id));
    const ownIds = new Set(guests.map((g) => g.id));

    const leaving = existingAssignments.filter(
      (a) => a.attendanceGuestId && ownIds.has(a.attendanceGuestId) && !holdingIds.has(a.attendanceGuestId),
    );
    if (leaving.length > 0) {
      await this.assignmentsRepository.delete(leaving.map((a) => a.id));
    }
    const remaining = existingAssignments.filter((a) => !leaving.includes(a));

    const sessionGuestIds = new Set<string>();
    for (const row of await this.attendancesRepository.find({
      where: { trainingSessionId },
      relations: { guests: true },
    })) {
      for (const g of row.guests ?? []) sessionGuestIds.add(g.id);
    }
    const orphans = remaining.filter(
      (a) => a.userId == null && a.attendanceGuestId && !sessionGuestIds.has(a.attendanceGuestId),
    );

    const teamCount = Math.max(2, Math.max(...existingAssignments.map((a) => a.teamIndex)) + 1);
    const teamCounts = new Array(teamCount).fill(0);
    for (const a of remaining) teamCounts[a.teamIndex]++;
    // Levels only matter once a guest actually needs a new slot — most answers place none.
    // A guest has no level of their own: counted at the session's estimate, like anyone unknown.
    let teamLevels: number[] | null = null;
    let guestLevel = 0;
    const NEW_GUEST = 'new-guest';

    for (let i = 0; i < holding.length; i++) {
      const guest = holding[i];
      const label = guestLabelFor(guest, attendance.user?.firstName ?? '', i);
      let slot = remaining.find((a) => a.attendanceGuestId === guest.id);
      if (!slot) {
        const orphanIndex = orphans.findIndex((a) => a.guestLabel === label);
        if (orphanIndex >= 0) slot = orphans.splice(orphanIndex, 1)[0];
      }

      if (slot) {
        if (
          slot.attendanceGuestId !== guest.id ||
          slot.guestLabel !== label ||
          slot.guestPosition !== (guest.position ?? null)
        ) {
          slot.attendanceGuestId = guest.id;
          slot.guestLabel = label;
          slot.guestPosition = guest.position ?? null;
          await this.assignmentsRepository.save(slot);
        }
        continue;
      }

      if (!teamLevels) {
        const levels = await this.levelsOf([...remaining, { id: NEW_GUEST, userId: null }]);
        guestLevel = levels.get(NEW_GUEST)!;
        teamLevels = new Array(teamCount).fill(0);
        for (const a of remaining) teamLevels[a.teamIndex] += levels.get(a.id)!;
      }
      const minTeam = pickTeamForNewcomer(teamCounts, new Set(), teamLevels);
      teamCounts[minTeam]++;
      teamLevels[minTeam] += guestLevel;
      await this.assignmentsRepository.save(
        this.assignmentsRepository.create({
          trainingSessionId,
          userId: null,
          guestLabel: label,
          guestPosition: guest.position ?? null,
          attendanceGuestId: guest.id,
          teamIndex: minTeam,
        }),
      );
    }
  }

  /** A player with an account declaring PRESENT into an already-full cap takes the place of
   * a confirmed guest, if any holds one — guests rank below every player (see
   * pickRowToLoseAGuest), whoever brought them. Takes ONE place: the most recently declared
   * guest goes first, and the row that brought them keeps its own place and its other guests.
   * The row that lost a guest gets a history entry (changedBy the arriving player), same as
   * evictLowerPriority. Returns whether a guest was bumped. */
  private async evictGuest(
    trainingSessionId: string,
    others: Attendance[],
    arrivingUserId: string,
  ): Promise<boolean> {
    const row = pickRowToLoseAGuest(others.filter((a) => a.userId !== arrivingUserId));
    if (!row) return false;

    const previousConfirmedGuestCount = row.confirmedGuestCount;
    row.confirmedGuestCount = previousConfirmedGuestCount - 1;
    await this.attendancesRepository.save(row);

    await this.statusChangesRepository.save(
      this.statusChangesRepository.create({
        trainingSessionId,
        userId: row.userId,
        changedBy: arrivingUserId,
        previousStatus: row.status!,
        newStatus: row.status!,
        previousConfirmed: row.confirmed,
        newConfirmed: row.confirmed,
        previousConfirmedGuestCount,
        newConfirmedGuestCount: row.confirmedGuestCount,
      }),
    );
    await this.syncGuestTeamMembership(trainingSessionId, row);
    return true;
  }

  /** A player declaring PRESENT into an already-full cap bumps a lower-priority confirmed
   * player back to the waitlist instead of joining it themselves — the full 3-tier
   * priority (licensed, then seniority bracket: +7 ans > 3-7 ans > 1-3 ans > pas de palier),
   * same ranking as pickNextWaitlisted, just triggered the other direction: a slot doesn't
   * have to free up naturally first. Among candidates the arriving player actually outranks,
   * the lowest-ranked one is bumped first; within the same rank, the most recently confirmed
   * goes first (LIFO). Demotes at most one row, and only when a genuine lower-ranked
   * candidate is currently holding a confirmed slot — two players of equal rank contesting
   * the same last slot still resolve first-come-first-served. */
  private async evictLowerPriority(
    trainingSessionId: string,
    others: Attendance[],
    arrivingUserId: string,
    arrivingUser: User,
  ): Promise<{ freedHeadcount: number } | null> {
    const arrivingRank = priorityRank(arrivingUser);
    const candidates = others
      .filter(
        (a) =>
          a.userId !== arrivingUserId &&
          holdsPlace(a) &&
          a.user &&
          priorityRank(a.user) < arrivingRank,
      )
      .sort((a, b) => {
        const rankDiff = priorityRank(a.user) - priorityRank(b.user);
        if (rankDiff !== 0) return rankDiff;
        return b.respondedAt.getTime() - a.respondedAt.getTime();
      });
    const evicted = candidates[0];
    if (!evicted) return null;

    const freedHeadcount = headcount(evicted);
    const previousConfirmed = evicted.confirmed;
    const previousConfirmedGuestCount = evicted.confirmedGuestCount;
    evicted.confirmed = false;
    evicted.confirmedGuestCount = 0;
    await this.attendancesRepository.save(evicted);
    // Now waitlisted: off their team too, or they'd keep a place the arriving player took.
    await this.syncTeamMembership(trainingSessionId, evicted.userId, evicted);
    await this.syncGuestTeamMembership(trainingSessionId, evicted);

    await this.statusChangesRepository.save(
      this.statusChangesRepository.create({
        trainingSessionId,
        userId: evicted.userId,
        changedBy: arrivingUserId,
        previousStatus: evicted.status!,
        newStatus: evicted.status!,
        previousConfirmed,
        newConfirmed: false,
        previousConfirmedGuestCount,
        newConfirmedGuestCount: 0,
      }),
    );

    return { freedHeadcount };
  }

  /** Coach-only: records what actually happened, independently of what the player declared.
   * Creates the row if the player never responded at all. */
  validateAttendance(
    trainingSessionId: string,
    userId: string,
    actualStatus: AttendanceStatus,
  ): Promise<Attendance> {
    return this.lock.run(trainingSessionId, (manager) =>
      this.within(manager).applyPointage(trainingSessionId, userId, actualStatus),
    );
  }

  private async applyPointage(
    trainingSessionId: string,
    userId: string,
    actualStatus: AttendanceStatus,
  ): Promise<Attendance> {
    let attendance = await this.attendancesRepository.findOne({
      where: { trainingSessionId, userId },
    });

    if (!attendance) {
      // The player never responded to the poll at all — this row exists purely to record
      // what the coach observed, so respondedAt (a "when did the PLAYER declare a status"
      // timestamp) is set to now only because the column can't be null, not because this
      // counts as their own response.
      attendance = this.attendancesRepository.create({
        trainingSessionId,
        userId,
        status: null,
        actualStatus,
        respondedAt: new Date(),
      });
    } else {
      attendance.actualStatus = actualStatus;
    }

    return this.attendancesRepository.save(attendance);
  }
}
