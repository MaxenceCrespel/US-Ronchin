import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { LineupPitchEditor, type LineupCandidate, type LineupState } from './LineupPitchEditor'
import { formationSlots } from './lineup-slots'

const FORMATION = '4-4-2 à plat'
const player = (key: string, positions: string[], response: LineupCandidate['response'] = 'PRESENT'): LineupCandidate => ({
  key,
  firstName: key,
  lastName: 'X',
  positions,
  response,
  isGuest: false,
})

const BASE: LineupCandidate[] = [
  player('Gardien', ['GB']),
  player('Defenseur', ['DC']),
  player('Absent', ['DC'], 'ABSENT'),
  player('Muet', ['BU'], 'NONE'),
]

const empty = (formation = FORMATION): LineupState => ({
  slots: formationSlots(formation).map(() => null),
  bench: [],
  spectators: [],
})

/** The editor with its state kept like the match page keeps it, so every change shows. */
function setup(opts: { value?: LineupState; candidates?: LineupCandidate[] } = {}) {
  const changes: LineupState[] = []
  const onRemoveGuest = vi.fn()
  const onFormationChange = vi.fn()
  let guests = 0
  function Harness() {
    const [value, setValue] = useState(opts.value ?? empty())
    const [formation, setFormation] = useState(FORMATION)
    const [candidates, setCandidates] = useState(opts.candidates ?? BASE)
    return (
      <LineupPitchEditor
        candidates={candidates}
        formation={formation}
        value={value}
        notes={{}}
        onChange={(next) => {
          changes.push(next)
          setValue(next)
        }}
        onFormationChange={(f, next) => {
          onFormationChange(f, next)
          setFormation(f)
          setValue(next)
        }}
        onNoteChange={() => {}}
        onAddGuest={(firstName, lastName) => {
          const key = `guest-${++guests}`
          setCandidates((c) => [...c, { key, firstName, lastName, positions: [], response: 'PRESENT', isGuest: true }])
          return key
        }}
        onRemoveGuest={onRemoveGuest}
      />
    )
  }
  render(<Harness />)
  return { user: userEvent.setup(), changes, last: () => changes[changes.length - 1], onRemoveGuest, onFormationChange }
}

describe('LineupPitchEditor', () => {
  it('a tapped empty spot asks who played there, then the next empty spot opens by itself', async () => {
    const { user, last } = setup()
    await user.click(screen.getByRole('button', { name: 'GB : poste vide' }))
    const sheet = screen.getByRole('dialog', { name: 'Poste GB — qui a joué là ?' })
    // Those who usually play the spot come first.
    expect(within(sheet).getByText('Jouent habituellement GB')).toBeInTheDocument()
    await user.click(within(sheet).getByRole('button', { name: /Gardien X/ }))
    expect(last().slots[0]).toBe('Gardien')
    expect(screen.getByRole('dialog', { name: 'Poste DG — qui a joué là ?' })).toBeInTheDocument()
  })

  it('the sheet closes once the last empty spot is filled', async () => {
    const slots = formationSlots(FORMATION).map((_, i) => (i === 10 ? null : `p${i}`))
    const candidates = [...BASE, ...slots.filter((k): k is string => !!k).map((k) => player(k, ['MC']))]
    const { user, last } = setup({ value: { slots, bench: [], spectators: [] }, candidates })
    await user.click(screen.getByRole('button', { name: 'BU : poste vide' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /Defenseur X/ }))
    expect(last().slots[10]).toBe('Defenseur')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('a player put on a taken spot sends the previous one to the bench, nobody twice', async () => {
    const value = { ...empty(), bench: ['Defenseur'] }
    value.slots[0] = 'Gardien'
    const { user, last } = setup({ value })
    await user.click(screen.getByRole('button', { name: 'GB : Gardien X' }))
    // A substitute is offered to come on, flagged as such.
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /Defenseur X.*rempl\./ }))
    expect(last().slots[0]).toBe('Defenseur')
    expect(last().bench).toEqual(['Gardien'])
    const everywhere = [...last().slots.filter(Boolean), ...last().bench, ...last().spectators]
    expect(new Set(everywhere).size).toBe(everywhere.length)
  })

  it('« Tous en remplaçants » benches the present players only, never the absent or silent ones', async () => {
    const { user, last } = setup()
    await user.click(screen.getByRole('button', { name: 'Tous en remplaçants' }))
    expect(last().bench).toEqual(['Gardien', 'Defenseur'])
  })

  it('absent and silent players stay one tap away in the picker', async () => {
    const { user } = setup()
    await user.click(screen.getByRole('button', { name: 'DG : poste vide' }))
    const sheet = screen.getByRole('dialog')
    expect(within(sheet).queryByRole('button', { name: /Absent X/ })).toBeNull()
    await user.click(within(sheet).getByRole('button', { name: /Afficher les absents ou sans réponse \(2\)/ }))
    expect(within(sheet).getByRole('button', { name: /Absent X/ })).toBeInTheDocument()
  })

  it('a player without an account needs a first name, and lands on the tapped spot', async () => {
    const { user, last } = setup()
    await user.click(screen.getByRole('button', { name: 'GB : poste vide' }))
    const sheet = screen.getByRole('dialog')
    const add = within(sheet).getByRole('button', { name: /Joueur non inscrit/ })
    expect(add).toBeDisabled()
    await user.type(within(sheet).getByLabelText('Prénom du joueur non inscrit'), '   ')
    expect(add).toBeDisabled()
    await user.clear(within(sheet).getByLabelText('Prénom du joueur non inscrit'))
    await user.type(within(sheet).getByLabelText('Prénom du joueur non inscrit'), 'Karim')
    await user.click(add)
    expect(last().slots[0]).toBe('guest-1')
    expect(screen.getByRole('button', { name: 'GB : Karim' })).toBeInTheDocument()
  })

  it('« Retirer » forgets a guest, but only takes a registered player off the sheet', async () => {
    const value = { ...empty(), bench: ['Defenseur'] }
    const { user, last, onRemoveGuest } = setup({ value })
    await user.click(screen.getByRole('button', { name: 'Defenseur X' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /Retirer/ }))
    expect(last().bench).toEqual([])
    expect(onRemoveGuest).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'GB : poste vide' }))
    await user.type(screen.getByLabelText('Prénom du joueur non inscrit'), 'Karim')
    await user.click(screen.getByRole('button', { name: /Joueur non inscrit/ }))
    await user.click(screen.getByRole('button', { name: 'Fermer' }))
    await user.click(screen.getByRole('button', { name: 'GB : Karim' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /Retirer/ }))
    expect(onRemoveGuest).toHaveBeenCalledWith('guest-1')
  })

  it('a formation change keeps everyone and sends whoever no longer fits to the bench', async () => {
    const slots = formationSlots(FORMATION).map((_, i) => `p${i}`)
    const candidates = [...BASE, ...slots.map((k) => player(k, ['MC']))]
    const { user, onFormationChange } = setup({ value: { slots, bench: [], spectators: [] }, candidates })
    await user.click(screen.getByRole('radio', { name: '4-3-3' }))
    const [formation, next] = onFormationChange.mock.calls[0] as [string, LineupState]
    expect(formation).toBe('4-3-3')
    expect([...next.slots.filter(Boolean), ...next.bench].sort()).toEqual([...slots].sort())
  })

  it('a drag released away from any button does not swallow the next tap', async () => {
    const value = empty()
    value.slots[0] = 'Gardien'
    const { last } = setup({ value })
    const keeper = screen.getByRole('button', { name: 'GB : Gardien X' })
    // Drag the keeper off and let go nowhere: no click follows on the button.
    fireEvent.pointerDown(keeper, { pointerId: 1, clientX: 10, clientY: 10 })
    fireEvent.pointerMove(keeper, { pointerId: 1, clientX: 60, clientY: 60 })
    fireEvent.pointerUp(keeper, { pointerId: 1, clientX: 60, clientY: 60 })
    expect(last()).toBeUndefined()
    // A real tap a moment later must still open the picker.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 1000)
    fireEvent.click(screen.getByRole('button', { name: 'DG : poste vide' }))
    vi.useRealTimers()
    expect(screen.getByRole('dialog', { name: 'Poste DG — qui a joué là ?' })).toBeInTheDocument()
  })
})
