import {
  assignmentLevels,
  pickRebalanceMove,
  pickRebalanceSwap,
  pickTeamForNewcomer,
  separatedPartnersOf,
  teamsForNewcomer,
  type RebalanceCandidate,
} from './team-placement';

describe('separatedPartnersOf', () => {
  it('finds a player on either side of a rule', () => {
    const rules = [
      { userAId: 'a', userBId: 'b' },
      { userAId: 'c', userBId: 'a' },
      { userAId: 'x', userBId: 'y' },
    ];
    expect([...separatedPartnersOf('a', rules)].sort()).toEqual(['b', 'c']);
    expect(separatedPartnersOf('z', rules).size).toBe(0);
  });
});

describe('pickTeamForNewcomer', () => {
  it('takes the smallest team', () => {
    expect(pickTeamForNewcomer([5, 3], new Set())).toBe(1);
  });

  it('takes the lowest index on a tie', () => {
    expect(pickTeamForNewcomer([4, 4], new Set())).toBe(0);
  });

  it('skips a team holding a separated partner when another is at most one player bigger', () => {
    expect(pickTeamForNewcomer([4, 5], new Set([0]))).toBe(1);
    expect(pickTeamForNewcomer([4, 4], new Set([0]))).toBe(1);
  });

  it('keeps headcount first: will not unbalance by two just to honour a rule', () => {
    expect(pickTeamForNewcomer([3, 5], new Set([0]))).toBe(0);
  });

  it('puts the newcomer on the smallest team when every team is in conflict', () => {
    expect(pickTeamForNewcomer([4, 5], new Set([0, 1]))).toBe(0);
  });

  it('works with more than two teams', () => {
    expect(pickTeamForNewcomer([3, 3, 4], new Set([0, 1]))).toBe(2);
  });

  it('between equally small teams, takes the weaker one by total level', () => {
    expect(pickTeamForNewcomer([4, 4], new Set(), [260, 210])).toBe(1);
    expect(pickTeamForNewcomer([4, 4], new Set(), [200, 210])).toBe(0);
  });

  it('never trades headcount for level', () => {
    expect(pickTeamForNewcomer([3, 4], new Set(), [300, 100])).toBe(0);
  });

  it('still skips a separated partner before looking at levels', () => {
    expect(pickTeamForNewcomer([4, 4], new Set([1]), [300, 100])).toBe(0);
  });
});

describe('assignmentLevels', () => {
  it("uses each player's own level and the session mean for everyone unknown", () => {
    const levels = assignmentLevels(
      [
        { id: '1', userId: 'a' },
        { id: '2', userId: 'b' },
        { id: '3', userId: null },
        { id: '4', userId: 'new' },
      ],
      new Map([
        ['a', 80],
        ['b', 40],
      ]),
      50,
    );
    expect([...levels.values()]).toEqual([80, 40, 60, 60]);
  });

  it('falls back when nobody has a level', () => {
    expect(assignmentLevels([{ id: '1', userId: null }], new Map(), 50).get('1')).toBe(50);
  });
});

describe('pickRebalanceMove', () => {
  const p = (id: string, teamIndex: number, level: number, extra: Partial<RebalanceCandidate> = {}) => ({
    id,
    userId: id,
    teamIndex,
    level,
    goalkeeper: false,
    joinedAt: 0,
    ...extra,
  });

  it('moves nobody while the teams are within one player', () => {
    expect(pickRebalanceMove([p('a', 0, 50), p('b', 0, 50), p('c', 1, 50)], 2, [])).toBeNull();
  });

  it('moves the player that leaves the two totals closest', () => {
    // 0: 90+60+30 = 180, 1: 50 → moving 60 gives 120 v 110 (90: 90 v 140, 30: 150 v 80).
    const move = pickRebalanceMove([p('a', 0, 90), p('b', 0, 60), p('c', 0, 30), p('d', 1, 50)], 2, []);
    expect(move).toEqual({ id: 'b', toTeam: 1 });
  });

  it('leaves the keeper where he is when a field player can go', () => {
    const move = pickRebalanceMove(
      [p('gk', 0, 60, { goalkeeper: true }), p('b', 0, 90), p('c', 0, 30), p('d', 1, 50)],
      2,
      [],
    );
    expect(move?.id).not.toBe('gk');
  });

  it('never sends someone onto the team of a player he is separated from, if anyone else can go', () => {
    const move = pickRebalanceMove([p('a', 0, 60), p('b', 0, 90), p('c', 0, 30), p('d', 1, 50)], 2, [
      { userAId: 'a', userBId: 'd' },
    ]);
    expect(move?.id).not.toBe('a');
  });

  it('on a tie, moves the most recent arrival', () => {
    const move = pickRebalanceMove(
      [p('old', 0, 50, { joinedAt: 1 }), p('new', 0, 50, { joinedAt: 2 }), p('x', 0, 50), p('d', 1, 50)],
      2,
      [],
    );
    expect(move?.id).toBe('new');
  });

  it('works with more than two teams: biggest to smallest', () => {
    const move = pickRebalanceMove(
      [p('a', 0, 50), p('b', 0, 50), p('c', 0, 50), p('d', 1, 50), p('e', 1, 50), p('f', 2, 50)],
      3,
      [],
    );
    expect(move?.toTeam).toBe(2);
  });
});

describe('teamsForNewcomer', () => {
  it('reads the partner conflicts and headcounts from the current assignments', () => {
    const assignments = [
      { userId: 'karim', teamIndex: 0 },
      { userId: 'x', teamIndex: 0 },
      { userId: 'y', teamIndex: 1 },
      { userId: null, teamIndex: 1 }, // a guest slot counts toward headcount
    ];
    expect(teamsForNewcomer(assignments, 2, new Set(['karim']))).toBe(1);
    expect(teamsForNewcomer(assignments, 2, new Set())).toBe(0);
  });
});

describe('pickRebalanceSwap', () => {
  const p = (id: string, teamIndex: number, level: number, band: string | null = null, goalkeeper = false) => ({
    id,
    userId: id,
    teamIndex,
    level,
    goalkeeper,
    joinedAt: 0,
    band,
  });

  it('evens out the averages with the best swap between the strongest and the weakest team', () => {
    // 0: 40+45+60 = 145 (48.3), 1: 50+62+70 = 182 (60.7). Swapping 62 for 45 gives 54 v 55,
    // the closest of all nine possible swaps.
    const swap = pickRebalanceSwap([p('a', 0, 40), p('b', 0, 45), p('c', 0, 60), p('d', 1, 50), p('e', 1, 62), p('f', 1, 70)], 2, []);
    expect(swap).toEqual({ a: 'e', aToTeam: 0, b: 'b', bToTeam: 1 });
  });

  it('leaves the teams alone when the gain is under the threshold', () => {
    expect(pickRebalanceSwap([p('a', 0, 50), p('b', 0, 52), p('c', 1, 52), p('d', 1, 53)], 2, [])).toBeNull();
  });

  it('only swaps two players of the same line', () => {
    const teams = [p('a', 0, 40, 'DEFENDER'), p('b', 0, 40, 'DEFENDER'), p('c', 1, 70, 'FORWARD'), p('d', 1, 70, 'FORWARD')];
    expect(pickRebalanceSwap(teams, 2, [])).toBeNull();
    const swap = pickRebalanceSwap([...teams.slice(0, 3), p('d', 1, 70, 'DEFENDER')], 2, []);
    expect(swap).toEqual({ a: 'd', aToTeam: 0, b: 'a', bToTeam: 1 });
  });

  it('a goalkeeper is only ever swapped for another goalkeeper', () => {
    const teams = [p('gk0', 0, 40, 'GOALKEEPER', true), p('a', 0, 50, 'DEFENDER'), p('gk1', 1, 80, null, true), p('b', 1, 55, 'DEFENDER')];
    expect(pickRebalanceSwap(teams, 2, [])).toEqual({ a: 'gk1', aToTeam: 0, b: 'gk0', bToTeam: 1 });
  });

  it('never puts someone with a player he is separated from', () => {
    const teams = [p('a', 0, 40), p('b', 0, 50), p('c', 1, 70), p('d', 1, 60)];
    // Best would be c for b (even averages), but c would then play with a: the next best that
    // breaks no rule is chosen instead — c for a, the pair simply trading places.
    expect(pickRebalanceSwap(teams, 2, [{ userAId: 'c', userBId: 'a' }])).toEqual({
      a: 'c',
      aToTeam: 0,
      b: 'a',
      bToTeam: 1,
    });
    // a and b both separated from c and d: nothing can cross.
    expect(
      pickRebalanceSwap(teams, 2, [
        { userAId: 'c', userBId: 'a' },
        { userAId: 'c', userBId: 'b' },
        { userAId: 'd', userBId: 'a' },
        { userAId: 'd', userBId: 'b' },
      ]),
    ).toBeNull();
  });
});
