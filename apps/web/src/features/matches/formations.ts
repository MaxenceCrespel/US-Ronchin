import { SUB_POSITION_ABBR } from '@/lib/labels'
import type { PlayerSubPosition } from '@/lib/types'

export interface FormationRow {
  /** Row size — doubles as the ratio used to spread fewer than 11 players over the rows. */
  ratio: number
  y: number
  /** Position code expected in each slot of the row, left to right (same abbreviations as a
   * player's profile positions, see SUB_POSITION_ABBR). */
  slots: string[]
}

const row = (y: number, slots: string[]): FormationRow => ({ ratio: slots.length, y, slots })
const D4 = ['DG', 'DC', 'DC', 'DD']
const D5 = ['DG', 'DC', 'DC', 'DC', 'DD']
const D3 = ['DC', 'DC', 'DC']

export const FORMATIONS: Record<string, { label: string; rows: FormationRow[] }> = {
  '4-4-2 à plat': {
    label: '4-4-2 à plat',
    rows: [row(70, D4), row(45, ['MG', 'MC', 'MC', 'MD']), row(18, ['BU', 'BU'])],
  },
  '4-4-2 losange': {
    label: '4-4-2 losange',
    rows: [row(72, D4), row(58, ['MDF']), row(44, ['MG', 'MD']), row(31, ['MOC']), row(16, ['BU', 'BU'])],
  },
  '4-3-3': {
    label: '4-3-3',
    rows: [row(70, D4), row(45, ['MC', 'MDF', 'MC']), row(18, ['AG', 'BU', 'AD'])],
  },
  '3-5-2': {
    label: '3-5-2',
    rows: [row(72, D3), row(45, ['MG', 'MC', 'MDF', 'MC', 'MD']), row(18, ['BU', 'BU'])],
  },
  '3-4-3': {
    label: '3-4-3',
    rows: [row(72, D3), row(45, ['MG', 'MC', 'MC', 'MD']), row(18, ['AG', 'BU', 'AD'])],
  },
  '5-3-2': {
    label: '5-3-2',
    rows: [row(75, D5), row(45, ['MC', 'MDF', 'MC']), row(18, ['BU', 'BU'])],
  },
  '4-1-4-1': {
    label: '4-1-4-1',
    rows: [row(72, D4), row(58, ['MDF']), row(38, ['MG', 'MC', 'MC', 'MD']), row(16, ['BU'])],
  },
  '4-5-1': {
    label: '4-5-1',
    rows: [row(70, D4), row(42, ['MG', 'MC', 'MDF', 'MC', 'MD']), row(16, ['BU'])],
  },
  '3-4-1-2': {
    label: '3-4-1-2',
    rows: [row(72, D3), row(52, ['MG', 'MC', 'MC', 'MD']), row(33, ['MOC']), row(16, ['BU', 'BU'])],
  },
  '4-2-3-1': {
    label: '4-2-3-1',
    rows: [row(72, D4), row(55, ['MDF', 'MDF']), row(35, ['AG', 'MOC', 'AD']), row(15, ['BU'])],
  },
}
export const DEFAULT_FORMATION = '4-4-2 à plat'

/** How `total` outfield players spread over rows of the given sizes (largest remainders) —
 * what the composition step's layoutForFormation uses when the squad is short. */
export function splitByRatio(total: number, ratios: number[]): number[] {
  const sum = ratios.reduce((a, b) => a + b, 0)
  const raw = ratios.map((r) => (r / sum) * total)
  const floors = raw.map(Math.floor)
  const remainder = total - floors.reduce((a, b) => a + b, 0)
  const order = raw
    .map((v, i) => ({ i, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac)
  for (let k = 0; k < remainder; k++) floors[order[k].i] += 1
  return floors
}

/** Slot code of the n-th of `count` players spread over a row of `slots` — fewer players than
 * slots when the squad is short, spread proportionally keeping both ends. MUST match codeInRow
 * in apps/api/src/badges/formation-slots.ts, which rebuilds the same codes from saved x/y. */
function codeInRow(slots: string[], index: number, count: number): string {
  if (count === slots.length || count <= 1) return slots[count <= 1 ? Math.floor((slots.length - 1) / 2) : index]
  return slots[Math.round((index * (slots.length - 1)) / (count - 1))]
}

/** Exact position code of every starter as the composition step lays them out (same rows and
 * counts as layoutForFormation): 'GB' for the goalkeeper at index 0, then each row left to
 * right. Keep in sync with apps/api/src/badges/formation-slots.ts (slotCodesFromLayout). */
export function slotCodesForLayout(formationKey: string, starterIds: string[]): Record<string, string> {
  const out: Record<string, string> = {}
  if (starterIds.length === 0) return out
  const [gk, ...rest] = starterIds
  out[gk] = 'GB'
  const formation = FORMATIONS[formationKey] ?? FORMATIONS[DEFAULT_FORMATION]
  const counts = splitByRatio(rest.length, formation.rows.map((r) => r.ratio))
  let cursor = 0
  formation.rows.forEach((row, i) => {
    const ids = rest.slice(cursor, cursor + counts[i])
    cursor += counts[i]
    ids.forEach((id, j) => {
      out[id] = codeInRow(row.slots, j, ids.length)
    })
  })
  return out
}

/** Position code of each slot, in lineup order (index 0 = goalkeeper). */
export function slotCodes(formationKey: string, ids: string[]): Record<string, string> {
  const out: Record<string, string> = {}
  if (ids.length === 0) return out
  out[ids[0]] = 'GB'
  const codes = (FORMATIONS[formationKey] ?? FORMATIONS[DEFAULT_FORMATION]).rows.flatMap((r) => r.slots)
  ids.slice(1).forEach((id, i) => {
    if (codes[i]) out[id] = codes[i]
  })
  return out
}

export function positionCodes(positions: PlayerSubPosition[] | null | undefined): string[] {
  return (positions ?? []).map((p) => SUB_POSITION_ABBR[p])
}

/** Reverse of MatchDetailPage's layoutForFormation: guesses which formation produced this
 * defence→attack row-size signature (goalkeeper excluded). Only a per-player x/y is ever
 * persisted with a saved composition, never the formation label itself, so reopening one
 * has to recover "4-2-3-1" from what the saved rows actually look like — [4, 2, 3, 1] — or
 * the formation picker silently reverts to DEFAULT_FORMATION even though the saved layout
 * is still shown correctly. Falls back to DEFAULT_FORMATION when nothing matches exactly
 * (fewer than 11 starters, or no saved coordinates yet). */
export function guessFormation(rowSizes: number[]): string {
  for (const [key, f] of Object.entries(FORMATIONS)) {
    const sizes = f.rows.map((r) => r.slots.length)
    if (sizes.length === rowSizes.length && sizes.every((n, i) => n === rowSizes[i])) return key
  }
  return DEFAULT_FORMATION
}
