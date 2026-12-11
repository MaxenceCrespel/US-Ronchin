import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Not, Repository } from 'typeorm';
import { Match, MatchHomeAway, MatchSource, MatchStatus } from './entities/match.entity';
import { MatchComposition } from './entities/match-composition.entity';
import { MatchEvent } from './entities/match-event.entity';
import { PlayerRating } from './entities/player-rating.entity';
import { MatchRatingSubmission } from './entities/match-rating-submission.entity';
import { MatchAttendance } from './entities/match-attendance.entity';
import { MatchAttendanceGuest } from './entities/match-attendance-guest.entity';
import { MatchMotmVote } from './entities/match-motm-vote.entity';
import { MatchDefenseBossVote } from './entities/match-defense-boss-vote.entity';
import { AttendanceStatus } from '../attendances/entities/attendance.entity';
import { PlayerPosition } from '../users/entities/user.entity';
import { CreateMatchDto } from './dto/create-match.dto';
import { UpdateMatchDto } from './dto/update-match.dto';
import { SetCompositionDto } from './dto/set-composition.dto';
import { SetConvocationDto, SetLineupDto } from './dto/set-convocation.dto';
import { AddMatchGuestDto } from './dto/add-match-guest.dto';
import { CreateMatchEventDto } from './dto/create-match-event.dto';
import { UpdateMatchEventDto } from './dto/update-match-event.dto';
import { RatePlayerDto } from './dto/rate-player.dto';
import { SubmitRatingsDto } from './dto/submit-ratings.dto';
import {
  isMotmRevealed,
  firstVoteAt,
  computeMotmWinners,
  resolveWinnerUserIds,
  MOTM_REVEAL_DELAY_MS,
} from './motm-utils';
import { PushNotificationsService } from '../push-notifications/push-notifications.service';
import { NotificationCategory } from '../push-notifications/notification-category';

export interface RatingSummaryEntry {
  /** Null when the rated player is still a guest (no account linked yet). */
  userId: string | null;
  /** Stable key regardless of userId/guest status — the composition entry's own id. */
  compositionId: string;
  firstName: string;
  lastName: string;
  average: number | null;
  count: number;
}

export interface MotmResultEntry {
  /** Null when the winner is still a guest (no account linked yet). */
  userId: string | null;
  firstName: string;
  lastName: string;
  votes: number;
}

export interface MotmResponse {
  myVoteCompositionId: string | null;
  revealed: boolean;
  totalVotes: number;
  totalPlayers: number;
  /** When the 24h reveal window closes — null until the first vote is cast. */
  votingClosesAt: string | null;
  results: MotmResultEntry[] | null;
}

export interface DefenseBossResultEntry {
  /** Null when the winner is still a guest (no account linked yet). */
  userId: string | null;
  firstName: string;
  lastName: string;
  votes: number;
}

export interface DefenseBossResponse {
  myVoteCompositionId: string | null;
  /** True once this voter has cast a vote with no target ("vote blanc") — distinct from
   * `myVoteCompositionId === null`, which alone would be indistinguishable from "hasn't
   * voted yet" and let the frontend show the voting form again after a blank vote. */
  myVoteIsBlank: boolean;
  revealed: boolean;
  totalVotes: number;
  /** Votes cast with no target — counted in totalVotes but never in `results`. */
  blankVotes: number;
  totalPlayers: number;
  /** When the 24h reveal window closes — null until the first vote is cast. */
  votingClosesAt: string | null;
  /** False when nobody played this match at all — the vote step doesn't apply. */
  hasEligibleTargets: boolean;
  results: DefenseBossResultEntry[] | null;
}

export interface MatchTrophyEntry {
  matchId: string;
  kind: 'motm' | 'defense_boss';
  date: string;
  opponent: string;
  homeAway: MatchHomeAway;
  scoreHome: number | null;
  scoreAway: number | null;
  votes: number;
}

export interface MatchTrophyWinnerEntry {
  userId: string;
  firstName: string;
  lastName: string;
}

/** One match's revealed winner(s) — for anyone to see, not "did I win" (see
 * getMyMatchTrophies above) but "who actually won". `null` for a kind still gated (vote not
 * revealed yet) or with nothing to show (no defender played, so no défense boss target). */
export interface MatchTrophyWinners {
  matchId: string;
  date: string;
  opponent: string;
  homeAway: MatchHomeAway;
  scoreHome: number | null;
  scoreAway: number | null;
  motmWinners: MatchTrophyWinnerEntry[] | null;
  defenseBossWinners: MatchTrophyWinnerEntry[] | null;
}

@Injectable()
export class MatchesService {
  constructor(
    @InjectRepository(Match)
    private readonly matchesRepository: Repository<Match>,
    @InjectRepository(MatchComposition)
    private readonly compositionsRepository: Repository<MatchComposition>,
    @InjectRepository(MatchEvent)
    private readonly eventsRepository: Repository<MatchEvent>,
    @InjectRepository(PlayerRating)
    private readonly ratingsRepository: Repository<PlayerRating>,
    @InjectRepository(MatchRatingSubmission)
    private readonly ratingSubmissionsRepository: Repository<MatchRatingSubmission>,
    @InjectRepository(MatchAttendance)
    private readonly attendancesRepository: Repository<MatchAttendance>,
    @InjectRepository(MatchAttendanceGuest)
    private readonly matchAttendanceGuestsRepository: Repository<MatchAttendanceGuest>,
    @InjectRepository(MatchMotmVote)
    private readonly motmVotesRepository: Repository<MatchMotmVote>,
    @InjectRepository(MatchDefenseBossVote)
    private readonly defenseBossVotesRepository: Repository<MatchDefenseBossVote>,
    private readonly pushNotificationsService: PushNotificationsService,
  ) {}

  findAll(): Promise<Match[]> {
    return this.matchesRepository.find({ order: { date: 'DESC' } });
  }

  async findById(id: string): Promise<Match> {
    const match = await this.matchesRepository.findOne({ where: { id } });
    if (!match) {
      throw new NotFoundException('Match introuvable');
    }
    return match;
  }

  create(dto: CreateMatchDto, createdBy: string): Promise<Match> {
    const match = this.matchesRepository.create({
      ...dto,
      source: dto.source ?? MatchSource.FRIENDLY,
      createdBy,
    });
    return this.matchesRepository.save(match);
  }

  async update(id: string, dto: UpdateMatchDto): Promise<Match> {
    const match = await this.findById(id);
    const wasConfirmed = match.resultConfirmedAt !== null;
    const { resultConfirmed, ...rest } = dto;
    // Crests and score are stored per side of the match sheet (home/away), not per team, so
    // flipping the side has to carry them along — otherwise our crest ends up on the opponent
    // and a played result reads the wrong way round. A score sent in the same request is
    // already meant for the new side and wins.
    if (rest.homeAway && rest.homeAway !== match.homeAway) {
      [match.homeLogo, match.awayLogo] = [match.awayLogo, match.homeLogo];
      if (rest.scoreHome === undefined && rest.scoreAway === undefined) {
        [match.scoreHome, match.scoreAway] = [match.scoreAway, match.scoreHome];
      }
      match.homeAwayOverridden = true;
    }
    Object.assign(match, rest);
    if (resultConfirmed) {
      match.resultConfirmedAt = new Date();
    }
    const saved = await this.matchesRepository.save(match);

    // Fires once the coach has actually finished the whole setup (composition AND events),
    // not as soon as status flips to PLAYED — that happens as early as the score-entry step,
    // well before scorers/cards even exist, which used to open voting prematurely.
    if (!wasConfirmed && saved.resultConfirmedAt !== null) {
      const composition = await this.getComposition(saved.id);
      await this.pushNotificationsService.sendToUsers(
        composition.map((c) => c.userId).filter((id): id is string => !!id),
        {
          title: 'Match terminé',
          category: NotificationCategory.MATCH_RESULTS,
          body: `Le match contre ${saved.opponent} est marqué comme joué : votez pour l'homme du match, le patron de la défense, et notez vos coéquipiers.`,
          url: `/matches/${saved.id}`,
        },
      );
    }

    return saved;
  }

  async delete(id: string): Promise<void> {
    await this.findById(id);
    await this.matchesRepository.delete(id);
  }

  getComposition(matchId: string): Promise<MatchComposition[]> {
    return this.compositionsRepository.find({
      where: { matchId },
      relations: { user: true },
    });
  }

  async setComposition(
    matchId: string,
    dto: SetCompositionDto,
  ): Promise<MatchComposition[]> {
    await this.findById(matchId);
    for (const entry of dto.entries) {
      const hasUser = !!entry.userId;
      const hasGuestName = !!entry.guestFirstName;
      if (hasUser === hasGuestName) {
        throw new BadRequestException(
          'Chaque joueur doit être soit un compte du club, soit un nom pour un joueur non inscrit',
        );
      }
    }
    // Upsert rather than delete-then-recreate: matches/motm/defense-boss votes are FK'd to
    // a composition row (so a guest's vote survives being linked to a real account later),
    // and blindly recreating every row on each save would cascade-delete those votes.
    const existing = await this.compositionsRepository.find({ where: { matchId } });
    const existingById = new Map(existing.map((e) => [e.id, e]));
    const existingByUserId = new Map(
      existing
        .filter((e): e is MatchComposition & { userId: string } => !!e.userId)
        .map((e) => [e.userId, e]),
    );

    const keepIds = new Set<string>();
    const toSave = dto.entries.map((dtoEntry) => {
      // A player moved to the bench (or no longer given a slot) must not keep the slot code of
      // an earlier save — merge() would otherwise leave the old value in place.
      const entry = { ...dtoEntry, slotCode: dtoEntry.isStarter ? (dtoEntry.slotCode ?? null) : null };
      const matched =
        (entry.id ? existingById.get(entry.id) : undefined) ??
        (entry.userId ? existingByUserId.get(entry.userId) : undefined);
      if (matched) {
        keepIds.add(matched.id);
        return this.compositionsRepository.merge(matched, entry);
      }
      return this.compositionsRepository.create({ ...entry, matchId });
    });

    const toDeleteIds = existing.filter((e) => !keepIds.has(e.id)).map((e) => e.id);
    if (toDeleteIds.length > 0) {
      await this.compositionsRepository.delete(toDeleteIds);
    }
    return this.compositionsRepository.save(toSave);
  }

  /** Once a guest composition entry's player creates a real account, the coach can retroactively
   * link the entry to it — the match sheet then counts for that player's stats/badges. */
  async linkCompositionGuest(
    matchId: string,
    compositionId: string,
    userId: string,
  ): Promise<MatchComposition> {
    const entry = await this.compositionsRepository.findOne({
      where: { id: compositionId, matchId },
    });
    if (!entry) {
      throw new NotFoundException('Entrée de composition introuvable');
    }
    if (entry.userId) {
      throw new BadRequestException('Cette entrée est déjà liée à un compte');
    }
    const alreadyComposed = await this.compositionsRepository.findOne({
      where: { matchId, userId },
    });
    if (alreadyComposed) {
      throw new BadRequestException('Ce joueur est déjà dans la composition de ce match');
    }
    entry.userId = userId;
    entry.guestFirstName = null;
    entry.guestLastName = null;
    return this.compositionsRepository.save(entry);
  }

  getEvents(matchId: string): Promise<MatchEvent[]> {
    return this.eventsRepository.find({
      where: { matchId },
      relations: { user: true, assistUser: true },
      order: { minute: 'ASC' },
    });
  }

  async addEvent(matchId: string, dto: CreateMatchEventDto): Promise<MatchEvent> {
    await this.findById(matchId);
    const hasUser = !!dto.userId;
    const hasScorerName = !!dto.scorerName;
    if (hasUser === hasScorerName) {
      throw new BadRequestException(
        'Renseigne soit un joueur du club, soit un nom pour un joueur non inscrit',
      );
    }
    if (dto.assistUserId && dto.assistName) {
      throw new BadRequestException('Renseigne soit un passeur du club, soit un nom, pas les deux');
    }
    const assistName = dto.assistName?.trim() || undefined;
    const scorer = dto.userId ?? dto.scorerName?.trim().toLowerCase();
    const assister = dto.assistUserId ?? assistName?.toLowerCase();
    if (assister && scorer && assister === scorer) {
      throw new BadRequestException('Le passeur ne peut pas être le buteur');
    }
    const event = this.eventsRepository.create({ ...dto, assistName, matchId });
    return this.eventsRepository.save(event);
  }

  async deleteEvent(matchId: string, eventId: string): Promise<void> {
    const event = await this.eventsRepository.findOne({ where: { id: eventId, matchId } });
    if (!event) {
      throw new NotFoundException('Événement introuvable');
    }
    await this.eventsRepository.delete(eventId);
  }

  /** Minute only, added after the fact — see UpdateMatchEventDto's own doc comment. */
  async updateEvent(matchId: string, eventId: string, dto: UpdateMatchEventDto): Promise<MatchEvent> {
    const event = await this.eventsRepository.findOne({ where: { id: eventId, matchId } });
    if (!event) {
      throw new NotFoundException('Événement introuvable');
    }
    event.minute = dto.minute ?? null;
    return this.eventsRepository.save(event);
  }

  getRatings(matchId: string): Promise<PlayerRating[]> {
    return this.ratingsRepository.find({
      where: { matchId },
      relations: { rater: true, ratedUser: true },
    });
  }

  getMyRatings(matchId: string, raterId: string): Promise<PlayerRating[]> {
    return this.ratingsRepository.find({ where: { matchId, raterId } });
  }

  async hasSubmittedRatings(matchId: string, raterId: string): Promise<boolean> {
    const count = await this.ratingSubmissionsRepository.count({ where: { matchId, raterId } });
    return count > 0;
  }

  /** Composition entries (besides the rater) not yet rated BY this rater — covers both a
   * first-time visit (nothing rated yet) and a teammate added to the composition after the
   * rater already validated once (only that new teammate is pending). Matched the same way
   * as getRatingsSummary: by whichever field each rating row actually has set, so a guest
   * linked to a real account after being rated doesn't spuriously reappear as "pending".
   *
   * Once the match's MOTM vote is revealed, the whole post-match voting ritual is considered
   * closed for good — same boundary voteMotm() itself already enforces ("Le vote homme du
   * match est clos"). Past that point nothing new becomes pending for a teammate the coach
   * adds to the composition afterward purely for record-keeping — a closed match stays
   * closed, it doesn't reopen the prompt for everyone over an edit made weeks later.
   *
   * But a teammate added WHILE voting was still live (their own composition row predates the
   * closure timestamp) is a different case — most often a forgotten substitute the coach
   * adds mid-vote. If their own first vote happens to be what tips the "everyone's voted"
   * count and closes the match in the same beat, the raters who'd already submitted before
   * that edit never got a chance to rate them, and the real notes/ratings end up permanently
   * short one player. Those stay pending regardless of closure, so the straggler still
   * eventually gets rated instead of silently skewing the average forever.
   *
   * Deliberately keyed off motmRevealedNotifiedAt (set once, persisted, by the 15-minute
   * reveal-notification cron) rather than a live isMotmRevealed() recompute: that function's
   * "everyone voted" branch compares vote count against the composition's CURRENT
   * totalPlayers, so adding a teammate to the composition after the fact would silently un-
   * reveal an already-closed match and defeat the whole point of this guard. */
  async getPendingRatingTargets(matchId: string, raterId: string): Promise<string[]> {
    const [composition, myRatings, match] = await Promise.all([
      this.compositionsRepository.find({ where: { matchId } }),
      this.ratingsRepository.find({ where: { matchId, raterId } }),
      this.findById(matchId),
    ]);
    return composition
      .filter((entry) => entry.userId !== raterId)
      // A spectator (came to watch, didn't play) is a valid voter/rater but never a valid
      // target — see MatchComposition.isSpectator's own doc comment.
      .filter((entry) => !entry.isSpectator)
      .filter(
        (entry) =>
          match.motmRevealedNotifiedAt === null || entry.createdAt < match.motmRevealedNotifiedAt,
      )
      .filter(
        (entry) =>
          !myRatings.some(
            (r) => (entry.userId && r.ratedUserId === entry.userId) || r.ratedGuestId === entry.id,
          ),
      )
      .map((entry) => entry.id);
  }

  async rate(matchId: string, raterId: string, dto: RatePlayerDto): Promise<PlayerRating> {
    if (dto.ratedUserId === raterId) {
      throw new BadRequestException('Tu ne peux pas te noter toi-même');
    }
    if (await this.hasSubmittedRatings(matchId, raterId)) {
      throw new BadRequestException('Tes notes sont déjà validées et ne peuvent plus être modifiées');
    }

    const composition = await this.compositionsRepository.find({ where: { matchId } });
    const composedUserIds = new Set(composition.map((entry) => entry.userId));
    const target = composition.find((entry) => entry.userId === dto.ratedUserId);
    if (!composedUserIds.has(raterId) || !target || target.isSpectator) {
      throw new BadRequestException(
        'Seuls les joueurs ayant participé au match peuvent noter ou être notés',
      );
    }

    let rating = await this.ratingsRepository.findOne({
      where: { matchId, raterId, ratedUserId: dto.ratedUserId },
    });
    if (!rating) {
      rating = this.ratingsRepository.create({
        matchId,
        raterId,
        ratedUserId: dto.ratedUserId,
        rating: dto.rating,
      });
    } else {
      rating.rating = dto.rating;
    }
    return this.ratingsRepository.save(rating);
  }

  /** Rates every currently-pending teammate at once and locks them in — a rating once saved
   * can never be changed. Callable more than once per match: if the coach adds a new teammate
   * to the composition after this rater already validated, only that new teammate is pending
   * next time around (see getPendingRatingTargets) — everyone already rated is untouched and
   * can't be re-submitted. */
  async submitRatings(
    matchId: string,
    raterId: string,
    dto: SubmitRatingsDto,
  ): Promise<PlayerRating[]> {
    const composition = await this.compositionsRepository.find({ where: { matchId } });
    // A guest (no account yet) can be rated — the coach adds real people who happen not to
    // have created an account, they still played and deserve a note like anyone else — but
    // can't rate teammates themselves, since rating requires being logged in as someone.
    const composedUserIds = new Set(
      composition.map((entry) => entry.userId).filter((id): id is string => !!id),
    );
    const composedGuestIds = new Set(
      composition.filter((entry) => !entry.userId).map((entry) => entry.id),
    );
    // A spectator can rate others but is never a valid rating target — see
    // MatchComposition.isSpectator's own doc comment.
    const spectatorTargets = new Set(
      composition.filter((entry) => entry.isSpectator).map((entry) => entry.userId ?? entry.id),
    );

    if (!composedUserIds.has(raterId)) {
      throw new BadRequestException('Seuls les joueurs ayant participé au match peuvent noter');
    }

    const pendingCompositionIds = new Set(await this.getPendingRatingTargets(matchId, raterId));
    if (pendingCompositionIds.size === 0) {
      throw new BadRequestException('Tes notes sont déjà à jour pour ce match');
    }
    // Each pending teammate, identified consistently with dto.ratings entries: a real
    // account by userId, a guest by their composition row id.
    const pendingTargets = new Set(
      composition
        .filter((entry) => pendingCompositionIds.has(entry.id))
        .map((entry) => entry.userId ?? entry.id),
    );

    const ratedTargets = new Set(dto.ratings.map((r) => r.ratedUserId ?? r.ratedGuestId));
    const missing = [...pendingTargets].filter((id) => !ratedTargets.has(id));
    if (missing.length > 0) {
      throw new BadRequestException('Il manque des notes pour valider — note tous tes coéquipiers');
    }
    for (const entry of dto.ratings) {
      if ((entry.ratedUserId == null) === (entry.ratedGuestId == null)) {
        throw new BadRequestException(
          'Chaque note doit cibler exactement un joueur ou un invité',
        );
      }
      if (entry.ratedUserId === raterId) {
        throw new BadRequestException('Tu ne peux pas te noter toi-même');
      }
      if (entry.ratedUserId && !composedUserIds.has(entry.ratedUserId)) {
        throw new BadRequestException(
          'Seuls les joueurs ayant participé au match peuvent être notés',
        );
      }
      if (entry.ratedGuestId && !composedGuestIds.has(entry.ratedGuestId)) {
        throw new BadRequestException(
          'Seuls les joueurs ayant participé au match peuvent être notés',
        );
      }
      // Exactly one of ratedUserId/ratedGuestId is guaranteed set by the check just above.
      const target = (entry.ratedUserId ?? entry.ratedGuestId)!;
      if (spectatorTargets.has(target)) {
        throw new BadRequestException('Un spectateur ne peut pas être noté');
      }
      if (!pendingTargets.has(target)) {
        throw new BadRequestException('Ce joueur a déjà été noté et ne peut plus être modifié');
      }
    }

    const entities = dto.ratings.map((entry) =>
      this.ratingsRepository.create({
        matchId,
        raterId,
        ratedUserId: entry.ratedUserId ?? null,
        ratedGuestId: entry.ratedGuestId ?? null,
        rating: entry.rating,
      }),
    );
    await this.ratingsRepository.save(entities);
    if (!(await this.hasSubmittedRatings(matchId, raterId))) {
      await this.ratingSubmissionsRepository.save(
        this.ratingSubmissionsRepository.create({ matchId, raterId }),
      );
    }
    return this.getMyRatings(matchId, raterId);
  }

  getAttendance(matchId: string): Promise<MatchAttendance[]> {
    return this.attendancesRepository.find({
      where: { matchId },
      relations: { user: true, guests: true },
    });
  }

  /** Coach declares a real, licensed player who has no app account as present — see
   * MatchAttendance.guestFirstName's own doc comment for why this exists apart from
   * MatchAttendanceGuest's "+1 tagalong". Always PRESENT: a guest can't log in to answer
   * for themselves, and the coach only adds one because they already know they're coming. */
  async addGuestAttendance(matchId: string, dto: AddMatchGuestDto): Promise<MatchAttendance> {
    await this.findById(matchId);
    const attendance = this.attendancesRepository.create({
      matchId,
      userId: null,
      status: AttendanceStatus.PRESENT,
      guestFirstName: dto.firstName,
      guestLastName: dto.lastName ?? null,
      guestPosition: dto.position ?? null,
      respondedAt: new Date(),
    });
    return this.attendancesRepository.save(attendance);
  }

  /** Coach announces (or updates) who's called among the players who answered PRESENT. Only
   * players whose status actually changes get a push: on the first announcement everyone
   * present is told (called / not retained), afterwards only the added and withdrawn ones —
   * and a player pulled from the XI drops out of the saved lineup, which then needs a new
   * validation. */
  async setConvocation(matchId: string, dto: SetConvocationDto): Promise<MatchAttendance[]> {
    const match = await this.findById(matchId);
    if (match.status === MatchStatus.PLAYED) {
      throw new BadRequestException('Le match est déjà joué — la convocation est figée.');
    }
    const attendances = await this.attendancesRepository.find({ where: { matchId } });
    const present = attendances.filter((a) => a.status === AttendanceStatus.PRESENT);
    // Keyed by the attendance row's own id, not userId — a guest attendance row (see
    // MatchAttendance.guestFirstName) has no userId at all, but goes through the exact same
    // convocation/lineup flow as a real player, so it needs an identity key that always
    // exists. Nothing outside this method and setLineup/getLineup reads calledUserIds/slots
    // as "real user ids" — push notifications below look the real userId back up instead of
    // assuming the key itself is one.
    const presentIds = new Set(present.map((a) => a.id));
    const nextCalled = new Set(dto.calledUserIds);
    for (const id of nextCalled) {
      if (!presentIds.has(id)) {
        throw new BadRequestException('Seuls les joueurs présents peuvent être convoqués.');
      }
    }

    const firstAnnouncement = match.convocationAnnouncedAt === null;
    const added: string[] = [];
    const removed: string[] = [];
    const notRetained: string[] = [];
    for (const a of attendances) {
      const willBeCalled = nextCalled.has(a.id);
      // Guest rows have no userId to push a notification to — they're simply never added to
      // these lists, `called` still gets flipped for them below like anyone else.
      if (willBeCalled && !a.called && a.userId) added.push(a.userId);
      if (!willBeCalled && a.called && a.status === AttendanceStatus.PRESENT && a.userId) removed.push(a.userId);
      if (!willBeCalled && firstAnnouncement && a.status === AttendanceStatus.PRESENT && a.userId) {
        notRetained.push(a.userId);
      }
      if (a.called !== willBeCalled) {
        a.called = willBeCalled;
        await this.attendancesRepository.save(a);
      }
    }

    match.convocationAnnouncedAt = match.convocationAnnouncedAt ?? new Date();
    const lineup = await this.getLineup(matchId);
    if (lineup.slots && lineup.slots.some((id) => !nextCalled.has(id))) {
      match.lineupSlots = lineup.slots.filter((id) => nextCalled.has(id));
      match.lineupValidatedAt = null;
    }
    await this.matchesRepository.save(match);

    const url = `/matches/${matchId}`;
    await this.pushNotificationsService.sendToUsers(added, {
      title: 'Tu es convoqué !',
      category: NotificationCategory.CONVOCATIONS,
      body: `Tu es convoqué pour le match contre ${match.opponent}. Sois à l'heure !`,
      url,
    });
    await this.pushNotificationsService.sendToUsers(notRetained, {
      title: 'Convocation',
      category: NotificationCategory.CONVOCATIONS,
      body: `Tu n'es pas retenu pour le match contre ${match.opponent} cette fois.`,
      url,
    });
    await this.pushNotificationsService.sendToUsers(removed, {
      title: 'Convocation annulée',
      category: NotificationCategory.CONVOCATIONS,
      body: `Le coach a mis à jour la convocation pour le match contre ${match.opponent} : tu n'es plus convoqué.`,
      url,
    });
    return this.getAttendance(matchId);
  }

  async getLineup(
    matchId: string,
  ): Promise<{ formation: string | null; slots: string[] | null; validatedAt: Date | null }> {
    const match = await this.matchesRepository.findOne({
      where: { id: matchId },
      select: { id: true, lineupFormation: true, lineupSlots: true, lineupValidatedAt: true },
    });
    if (!match) throw new NotFoundException('Match introuvable');
    return {
      formation: match.lineupFormation,
      slots: match.lineupSlots,
      validatedAt: match.lineupValidatedAt,
    };
  }

  /** Saves the coach's starting XI (draft, or validated with `validate`). Slots must all be
   * called players — the composition step at the end of the match starts from this. */
  async setLineup(matchId: string, dto: SetLineupDto) {
    const match = await this.findById(matchId);
    if (match.convocationAnnouncedAt === null) {
      throw new BadRequestException("Annonce d'abord la convocation.");
    }
    if (dto.slots.length > 11) {
      throw new BadRequestException('Une composition compte 11 joueurs au maximum.');
    }
    const called = await this.attendancesRepository.find({ where: { matchId, called: true } });
    // Same attendance-row-id key as setConvocation's nextCalled — see its own comment.
    const calledIds = new Set(called.map((a) => a.id));
    if (dto.slots.some((id) => !calledIds.has(id))) {
      throw new BadRequestException('Seuls les joueurs convoqués peuvent être titulaires.');
    }
    match.lineupFormation = dto.formation;
    match.lineupSlots = dto.slots;
    match.lineupValidatedAt = dto.validate ? new Date() : null;
    await this.matchesRepository.save(match);
    return this.getLineup(matchId);
  }

  async setMyAttendance(
    matchId: string,
    userId: string,
    status: AttendanceStatus,
    guests: { firstName: string; lastName?: string }[] = [],
  ): Promise<MatchAttendance> {
    const match = await this.findById(matchId);
    const hasKickedOff =
      new Date(`${match.date}T${match.kickOffTime ?? '00:00:00'}`).getTime() <= Date.now();
    if (hasKickedOff) {
      throw new BadRequestException(
        'Le match a déjà commencé, tu ne peux plus modifier ta présence',
      );
    }
    // A guest only makes sense for a friendly — an officially licensed match can't field
    // someone informal. Rejected outright rather than silently dropped, so a stale UI state
    // doesn't quietly lose someone's declared +1.
    if (guests.length > 0 && match.source !== MatchSource.FRIENDLY) {
      throw new BadRequestException(
        "Impossible d'ajouter un invité — ce match n'est pas un match amical",
      );
    }

    let attendance = await this.attendancesRepository.findOne({ where: { matchId, userId } });
    if (!attendance) {
      attendance = this.attendancesRepository.create({
        matchId,
        userId,
        status,
        guestCount: guests.length,
      });
    } else {
      attendance.status = status;
      attendance.guestCount = guests.length;
    }
    attendance = await this.attendancesRepository.save(attendance);

    await this.matchAttendanceGuestsRepository.delete({ matchAttendanceId: attendance.id });
    attendance.guests = guests.length
      ? await this.matchAttendanceGuestsRepository.save(
          guests.map((g) =>
            this.matchAttendanceGuestsRepository.create({
              matchAttendanceId: attendance!.id,
              firstName: g.firstName,
              lastName: g.lastName ?? null,
            }),
          ),
        )
      : [];

    return attendance;
  }

  /** Live average per rated player — visible to anyone as soon as votes come in, no reveal gating. */
  async getRatingsSummary(matchId: string): Promise<RatingSummaryEntry[]> {
    const [composition, ratings] = await Promise.all([
      this.compositionsRepository.find({ where: { matchId }, relations: { user: true } }),
      this.ratingsRepository.find({ where: { matchId } }),
    ]);

    // A spectator is never rated, so they'd only ever show up here as a permanent
    // "no notes yet" row — excluded rather than confusingly always-empty.
    return composition
      .filter((entry) => !entry.isSpectator)
      .map((entry) => {
      // Match by whichever field is actually set on each rating row, not by the
      // composition entry's *current* link state — a rating cast before the coach links a
      // guest to a real account is stored with ratedGuestId, and stays that way forever
      // (rating rows aren't rewritten on link). Checking only ratedUserId once entry.userId
      // is set would silently drop every rating given before the link. Same principle as
      // MOTM's voteTarget, which already gets this right.
      const entryRatings = ratings.filter(
        (r) => (entry.userId && r.ratedUserId === entry.userId) || r.ratedGuestId === entry.id,
      );
      const average =
        entryRatings.length > 0
          ? entryRatings.reduce((sum, r) => sum + r.rating, 0) / entryRatings.length
          : null;
      return {
        userId: entry.userId,
        compositionId: entry.id,
        firstName: entry.user?.firstName ?? entry.guestFirstName ?? '',
        lastName: entry.user?.lastName ?? entry.guestLastName ?? '',
        average,
        count: entryRatings.length,
      };
    });
  }

  async getMotm(matchId: string, currentUserId: string): Promise<MotmResponse> {
    const [match, composition, votes] = await Promise.all([
      this.findById(matchId),
      this.compositionsRepository.find({ where: { matchId }, relations: { user: true } }),
      this.motmVotesRepository.find({ where: { matchId } }),
    ]);

    // Not open yet — the coach hasn't finished the composition/events setup, so voting
    // shouldn't appear available (or its progress gauge show up) anywhere in the app, even
    // though the composition itself may already exist from an earlier wizard step.
    if (match.resultConfirmedAt === null) {
      return { myVoteCompositionId: null, revealed: false, totalVotes: 0, totalPlayers: 0, votingClosesAt: null, results: null };
    }

    // Guests (no account yet) can't vote — excluded from the eligible-voter count that
    // gates when results get revealed.
    const totalPlayers = composition.filter((c) => c.userId).length;
    const totalVotes = votes.length;
    const revealed = isMotmRevealed(votes, totalPlayers);
    const first = firstVoteAt(votes);
    const votingClosesAt = first ? new Date(first.getTime() + MOTM_REVEAL_DELAY_MS).toISOString() : null;
    const compositionById = new Map(composition.map((c) => [c.id, c]));
    const compositionByUserId = new Map(
      composition.filter((c): c is MatchComposition & { userId: string } => !!c.userId).map((c) => [c.userId, c]),
    );
    // The composition entry each vote targets, real account or guest alike.
    const voteTarget = (v: MatchMotmVote) =>
      v.votedForGuestId ? compositionById.get(v.votedForGuestId) : compositionByUserId.get(v.votedForId!);

    let results: MotmResultEntry[] | null = null;
    if (revealed) {
      const counts = new Map<string, MotmResultEntry>();
      for (const vote of votes) {
        const target = voteTarget(vote);
        if (!target) continue;
        const key = target.id;
        const existing = counts.get(key);
        if (existing) {
          existing.votes += 1;
        } else {
          counts.set(key, {
            userId: target.userId,
            firstName: target.user?.firstName ?? target.guestFirstName ?? '',
            lastName: target.user?.lastName ?? target.guestLastName ?? '',
            votes: 1,
          });
        }
      }
      results = [...counts.values()].sort((a, b) => b.votes - a.votes);
    }

    const myVote = votes.find((v) => v.voterId === currentUserId);
    return {
      myVoteCompositionId: myVote ? (voteTarget(myVote)?.id ?? null) : null,
      revealed,
      totalVotes,
      totalPlayers,
      votingClosesAt,
      results,
    };
  }

  /** votedForCompositionId targets a MatchComposition row, not a User directly — a vote for
   * a guest (no account yet) is valid and automatically resolves to a real player once the
   * coach links that entry (see linkCompositionGuest). Only the voter must be a real account. */
  async voteMotm(matchId: string, voterId: string, votedForCompositionId: string): Promise<void> {
    const composition = await this.compositionsRepository.find({ where: { matchId } });
    const composedUserIds = new Set(composition.map((entry) => entry.userId));
    const target = composition.find((entry) => entry.id === votedForCompositionId);
    if (!composedUserIds.has(voterId) || !target || target.isSpectator) {
      throw new BadRequestException(
        'Seuls les joueurs ayant participé au match peuvent voter ou être élus',
      );
    }

    const { revealed } = await this.getMotm(matchId, voterId);
    if (revealed) {
      throw new BadRequestException('Le vote homme du match est clos pour ce match');
    }

    const existing = await this.motmVotesRepository.findOne({ where: { matchId, voterId } });
    if (existing) {
      throw new BadRequestException('Ton vote est déjà enregistré et ne peut plus être modifié');
    }
    const vote = this.motmVotesRepository.create({
      matchId,
      voterId,
      votedForId: target.userId ?? null,
      votedForGuestId: target.userId ? null : target.id,
    });
    await this.motmVotesRepository.save(vote);
  }

  /** Candidate for "patron de la défense" — a defender or the goalkeeper, not a spectator.
   * `position` is fixed for the whole match (a starter's pitch placement, or null for a
   * substitute never placed there), so this can't capture someone who switched positions
   * mid-match, but there's no clean way to track that automatically. */
  private isDefenseBossEligible(entry: MatchComposition): boolean {
    return (
      (entry.position === PlayerPosition.DEFENDER || entry.position === PlayerPosition.GOALKEEPER) &&
      !entry.isSpectator
    );
  }

  async getDefenseBoss(matchId: string, currentUserId: string): Promise<DefenseBossResponse> {
    const [match, composition, votes] = await Promise.all([
      this.findById(matchId),
      this.compositionsRepository.find({ where: { matchId }, relations: { user: true } }),
      this.defenseBossVotesRepository.find({ where: { matchId } }),
    ]);

    // Not open yet — see getMotm above for why.
    if (match.resultConfirmedAt === null) {
      return {
        myVoteCompositionId: null,
        myVoteIsBlank: false,
        revealed: false,
        totalVotes: 0,
        blankVotes: 0,
        totalPlayers: 0,
        votingClosesAt: null,
        hasEligibleTargets: true,
        results: null,
      };
    }

    // Guests (no account yet) can't vote — excluded from the eligible-voter count that
    // gates when results get revealed.
    const totalPlayers = composition.filter((c) => c.userId).length;
    const totalVotes = votes.length;
    const hasEligibleTargets = composition.some((c) => this.isDefenseBossEligible(c));
    const revealed = isMotmRevealed(votes, totalPlayers);
    const first = firstVoteAt(votes);
    const votingClosesAt = first ? new Date(first.getTime() + MOTM_REVEAL_DELAY_MS).toISOString() : null;
    const compositionById = new Map(composition.map((c) => [c.id, c]));
    const compositionByUserId = new Map(
      composition.filter((c): c is MatchComposition & { userId: string } => !!c.userId).map((c) => [c.userId, c]),
    );
    const voteTarget = (v: MatchDefenseBossVote) =>
      v.votedForGuestId ? compositionById.get(v.votedForGuestId) : compositionByUserId.get(v.votedForId!);
    // "Vote blanc" — cast on purpose with no target, not the same as "hasn't voted".
    const isBlank = (v: MatchDefenseBossVote) => !v.votedForId && !v.votedForGuestId;
    const blankVotes = votes.filter(isBlank).length;

    let results: DefenseBossResultEntry[] | null = null;
    if (revealed) {
      const counts = new Map<string, DefenseBossResultEntry>();
      for (const vote of votes) {
        const target = voteTarget(vote);
        if (!target) continue;
        const key = target.id;
        const existing = counts.get(key);
        if (existing) {
          existing.votes += 1;
        } else {
          counts.set(key, {
            userId: target.userId,
            firstName: target.user?.firstName ?? target.guestFirstName ?? '',
            lastName: target.user?.lastName ?? target.guestLastName ?? '',
            votes: 1,
          });
        }
      }
      results = [...counts.values()].sort((a, b) => b.votes - a.votes);
    }

    const myVote = votes.find((v) => v.voterId === currentUserId);
    return {
      myVoteCompositionId: myVote ? (voteTarget(myVote)?.id ?? null) : null,
      myVoteIsBlank: myVote ? isBlank(myVote) : false,
      revealed,
      totalVotes,
      blankVotes,
      totalPlayers,
      votingClosesAt,
      hasEligibleTargets,
      results,
    };
  }

  async voteDefenseBoss(
    matchId: string,
    voterId: string,
    votedForCompositionId: string | undefined,
  ): Promise<void> {
    const composition = await this.compositionsRepository.find({ where: { matchId } });
    const composedUserIds = new Set(composition.map((entry) => entry.userId));
    if (!composedUserIds.has(voterId)) {
      throw new BadRequestException('Seuls les joueurs ayant participé au match peuvent voter');
    }

    // No target at all is a deliberate "vote blanc", not a validation failure — everyone
    // else still needs a real, valid target.
    let target: MatchComposition | undefined;
    if (votedForCompositionId !== undefined) {
      target = composition.find((entry) => entry.id === votedForCompositionId);
      if (!target || !this.isDefenseBossEligible(target)) {
        throw new BadRequestException(
          'Seul un défenseur ou le gardien du match peut être élu patron de la défense',
        );
      }
    }

    const { revealed } = await this.getDefenseBoss(matchId, voterId);
    if (revealed) {
      throw new BadRequestException('Le vote patron de la défense est clos pour ce match');
    }

    const existing = await this.defenseBossVotesRepository.findOne({ where: { matchId, voterId } });
    if (existing) {
      throw new BadRequestException('Ton vote est déjà enregistré et ne peut plus être modifié');
    }
    const vote = this.defenseBossVotesRepository.create({
      matchId,
      voterId,
      votedForId: target?.userId ?? null,
      votedForGuestId: target && !target.userId ? target.id : null,
    });
    await this.defenseBossVotesRepository.save(vote);
  }

  /** Every match this player has actually won "Homme du match" or "Patron de la défense" in
   * — for their personal trophy case. Reuses computeMotmWinners/resolveWinnerUserIds (the
   * same tie-aware, guest-vote-merging logic as getMotm/getDefenseBoss) instead of the
   * simpler per-match `results` list, since a raw top-of-results read would double-count a
   * guest vote and a direct-account vote for the same person as two separate entries — see
   * computeMotmWinners' own doc comment for the bug that produced. Bulk-fetches composition/
   * votes across every confirmed match at once rather than looping getMotm/getDefenseBoss
   * per match (which would be one pair of extra queries per match). */
  async getMyMatchTrophies(userId: string): Promise<MatchTrophyEntry[]> {
    const matches = await this.matchesRepository.find({
      where: { resultConfirmedAt: Not(IsNull()) },
      order: { date: 'DESC' },
    });
    if (matches.length === 0) return [];
    const matchIds = matches.map((m) => m.id);

    const [compositions, motmVotes, defenseBossVotes] = await Promise.all([
      this.compositionsRepository.find({ where: { matchId: In(matchIds) } }),
      this.motmVotesRepository.find({ where: { matchId: In(matchIds) } }),
      this.defenseBossVotesRepository.find({ where: { matchId: In(matchIds) } }),
    ]);

    const compositionsByMatch = new Map<string, MatchComposition[]>();
    for (const c of compositions) {
      const list = compositionsByMatch.get(c.matchId) ?? [];
      list.push(c);
      compositionsByMatch.set(c.matchId, list);
    }
    const votesByMatch = <T extends { matchId: string }>(votes: T[]) => {
      const map = new Map<string, T[]>();
      for (const v of votes) {
        const list = map.get(v.matchId) ?? [];
        list.push(v);
        map.set(v.matchId, list);
      }
      return map;
    };
    const motmByMatch = votesByMatch(motmVotes);
    const defenseBossByMatch = votesByMatch(defenseBossVotes);

    const trophies: MatchTrophyEntry[] = [];
    for (const match of matches) {
      const composition = compositionsByMatch.get(match.id) ?? [];
      const totalPlayers = composition.filter((c) => c.userId).length;
      const compositionById = new Map(composition.map((c) => [c.id, c]));
      const compositionByUserId = new Map(
        composition.filter((c): c is MatchComposition & { userId: string } => !!c.userId).map((c) => [c.userId, c]),
      );

      const kinds: { kind: 'motm' | 'defense_boss'; votes: MatchMotmVote[] | MatchDefenseBossVote[] }[] = [
        { kind: 'motm', votes: motmByMatch.get(match.id) ?? [] },
        { kind: 'defense_boss', votes: defenseBossByMatch.get(match.id) ?? [] },
      ];
      for (const { kind, votes } of kinds) {
        if (!isMotmRevealed(votes, totalPlayers)) continue;
        const winnerCompositionIds = computeMotmWinners(votes, compositionByUserId);
        const winnerUserIds = resolveWinnerUserIds(winnerCompositionIds, compositionById);
        if (!winnerUserIds.includes(userId)) continue;
        const myCompositionId = compositionByUserId.get(userId)?.id;
        const myVoteCount = votes.filter((v) => (v.votedForGuestId ?? compositionByUserId.get(v.votedForId ?? '')?.id) === myCompositionId).length;
        trophies.push({
          matchId: match.id,
          kind,
          date: match.date,
          opponent: match.opponent,
          homeAway: match.homeAway,
          scoreHome: match.scoreHome,
          scoreAway: match.scoreAway,
          votes: myVoteCount,
        });
      }
    }
    return trophies;
  }

  /** The N most recent confirmed matches' revealed trophy winners — for anyone to see, not
   * scoped to one player like getMyMatchTrophies above (see TeamHallOfFameCard on the
   * frontend). Reuses the exact same reveal/tie logic (isMotmRevealed, computeMotmWinners,
   * resolveWinnerUserIds) so "who actually won" never disagrees between the personal and
   * general views. */
  async getRecentMatchTrophyWinners(limit = 3): Promise<MatchTrophyWinners[]> {
    const matches = await this.matchesRepository.find({
      where: { resultConfirmedAt: Not(IsNull()) },
      order: { date: 'DESC' },
      take: limit,
    });
    if (matches.length === 0) return [];
    const matchIds = matches.map((m) => m.id);

    const [compositions, motmVotes, defenseBossVotes] = await Promise.all([
      this.compositionsRepository.find({ where: { matchId: In(matchIds) }, relations: { user: true } }),
      this.motmVotesRepository.find({ where: { matchId: In(matchIds) } }),
      this.defenseBossVotesRepository.find({ where: { matchId: In(matchIds) } }),
    ]);

    const compositionsByMatch = new Map<string, MatchComposition[]>();
    for (const c of compositions) {
      const list = compositionsByMatch.get(c.matchId) ?? [];
      list.push(c);
      compositionsByMatch.set(c.matchId, list);
    }
    const votesByMatch = <T extends { matchId: string }>(votes: T[]) => {
      const map = new Map<string, T[]>();
      for (const v of votes) {
        const list = map.get(v.matchId) ?? [];
        list.push(v);
        map.set(v.matchId, list);
      }
      return map;
    };
    const motmByMatch = votesByMatch(motmVotes);
    const defenseBossByMatch = votesByMatch(defenseBossVotes);

    return matches.map((match) => {
      const composition = compositionsByMatch.get(match.id) ?? [];
      const totalPlayers = composition.filter((c) => c.userId).length;
      const compositionById = new Map(composition.map((c) => [c.id, c]));
      const compositionByUserId = new Map(
        composition.filter((c): c is MatchComposition & { userId: string } => !!c.userId).map((c) => [c.userId, c]),
      );
      const usersById = new Map(
        composition.filter((c): c is MatchComposition & { userId: string } => !!c.userId).map((c) => [c.userId, c.user]),
      );

      const winnersFor = (votes: (MatchMotmVote | MatchDefenseBossVote)[]): MatchTrophyWinnerEntry[] | null => {
        if (!isMotmRevealed(votes, totalPlayers)) return null;
        const winnerCompositionIds = computeMotmWinners(votes, compositionByUserId);
        const winnerUserIds = resolveWinnerUserIds(winnerCompositionIds, compositionById);
        return winnerUserIds.map((userId) => {
          const user = usersById.get(userId);
          return { userId, firstName: user?.firstName ?? '', lastName: user?.lastName ?? '' };
        });
      };

      return {
        matchId: match.id,
        date: match.date,
        opponent: match.opponent,
        homeAway: match.homeAway,
        scoreHome: match.scoreHome,
        scoreAway: match.scoreAway,
        motmWinners: winnersFor(motmByMatch.get(match.id) ?? []),
        defenseBossWinners: winnersFor(defenseBossByMatch.get(match.id) ?? []),
      };
    });
  }
}
