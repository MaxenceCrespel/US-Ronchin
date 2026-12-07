import { InsertQueryBuilder } from 'typeorm';
import { bearer, createTestApp, TestApp, TestUser } from './test-utils/test-app';
import { UserRole } from './users/entities/user.entity';
import { UserBadge } from './badges/entities/user-badge.entity';
import { Match } from './matches/entities/match.entity';
import { MatchComposition } from './matches/entities/match-composition.entity';
import { MatchMotmVote } from './matches/entities/match-motm-vote.entity';
import { BadgesService } from './badges/badges.service';
import { PushNotificationsService } from './push-notifications/push-notifications.service';
import { seasonOf } from './badges/badge-evaluator';
import { parisToday } from './common/utils/paris-time';

const dayOffset = (offset: number) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d.toISOString().slice(0, 10);
};

describe('tiered badges (real stack)', () => {
  let t: TestApp;
  let coach: TestUser;
  let admin: TestUser;
  let striker: TestUser;
  let veteran: TestUser;
  let legacy: TestUser;
  let sendToUser: jest.SpyInstance;
  const auth = (u: TestUser) => bearer(u.token);

  /** A match on `date`, played (2-1), with `player` in the composition scoring `goals`. */
  const match = async (date: string, player: TestUser, goals: number) => {
    const created = await t
      .http()
      .post('/api/matches')
      .set(auth(coach))
      .send({ date: dayOffset(60), kickOffTime: '15:00', opponent: `Rival ${date}`, homeAway: 'HOME', source: 'FRIENDLY' });
    expect(created.status).toBe(201);
    const id: string = created.body.id;
    await t.http().patch(`/api/matches/${id}`).set(auth(coach)).send({ date });
    await t
      .http()
      .post(`/api/matches/${id}/composition`)
      .set(auth(coach))
      .send({ entries: [{ userId: player.user.id, isStarter: true }] });
    for (let i = 0; i < goals; i++) {
      const goal = await t.http().post(`/api/matches/${id}/events`).set(auth(coach)).send({ type: 'GOAL', userId: player.user.id, minute: 10 + i });
      expect(goal.status).toBe(201);
    }
    await t.http().patch(`/api/matches/${id}`).set(auth(coach)).send({ scoreHome: 5, scoreAway: 1, status: 'PLAYED' });
  };

  const card = async (u: TestUser, season?: string) => {
    const res = await t.http().get(`/api/badges/me${season ? `?season=${season}` : ''}`).set(auth(u));
    expect(res.status).toBe(200);
    return res.body as {
      season: string;
      seasons: string[];
      level: { season: string; score: number };
      badges: { key: string; tierIndex: number; title: string; earned: boolean }[];
    };
  };
  const badge = async (u: TestUser, key: string, season?: string) => (await card(u, season)).badges.find((b) => b.key === key)!;

  beforeAll(async () => {
    t = await createTestApp();
    sendToUser = jest.spyOn(t.get<PushNotificationsService>(PushNotificationsService), 'sendToUser').mockResolvedValue(undefined);
    coach = await t.createUser({ role: UserRole.COACH });
    admin = await t.createUser({ role: UserRole.SUPERADMIN });
    striker = await t.createUser({});
    veteran = await t.createUser({});
    legacy = await t.createUser({});
  });
  afterAll(() => t.close());

  it('shows a tier under its own name and announces the climb with both names', async () => {
    await match(dayOffset(-30), striker, 2);
    sendToUser.mockClear();
    const doublé = await badge(striker, 'chapeau');
    expect(doublé).toMatchObject({ earned: true, tierIndex: 0, title: 'Le Doublé' });
    // Reached a month ago: history being computed, not news.
    expect(sendToUser).not.toHaveBeenCalled();

    await match(dayOffset(-1), striker, 3);
    const chapeau = await badge(striker, 'chapeau');
    expect(chapeau).toMatchObject({ tierIndex: 1, title: 'Le Coup du Chapeau' });
    expect(sendToUser).toHaveBeenCalledWith(
      striker.user.id,
      expect.objectContaining({ title: 'Badge amélioré !', body: 'Le Doublé → Le Coup du Chapeau' }),
    );
    // A badge is worth its current tier only: Coup du Chapeau (rare, 3) + Premier but (1), not
    // Doublé + Coup du Chapeau + Premier but.
    expect((await card(striker)).level.score).toBe(4);
  });

  it('keeps a past season on its own card and starts the new season from zero', async () => {
    const pastSeason = seasonOf(dayOffset(-400));
    await match(dayOffset(-400), veteran, 1);
    const current = await card(veteran);
    expect(current.seasons).toContain(pastSeason);
    expect(current.badges.find((b) => b.key === 'buteur')!.earned).toBe(false);

    const past = await card(veteran, pastSeason);
    expect(past.season).toBe(pastSeason);
    expect(past.badges.find((b) => b.key === 'buteur')).toMatchObject({ earned: true, title: 'Premier but' });
    expect(past.level).toMatchObject({ season: pastSeason });
    expect(past.level.score).toBeGreaterThanOrEqual(1);
    expect(current.level.score).toBe(0);
  });

  it('converts the pre-tier badges once, silently, carrying over the manual grants', async () => {
    const repo = t.repo(UserBadge);
    await repo.save([
      repo.create({ userId: legacy.user.id, badgeKey: 'first_goal' }),
      repo.create({ userId: legacy.user.id, badgeKey: 'hat_trick', manual: true }),
      repo.create({ userId: legacy.user.id, badgeKey: 'equilibriste' }),
    ]);
    sendToUser.mockClear();
    const service = t.get<BadgesService>(BadgesService);

    // A crash while carrying the manual grants over rolls the purge back: nothing is lost and
    // the next boot converts again.
    const failInsert = jest.spyOn(InsertQueryBuilder.prototype, 'execute').mockRejectedValueOnce(new Error('boom'));
    await expect(service.convertLegacyBadges()).rejects.toThrow('boom');
    failInsert.mockRestore();
    expect((await repo.find({ where: { userId: legacy.user.id } })).map((r) => r.badgeKey).sort()).toEqual([
      'equilibriste',
      'first_goal',
      'hat_trick',
    ]);

    expect(await service.convertLegacyBadges()).toBe(true);
    expect(sendToUser).not.toHaveBeenCalled();

    const rows = await repo.find({ where: { userId: legacy.user.id } });
    expect(rows.map((r) => [r.badgeKey, r.tier, r.manual])).toEqual([['chapeau', 1, true]]);
    // The striker's history was recomputed along the way.
    expect((await repo.find({ where: { userId: striker.user.id, badgeKey: 'chapeau' } })).length).toBe(2);
    expect(await service.convertLegacyBadges()).toBe(false);
  });

  it('lets the admin grant a given tier, shown in the holders list', async () => {
    const grant = await t
      .http()
      .post('/api/badges/holders/motm/grant')
      .set(auth(admin))
      .send({ userId: veteran.user.id, tier: 2 });
    expect(grant.status).toBe(201);
    const holders = await t.http().get('/api/badges/holders').set(auth(admin));
    const motm = holders.body.find((g: { key: string }) => g.key === 'motm');
    expect(motm.holders).toEqual([expect.objectContaining({ userId: veteran.user.id, tier: 2, manual: true })]);
    expect(await badge(veteran, 'motm')).toMatchObject({ tierIndex: 2, title: 'Idole du vestiaire' });
    expect(seasonOf(parisToday())).toBe((await card(veteran)).season);
  });

  it('lists the holders best tier first, then earliest first, then by name, with every tier described', async () => {
    const repo = t.repo(UserBadge);
    const [late, early, climber, oldest, aubry, zola] = await Promise.all([
      t.createUser({ firstName: 'Late', lastName: 'Epic' }),
      t.createUser({ firstName: 'Early', lastName: 'Epic' }),
      t.createUser({ firstName: 'Climber', lastName: 'Rare' }),
      t.createUser({ firstName: 'Oldest', lastName: 'Common' }),
      t.createUser({ firstName: 'Anna', lastName: 'Aubry' }),
      t.createUser({ firstName: 'Zinedine', lastName: 'Zola' }),
    ]);
    const row = (u: TestUser, tier: number, earnedAt: string) =>
      repo.create({ userId: u.user.id, badgeKey: 'pilier', season: '', tier, earnedAt: new Date(earnedAt) });
    await repo.save([
      row(zola, 0, '2023-05-01T10:00:00Z'),
      row(late, 2, '2024-03-01T10:00:00Z'),
      row(aubry, 0, '2023-05-01T10:00:00Z'),
      row(climber, 0, '2020-01-01T10:00:00Z'),
      // The date that counts is the one of the tier held, not of the first tier.
      row(climber, 1, '2025-01-01T10:00:00Z'),
      row(early, 2, '2024-01-01T10:00:00Z'),
      row(oldest, 0, '2021-01-01T10:00:00Z'),
    ]);

    const res = await t.http().get('/api/badges/holders').set(auth(admin));
    expect(res.status).toBe(200);
    const pilier = res.body.find((g: { key: string }) => g.key === 'pilier');
    expect(pilier.holders.map((h: { lastName: string; firstName: string }) => `${h.firstName} ${h.lastName}`)).toEqual([
      'Early Epic',
      'Late Epic',
      'Climber Rare',
      'Oldest Common',
      'Anna Aubry',
      'Zinedine Zola',
    ]);
    expect(pilier.tiers.map((tier: { description: string }) => tier.description)).toEqual([
      '20 présences aux entraînements',
      '50 présences aux entraînements',
      '75 présences aux entraînements',
      '100 présences aux entraînements — la productivité incarnée',
    ]);
  });

  it('announces a newly won MOTM badge once, however many syncs of that player overlap', async () => {
    const winner = await t.createUser({});
    const voter = await t.createUser({});
    const matches = t.repo(Match);
    const m = await matches.save(
      matches.create({ date: dayOffset(-1), opponent: 'Reveal FC', homeAway: 'HOME' as Match['homeAway'], status: 'PLAYED' as Match['status'], scoreHome: 1, scoreAway: 0 }),
    );
    const comps = t.repo(MatchComposition);
    for (const u of [winner, voter]) await comps.save(comps.create({ matchId: m.id, userId: u.user.id, isStarter: true }));
    const votes = t.repo(MatchMotmVote);
    await votes.save(votes.create({ matchId: m.id, voterId: voter.user.id, votedForId: winner.user.id }));
    await votes.save(votes.create({ matchId: m.id, voterId: winner.user.id, votedForId: winner.user.id }));
    sendToUser.mockClear();

    // Right after the reveal: the winner's badge card loading on a couple of screens at once
    // while the admin happens to look at it too — each request runs its own sync.
    const responses = await Promise.all([
      t.http().get('/api/badges/me').set(auth(winner)),
      t.http().get('/api/badges/me').set(auth(winner)),
      t.http().get('/api/badges/me').set(auth(winner)),
      t.http().get(`/api/badges/users/${winner.user.id}`).set(auth(admin)),
    ]);
    expect(responses.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    // A sync that read the badge rows before another one wrote them (the interleaving the
    // requests above may or may not hit): it still must not announce what it didn't insert.
    const repo = t.repo(UserBadge);
    jest.spyOn(repo, 'find').mockResolvedValueOnce([]);
    await card(winner);

    const motmPushes = sendToUser.mock.calls.filter(
      ([userId, payload]) => userId === winner.user.id && (payload as { body: string }).body === 'Homme du match',
    );
    expect(motmPushes).toEqual([[winner.user.id, expect.objectContaining({ title: 'Badge débloqué !' })]]);
    expect(await repo.count({ where: { userId: winner.user.id, badgeKey: 'motm' } })).toBe(1);
  });
});
