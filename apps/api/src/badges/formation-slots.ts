/** The formation presets of the composition step, server side — row height (y, in % from the
 * top, goal at the bottom) and the position code of each slot, left to right. MUST stay in
 * sync with apps/web/src/features/matches/formations.ts (FORMATIONS): a composition only
 * ever stores each starter's x/y, which the composition step always lays out on these exact
 * rows (players are swapped between slots, never dragged freely), so the rows are what turn
 * a saved x/y back into "MDF" or "DG" for matches saved before slot codes were stored. */
const D4 = ['DG', 'DC', 'DC', 'DD'];
const D5 = ['DG', 'DC', 'DC', 'DC', 'DD'];
const D3 = ['DC', 'DC', 'DC'];

interface Row {
  y: number;
  slots: string[];
}

const row = (y: number, slots: string[]): Row => ({ y, slots });

export const FORMATION_ROWS: Record<string, Row[]> = {
  '4-4-2 à plat': [row(70, D4), row(45, ['MG', 'MC', 'MC', 'MD']), row(18, ['BU', 'BU'])],
  '4-4-2 losange': [row(72, D4), row(58, ['MDF']), row(44, ['MG', 'MD']), row(31, ['MOC']), row(16, ['BU', 'BU'])],
  '4-3-3': [row(70, D4), row(45, ['MC', 'MDF', 'MC']), row(18, ['AG', 'BU', 'AD'])],
  '3-5-2': [row(72, D3), row(45, ['MG', 'MC', 'MDF', 'MC', 'MD']), row(18, ['BU', 'BU'])],
  '3-4-3': [row(72, D3), row(45, ['MG', 'MC', 'MC', 'MD']), row(18, ['AG', 'BU', 'AD'])],
  '5-3-2': [row(75, D5), row(45, ['MC', 'MDF', 'MC']), row(18, ['BU', 'BU'])],
  '4-1-4-1': [row(72, D4), row(58, ['MDF']), row(38, ['MG', 'MC', 'MC', 'MD']), row(16, ['BU'])],
  '4-5-1': [row(70, D4), row(42, ['MG', 'MC', 'MDF', 'MC', 'MD']), row(16, ['BU'])],
  '3-4-1-2': [row(72, D3), row(52, ['MG', 'MC', 'MC', 'MD']), row(33, ['MOC']), row(16, ['BU', 'BU'])],
  '4-2-3-1': [row(72, D4), row(55, ['MDF', 'MDF']), row(35, ['AG', 'MOC', 'AD']), row(15, ['BU'])],
};

const GOALKEEPER_Y = 92;
const same = (a: number, b: number) => Math.abs(a - b) < 0.01;

/** Slot code of the n-th of `count` players spread over a row of `slots` (fewer players than
 * slots when the squad is short — spread proportionally, keeping both ends). */
function codeInRow(slots: string[], index: number, count: number): string {
  if (count === slots.length || count <= 1) return slots[count <= 1 ? Math.floor((slots.length - 1) / 2) : index];
  return slots[Math.round((index * (slots.length - 1)) / (count - 1))];
}

/** Rebuilds each starter's slot code from a saved composition's coordinates: the goalkeeper
 * sits alone at y=92, the others on the rows of whichever preset matches the saved rows best,
 * ordered left to right. Returns an empty map when the layout doesn't come from a preset. */
export function slotCodesFromLayout(starters: { id: string; x: number | null; y: number | null }[]): Map<string, string> {
  const result = new Map<string, string>();
  const placed = starters.filter((s) => s.x !== null && s.y !== null) as { id: string; x: number; y: number }[];
  if (placed.length === 0) return result;

  const rows: { y: number; players: { id: string; x: number }[] }[] = [];
  for (const p of placed) {
    if (same(p.y, GOALKEEPER_Y)) {
      result.set(p.id, 'GB');
      continue;
    }
    const existing = rows.find((r) => same(r.y, p.y));
    if (existing) existing.players.push({ id: p.id, x: p.x });
    else rows.push({ y: p.y, players: [{ id: p.id, x: p.x }] });
  }

  let best: { rows: Row[]; cost: number } | null = null;
  for (const formationRows of Object.values(FORMATION_ROWS)) {
    if (!rows.every((r) => formationRows.some((fr) => same(fr.y, r.y)))) continue;
    const cost = rows.reduce(
      (sum, r) => sum + Math.abs(formationRows.find((fr) => same(fr.y, r.y))!.slots.length - r.players.length),
      0,
    );
    if (!best || cost < best.cost) best = { rows: formationRows, cost };
  }
  if (!best) return result;

  for (const r of rows) {
    const slots = best.rows.find((fr) => same(fr.y, r.y))!.slots;
    const ordered = [...r.players].sort((a, b) => a.x - b.x);
    ordered.forEach((p, i) => result.set(p.id, codeInRow(slots, i, ordered.length)));
  }
  return result;
}
