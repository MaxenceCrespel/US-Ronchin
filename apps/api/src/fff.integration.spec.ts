import { bearer, createTestApp, TestApp, TestUser } from './test-utils/test-app';
import { UserRole } from './users/entities/user.entity';
import { FffScraperService } from './fff-sync/fff-scraper.service';
import { Match } from './matches/entities/match.entity';
import { PushNotificationsService } from './push-notifications/push-notifications.service';

const scraped = (over: Record<string, unknown> = {}) => ({
  fffMatchId: 'F1',
  date: '2026-10-04',
  kickOffTime: '15:00',
  opponent: 'FC Un',
  homeAway: 'HOME',
  venue: null,
  competition: 'D6 Poule A',
  scoreHome: null,
  scoreAway: null,
  played: false,
  matchDetailUrl: 'https://epreuves.fff.fr/match/1',
  surface: null,
  ...over,
});

describe('FFF sync & standings (real stack, scraper faked)', () => {
  let t: TestApp;
  let coach: TestUser;
  let player: TestUser;
  let admin: TestUser;
  const scraper = {
    scrapeMatches: jest.fn(),
    scrapeVenue: jest.fn(),
    scrapeStandings: jest.fn(),
    scrapeChampionship: jest.fn(),
    scrapeChampionshipCalendar: jest.fn(),
    scrapeCupResults: jest.fn(),
  };
  const KEY = { 'x-sync-api-key': 'test-sync-api-key' };
  const TEAM_URL = 'https://epreuves.fff.fr/competition/club/12345-us-ronchin/equipe/abc';
  const CHAMPIONSHIP_URL = 'https://epreuves.fff.fr/competition/engagement/455070-seniors-reserve-niv1/phase/1/1/accueil';
  const CUP_URL = 'https://epreuves.fff.fr/competition/engagement/459041-coupe-des-flandres-reserve/phase/1/1/accueil';

  beforeAll(async () => {
    t = await createTestApp([{ provide: FffScraperService, useValue: scraper }]);
    coach = await t.createUser({ role: UserRole.COACH });
    player = await t.createUser();
    admin = await t.createUser({ role: UserRole.SUPERADMIN });
  });
  afterAll(() => t.close());

  it('refuses to sync until the team URL is configured', async () => {
    const res = await t.http().post('/api/fff-sync/run').set(bearer(coach.token));
    expect(res.status).toBe(400);
    expect((await t.http().post('/api/fff-sync/run').set(bearer(player.token))).status).toBe(403);
    await t.http().patch('/api/settings').set(bearer(coach.token)).send({
      fffTeamUrl: TEAM_URL,
      fffChampionshipUrl: CHAMPIONSHIP_URL,
      fffCupUrl: CUP_URL,
    });
  });

  it('scrapes, resolves the venue lazily, creates then updates matches', async () => {
    scraper.scrapeMatches.mockResolvedValue([
      scraped(),
      scraped({ fffMatchId: 'F2', opponent: 'FC Deux', homeAway: 'AWAY', date: '2026-09-20', played: true, scoreHome: 1, scoreAway: 4, venue: 'Stade Deux', surface: 'Synthétique', matchDetailUrl: null }),
    ]);
    scraper.scrapeVenue.mockResolvedValue({ venue: 'Stade Un', surface: 'Pelouse Naturelle' });
    const run = await t.http().post('/api/fff-sync/run').set(bearer(coach.token));
    expect(run.status).toBe(201);
    expect(run.body).toMatchObject({ status: 'SUCCESS', matchesFound: 2, matchesCreated: 2, matchesUpdated: 0 });
    expect(scraper.scrapeVenue).toHaveBeenCalledTimes(1);

    const matches = await t.repo(Match).find({ order: { date: 'ASC' } });
    expect(matches.map((m) => m.opponent)).toEqual(['FC Deux', 'FC Un']);
    expect(matches[0]).toMatchObject({ status: 'PLAYED', scoreHome: 1, scoreAway: 4, venue: 'Stade Deux' });
    expect(matches[1]).toMatchObject({ status: 'SCHEDULED', venue: 'Stade Un', surface: 'Pelouse Naturelle' });

    // resync: a changed kickoff updates in place, the known venue is not re-fetched
    scraper.scrapeVenue.mockClear();
    scraper.scrapeMatches.mockResolvedValue([scraped({ kickOffTime: '16:30' })]);
    const again = await t.http().post('/api/fff-sync/run').set(bearer(coach.token));
    expect(again.body).toMatchObject({ matchesCreated: 0, matchesUpdated: 1 });
    expect(scraper.scrapeVenue).not.toHaveBeenCalled();
    expect((await t.repo(Match).findOneByOrFail({ fffMatchId: 'F1' })).kickOffTime).toMatch(/^16:30/);
  });

  it('a home/away swap made by the coach carries the crests and survives the sync', async () => {
    const district = (over: Record<string, unknown> = {}) =>
      scraped({
        fffMatchId: 'F7',
        opponent: 'FC Sept',
        date: '2026-12-13',
        venue: 'Stade Ronchin',
        homeLogo: 'https://logo/ronchin.png',
        awayLogo: 'https://logo/sept.png',
        ...over,
      });
    scraper.scrapeVenue.mockResolvedValue(null);
    scraper.scrapeMatches.mockResolvedValue([district()]);
    await t.http().post('/api/fff-sync/run').set(bearer(coach.token));
    const { id } = await t.repo(Match).findOneByOrFail({ fffMatchId: 'F7' });

    const flip = await t
      .http()
      .patch(`/api/matches/${id}`)
      .set(bearer(coach.token))
      .send({ homeAway: 'AWAY', venue: 'Stade Sept' });
    expect(flip.status).toBe(200);
    const expected = {
      homeAway: 'AWAY',
      venue: 'Stade Sept',
      homeLogo: 'https://logo/sept.png',
      awayLogo: 'https://logo/ronchin.png',
    };
    expect(await t.repo(Match).findOneByOrFail({ id })).toMatchObject({ ...expected, homeAwayOverridden: true });

    // The district still lists the old side: the swap, the crests and the venue stay ours,
    // and its score is read the other way round.
    scraper.scrapeMatches.mockResolvedValue([district({ played: true, scoreHome: 1, scoreAway: 3 })]);
    await t.http().post('/api/fff-sync/run').set(bearer(coach.token));
    expect(await t.repo(Match).findOneByOrFail({ id })).toMatchObject({ ...expected, scoreHome: 3, scoreAway: 1 });

    // Once the district publishes the swap, it takes over again and the override clears.
    scraper.scrapeMatches.mockResolvedValue([
      district({
        homeAway: 'AWAY',
        venue: 'Stade Sept',
        homeLogo: 'https://logo/sept.png',
        awayLogo: 'https://logo/ronchin.png',
        played: true,
        scoreHome: 3,
        scoreAway: 1,
      }),
    ]);
    await t.http().post('/api/fff-sync/run').set(bearer(coach.token));
    expect(await t.repo(Match).findOneByOrFail({ id })).toMatchObject({
      ...expected,
      scoreHome: 3,
      scoreAway: 1,
      homeAwayOverridden: false,
    });
  });

  it('flipping home/away: the score follows, a same-side edit swaps nothing, a re-flip undoes it', async () => {
    const district = (over: Record<string, unknown> = {}) =>
      scraped({
        fffMatchId: 'F8',
        opponent: 'FC Huit',
        date: '2026-12-20',
        homeLogo: 'https://logo/ronchin.png',
        awayLogo: 'https://logo/huit.png',
        played: true,
        scoreHome: 2,
        scoreAway: 0,
        ...over,
      });
    scraper.scrapeVenue.mockResolvedValue(null);
    scraper.scrapeMatches.mockResolvedValue([district()]);
    await t.http().post('/api/fff-sync/run').set(bearer(coach.token));
    const { id } = await t.repo(Match).findOneByOrFail({ fffMatchId: 'F8' });
    const patch = (body: object) => t.http().patch(`/api/matches/${id}`).set(bearer(coach.token)).send(body);
    const original = {
      homeAway: 'HOME',
      homeLogo: 'https://logo/ronchin.png',
      awayLogo: 'https://logo/huit.png',
      scoreHome: 2,
      scoreAway: 0,
    };

    // Same side sent back (the edit form always sends it): nothing moves.
    expect((await patch({ homeAway: 'HOME', venue: 'Stade' })).status).toBe(200);
    expect(await t.repo(Match).findOneByOrFail({ id })).toMatchObject({ ...original, homeAwayOverridden: false });

    // Flip: crests and the played score follow the side.
    await patch({ homeAway: 'AWAY' });
    expect(await t.repo(Match).findOneByOrFail({ id })).toMatchObject({
      homeAway: 'AWAY',
      homeLogo: 'https://logo/huit.png',
      awayLogo: 'https://logo/ronchin.png',
      scoreHome: 0,
      scoreAway: 2,
      homeAwayOverridden: true,
    });

    // Re-flip before the district publishes anything: back to the original sheet, and the
    // next sync — now agreeing with us — clears the override without touching anything.
    await patch({ homeAway: 'HOME' });
    expect(await t.repo(Match).findOneByOrFail({ id })).toMatchObject(original);
    await t.http().post('/api/fff-sync/run').set(bearer(coach.token));
    expect(await t.repo(Match).findOneByOrFail({ id })).toMatchObject({ ...original, homeAwayOverridden: false });

    // A score sent with the flip is already meant for the new side.
    await patch({ homeAway: 'AWAY', scoreHome: 5, scoreAway: 1 });
    expect(await t.repo(Match).findOneByOrFail({ id })).toMatchObject({ homeAway: 'AWAY', scoreHome: 5, scoreAway: 1 });

    // Only one side's score sent with the flip: it is set as sent, the other one still follows.
    await patch({ homeAway: 'HOME', scoreHome: 3 });
    expect(await t.repo(Match).findOneByOrFail({ id })).toMatchObject({ homeAway: 'HOME', scoreHome: 3, scoreAway: 5 });
  });

  it('flipping a friendly without crests keeps them empty and swaps the score', async () => {
    const created = await t
      .http()
      .post('/api/matches')
      .set(bearer(coach.token))
      .send({ opponent: 'Amis FC', date: '2026-12-27', homeAway: 'HOME' });
    expect(created.status).toBe(201);
    const id = created.body.id as string;
    await t.http().patch(`/api/matches/${id}`).set(bearer(coach.token)).send({ scoreHome: 4, scoreAway: 1 });
    await t.http().patch(`/api/matches/${id}`).set(bearer(coach.token)).send({ homeAway: 'AWAY' });
    expect(await t.repo(Match).findOneByOrFail({ id })).toMatchObject({
      homeAway: 'AWAY',
      homeLogo: null,
      awayLogo: null,
      scoreHome: 1,
      scoreAway: 4,
    });
  });

  it('logs a scraper failure instead of throwing', async () => {
    scraper.scrapeMatches.mockRejectedValue(new Error('WAF blocked'));
    const res = await t.http().post('/api/fff-sync/run').set(bearer(coach.token));
    expect(res.body).toMatchObject({ status: 'ERROR', errorMessage: 'WAF blocked' });
    const logs = await t.http().get('/api/fff-sync/logs').set(bearer(coach.token));
    expect(logs.body.length).toBeGreaterThanOrEqual(3);
    expect((await t.http().get('/api/fff-sync/logs').set(bearer(player.token))).status).toBe(403);
  });

  it('the local script path is protected by the shared API key', async () => {
    expect((await t.http().get('/api/fff-sync/sync-target')).status).toBe(401);
    expect((await t.http().get('/api/fff-sync/sync-target').set({ 'x-sync-api-key': 'wrong' })).status).toBe(401);
    const target = await t.http().get('/api/fff-sync/sync-target').set(KEY);
    expect(target.body.fffTeamUrl).toBe(TEAM_URL);
    expect(target.body.fffChampionshipUrl).toBe(CHAMPIONSHIP_URL);
    expect(target.body.fffCupUrl).toBe(CUP_URL);
    const existing = await t.http().get('/api/fff-sync/existing-matches').set(KEY);
    expect(existing.body.length).toBeGreaterThanOrEqual(2);

    const imp = await t.http().post('/api/fff-sync/import').set(KEY).send({ matches: [scraped({ fffMatchId: 'F9', opponent: 'FC Neuf', date: '2026-11-01' })] });
    expect(imp.status).toBe(201);
    expect(imp.body).toMatchObject({ status: 'SUCCESS', matchesCreated: 1 });
    expect((await t.http().post('/api/fff-sync/import').set(KEY).send({ matches: [{ opponent: 'x' }] })).status).toBe(400);
  });

  it('standings: sync, import, read and logs', async () => {
    const row = (rank: number, teamName: string) => ({ rank, teamName, points: 30 - rank, played: 10, won: 6, drawn: 2, lost: 2, goalsFor: 20, goalsAgainst: 10, goalDifference: 10 });
    // With a championship link configured, the standings come from the championship page.
    scraper.scrapeChampionship.mockResolvedValue({ standings: [row(1, 'FC Leader'), row(2, 'US RONCHIN')], matches: [] });
    const sync = await t.http().post('/api/standings/sync').set(bearer(coach.token));
    expect(sync.status).toBe(201);
    expect(sync.body).toMatchObject({ status: 'SUCCESS', teamsFound: 2 });
    const table = await t.http().get('/api/standings').set(bearer(player.token));
    expect(table.body.map((r: { teamName: string }) => r.teamName)).toEqual(['FC Leader', 'US RONCHIN']);
    expect(table.body[1].isUs).toBe(true);
    expect(table.body[0].isUs).toBe(false);

    expect(scraper.scrapeStandings).not.toHaveBeenCalled();

    scraper.scrapeChampionship.mockRejectedValue(new Error('blocked'));
    expect((await t.http().post('/api/standings/sync').set(bearer(coach.token))).body).toMatchObject({ status: 'ERROR', errorMessage: 'blocked' });

    const imp = await t.http().post('/api/standings/import').set(KEY).send({ standings: [row(1, 'A'), row(2, 'B'), row(3, 'C')] });
    expect(imp.body).toMatchObject({ status: 'SUCCESS', teamsFound: 3 });
    expect((await t.http().get('/api/standings').set(bearer(player.token))).body).toHaveLength(3);
    expect((await t.http().post('/api/standings/import').set(KEY).send({ standings: [] })).body.teamsFound).toBe(0);
    // An empty scrape (transient WAF block, page not loaded...) must never wipe real data —
    // this silently emptied the table in production on 2026-10-14.
    expect((await t.http().get('/api/standings').set(bearer(player.token))).body).toHaveLength(3);
    const logs = await t.http().get('/api/standings/logs').query({ limit: 2 }).set(bearer(admin.token));
    expect(logs.body).toHaveLength(2);
    // the sync status is the admin's concern only
    expect((await t.http().get('/api/standings/logs').set(bearer(coach.token))).status).toBe(403);
    expect((await t.http().get('/api/standings/logs').set(bearer(player.token))).status).toBe(403);

    // a failed local run is reported and becomes the last sync shown
    expect((await t.http().post('/api/standings/sync-failure').send({ errorMessage: 'x' })).status).toBe(401);
    expect((await t.http().post('/api/standings/sync-failure').set(KEY).send({})).status).toBe(400);
    const failure = await t.http().post('/api/standings/sync-failure').set(KEY).send({ errorMessage: 'GET … → 403' });
    expect(failure.status).toBeLessThan(300);
    const last = (await t.http().get('/api/standings/logs').query({ limit: 1 }).set(bearer(admin.token))).body[0];
    expect(last).toMatchObject({ status: 'ERROR', errorMessage: 'Synchro locale : GET … → 403' });
    expect((await t.http().post('/api/standings/sync').set(bearer(player.token))).status).toBe(403);
  });

  it('pool matches: sync, import and read — every pairing, ours included', async () => {
    const row = (over: Record<string, unknown> = {}) => ({
      fffMatchId: 'P1',
      date: '2026-10-04',
      matchday: 'Journée 5',
      homeTeam: 'US RONCHIN',
      awayTeam: 'FC Un',
      scoreHome: null,
      scoreAway: null,
      played: false,
      ...over,
    });
    scraper.scrapeChampionshipCalendar.mockResolvedValue([
      row(),
      row({ fffMatchId: 'P2', homeTeam: 'FC Deux', awayTeam: 'FC Trois', played: true, scoreHome: 2, scoreAway: 1 }),
    ]);
    const sync = await t.http().post('/api/standings/pool-matches/sync').set(bearer(coach.token));
    expect(sync.status).toBe(201);
    expect(sync.body).toMatchObject({ importedCount: 2 });

    const list = await t.http().get('/api/standings/pool-matches').set(bearer(player.token));
    expect(list.body).toHaveLength(2);
    const ours = list.body.find((m: { fffMatchId: string }) => m.fffMatchId === 'P1');
    const theirs = list.body.find((m: { fffMatchId: string }) => m.fffMatchId === 'P2');
    expect(ours).toMatchObject({ isUs: true, played: false });
    expect(theirs).toMatchObject({ isUs: false, played: true, scoreHome: 2, scoreAway: 1, matchId: null });
    expect((await t.http().post('/api/standings/pool-matches/sync').set(bearer(player.token))).status).toBe(403);

    // isUs links straight to our own fiche for that opponent/date — the earlier "scrapes,
    // resolves the venue lazily..." test already created one against FC Un on 2026-10-04,
    // the same pairing P1 uses here. A pairing between two other clubs (P2) never gets one,
    // even though it shares the same date.
    const ownMatch = await t.repo(Match).findOne({ where: { opponent: 'FC Un', date: '2026-10-04' } });
    expect(ownMatch).not.toBeNull();
    expect(ours.matchId).toBe(ownMatch!.id);

    const imp = await t
      .http()
      .post('/api/standings/pool-matches/import')
      .set(KEY)
      .send({ matches: [row({ fffMatchId: 'P3', homeTeam: 'FC Quatre', awayTeam: 'FC Cinq' })] });
    expect(imp.body).toMatchObject({ importedCount: 1 });
    // A fresh import replaces the previous set, same as standings
    expect((await t.http().get('/api/standings/pool-matches').set(bearer(player.token))).body).toHaveLength(1);
  });

  it('cup matches: sync, import and read — every pairing of the round, ours included', async () => {
    const row = (over: Record<string, unknown> = {}) => ({
      fffMatchId: 'C1',
      date: '2026-10-18',
      round: '1er tour',
      homeTeam: 'LILLE AFS GUINEE',
      awayTeam: 'RONCHIN US',
      scoreHome: null,
      scoreAway: null,
      played: false,
      ...over,
    });
    scraper.scrapeCupResults.mockResolvedValue([
      row(),
      row({ fffMatchId: 'C2', homeTeam: 'FC Deux', awayTeam: 'FC Trois', played: true, scoreHome: 4, scoreAway: 3 }),
    ]);
    const sync = await t.http().post('/api/standings/cup-matches/sync').set(bearer(coach.token));
    expect(sync.status).toBe(201);
    expect(sync.body).toMatchObject({ importedCount: 2 });

    const list = await t.http().get('/api/standings/cup-matches').set(bearer(player.token));
    expect(list.body).toHaveLength(2);
    const ours = list.body.find((m: { fffMatchId: string }) => m.fffMatchId === 'C1');
    const theirs = list.body.find((m: { fffMatchId: string }) => m.fffMatchId === 'C2');
    expect(ours).toMatchObject({ isUs: true, played: false, round: '1er tour', matchId: null });
    expect(theirs).toMatchObject({ isUs: false, played: true, scoreHome: 4, scoreAway: 3, matchId: null });
    expect((await t.http().post('/api/standings/cup-matches/sync').set(bearer(player.token))).status).toBe(403);

    // Same linking as the pool-matches test above, but starting from no own fiche at all —
    // nothing matches until one actually exists for that date/opponent.
    await t
      .http()
      .post('/api/fff-sync/import')
      .set(KEY)
      .send({ matches: [scraped({ fffMatchId: 'OWN-CUP', opponent: 'LILLE AFS GUINEE', date: '2026-10-18' })] });
    const relinked = await t.http().get('/api/standings/cup-matches').set(bearer(player.token));
    const ownMatch = await t.repo(Match).findOne({ where: { opponent: 'LILLE AFS GUINEE', date: '2026-10-18' } });
    expect(relinked.body.find((m: { fffMatchId: string }) => m.fffMatchId === 'C1').matchId).toBe(ownMatch!.id);
    expect(relinked.body.find((m: { fffMatchId: string }) => m.fffMatchId === 'C2').matchId).toBeNull();

    const imp = await t
      .http()
      .post('/api/standings/cup-matches/import')
      .set(KEY)
      .send({ matches: [row({ fffMatchId: 'C3', homeTeam: 'FC Quatre', awayTeam: 'FC Cinq' })] });
    expect(imp.body).toMatchObject({ importedCount: 1 });
    expect((await t.http().get('/api/standings/cup-matches').set(bearer(player.token))).body).toHaveLength(1);
  });

  it('cup matches: notifies the squad once when our next round is drawn', async () => {
    const push = jest.spyOn(t.get<PushNotificationsService>(PushNotificationsService), 'sendToUsers');
    const cup = (fffMatchId: string, round: string, date: string, homeTeam: string, awayTeam: string) => ({
      fffMatchId, date, round, homeTeam, awayTeam, scoreHome: null, scoreAway: null, played: false,
    });
    const firstRound = [cup('R1', '1er tour', '2026-10-18', 'LILLE AFS GUINEE', 'RONCHIN US'), cup('R1B', '1er tour', '2026-10-18', 'FC Deux', 'FC Trois')];
    const importCup = (matches: unknown[]) => t.http().post('/api/standings/cup-matches/import').set(KEY).send({ matches });

    await importCup(firstRound);
    push.mockClear();
    await importCup(firstRound);
    expect(push).not.toHaveBeenCalled();

    // Other clubs' pairings of the new round don't count, only ours.
    const secondRound = [...firstRound, cup('R2', '2eme tour', '2027-02-21', 'RONCHIN US', 'FC Six'), cup('R2B', '2eme tour', '2027-02-21', 'FC Deux', 'FC Sept')];
    expect((await importCup(secondRound)).body).toMatchObject({ importedCount: 4 });
    expect(push).toHaveBeenCalledTimes(1);
    const [targets, payload] = push.mock.calls[0];
    expect(targets).toEqual(expect.arrayContaining([player.user.id, coach.user.id]));
    expect(payload).toEqual({
      title: 'Coupe : 2eme tour',
      body: 'Tirage connu : on reçoit FC Six le dimanche 21/02.',
      url: '/coupe',
    });

    push.mockClear();
    await importCup(secondRound);
    expect(push).not.toHaveBeenCalled();

    // A push failure never blocks the import.
    push.mockRejectedValueOnce(new Error('push down'));
    const thirdRound = [...secondRound, cup('R3', '3eme tour', '2027-03-21', 'FC Huit', 'RONCHIN US')];
    expect((await importCup(thirdRound)).body).toMatchObject({ importedCount: 5 });
    expect(push).toHaveBeenCalledWith(expect.any(Array), expect.objectContaining({ body: 'Tirage connu : on va chez FC Huit le dimanche 21/03.' }));
    push.mockRestore();
  });
});
