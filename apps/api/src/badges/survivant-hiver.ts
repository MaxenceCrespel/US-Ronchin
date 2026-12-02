/** The winter a date belongs to, named after its December's year ("2026" = December 2026 +
 * January 2027), or null outside December/January. */
function winterOf(isoDate: string): number | null {
  const year = Number(isoDate.slice(0, 4));
  const month = isoDate.slice(5, 7);
  if (month === '12') return year;
  if (month === '01') return year - 1;
  return null;
}

/** "Le Survivant de l'Hiver": present (coach's pointage) at every non-cancelled training of
 * some December + January. Only a winter that's over counts (from February 1st) — judged on
 * the winter so far, being there on December's first session was enough to earn it. */
export function survivedAWinter(
  sessions: { id: string; date: string; cancelled: boolean }[],
  presentSessionIds: Set<string>,
  today: string,
): boolean {
  const sessionsByWinter = new Map<number, string[]>();
  for (const s of sessions) {
    const winter = s.cancelled ? null : winterOf(s.date);
    if (winter === null) continue;
    sessionsByWinter.set(winter, [...(sessionsByWinter.get(winter) ?? []), s.id]);
  }
  return [...sessionsByWinter].some(
    ([winter, ids]) => today >= `${winter + 1}-02-01` && ids.every((id) => presentSessionIds.has(id)),
  );
}
