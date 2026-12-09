import { useRef, useState } from 'react'
import { UserPlus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { FORMATIONS } from './formations'
import { formationSlots, lineForCode, reflowSlots, type PitchLine } from './lineup-slots'
import { initialsOf } from './name-format'

export type LineupResponse = 'PRESENT' | 'MAYBE' | 'ABSENT' | 'NONE'

export interface LineupCandidate {
  key: string
  firstName: string
  lastName: string
  /** Profile position codes (GB, DC, MDF...). */
  positions: string[]
  response: LineupResponse
  isGuest: boolean
}

export interface LineupState {
  slots: (string | null)[]
  bench: string[]
  spectators: string[]
}

const LINE_COLOR: Record<PitchLine, string> = {
  GOALKEEPER: 'bg-amber-400',
  DEFENDER: 'bg-club-blue',
  MIDFIELDER: 'bg-emerald-500',
  FORWARD: 'bg-rose-500',
}
const LINE_NAME: Record<PitchLine, string> = {
  GOALKEEPER: 'gardien',
  DEFENDER: 'défenseur',
  MIDFIELDER: 'milieu',
  FORWARD: 'attaquant',
}
const RESPONSE_DOT: Record<LineupResponse, string> = {
  PRESENT: 'bg-emerald-500',
  MAYBE: 'bg-amber-500',
  ABSENT: 'bg-red-500',
  NONE: 'bg-slate-300',
}

type Sheet = { kind: 'slot'; index: number } | { kind: 'bench' } | { kind: 'spectators' } | { kind: 'player'; key: string }
type DragFrom = { kind: 'slot'; index: number } | { kind: 'bench'; key: string }
interface Drag {
  from: DragFrom
  key: string
  startX: number
  startY: number
  x: number
  y: number
  moved: boolean
}

/** Starting XI + bench + spectators of a match, picked straight on the pitch: tap a spot to
 * put a player there (those who usually play that position first), drag a player onto another
 * spot to swap them, or between the pitch and the bench. Every slot is fixed — a spot left
 * empty stays empty, nobody gets shuffled around. */
export function LineupPitchEditor({
  candidates,
  formation,
  value,
  notes,
  onChange,
  onFormationChange,
  onNoteChange,
  onAddGuest,
  onRemoveGuest,
  onCopyLast,
}: {
  candidates: LineupCandidate[]
  formation: string
  value: LineupState
  notes: Record<string, string>
  onChange: (next: LineupState) => void
  onFormationChange: (formation: string, next: LineupState) => void
  onNoteChange: (key: string, note: string) => void
  /** Creates a player without an account and returns his key. */
  onAddGuest: (firstName: string, lastName: string) => string
  onRemoveGuest: (key: string) => void
  /** Fills everything from the last match's composition, when there is one. */
  onCopyLast?: () => void
}) {
  const spots = formationSlots(formation)
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const [swapFrom, setSwapFrom] = useState<number | null>(null)
  const [showOthers, setShowOthers] = useState(false)
  const [guestFirst, setGuestFirst] = useState('')
  const [guestLast, setGuestLast] = useState('')
  const [drag, setDrag] = useState<Drag | null>(null)
  const pitchRef = useRef<HTMLDivElement>(null)
  const benchRef = useRef<HTMLDivElement>(null)
  // A drag ends with a click on the dragged button — this swallows it so it doesn't also open
  // the picker. A time, not a flag: when no click follows (released elsewhere, button re-rendered
  // away), a flag would stay up and eat the coach's next real tap.
  const draggedAt = useRef(0)

  const byKey = new Map(candidates.map((c) => [c.key, c]))
  const nameOf = (key: string) => {
    const c = byKey.get(key)
    return c ? `${c.firstName} ${c.lastName}`.trim() : ''
  }
  const firstNameOf = (key: string) => byKey.get(key)?.firstName ?? ''
  const used = new Set([...value.slots.filter((k): k is string => !!k), ...value.bench, ...value.spectators])
  const free = candidates.filter((c) => !used.has(c.key))
  const available = free.filter((c) => c.isGuest || c.response === 'PRESENT' || c.response === 'MAYBE')
  const others = free.filter((c) => !c.isGuest && (c.response === 'ABSENT' || c.response === 'NONE'))
  const unplacedPresent = free.filter((c) => c.isGuest || c.response === 'PRESENT')
  const filled = value.slots.filter(Boolean).length

  const without = (list: string[], key: string) => list.filter((k) => k !== key)
  const removeEverywhere = (state: LineupState, key: string): LineupState => ({
    slots: state.slots.map((k) => (k === key ? null : k)),
    bench: without(state.bench, key),
    spectators: without(state.spectators, key),
  })

  function closeSheet() {
    setSheet(null)
    setShowOthers(false)
    setGuestFirst('')
    setGuestLast('')
  }

  function placeInSlot(index: number, key: string) {
    const next = removeEverywhere(value, key)
    const previous = next.slots[index]
    next.slots[index] = key
    if (previous) next.bench = [...next.bench, previous]
    onChange(next)
    const nextEmpty = next.slots.findIndex((k, i) => !k && i > index)
    const anyEmpty = nextEmpty >= 0 ? nextEmpty : next.slots.findIndex((k) => !k)
    if (anyEmpty >= 0) setSheet({ kind: 'slot', index: anyEmpty })
    else closeSheet()
  }

  function pick(key: string) {
    if (!sheet) return
    if (sheet.kind === 'slot') return placeInSlot(sheet.index, key)
    const next = removeEverywhere(value, key)
    if (sheet.kind === 'bench') next.bench = [...next.bench, key]
    if (sheet.kind === 'spectators') next.spectators = [...next.spectators, key]
    onChange(next)
    closeSheet()
  }

  function addGuest() {
    const first = guestFirst.trim()
    if (!first) return
    const key = onAddGuest(first, guestLast.trim())
    setGuestFirst('')
    setGuestLast('')
    pick(key)
  }

  function tapSlot(index: number) {
    if (swapFrom !== null && swapFrom !== index) {
      const slots = [...value.slots]
      ;[slots[swapFrom], slots[index]] = [slots[index], slots[swapFrom]]
      onChange({ ...value, slots })
      setSwapFrom(null)
      return
    }
    setSwapFrom(null)
    setSheet({ kind: 'slot', index })
  }

  function changeFormation(key: string) {
    const { slots, overflow } = reflowSlots(formation, value.slots, key)
    setSwapFrom(null)
    closeSheet()
    onFormationChange(key, { ...value, slots, bench: [...value.bench, ...overflow] })
  }

  // Drag and drop — a press that barely moves is a tap (opens the picker), anything further
  // drags the player: onto a spot (swap, or move if it's empty) or onto the bench.
  function startDrag(e: React.PointerEvent, from: DragFrom, key: string) {
    e.currentTarget.setPointerCapture(e.pointerId)
    setDrag({ from, key, startX: e.clientX, startY: e.clientY, x: e.clientX, y: e.clientY, moved: false })
  }
  function moveDrag(e: React.PointerEvent) {
    if (!drag) return
    const moved = drag.moved || Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 8
    setDrag({ ...drag, x: e.clientX, y: e.clientY, moved })
  }
  function endDrag(e: React.PointerEvent) {
    if (!drag) return
    const d = drag
    setDrag(null)
    // A press that didn't move is a tap: the button's own onClick handles it (keyboard too).
    if (!d.moved) return
    draggedAt.current = Date.now()
    const inside = (el: HTMLElement | null) => {
      const r = el?.getBoundingClientRect()
      return !!r && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom
    }
    if (inside(pitchRef.current)) {
      const r = pitchRef.current!.getBoundingClientRect()
      const x = ((e.clientX - r.left) / r.width) * 100
      const y = ((e.clientY - r.top) / r.height) * 100
      const target = spots
        .map((s, i) => ({ i, dist: Math.hypot(s.x - x, s.y - y) }))
        .sort((a, b) => a.dist - b.dist)[0]
      if (!target || target.dist > 16) return
      if (d.from.kind === 'slot') {
        if (d.from.index === target.i) return
        const slots = [...value.slots]
        ;[slots[d.from.index], slots[target.i]] = [slots[target.i], slots[d.from.index]]
        onChange({ ...value, slots })
      } else {
        placeInSlot(target.i, d.key)
        closeSheet()
      }
      return
    }
    if (inside(benchRef.current) && d.from.kind === 'slot') {
      const next = removeEverywhere(value, d.key)
      next.bench = [...next.bench, d.key]
      onChange(next)
    }
  }
  const dragHandlers = { onPointerMove: moveDrag, onPointerUp: endDrag, onPointerCancel: () => setDrag(null) }
  function afterDrag(action: () => void) {
    return () => {
      if (Date.now() - draggedAt.current < 400) {
        draggedAt.current = 0
        return
      }
      action()
    }
  }

  // What the picker offers for the tapped spot: the players who usually play exactly there,
  // then the same line, then the other present ones; absentees stay one tap away.
  const slotGroups = (() => {
    if (sheet?.kind !== 'slot') return []
    const spot = spots[sheet.index]
    // Substitutes first in each group — bringing one on is the most common change.
    const pool = [...value.bench.map((k) => byKey.get(k)).filter((c): c is LineupCandidate => !!c), ...available]
    const exact = pool.filter((c) => c.positions.includes(spot.code))
    const sameLine = pool.filter((c) => !exact.includes(c) && c.positions.some((p) => lineForCode(p) === spot.line))
    const rest = pool.filter((c) => !exact.includes(c) && !sameLine.includes(c))
    return [
      { title: `Jouent habituellement ${spot.code}`, players: exact },
      { title: `Autres ${LINE_NAME[spot.line]}s`, players: sameLine },
      { title: 'Autres présents et remplaçants', players: rest },
    ].filter((g) => g.players.length > 0)
  })()

  const sheetPlayerKey =
    sheet?.kind === 'slot' ? value.slots[sheet.index] : sheet?.kind === 'player' ? sheet.key : null
  const sheetPlayerPlace =
    sheetPlayerKey == null
      ? null
      : value.slots.includes(sheetPlayerKey)
        ? 'slot'
        : value.bench.includes(sheetPlayerKey)
          ? 'bench'
          : 'spectators'

  const sheetTitle =
    sheet?.kind === 'slot'
      ? sheetPlayerKey
        ? `${spots[sheet.index].code} — ${nameOf(sheetPlayerKey)}`
        : `Poste ${spots[sheet.index].code} — qui a joué là ?`
      : sheet?.kind === 'bench'
        ? 'Ajouter un remplaçant'
        : sheet?.kind === 'spectators'
          ? 'Ajouter un spectateur (présent sans jouer)'
          : sheetPlayerKey
            ? nameOf(sheetPlayerKey)
            : ''

  const chip = (c: LineupCandidate) => (
    <button
      key={c.key}
      type="button"
      onClick={() => pick(c.key)}
      className="border-input hover:bg-accent flex min-h-10 items-center gap-1.5 rounded-full border bg-white px-3 text-sm font-medium"
    >
      <span className={cn('size-2 rounded-full', c.isGuest ? 'bg-slate-500' : RESPONSE_DOT[c.response])} aria-hidden="true" />
      {c.firstName} {c.lastName}
      {c.positions.length > 0 && <span className="text-muted-foreground text-xs">{c.positions.join('/')}</span>}
      {c.isGuest && <span className="text-muted-foreground text-xs">(non inscrit)</span>}
      {value.bench.includes(c.key) && <span className="text-club-blue text-xs font-semibold">rempl.</span>}
    </button>
  )

  const placedChip = (key: string, tone: 'bench' | 'spectators') => (
    <button
      key={key}
      type="button"
      {...(tone === 'bench' ? { onPointerDown: (e: React.PointerEvent) => startDrag(e, { kind: 'bench', key }, key), ...dragHandlers } : {})}
      onClick={afterDrag(() => setSheet({ kind: 'player', key }))}
      className={cn(
        'min-h-9 touch-none rounded-full px-3 text-sm font-semibold',
        tone === 'bench' ? 'bg-club-blue/10 text-club-blue-dark' : 'bg-muted text-foreground',
        drag?.key === key && drag.moved && 'opacity-40',
      )}
    >
      {nameOf(key)}
    </button>
  )

  const counts = {
    present: candidates.filter((c) => !c.isGuest && c.response === 'PRESENT').length,
    maybe: candidates.filter((c) => !c.isGuest && c.response === 'MAYBE').length,
    none: candidates.filter((c) => !c.isGuest && (c.response === 'NONE' || c.response === 'ABSENT')).length,
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-muted-foreground flex flex-wrap gap-3 text-xs">
          <span className="flex items-center gap-1">
            <span className="size-2 rounded-full bg-emerald-500" aria-hidden="true" /> {counts.present} présents
          </span>
          <span className="flex items-center gap-1">
            <span className="size-2 rounded-full bg-amber-500" aria-hidden="true" /> {counts.maybe} incertains
          </span>
          <span className="flex items-center gap-1">
            <span className="size-2 rounded-full bg-slate-300" aria-hidden="true" /> {counts.none} absents ou sans réponse
          </span>
        </div>
        <span
          className={cn('font-display text-xl font-bold', filled === spots.length ? 'text-emerald-600' : 'text-amber-600')}
          aria-label={`${filled} titulaires sur ${spots.length}`}
        >
          {filled} / {spots.length}
        </span>
      </div>

      <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1" role="radiogroup" aria-label="Système de jeu">
        {Object.entries(FORMATIONS).map(([key, f]) => (
          <button
            key={key}
            type="button"
            role="radio"
            aria-checked={formation === key}
            onClick={() => changeFormation(key)}
            className={cn(
              'min-h-9 shrink-0 rounded-full border px-3 text-sm font-medium',
              formation === key ? 'border-club-blue bg-club-blue text-white' : 'border-input bg-white',
            )}
          >
            {f.label}
          </button>
        ))}
      </div>

      {swapFrom !== null && (
        <p className="text-club-blue-dark text-sm font-semibold">
          Échange : touche le poste où mettre {nameOf(value.slots[swapFrom] ?? '')}
        </p>
      )}

      <div
        ref={pitchRef}
        className="relative mx-auto aspect-[3/4] w-full max-w-sm touch-pan-y overflow-hidden rounded-xl border-2 border-white/50 bg-gradient-to-b from-emerald-600 to-emerald-700 select-none"
      >
        <div className="absolute inset-x-0 top-1/2 h-px bg-white/40" />
        <div className="absolute top-1/2 left-1/2 size-16 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/40" />
        <div className="absolute inset-x-[22%] top-0 h-[12%] border-x border-b border-white/40" />
        <div className="absolute inset-x-[22%] bottom-0 h-[12%] border-x border-t border-white/40" />
        {spots.map((spot, i) => {
          const key = value.slots[i]
          const active = (sheet?.kind === 'slot' && sheet.index === i) || swapFrom === i
          return (
            <div
              key={`${formation}-${i}`}
              style={{ left: `${spot.x}%`, top: `${spot.y}%` }}
              className={cn(
                'absolute flex -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-0.5 transition-[left,top] duration-200',
                drag?.key === key && drag?.moved && 'opacity-40',
              )}
            >
              <button
                type="button"
                aria-label={key ? `${spot.code} : ${nameOf(key)}` : `${spot.code} : poste vide`}
                onPointerDown={key ? (e) => startDrag(e, { kind: 'slot', index: i }, key) : undefined}
                {...(key ? dragHandlers : {})}
                onClick={afterDrag(() => tapSlot(i))}
                className={cn(
                  'flex size-10 touch-none items-center justify-center rounded-full text-[11px] font-bold text-white shadow-md',
                  key ? cn('border-2', LINE_COLOR[spot.line]) : 'border-2 border-dashed bg-white/15',
                  active ? 'border-club-gold ring-club-gold/60 ring-4' : key ? 'border-white' : 'border-white/80',
                )}
              >
                {key ? initialsOf(byKey.get(key)?.firstName ?? '', byKey.get(key)?.lastName ?? '') : spot.code}
              </button>
              <span
                className={cn(
                  'pointer-events-none max-w-20 truncate rounded px-1 text-xs font-medium text-white',
                  key ? 'bg-black/40' : 'bg-black/20',
                )}
              >
                {key ? firstNameOf(key) : 'Choisir'}
              </span>
            </div>
          )
        })}
      </div>

      <div ref={benchRef} className="bg-card flex flex-col gap-2 rounded-xl border p-3">
        <p className="text-sm font-semibold">
          Remplaçants <span className="text-muted-foreground font-normal">({value.bench.length})</span>
        </p>
        <div className="flex flex-wrap gap-1.5">
          {value.bench.map((key) => placedChip(key, 'bench'))}
          <button
            type="button"
            onClick={() => setSheet({ kind: 'bench' })}
            className="text-muted-foreground min-h-9 rounded-full border border-dashed px-3 text-sm"
          >
            + Ajouter
          </button>
        </div>
      </div>

      <div className="bg-card flex flex-col gap-2 rounded-xl border p-3">
        <p className="text-sm font-semibold">
          Spectateurs <span className="text-muted-foreground font-normal">({value.spectators.length})</span>
        </p>
        <div className="flex flex-wrap gap-1.5">
          {value.spectators.map((key) => placedChip(key, 'spectators'))}
          <button
            type="button"
            onClick={() => setSheet({ kind: 'spectators' })}
            className="text-muted-foreground min-h-9 rounded-full border border-dashed px-3 text-sm"
          >
            + Ajouter
          </button>
        </div>
      </div>

      {unplacedPresent.length > 0 && (
        <div className="flex flex-col gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-amber-900">
          <p className="text-sm font-semibold">Présents pas encore placés ({unplacedPresent.length})</p>
          <p className="text-sm">{unplacedPresent.map((c) => `${c.firstName} ${c.lastName}`.trim()).join(', ')}</p>
          <Button
            size="sm"
            className="bg-club-gold text-club-blue-dark hover:bg-club-gold/90 self-start"
            onClick={() => onChange({ ...value, bench: [...value.bench, ...unplacedPresent.map((c) => c.key)] })}
          >
            Tous en remplaçants
          </Button>
        </div>
      )}

      {onCopyLast && (
        <Button variant="outline" onClick={onCopyLast}>
          Reprendre la compo du dernier match
        </Button>
      )}

      {drag?.moved && (
        <div
          className="bg-club-blue pointer-events-none fixed z-50 -translate-x-1/2 -translate-y-1/2 rounded-full px-3 py-1.5 text-sm font-semibold text-white shadow-lg"
          style={{ left: drag.x, top: drag.y }}
        >
          {nameOf(drag.key)}
        </div>
      )}

      {sheet && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/30" onClick={closeSheet}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label={sheetTitle}
            onClick={(e) => e.stopPropagation()}
            className="bg-background flex max-h-[60vh] w-full max-w-md flex-col rounded-t-2xl shadow-2xl"
          >
            <div className="flex flex-col gap-2 border-b px-4 pt-2 pb-3">
              <div className="bg-muted mx-auto h-1 w-10 rounded-full" />
              <div className="flex items-center justify-between gap-2">
                <p className="font-semibold">{sheetTitle}</p>
                <Button size="sm" variant="ghost" onClick={closeSheet}>
                  Fermer
                </Button>
              </div>
              {sheetPlayerKey && (
                <div className="flex flex-col gap-2">
                  <div className="flex flex-wrap gap-1.5">
                    {sheetPlayerPlace === 'slot' && sheet.kind === 'slot' && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setSwapFrom(sheet.index)
                          closeSheet()
                        }}
                      >
                        Échanger de poste
                      </Button>
                    )}
                    {sheetPlayerPlace !== 'bench' && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          onChange({ ...removeEverywhere(value, sheetPlayerKey), bench: [...without(value.bench, sheetPlayerKey), sheetPlayerKey] })
                          closeSheet()
                        }}
                      >
                        Sur le banc
                      </Button>
                    )}
                    {sheetPlayerPlace !== 'spectators' && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          const next = removeEverywhere(value, sheetPlayerKey)
                          onChange({ ...next, spectators: [...next.spectators, sheetPlayerKey] })
                          closeSheet()
                        }}
                      >
                        Spectateur
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      className="text-destructive"
                      onClick={() => {
                        onChange(removeEverywhere(value, sheetPlayerKey))
                        if (byKey.get(sheetPlayerKey)?.isGuest) onRemoveGuest(sheetPlayerKey)
                        closeSheet()
                      }}
                    >
                      <X className="size-3.5" /> Retirer
                    </Button>
                  </div>
                  <Input
                    aria-label={`Note pour ${nameOf(sheetPlayerKey)}`}
                    placeholder="Note (optionnel), ex : licence de Quentin"
                    value={notes[sheetPlayerKey] ?? ''}
                    onChange={(e) => onNoteChange(sheetPlayerKey, e.target.value)}
                    className="h-9 text-sm"
                  />
                </div>
              )}
            </div>

            {sheet.kind !== 'player' && (
              <div className="flex flex-col gap-3 overflow-y-auto px-4 py-3">
                {sheet.kind === 'slot' && sheetPlayerKey && <p className="text-muted-foreground text-xs font-semibold">Remplacer par</p>}
                {(sheet.kind === 'slot' ? slotGroups : [{ title: 'Présents pas encore placés', players: available }]).map(
                  (g) =>
                    g.players.length > 0 && (
                      <div key={g.title} className="flex flex-col gap-1.5">
                        <p className="text-muted-foreground text-xs font-semibold">{g.title}</p>
                        <div className="flex flex-wrap gap-1.5">{g.players.map(chip)}</div>
                      </div>
                    ),
                )}
                {others.length > 0 &&
                  (showOthers ? (
                    <div className="flex flex-col gap-1.5">
                      <p className="text-muted-foreground text-xs font-semibold">Absents ou sans réponse</p>
                      <div className="flex flex-wrap gap-1.5">{others.map(chip)}</div>
                    </div>
                  ) : (
                    <button type="button" onClick={() => setShowOthers(true)} className="text-club-blue self-start text-sm font-medium">
                      Afficher les absents ou sans réponse ({others.length})
                    </button>
                  ))}
                <div className="flex flex-wrap items-center gap-1.5 border-t pt-3">
                  <Input
                    placeholder="Prénom"
                    aria-label="Prénom du joueur non inscrit"
                    className="h-9 w-28 text-sm"
                    value={guestFirst}
                    onChange={(e) => setGuestFirst(e.target.value)}
                  />
                  <Input
                    placeholder="Nom (optionnel)"
                    aria-label="Nom du joueur non inscrit"
                    className="h-9 w-32 text-sm"
                    value={guestLast}
                    onChange={(e) => setGuestLast(e.target.value)}
                  />
                  <Button size="sm" variant="outline" disabled={!guestFirst.trim()} onClick={addGuest}>
                    <UserPlus className="size-3.5" /> Joueur non inscrit
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
