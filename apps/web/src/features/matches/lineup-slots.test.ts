import { describe, expect, it } from 'vitest'
import { DEFAULT_FORMATION, FORMATIONS } from './formations'
import { formationSlots, lineForCode, reflowSlots, slotsFromOrder, slotsFromSaved } from './lineup-slots'

describe('lineup slots', () => {
  it('lays out a formation goalkeeper first, then each row left to right', () => {
    const slots = formationSlots('4-4-2 à plat')
    expect(slots).toHaveLength(11)
    expect(slots.map((s) => s.code)).toEqual(['GB', 'DG', 'DC', 'DC', 'DD', 'MG', 'MC', 'MC', 'MD', 'BU', 'BU'])
    expect(slots[0]).toMatchObject({ x: 50, y: 92, line: 'GOALKEEPER' })
    expect(slots[1]).toMatchObject({ x: 20, y: 70, line: 'DEFENDER' })
  })

  it('knows the line of each position code', () => {
    expect(['GB', 'DC', 'MDF', 'MOC', 'AG', 'BU'].map(lineForCode)).toEqual([
      'GOALKEEPER',
      'DEFENDER',
      'MIDFIELDER',
      'MIDFIELDER',
      'FORWARD',
      'FORWARD',
    ])
  })

  it('puts a saved composition back in its slots, holes included', () => {
    const spots = formationSlots('4-3-3')
    const saved = [0, 1, 2, 3, 4, 6, 9].map((i) => ({ key: `p${i}`, x: spots[i].x, y: spots[i].y }))
    const { formation, slots } = slotsFromSaved(saved)
    expect(formation).toBe('4-3-3')
    expect(slots[6]).toBe('p6')
    expect(slots[5]).toBeNull()
    expect(slots[9]).toBe('p9')
  })

  it('falls back to the row sizes for a composition saved off the fixed spots', () => {
    const saved = [
      { key: 'gk', x: 50, y: 92 },
      { key: 'd1', x: 33, y: 70 },
      { key: 'd2', x: 66, y: 70 },
      { key: 'm1', x: 50, y: 45 },
    ]
    const { slots } = slotsFromSaved(saved)
    expect(slots.slice(0, 4)).toEqual(['gk', 'd1', 'd2', 'm1'])
  })

  it('fills an ordered eleven in order', () => {
    expect(slotsFromOrder('4-4-2 à plat', ['a', 'b']).slice(0, 3)).toEqual(['a', 'b', null])
  })

  it('keeps everyone on their line when the formation changes, the extra ones go to the bench', () => {
    const slots = ['gk', 'dg', 'dc1', 'dc2', 'dd', 'mg', 'mc1', 'mc2', 'md', 'bu1', 'bu2']
    const to433 = reflowSlots('4-4-2 à plat', slots, '4-3-3')
    expect(to433.slots[0]).toBe('gk')
    expect(to433.slots.slice(1, 5)).toEqual(['dg', 'dc1', 'dc2', 'dd'])
    expect(to433.slots.filter(Boolean)).toHaveLength(11)
    expect(to433.overflow).toEqual([])

    const to541 = reflowSlots('4-4-2 à plat', slots, '5-3-2')
    expect(to541.slots.filter(Boolean)).toHaveLength(11)
  })

  it('never moves a field player into the goal, nor the goalkeeper out of it', () => {
    const keys = Object.keys(FORMATIONS)
    for (const from of keys) {
      for (const to of keys) {
        const field = formationSlots(from).map((_, i) => (i === 0 ? null : `p${i}`))
        expect(reflowSlots(from, field, to).slots[0]).toBeNull()
        const full = formationSlots(from).map((_, i) => (i === 0 ? 'gk' : `p${i}`))
        expect(reflowSlots(from, full, to).slots[0]).toBe('gk')
      }
    }
  })

  it('loses nobody and duplicates nobody, whatever the formation change', () => {
    const keys = Object.keys(FORMATIONS)
    for (const from of keys) {
      for (const to of keys) {
        // A partly filled team: every other spot taken.
        const slots = formationSlots(from).map((_, i) => (i % 2 === 0 ? `p${i}` : null))
        const before = slots.filter(Boolean).sort()
        const { slots: next, overflow } = reflowSlots(from, slots, to)
        const after = [...next.filter((k): k is string => !!k), ...overflow].sort()
        expect(after).toEqual(before)
      }
    }
  })

  it('a midfielder with no midfield spot left takes a free spot on another line before the bench', () => {
    // 3-5-2 → 4-4-2: one midfielder too many, one defender spot more.
    const slots = formationSlots('3-5-2').map((_, i) => `p${i}`)
    const { slots: next, overflow } = reflowSlots('3-5-2', slots, '4-4-2 à plat')
    expect(overflow).toEqual([])
    expect(next.filter(Boolean)).toHaveLength(11)
  })

  it('matches a saved spot within half a point, not beyond', () => {
    const spots = formationSlots('4-3-3')
    const near = spots.map((s, i) => ({ key: `p${i}`, x: s.x + 0.49, y: s.y - 0.49 }))
    expect(slotsFromSaved(near)).toMatchObject({ formation: '4-3-3' })
    expect(slotsFromSaved(near).slots).toEqual(spots.map((_, i) => `p${i}`))
    // Half a point off: no longer the fixed spots, so the row-size guess takes over.
    const off = spots.map((s, i) => ({ key: `p${i}`, x: s.x + 0.5, y: s.y }))
    expect(slotsFromSaved(off).slots.filter(Boolean)).toHaveLength(11)
  })

  it('an empty composition gives the default formation with every spot empty', () => {
    const { formation, slots } = slotsFromSaved([])
    expect(formation).toBe(DEFAULT_FORMATION)
    expect(slots.every((k) => k === null)).toBe(true)
  })
})
