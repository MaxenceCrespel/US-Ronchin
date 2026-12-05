import { Award, evaluatePlayer, exactPostOf, MatchFact, PlayerHistory } from './badge-evaluator';
import { slotCodesFromLayout } from './formation-slots';

const TODAY = '2026-12-04';

function history(over: Partial<PlayerHistory> = {}): PlayerHistory {
  return {
    userId: 'u1',
    birthDate: null,
    today: TODAY,
    matches: [],
    goals: [],
    assists: [],
    yellows: [],
    reds: [],
    trainings: [],
    sessions: [],
    validatedPresentSessionIds: new Set(),
    teamMatches: [],
    dernierDeCordeeSeasons: [],
    ...over,
  };
}

let seq = 0;
function match(date: string, over: Partial<MatchFact> = {}): MatchFact {
  seq += 1;
  return {
    matchId: `m${seq}`,
    date,
    homeAway: 'HOME',
    scoreFor: 2,
    scoreAgainst: 1,
    isStarter: true,
    line: 'MIDFIELDER',
    post: 'MC',
    goals: 0,
    assists: 0,
    cards: 0,
    reds: 0,
    motm: false,
    patron: false,
    ratingAvg: null,
    voteClosed: false,
    votedMotm: false,
    ...over,
  };
}

/** One date per day going back from `start`, oldest first. */
function days(start: string, count: number, step = 1): string[] {
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(`${start}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + i * step);
    return d.toISOString().slice(0, 10);
  });
}

const tiersOf = (awards: Award[], key: string, season = '') =>
  awards
    .filter((a) => a.key === key && a.season === season)
    .sort((a, b) => a.tier - b.tier)
    .map((a) => [a.tier, a.reachedAt]);

describe('evaluatePlayer', () => {
  it('climbs a career badge tier by tier, each dated on the match that reached it', () => {
    const dates = days('2025-09-06', 16, 7);
    const { awards } = evaluatePlayer(history({ matches: dates.map((d) => match(d)) }));
    expect(tiersOf(awards, 'veteran')).toEqual([[0, dates[14]]]);
  });

  it('keeps a streak tier once the streak is broken', () => {
    const dates = days('2026-09-01', 12, 3);
    const trainings = dates.map((date, i) => ({
      sessionId: `s${i}`,
      date,
      present: i !== 10,
      declared: null,
      actual: null,
    }));
    const { awards, progress } = evaluatePlayer(history({ trainings }));
    expect(tiersOf(awards, 'increvable', '2026-2027')).toEqual([
      [0, dates[4]],
      [1, dates[9]],
    ]);
    expect(progress.find((p) => p.key === 'increvable')?.value).toBe(10);
  });

  it('counts a season badge again from zero every season, the past season keeping its tiers', () => {
    const goals = [
      ...days('2025-09-01', 10, 2).map((date) => ({ date, minute: 10, penalty: false })),
      { date: '2026-09-12', minute: 5, penalty: false },
    ];
    const { awards, activeSeasons } = evaluatePlayer(history({ goals }));
    expect(tiersOf(awards, 'buteur', '2025-2026').map(([tier]) => tier)).toEqual([0, 1]);
    expect(tiersOf(awards, 'buteur', '2026-2027')).toEqual([[0, '2026-09-12']]);
    expect(activeSeasons).toEqual(['2026-2027', '2025-2026']);
  });

  it('judges a former career badge season by season: counts restart and a streak stops on 31 July', () => {
    const matches = [
      match('2026-05-09', { motm: true }),
      match('2026-06-13', { motm: true }),
      match('2026-07-11', { motm: true }),
      match('2026-08-29', { motm: true }),
    ];
    const trainings = [...days('2026-07-01', 4, 7), ...days('2026-08-05', 3, 7)].map((date, i) => ({
      sessionId: `s${i}`,
      date,
      present: true,
      declared: null,
      actual: null,
    }));
    const { awards } = evaluatePlayer(history({ matches, trainings }));
    expect(tiersOf(awards, 'motm', '2025-2026')).toEqual([
      [0, '2026-05-09'],
      [1, '2026-07-11'],
    ]);
    expect(tiersOf(awards, 'motm', '2026-2027')).toEqual([[0, '2026-08-29']]);
    // 7 trainings in a row, but 4 before and 3 after 1 August: no Increvable (5) either side.
    expect(awards.filter((a) => a.key === 'increvable')).toEqual([]);
    expect(awards.filter((a) => a.key === 'motm' && a.season === '')).toEqual([]);
  });

  it('Le Métronome needs 10 rated matches in the season, then never drops a tier', () => {
    const dates = days('2026-09-01', 12, 7);
    const notes = [7.6, 7.6, 7.6, 7.6, 7.6, 7.6, 7.6, 7.6, 7.6, 7.6, 3, 3];
    const matches = dates.map((d, i) => match(d, { ratingAvg: notes[i], voteClosed: true }));
    const { awards } = evaluatePlayer(history({ matches }));
    expect(tiersOf(awards, 'metronome', '2026-2027').map(([tier, date]) => [tier, date])).toEqual([
      [0, dates[9]],
      [1, dates[9]],
      [2, dates[9]],
      [3, dates[9]],
    ]);
  });

  it('Le Cadenas counts defenders and goalkeepers in the same run of clean sheets', () => {
    const matches = [
      match('2026-09-05', { line: 'DEFENDER', scoreAgainst: 0 }),
      match('2026-09-12', { line: 'GOALKEEPER', scoreAgainst: 0 }),
      match('2026-09-19', { line: 'DEFENDER', scoreAgainst: 0 }),
    ];
    const { awards } = evaluatePlayer(history({ matches }));
    expect(tiersOf(awards, 'cadenas', '2026-2027')).toEqual([
      [0, '2026-09-12'],
      [1, '2026-09-19'],
    ]);
    expect(tiersOf(awards, 'muraille', '2026-2027')).toEqual([
      [0, '2026-09-05'],
      [1, '2026-09-19'],
    ]);
    expect(tiersOf(awards, 'mains', '2026-2027')).toEqual([[0, '2026-09-12']]);
  });

  it('Le Super Sub counts a goal or an assist after coming off the bench', () => {
    const matches = [
      match('2026-09-05', { isStarter: false, assists: 1 }),
      match('2026-09-12', { isStarter: false, goals: 1 }),
      match('2026-09-19', { isStarter: true, goals: 2 }),
      match('2026-09-26', { isStarter: false, goals: 1, assists: 1 }),
    ];
    const { awards } = evaluatePlayer(history({ matches }));
    expect(tiersOf(awards, 'supersub', '2026-2027')).toEqual([
      [0, '2026-09-05'],
      [1, '2026-09-26'],
    ]);
  });

  it('Le Polyvalent counts distinct exact posts played as a starter only', () => {
    const matches = [
      match('2026-09-05', { post: 'DG' }),
      match('2026-09-12', { post: 'DC' }),
      match('2026-09-19', { post: 'DC' }),
      match('2026-09-26', { isStarter: false, post: null }),
      match('2026-10-03', { post: 'MDF' }),
    ];
    const { awards, progress } = evaluatePlayer(history({ matches }));
    expect(tiersOf(awards, 'polyvalent', '2026-2027')).toEqual([[0, '2026-10-03']]);
    expect(progress.find((p) => p.key === 'polyvalent')?.value).toBe(3);
  });

  it("L'Intérimaire needs the team to have played without the player during the absence", () => {
    const away = [match('2026-01-10'), match('2026-03-01')];
    const teamMatches = [
      { id: away[0].matchId, date: '2026-01-10', presentOnSheet: true },
      { id: 'team', date: '2026-02-07', presentOnSheet: false },
      { id: away[1].matchId, date: '2026-03-01', presentOnSheet: true },
    ];
    expect(tiersOf(evaluatePlayer(history({ matches: away, teamMatches })).awards, 'interimaire', '2025-2026')).toEqual([
      [0, '2026-03-01'],
    ]);
    expect(
      tiersOf(evaluatePlayer(history({ matches: away, teamMatches: teamMatches.filter((m) => m.id !== 'team') })).awards, 'interimaire', '2025-2026'),
    ).toEqual([]);
  });

  it('Le Survivant de l’Hiver is judged only once the winter is over, on the coach’s pointage', () => {
    const sessions = [
      { id: 'd1', date: '2025-12-02', cancelled: false },
      { id: 'd2', date: '2025-12-09', cancelled: true },
      { id: 'j1', date: '2026-01-13', cancelled: false },
    ];
    const all = new Set(['d1', 'j1']);
    expect(
      tiersOf(evaluatePlayer(history({ sessions, validatedPresentSessionIds: all })).awards, 'survivant_hiver', '2025-2026'),
    ).toEqual([[0, '2026-01-31']]);
    expect(
      tiersOf(
        evaluatePlayer(history({ sessions, validatedPresentSessionIds: new Set(['d1']) })).awards,
        'survivant_hiver',
        '2025-2026',
      ),
    ).toEqual([]);
    const ongoing = [{ id: 'd3', date: '2026-12-01', cancelled: false }];
    expect(
      tiersOf(
        evaluatePlayer(history({ sessions: ongoing, validatedPresentSessionIds: new Set(['d3']) })).awards,
        'survivant_hiver',
        '2026-2027',
      ),
    ).toEqual([]);
  });

  it('Le Couteau Suisse needs a tier in 15 different evolving badges', () => {
    const progressOf = (h: PlayerHistory) => evaluatePlayer(h).progress.find((p) => p.key === 'swiss_army')?.value;
    const { awards } = evaluatePlayer(history({ matches: [match('2026-09-05')] }));
    expect(awards.some((a) => a.key === 'swiss_army')).toBe(false);
    expect(progressOf(history())).toBe(0);
  });

  it('Le Silencieux: the first ten matches without a goal, an assist or a card', () => {
    const dates = days('2026-08-08', 11, 7);
    const clean = evaluatePlayer(history({ matches: dates.map((d) => match(d)) }));
    expect(tiersOf(clean.awards, 'silent_hero', '2026-2027')).toEqual([[0, dates[9]]]);
    const carded = evaluatePlayer(history({ matches: dates.map((d, i) => match(d, { cards: i === 3 ? 1 : 0 })) }));
    expect(tiersOf(carded.awards, 'silent_hero', '2026-2027')).toEqual([]);
  });

  it('Le Dernier de Cordée lands on the season it was decided for', () => {
    const { awards } = evaluatePlayer(history({ dernierDeCordeeSeasons: ['2025-2026'] }));
    expect(tiersOf(awards, 'dernier_de_cordee', '2025-2026')).toEqual([[0, '2026-07-31']]);
  });
});

describe('exact posts', () => {
  it('uses the stored slot code, folding wide midfielders and wingers into one lane', () => {
    expect(exactPostOf('MDF', 50, 45)).toBe('MDF');
    expect(exactPostOf('AG', 25, 18)).toBe('CG');
    expect(exactPostOf('MD', 80, 45)).toBe('CD');
  });

  it('rebuilds slot codes from a saved 4-3-3, telling the defensive midfielder apart', () => {
    const xs3 = [25, 50, 75];
    const xs4 = [20, 40, 60, 80];
    const starters = [
      { id: 'gk', x: 50, y: 92 },
      ...xs4.map((x, i) => ({ id: `d${i}`, x, y: 70 })),
      ...xs3.map((x, i) => ({ id: `m${i}`, x, y: 45 })),
      ...xs3.map((x, i) => ({ id: `a${i}`, x, y: 18 })),
    ];
    const codes = slotCodesFromLayout(starters);
    expect(codes.get('gk')).toBe('GB');
    expect([0, 1, 2, 3].map((i) => codes.get(`d${i}`))).toEqual(['DG', 'DC', 'DC', 'DD']);
    expect([0, 1, 2].map((i) => codes.get(`m${i}`))).toEqual(['MC', 'MDF', 'MC']);
    expect([0, 1, 2].map((i) => codes.get(`a${i}`))).toEqual(['AG', 'BU', 'AD']);
  });

  it('falls back on the pitch coordinates when no preset matches', () => {
    expect(exactPostOf(null, 10, 70)).toBe('DG');
    expect(exactPostOf(null, 50, 55)).toBe('MDF');
    expect(exactPostOf(null, 50, 30)).toBe('MOC');
    expect(exactPostOf(null, 90, 20)).toBe('CD');
    expect(exactPostOf(null, null, null)).toBeNull();
  });
});
