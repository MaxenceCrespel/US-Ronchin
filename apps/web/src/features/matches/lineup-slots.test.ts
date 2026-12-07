import { describe, expect, it } from 'vitest'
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
})
