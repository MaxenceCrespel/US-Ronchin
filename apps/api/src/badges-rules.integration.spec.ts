import { bearer, createTestApp, TestApp, TestUser } from './test-utils/test-app';
import { UserRole } from './users/entities/user.entity';

const dayOffset = (offset: number) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d.toISOString().slice(0, 10);
};

describe('badges count only matches actually played (real stack)', () => {
  let t: TestApp;
  let coach: TestUser;
  let traveller: TestUser;
  let away: TestUser;
  let calendarGap: TestUser;
  const auth = (u: TestUser) => bearer(u.token);

  /** A match on `date` with `players` in the composition, played (1-2) unless `played` is false. */
  const match = async (date: string, players: TestUser[], { played = true, homeAway = 'AWAY' } = {}) => {
    const created = await t
      .http()
      .post('/api/matches')
      .set(auth(coach))
      .send({ date: dayOffset(60), kickOffTime: '15:00', opponent: `Rival ${date}`, homeAway, source: 'FRIENDLY' });
    expect(created.status).toBe(201);
    const id: string = created.body.id;
    await t.http().patch(`/api/matches/${id}`).set(auth(coach)).send({ date });
    if (players.length > 0) {
      const comp = await t
        .http()
        .post(`/api/matches/${id}/composition`)
        .set(auth(coach))
        .send({ entries: players.map((p) => ({ userId: p.user.id, isStarter: false })) });
      expect(comp.status).toBe(201);
    }
    if (played) {
      await t.http().patch(`/api/matches/${id}`).set(auth(coach)).send({ scoreHome: 1, scoreAway: 2, status: 'PLAYED' });
    }
    return id;
  };

  // Routard and L'Intérimaire are season badges: the scenarios sit in a fixed past season so
  // that the day the suite runs never splits them across 1 August.
  const SEASON = '2025-2026';
  const earned = async (u: TestUser, key: string) => {
    const res = await t.http().get(`/api/badges/me?season=${SEASON}`).set(auth(u));
    expect(res.status).toBe(200);
    return res.body.badges.find((b: { key: string }) => b.key === key).earned;
  };

  let upcomingAwayMatchId: string;

  beforeAll(async () => {
    t = await createTestApp();
    coach = await t.createUser({ role: UserRole.COACH });
    traveller = await t.createUser({});
    away = await t.createUser({});
    calendarGap = await t.createUser({});

    // Four away matches played, a fifth only convoked (still to be played).
    for (const date of ['2025-09-06', '2025-09-13', '2025-09-20', '2025-09-27']) await match(date, [traveller]);
    upcomingAwayMatchId = await match(dayOffset(7), [traveller], { played: false });

    // Away for 40 days while the team kept playing without him.
    await match('2025-10-04', [away]);
    await match('2025-10-25', []);
    await match('2025-11-15', [away]);

    // 40 days between two matches, but nobody played in between.
    await match('2025-12-06', [calendarGap]);
    await match('2026-01-17', [calendarGap]);
  });
  afterAll(() => t.close());

  it('does not count a convocation for a match not played yet', async () => {
    expect(await earned(traveller, 'routard')).toBe(false);
  });

  it('counts it once the match is played', async () => {
    await t.http().patch(`/api/matches/${upcomingAwayMatchId}`).set(auth(coach)).send({ date: '2025-10-11' });
    await t
      .http()
      .patch(`/api/matches/${upcomingAwayMatchId}`)
      .set(auth(coach))
      .send({ scoreHome: 1, scoreAway: 2, status: 'PLAYED' });
    expect(await earned(traveller, 'routard')).toBe(true);
  });

  it('"L\'Intérimaire" needs the team to have played without him during the absence', async () => {
    expect(await earned(away, 'interimaire')).toBe(true);
    expect(await earned(calendarGap, 'interimaire')).toBe(false);
  });
});
