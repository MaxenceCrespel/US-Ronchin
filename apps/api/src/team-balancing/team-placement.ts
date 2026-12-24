import { PlayerSeparationRule } from '../users/entities/player-separation-rule.entity';

/** Who `userId` must never share a team with, according to the admin's separation rules. */
export function separatedPartnersOf(
  userId: string,
  rules: Pick<PlayerSeparationRule, 'userAId' | 'userBId'>[],
): Set<string> {
  const partners = new Set<string>();
  for (const r of rules) {
    if (r.userAId === userId) partners.add(r.userBId);
    else if (r.userBId === userId) partners.add(r.userAId);
  }
  return partners;
}

/** The team a late arrival goes to: the smallest one — except a team holding someone they're
 * separated from, which is skipped as long as another team is at most one player larger
 * (headcount stays the first priority, exactly as in the full split). If every team is either
 * in conflict or too big, the smallest one wins and the rule is simply not honoured. Between
 * equally small teams, the weaker one by total training level (`teamLevels`) gets the
 * newcomer — without levels, the lowest index. */
export function pickTeamForNewcomer(
  teamCounts: number[],
  teamsWithPartner: Set<number>,
  teamLevels?: number[],
): number {
  const smallest = Math.min(...teamCounts);
  const acceptable = teamCounts
    .map((_, team) => team)
    .filter((team) => !teamsWithPartner.has(team) && teamCounts[team] <= smallest + 1);
  const pool = acceptable.length > 0 ? acceptable : teamCounts.map((_, team) => team);
  const better = (team: number, best: number) =>
    teamCounts[team] < teamCounts[best] ||
    (teamCounts[team] === teamCounts[best] && !!teamLevels && teamLevels[team] < teamLevels[best]);
  return pool.reduce((best, team) => (better(team, best) ? team : best), pool[0]);
}

/** Convenience for callers holding the current assignments: counts per team, which teams
 * already contain one of the newcomer's separated partners and, when `levelOf` is given, each
 * team's total level for the tie-break. */
export function teamsForNewcomer<A extends { userId: string | null; teamIndex: number }>(
  assignments: A[],
  teamCount: number,
  partners: Set<string>,
  levelOf?: (a: A) => number,
): number {
  const counts = new Array<number>(teamCount).fill(0);
  const levels = new Array<number>(teamCount).fill(0);
  const conflicting = new Set<number>();
  for (const a of assignments) {
    counts[a.teamIndex]++;
    if (levelOf) levels[a.teamIndex] += levelOf(a);
    if (a.userId && partners.has(a.userId)) conflicting.add(a.teamIndex);
  }
  return pickTeamForNewcomer(counts, conflicting, levelOf ? levels : undefined);
}

/** Level used for each assignment when weighing teams: the player's own training level, or —
 * for a guest, a walk-in or anyone without a record — the mean of the known levels among these
 * assignments (`fallback` when nobody has one), the same estimate as the coach's level view. */
export function assignmentLevels(
  assignments: { id: string; userId: string | null }[],
  levelByUserId: Map<string, number>,
  fallback: number,
): Map<string, number> {
  const known = assignments
    .map((a) => (a.userId ? levelByUserId.get(a.userId) : undefined))
    .filter((level): level is number => level !== undefined);
  const estimate = known.length > 0 ? known.reduce((sum, level) => sum + level, 0) / known.length : fallback;
  return new Map(
    assignments.map((a) => [a.id, (a.userId ? levelByUserId.get(a.userId) : undefined) ?? estimate]),
  );
}

export interface RebalanceCandidate {
  id: string;
  userId: string | null;
  teamIndex: number;
  level: number;
  goalkeeper: boolean;
  /** When they joined their team (ms) — the most recent one moves on a tie. */
  joinedAt: number;
}

/** After someone drops out, the one move that brings the headcounts back within one player:
 * someone from the biggest team goes to the smallest. Among the candidates, never a separated
 * partner of anyone already on the target team and, if possible, not a goalkeeper; then the
 * one whose move leaves the two teams' total levels closest (most recent joiner on a tie).
 * Everyone else stays where they are. `null` when the teams are already within one player. */
export function pickRebalanceMove(
  assignments: RebalanceCandidate[],
  teamCount: number,
  rules: { userAId: string; userBId: string }[],
): { id: string; toTeam: number } | null {
  const counts = new Array<number>(teamCount).fill(0);
  const levels = new Array<number>(teamCount).fill(0);
  for (const a of assignments) {
    counts[a.teamIndex]++;
    levels[a.teamIndex] += a.level;
  }
  const teams = counts.map((_, team) => team);
  const from = teams.reduce((best, t) => (counts[t] > counts[best] ? t : best), 0);
  const to = teams.reduce(
    (best, t) => (counts[t] < counts[best] || (counts[t] === counts[best] && levels[t] < levels[best]) ? t : best),
    0,
  );
  if (counts[from] - counts[to] < 2) return null;

  const onTarget = new Set(assignments.filter((a) => a.teamIndex === to && a.userId).map((a) => a.userId!));
  const movable = assignments.filter((a) => a.teamIndex === from);
  const allowed = movable.filter(
    (a) => !a.userId || ![...separatedPartnersOf(a.userId, rules)].some((p) => onTarget.has(p)),
  );
  let pool = allowed.length > 0 ? allowed : movable;
  const fieldPlayers = pool.filter((a) => !a.goalkeeper);
  if (fieldPlayers.length > 0) pool = fieldPlayers;

  const gapAfter = (a: RebalanceCandidate) => Math.abs(levels[from] - a.level - (levels[to] + a.level));
  const best = pool.reduce((winner, a) => {
    const diff = gapAfter(a) - gapAfter(winner);
    return diff < 0 || (diff === 0 && a.joinedAt > winner.joinedAt) ? a : winner;
  });
  return { id: best.id, toTeam: to };
}

/** Smallest gain (in average training-level points) worth swapping two players for: below it,
 * the teams are left alone rather than reshuffled for a marginal difference. */
export const MIN_SWAP_GAIN = 2;

export interface SwapCandidate extends RebalanceCandidate {
  /** Pitch line of their main position (goalkeeper, defence, midfield, attack); null if unknown. */
  band: string | null;
}

/** Once the headcounts are even, the one swap between the strongest and the weakest team (by
 * average level) that brings their averages closest — e.g. a strong late arrival who had to
 * join the already stronger side. Only between two players of the same line (a goalkeeper only
 * for a goalkeeper; an unknown position with any outfield player), never leaving someone with a
 * player they are separated from, and only when it narrows the gap by at least `minGain`
 * points. `null` when no swap is worth it. */
export function pickRebalanceSwap(
  assignments: SwapCandidate[],
  teamCount: number,
  rules: { userAId: string; userBId: string }[],
  minGain = MIN_SWAP_GAIN,
): { a: string; aToTeam: number; b: string; bToTeam: number } | null {
  const counts = new Array<number>(teamCount).fill(0);
  const totals = new Array<number>(teamCount).fill(0);
  for (const a of assignments) {
    counts[a.teamIndex]++;
    totals[a.teamIndex] += a.level;
  }
  const teams = counts.map((_, t) => t).filter((t) => counts[t] > 0);
  if (teams.length < 2) return null;
  const avg = (t: number) => totals[t] / counts[t];
  const strong = teams.reduce((best, t) => (avg(t) > avg(best) ? t : best));
  const weak = teams.reduce((best, t) => (avg(t) < avg(best) ? t : best));
  if (strong === weak) return null;
  const gap = avg(strong) - avg(weak);

  const sameLine = (x: SwapCandidate, y: SwapCandidate) => {
    const keeper = (c: SwapCandidate) => c.goalkeeper || c.band === 'GOALKEEPER';
    if (keeper(x) || keeper(y)) return keeper(x) && keeper(y);
    return x.band === null || y.band === null || x.band === y.band;
  };
  const clashes = (mover: SwapCandidate, team: number, leaving: SwapCandidate) => {
    if (!mover.userId) return false;
    const partners = separatedPartnersOf(mover.userId, rules);
    return assignments.some((o) => o.teamIndex === team && o.id !== leaving.id && o.userId && partners.has(o.userId));
  };

  let best: { x: SwapCandidate; y: SwapCandidate; gapAfter: number } | null = null;
  for (const x of assignments.filter((a) => a.teamIndex === strong)) {
    for (const y of assignments.filter((a) => a.teamIndex === weak)) {
      if (!sameLine(x, y) || clashes(x, weak, y) || clashes(y, strong, x)) continue;
      const gapAfter = Math.abs(
        (totals[strong] - x.level + y.level) / counts[strong] - (totals[weak] - y.level + x.level) / counts[weak],
      );
      if (!best || gapAfter < best.gapAfter) best = { x, y, gapAfter };
    }
  }
  if (!best || gap - best.gapAfter < minGain) return null;
  return { a: best.x.id, aToTeam: weak, b: best.y.id, bToTeam: strong };
}
