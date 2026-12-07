import { DEFAULT_FORMATION, FORMATIONS, guessFormation } from './formations'

export type PitchLine = 'GOALKEEPER' | 'DEFENDER' | 'MIDFIELDER' | 'FORWARD'

/** One fixed spot of a formation on the pitch — the lineup editor fills these one by one, so a
 * spot can stay empty (short squad, or simply not picked yet) without the others moving. */
export interface PitchSlot {
  code: string
  x: number
  y: number
  line: PitchLine
}

/** Line of a slot or profile position code (same abbreviations as SUB_POSITION_ABBR). */
export function lineForCode(code: string): PitchLine {
  if (code === 'GB') return 'GOALKEEPER'
  if (code.startsWith('D')) return 'DEFENDER'
  if (code === 'BU' || code === 'AG' || code === 'AD') return 'FORWARD'
  return 'MIDFIELDER'
}

/** Every slot of a formation, goalkeeper first then each row left to right — the same spots
 * (and so the same saved x/y) as the composition step always used for a full XI. */
export function formationSlots(formationKey: string): PitchSlot[] {
  const formation = FORMATIONS[formationKey] ?? FORMATIONS[DEFAULT_FORMATION]
  return [
    { code: 'GB', x: 50, y: 92, line: 'GOALKEEPER' },
    ...formation.rows.flatMap((row) =>
      row.slots.map((code, j) => ({ code, x: (100 / (row.slots.length + 1)) * (j + 1), y: row.y, line: lineForCode(code) })),
    ),
  ]
}

export interface SavedStarter {
  key: string
  x: number | null
  y: number | null
}

/** Puts back a saved composition's starters in their slots. Tries every formation and keeps
 * the first whose spots hold every saved x/y; an older composition saved with a short squad
 * (spread over the rows, so off the fixed spots) falls back to the row-size guess, filled in
 * order: goalkeeper, then each row left to right. */
export function slotsFromSaved(starters: SavedStarter[]): { formation: string; slots: (string | null)[] } {
  const placed = starters.filter((s) => s.x != null && s.y != null)
  if (placed.length > 0 && placed.length === starters.length) {
    for (const key of Object.keys(FORMATIONS)) {
      const spots = formationSlots(key)
      const slots: (string | null)[] = spots.map(() => null)
      const fits = placed.every((s) => {
        const i = spots.findIndex((spot, k) => !slots[k] && Math.abs(spot.x - s.x!) < 0.5 && Math.abs(spot.y - s.y!) < 0.5)
        if (i < 0) return false
        slots[i] = s.key
        return true
      })
      if (fits) return { formation: key, slots }
    }
  }
  const ordered = [...starters].sort((a, b) => (b.y ?? 0) - (a.y ?? 0) || (a.x ?? 0) - (b.x ?? 0))
  const rowSizes: number[] = []
  let lastY: number | null = null
  for (const s of ordered.slice(1)) {
    if (lastY !== null && Math.abs((s.y ?? 0) - lastY) < 0.01) rowSizes[rowSizes.length - 1] += 1
    else rowSizes.push(1)
    lastY = s.y ?? 0
  }
  const formation = rowSizes.length > 0 ? guessFormation(rowSizes) : DEFAULT_FORMATION
  return { formation, slots: slotsFromOrder(formation, ordered.map((s) => s.key)) }
}

/** Fills a formation's slots in order (goalkeeper first) — for an ordered XI such as the
 * starting eleven validated before the match. */
export function slotsFromOrder(formationKey: string, keys: (string | null)[]): (string | null)[] {
  return formationSlots(formationKey).map((_, i) => keys[i] ?? null)
}

/** Moves the players to another formation: each keeps a slot with the same code if there is
 * one, else one on the same line, else any free slot. Those who no longer fit (a formation
 * with fewer slots on their line and none free) come back in `overflow`, for the bench. */
export function reflowSlots(
  fromFormation: string,
  slots: (string | null)[],
  toFormation: string,
): { slots: (string | null)[]; overflow: string[] } {
  const from = formationSlots(fromFormation)
  const to = formationSlots(toFormation)
  const next: (string | null)[] = to.map(() => null)
  const players = slots.map((key, i) => (key ? { key, code: from[i].code, line: from[i].line } : null)).filter((p) => p !== null)
  const pending: typeof players = []
  for (const p of players) {
    const i = to.findIndex((spot, k) => !next[k] && spot.code === p.code)
    if (i >= 0) next[i] = p.key
    else pending.push(p)
  }
  const stillPending: typeof players = []
  for (const p of pending) {
    const i = to.findIndex((spot, k) => !next[k] && spot.line === p.line)
    if (i >= 0) next[i] = p.key
    else stillPending.push(p)
  }
  const overflow: string[] = []
  for (const p of stillPending) {
    const i = next.findIndex((k, idx) => !k && to[idx].line !== 'GOALKEEPER')
    if (i >= 0) next[i] = p.key
    else overflow.push(p.key)
  }
  return { slots: next, overflow }
}
