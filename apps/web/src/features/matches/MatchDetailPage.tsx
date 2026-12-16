import { errorMessage } from '@/lib/error-message'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import { format } from 'date-fns'
import { fr } from 'date-fns/locale'
import {
  ArrowLeftRight,
  CalendarCheck,
  Check,
  Crown,
  Eye,
  Link2,
  ListChecks,
  Pencil,
  Shield,
  Star,
  Trash2,
  Users,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useAuthStore } from '@/lib/auth-store'
import { useWizardBusyStore } from '@/lib/wizard-busy-store'
import { ratingColor, ratingLabel as formatRatingAverage } from './rating-color'
import { hasCoachAccess } from '@/lib/roles'
import { ATTENDANCE_STATUS_LABELS, ATTENDANCE_STATUS_VARIANTS } from '@/lib/labels'
import { AttendanceMark } from '@/components/AttendanceMark'
import { attendanceButtonClass } from '@/lib/attendance-styles'
import { useCelebration } from '@/lib/useCelebration'
import { Confetti } from '@/components/Confetti'
import { VoteProgress } from './VoteProgress'
import type {
  AttendanceStatus,
  GoalType,
  Match,
  MatchAttendance,
  MatchEvent,
  MatchEventType,
  MatchHomeAway,
} from '@/lib/types'

import { isRosterPlayer } from '@/lib/roster'
import { fetchPlayers } from '@/features/players/api'
import { PlayerAvatar } from '@/components/PlayerAvatar'
import { AccountLevelRing, useAllAccountLevels } from '@/components/AccountLevelRing'
import { SortableTableHead } from '@/components/SortableTableHead'
import { bandForY, PitchFormationEditor } from './PitchFormationEditor'
import { PostMatchPitchView } from './PostMatchPitchView'
import { OwnGoalIcon } from './match-icons'
import { PlayerSpotlightCard, PlayerSpotlightCarousel } from './PlayerSpotlightCard'
import { guestFullName, shortName } from './name-format'
import { DEFAULT_FORMATION, FORMATIONS, positionCodes } from './formations'
import { formationSlots, slotsFromOrder, slotsFromSaved } from './lineup-slots'
import { LineupPitchEditor, type LineupCandidate, type LineupState } from './LineupPitchEditor'
import { optimisticAttendance } from '@/lib/optimistic-attendance'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { MatchConvocationCard } from './MatchConvocationCard'
import { FinalScore, ScoreEditor } from './MatchScore'
import {
  addEvent,
  deleteEvent,
  deleteMatch,
  fetchComposition,
  fetchMatches,
  fetchEvents,
  fetchMatch,
  fetchDefenseBoss,
  fetchMatchAttendance,
  fetchMotm,
  fetchMatchLineup,
  fetchMyRatings,
  fetchRatingsSubmitted,
  fetchRatingsSummary,
  linkCompositionGuest,
  setComposition,
  setMyMatchAttendance,
  submitRatings,
  updateEventMinute,
  updateMatch,
  voteDefenseBoss,
  voteMotm,
} from './api'
import { parisWallTimeToDate } from '@/lib/paris-time'

type ConfigStep = 'score' | 'lineup' | 'events' | 'recap'

const CLUB_NAME = 'US Ronchin'
// Row label for own goals in the recaps — the same red ball as everywhere else, plus the words.
const ownGoalLabel = (
  <span className="inline-flex items-center gap-1">
    <OwnGoalIcon size={14} /> Contre son camp
  </span>
)

const EVENT_LABELS: Record<MatchEventType, string> = {
  GOAL: 'But',
  YELLOW_CARD: 'Carton jaune',
  RED_CARD: 'Carton rouge',
}

// A CSC isn't a MatchEventType of its own on the backend — it's still a GOAL event with
// goalType OWN_GOAL — but it gets its own top-level button in the entry flow instead of
// being buried behind "But" → "type de but", since a coach shouldn't have to think of an
// own goal as a special case of scoring.
type EventFlowType = MatchEventType | 'OWN_GOAL'




type MatchStatSortKey = 'name' | 'avgRating' | 'myRating' | 'goals' | 'assists' | 'yellow' | 'red'

// Text sorts alphabetically first by default; every numeric stat sorts highest-first —
// the order you'd actually want when scanning a column of goals or cards. Same convention
// as StatsPage's roster table (see ROSTER_SORT_DEFAULT_DIR).
const MATCH_STATS_SORT_DEFAULT_DIR: Record<MatchStatSortKey, 'asc' | 'desc'> = {
  name: 'asc',
  avgRating: 'desc',
  myRating: 'desc',
  goals: 'desc',
  assists: 'desc',
  yellow: 'desc',
  red: 'desc',
}

/** Once a guest composition entry's player creates a real account, the coach links the
 * entry to it here — the match sheet then counts for that player's stats/badges. */
function LinkGuestButton({ matchId, compositionId }: { matchId: string; compositionId: string }) {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [selectedUserId, setSelectedUserId] = useState('')
  const playersQuery = useQuery({ queryKey: ['players'], queryFn: fetchPlayers })
  const compositionQuery = useQuery({
    queryKey: ['composition', matchId],
    queryFn: () => fetchComposition(matchId),
  })
  const composedIds = new Set(
    (compositionQuery.data ?? []).map((e) => e.userId).filter((id): id is string => !!id),
  )
  const candidates = (playersQuery.data ?? []).filter(
    (p) => isRosterPlayer(p) && !composedIds.has(p.id),
  )

  const mutation = useMutation({
    mutationFn: () => linkCompositionGuest(matchId, compositionId, selectedUserId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['composition', matchId] })
      setOpen(false)
      setSelectedUserId('')
    },
  })

  if (!open) {
    return (
      <Button type="button" size="sm" variant="ghost" className="h-6 gap-1 px-1.5 text-xs" onClick={() => setOpen(true)}>
        <Link2 className="size-3" />
        Lier à un compte
      </Button>
    )
  }

  return (
    <div className="flex items-center gap-1.5">
      <Select value={selectedUserId} onValueChange={setSelectedUserId}>
        <SelectTrigger aria-label="Compte à lier" className="h-7 w-36 text-xs">
          <SelectValue placeholder="Choisir un compte" />
        </SelectTrigger>
        <SelectContent>
          {candidates.map((p) => (
            <SelectItem key={p.id} value={p.id}>
              {p.firstName} {p.lastName}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button
        type="button"
        size="sm"
        className="h-7 px-2 text-xs"
        disabled={!selectedUserId || mutation.isPending}
        onClick={() => mutation.mutate()}
      >
        OK
      </Button>
      {mutation.isError && (
        <p role="alert" className="text-destructive text-xs">{errorMessage(mutation.error, "Échec — réessaie.")}</p>
      )}
    </div>
  )
}


/** One reference per whole point, so a 6 means the same thing to everyone. A half point sits
 * between its two neighbours (see ratingLabel). Kept short: the legend is a two-line strip on a phone. */
const RATING_POINTS: [name: string, meaning: string][] = [
  ['Match à oublier', "A mis l'équipe en danger"],
  ['Très mauvais', 'Erreurs répétées'],
  ['Mauvais', 'Loin de son niveau, absent du jeu'],
  ['Faible', "En difficulté, peu d'impact"],
  ['Passable', "Quelques bonnes choses, trop d'erreurs"],
  ['Moyen', 'Le minimum attendu de lui'],
  ['Correct', 'Solide, sans éclat'],
  ['Bon', 'Utile et régulier'],
  ['Très bon', 'A fait la différence par moments'],
  ['Excellent', 'Dominant, parmi les meilleurs'],
  ['Parfait', 'Décisif du début à la fin'],
]

const formatNote = (value: number) => String(value).replace('.', ',')

function ratingLabel(value: number): string {
  if (Number.isInteger(value)) return RATING_POINTS[value][0]
  return `entre ${RATING_POINTS[Math.floor(value)][0].toLowerCase()} et ${RATING_POINTS[Math.ceil(value)][0].toLowerCase()}`
}

/** A row of 11 chips (the scale itself, on the slider's colour ramp) and one fixed-height
 * explanation of the current note. Sticky, so the reference stays in view while the list of
 * teammates scrolls. `value` is the note being dragged; touching a chip reads that point
 * without changing any note. A half point lights its two neighbours. */
function RatingLegend({ value }: { value?: number }) {
  const [tapped, setTapped] = useState<number | undefined>(undefined)
  const shown = tapped ?? value
  const low = shown != null ? Math.floor(shown) : null
  const high = shown != null ? Math.ceil(shown) : null
  const half = low !== high
  return (
    <div
      className="bg-card sticky top-0 z-10 -mx-6 flex flex-col gap-2 border-b px-6 pb-3 pt-4"
      data-rating-legend=""
      aria-label="Repères de notation"
    >
      <div className="grid grid-cols-11 gap-[3px]" role="group" aria-label="Repères de 0 à 10">
        {RATING_POINTS.map(([name], n) => {
          const on = shown != null && !half && n === low
          const near = shown != null && half && (n === low || n === high)
          return (
            <button
              key={n}
              type="button"
              aria-label={`${n} sur 10, ${name}`}
              onClick={() => setTapped(n)}
              className={cn(
                'h-8 rounded-[7px] border border-transparent text-[13px] font-bold tabular-nums transition-colors focus-visible:ring-2 focus-visible:ring-ring',
                on && 'text-white',
              )}
              style={{
                ['--c' as string]: ratingColor(n),
                backgroundColor: on
                  ? ratingColor(n)
                  : `color-mix(in srgb, var(--c) ${near ? 55 : 16}%, var(--color-card))`,
                borderColor: on || near ? ratingColor(n) : undefined,
              }}
            >
              {n}
            </button>
          )
        })}
      </div>
      <div className="flex h-[4.3em] flex-col justify-center gap-px text-[13px]" aria-live="polite">
        {shown == null ? (
          <span className="text-muted-foreground">Touche un chiffre ou bouge un curseur pour voir ce qu'il veut dire.</span>
        ) : (
          <>
            <b className="tabular-nums" style={{ color: ratingColor(shown) }}>
              {formatNote(shown)} · {ratingLabel(shown)}
            </b>
            <span className="text-muted-foreground text-xs leading-snug">
              {half
                ? `Mieux que « ${RATING_POINTS[low!][0].toLowerCase()} » (${RATING_POINTS[low!][1].toLowerCase()}), sans être « ${RATING_POINTS[high!][0].toLowerCase()} »`
                : RATING_POINTS[low!][1]}
            </span>
          </>
        )}
      </div>
    </div>
  )
}

/** Every note given so far, placed on one 0–10 line — to see at a glance whether the ranking
 * between teammates is the one meant (the defender above the scorer?) before validating.
 * Close notes stack on a new lane instead of hiding each other. */
function RatingsOverview({ notes }: { notes: { id: string; initials: string; name: string; value: number }[] }) {
  if (notes.length === 0) return null
  const sorted = [...notes].sort((a, b) => a.value - b.value)
  const lanes: number[] = []
  const placed = sorted.map((n) => {
    let lane = 0
    while (lanes[lane] !== undefined && n.value - lanes[lane] < 1) lane++
    lanes[lane] = n.value
    return { ...n, lane }
  })
  const height = 40 + Math.max(1, lanes.length) * 28
  return (
    <div
      role="img"
      aria-label={`Vue d'ensemble de tes notes : ${sorted.map((n) => `${n.name} ${formatNote(n.value)}`).join(', ')}`}
      className="bg-club-blue-dark relative rounded-xl px-4"
      style={{ height }}
    >
      <div
        className="absolute inset-x-4 bottom-6 h-1 rounded-full"
        style={{ background: `linear-gradient(90deg, ${ratingColor(0)}, ${ratingColor(5)}, ${ratingColor(10)})` }}
      />
      {[0, 2, 4, 6, 8, 10].map((n) => (
        <span
          key={n}
          className="font-display absolute bottom-1 -translate-x-1/2 text-xs font-bold text-white/70"
          style={{ left: `calc(1rem + (100% - 2rem) * ${n / 10})` }}
        >
          {n}
        </span>
      ))}
      {placed.map((n) => (
        <span
          key={n.id}
          title={`${n.name} · ${formatNote(n.value)}`}
          className="border-club-blue-dark absolute flex h-6 min-w-7 -translate-x-1/2 items-center justify-center rounded-full border-2 px-1 text-[11px] font-extrabold text-white"
          style={{
            left: `calc(1rem + (100% - 2rem) * ${n.value / 10})`,
            bottom: 34 + n.lane * 28,
            backgroundColor: ratingColor(n.value),
          }}
        >
          {n.initials}
        </span>
      ))}
    </div>
  )
}

/** Just the slider itself, always full-width — a fixed-width wrapper (with a value label
 * squeezed next to it) used to overflow the vote modal's own padding on a real phone, even
 * though it looked fine at desktop widths. The value now lives on its own line above,
 * alongside the player's name (see ratingsCard), leaving the slider free to take the whole
 * row without competing with anything else for space. */
function RatingSlider({
  value,
  onChange,
}: {
  value: number | undefined
  onChange: (value: number) => void
}) {
  // Undefined only means "hasn't touched it yet" — the slider itself always needs some
  // position to render at, so it starts fully red (0) until the first drag, which is also
  // what marks the draft as filled (see allDraftsFilled).
  const displayed = value ?? 0
  return (
    <input
      type="range"
      min={0}
      max={10}
      step={0.5}
      value={displayed}
      onChange={(e) => onChange(Number(e.target.value))}
      style={{ accentColor: ratingColor(displayed) }}
      // The default browser thumb is small and easy to miss on a phone — resizing it via
      // these pseudo-elements works without needing appearance:none, so accent-color above
      // still colors the thumb/filled track exactly as before, just at a size that's
      // actually easy to grab and drag with a thumb (the finger kind).
      className="h-3 w-full cursor-pointer [&::-moz-range-thumb]:h-7 [&::-moz-range-thumb]:w-7 [&::-webkit-slider-thumb]:h-7 [&::-webkit-slider-thumb]:w-7"
      aria-label="Note du joueur"
    />
  )
}

/** One line per fact instead of a single run-on "date · heure · compétition · Domicile · lieu
 * · pelouse" sentence — that used to wrap wherever the browser felt like mid-phrase, unreadable
 * once a scraped FFF venue address made the string long. Each fact now gets its own line and
 * wraps on its own terms, so a phone-width column stays scannable. */
/** Slim score bar pinned to the top once `children` (the full score card) has scrolled out
 * of view. Sits in the flow as a fixed-height sticky row that the card overlaps through a
 * negative margin, so showing/hiding it never shifts the page. */
function PinnedScore({ match, children }: { match: Match; children: ReactNode }) {
  const cardRef = useRef<HTMLDivElement>(null)
  const [pinned, setPinned] = useState(false)
  useEffect(() => {
    const el = cardRef.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    // The top 56px (the bar's height) are cut off, so the card counts as gone once it is
    // entirely behind where the bar sits.
    const io = new IntersectionObserver(([e]) => setPinned(!e.isIntersecting), {
      rootMargin: '-56px 0px 0px 0px',
    })
    io.observe(el)
    return () => io.disconnect()
  }, [])
  return (
    <>
      <div
        aria-hidden={!pinned}
        className={cn(
          'bg-club-blue-dark sticky top-0 z-20 -mx-4 flex h-14 items-center justify-center rounded-b-2xl px-4 text-white shadow-lg transition-opacity duration-150',
          !pinned && 'pointer-events-none opacity-0',
        )}
      >
        <FinalScore match={match} tone="dark" compact />
      </div>
      <div ref={cardRef} className="-mt-[5.5rem]">
        {children}
      </div>
    </>
  )
}

function MatchMetaLines({ match, tone = 'light' }: { match: Match; tone?: 'light' | 'dark' }) {
  return (
    <CardDescription className={cn('flex flex-col gap-1.5', tone === 'dark' && 'text-white/80')}>
      <span className={cn('text-sm font-semibold capitalize', tone === 'dark' ? 'text-white' : 'text-foreground/90')}>
        {format(new Date(match.date), 'EEEE d MMMM yyyy', { locale: fr })}
        {match.kickOffTime && ` · ${match.kickOffTime.slice(0, 5)}`}
      </span>
      {match.competition && <span>{match.competition}</span>}
      <span>
        {match.homeAway === 'HOME' ? 'Domicile' : 'Extérieur'}
        {match.venue && ` · ${match.venue}`}
      </span>
      {match.surface && <span>{match.surface}</span>}
    </CardDescription>
  )
}

export function MatchDetailPage() {
  const { id } = useParams<{ id: string }>()
  const matchId = id!
  const navigate = useNavigate()
  const user = useAuthStore((s) => s.user)
  const isCoach = hasCoachAccess(user)
  const queryClient = useQueryClient()

  const matchQuery = useQuery({ queryKey: ['match', matchId], queryFn: () => fetchMatch(matchId) })

  // The configuration block (score/composition/events editing) only shows on demand — it
  // auto-opens once for a brand-new match that still needs setup, and otherwise stays
  // hidden until the coach explicitly asks for it. Crucially it never auto-closes (e.g. on
  // a successful save), so the layout doesn't jump around under the coach mid-edit.
  const [configOpen, setConfigOpen] = useState(false)
  const autoOpenedConfigRef = useRef(false)
  const [configStep, setConfigStep] = useState<ConfigStep>('score')
  const setWizardBusy = useWizardBusyStore((s) => s.setBusy)

  const [statsSortKey, setStatsSortKey] = useState<MatchStatSortKey>('name')
  const [statsSortDir, setStatsSortDir] = useState<'asc' | 'desc'>('asc')
  function handleStatsSort(key: MatchStatSortKey) {
    if (key === statsSortKey) {
      setStatsSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
    } else {
      setStatsSortKey(key)
      setStatsSortDir(MATCH_STATS_SORT_DEFAULT_DIR[key])
    }
  }

  const [editingMatch, setEditingMatch] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [editOpponent, setEditOpponent] = useState('')
  const [editDate, setEditDate] = useState('')
  const [editKickOffTime, setEditKickOffTime] = useState('')
  const [editHomeAway, setEditHomeAway] = useState<MatchHomeAway>('HOME')
  const [editVenue, setEditVenue] = useState('')
  const [editSurface, setEditSurface] = useState<string>('unspecified')

  useEffect(() => {
    if (matchQuery.data) {
      setEditOpponent(matchQuery.data.opponent)
      setEditDate(matchQuery.data.date)
      setEditKickOffTime(matchQuery.data.kickOffTime?.slice(0, 5) ?? '')
      setEditHomeAway(matchQuery.data.homeAway)
      setEditVenue(matchQuery.data.venue ?? '')
      setEditSurface(matchQuery.data.surface ?? 'unspecified')
    }
  }, [matchQuery.data])

  const updateMatchMutation = useMutation({
    mutationFn: () =>
      updateMatch(matchId, {
        opponent: editOpponent,
        date: editDate,
        kickOffTime: editKickOffTime || undefined,
        homeAway: editHomeAway,
        venue: editVenue || undefined,
        surface: editSurface === 'unspecified' ? undefined : editSurface,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['match', matchId] })
      queryClient.invalidateQueries({ queryKey: ['matches'] })
      setEditingMatch(false)
    },
  })

  const deleteMatchMutation = useMutation({
    mutationFn: () => deleteMatch(matchId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['matches'] })
      navigate('/matches')
    },
  })
  const playersQuery = useQuery({
    queryKey: ['players'],
    queryFn: fetchPlayers,
    enabled: isCoach,
  })
  const compositionQuery = useQuery({
    queryKey: ['composition', matchId],
    queryFn: () => fetchComposition(matchId),
  })
  const eventsQuery = useQuery({
    queryKey: ['events', matchId],
    queryFn: () => fetchEvents(matchId),
  })

  useEffect(() => {
    if (autoOpenedConfigRef.current) return
    if (!matchQuery.data || !compositionQuery.data) return
    autoOpenedConfigRef.current = true
    const hasKickedOff =
      parisWallTimeToDate(matchQuery.data.date, matchQuery.data.kickOffTime).getTime() <=
      Date.now()
    if (compositionQuery.data.length === 0 && matchQuery.data.status !== 'PLAYED' && hasKickedOff) {
      setConfigOpen(true)
    }
  }, [matchQuery.data, compositionQuery.data])

  const [scoreHome, setScoreHome] = useState(0)
  const [scoreAway, setScoreAway] = useState(0)
  useEffect(() => {
    if (matchQuery.data) {
      setScoreHome(matchQuery.data.scoreHome ?? 0)
      setScoreAway(matchQuery.data.scoreAway ?? 0)
    }
  }, [matchQuery.data])

  const scoreMutation = useMutation({
    mutationFn: () =>
      updateMatch(matchId, {
        scoreHome,
        scoreAway,
        status: 'PLAYED',
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['match', matchId] }),
  })

  // "Terminer" at the end of the setup wizard — distinct from scoreMutation above (which
  // only flips status to PLAYED, an earlier step). This is what actually unlocks voting,
  // once composition AND events have both had their turn.
  const confirmResultMutation = useMutation({
    mutationFn: () => updateMatch(matchId, { resultConfirmed: true }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['match', matchId] })
      setConfigOpen(false)
    },
  })

  const [selectedPlayers, setSelectedPlayers] = useState<
    Record<string, { played: boolean; starter: boolean; spectator: boolean }>
  >({})
  const [playerNotes, setPlayerNotes] = useState<Record<string, string>>({})
  // Players not yet registered in the app — keyed by a synthetic id (their composition row
  // id once saved, or a client-generated placeholder before the first save).
  const [guests, setGuests] = useState<Record<string, { firstName: string; lastName: string }>>({})
  const [formation, setFormation] = useState(DEFAULT_FORMATION)
  // Starter key (userId, or a guest's key) in each fixed spot of the formation — see
  // formationSlots: goalkeeper first, then each row left to right. A spot can stay empty.
  const [lineupSlots, setLineupSlots] = useState<(string | null)[]>([])
  useEffect(() => {
    if (compositionQuery.data) {
      const map: Record<string, { played: boolean; starter: boolean; spectator: boolean }> = {}
      const notes: Record<string, string> = {}
      const guestMap: Record<string, { firstName: string; lastName: string }> = {}
      for (const entry of compositionQuery.data) {
        const key = entry.userId ?? entry.id
        map[key] = { played: !entry.isSpectator, starter: entry.isStarter, spectator: entry.isSpectator }
        if (entry.note) notes[key] = entry.note
        if (!entry.userId && entry.guestFirstName) {
          guestMap[key] = { firstName: entry.guestFirstName, lastName: entry.guestLastName ?? '' }
        }
      }
      setSelectedPlayers(map)
      setPlayerNotes(notes)
      setGuests(guestMap)

      // Each saved starter goes back to the spot of his saved x/y (slotsFromSaved also works out
      // which formation produced them — only the coordinates are persisted, not its label).
      const restored = slotsFromSaved(
        compositionQuery.data
          .filter((e) => e.isStarter)
          .map((e) => ({ key: e.userId ?? e.id, x: e.formationX, y: e.formationY })),
      )
      setFormation(restored.formation)
      setLineupSlots(restored.slots)
    }
  }, [compositionQuery.data])

  function removeGuest(key: string) {
    setGuests((prev) => {
      const next = { ...prev }
      delete next[key]
      return next
    })
    setSelectedPlayers((prev) => {
      const next = { ...prev }
      delete next[key]
      return next
    })
    setPlayerNotes((prev) => {
      const next = { ...prev }
      delete next[key]
      return next
    })
  }

  // The lineup editor works on spots (starters), a bench and spectators; selectedPlayers stays
  // the per-player record the composition is saved from, rebuilt from those three lists.
  const pitchSpots = useMemo(() => formationSlots(formation), [formation])
  const lineupValue: LineupState = {
    slots: pitchSpots.map((_, i) => lineupSlots[i] ?? null),
    bench: Object.entries(selectedPlayers)
      .filter(([, v]) => v.played && !v.starter)
      .map(([key]) => key),
    spectators: Object.entries(selectedPlayers)
      .filter(([, v]) => v.spectator)
      .map(([key]) => key),
  }

  function applyLineup(next: LineupState) {
    const map: Record<string, { played: boolean; starter: boolean; spectator: boolean }> = {}
    for (const key of next.slots) if (key) map[key] = { played: true, starter: true, spectator: false }
    for (const key of next.bench) map[key] = { played: true, starter: false, spectator: false }
    for (const key of next.spectators) map[key] = { played: false, starter: false, spectator: true }
    setSelectedPlayers(map)
    setLineupSlots(next.slots)
  }

  function addGuestByName(firstName: string, lastName: string): string {
    const key = `guest-${crypto.randomUUID()}`
    setGuests((prev) => ({ ...prev, [key]: { firstName, lastName } }))
    return key
  }

  const compositionMutation = useMutation({
    mutationFn: () =>
      setComposition(
        matchId,
        Object.entries(selectedPlayers)
          .filter(([, v]) => v.played || v.spectator)
          .map(([key, v]) => {
            const note = playerNotes[key]?.trim() || undefined
            const guest = guests[key]
            // A guest key is either a persisted composition row id (hydrated from the
            // server) or a freshly client-generated placeholder (`guest-...`, not saved
            // yet) — only the former should be echoed back as `id` so the row is updated
            // in place instead of duplicated (see MatchesService.setComposition upsert).
            const identity = guest
              ? {
                  guestFirstName: guest.firstName,
                  guestLastName: guest.lastName || undefined,
                  ...(key.startsWith('guest-') ? {} : { id: key }),
                }
              : { userId: key }
            // A spectator came to watch, not to play — never a starter, no pitch position.
            if (v.spectator) return { ...identity, isStarter: false, isSpectator: true, note }
            if (!v.starter) return { ...identity, isStarter: false, note }
            const spot = pitchSpots[lineupValue.slots.indexOf(key)]
            return {
              ...identity,
              isStarter: true,
              position: spot ? bandForY(spot.y) : undefined,
              formationX: spot?.x,
              formationY: spot?.y,
              slotCode: spot?.code,
              note,
            }
          }),
      ),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['composition', matchId] }),
  })

  // Only players actually on the match sheet can have scored/been carded — falls back to
  // the full roster if the composition hasn't been entered yet. Guests (no account) show up
  // by name too, so the coach doesn't have to retype them via "Autre" each time.
  // A spectator came to watch, not to play — never a scorer/carded candidate, same rule as
  // MOTM/patron de la défense/notes (see MatchComposition.isSpectator's own doc comment).
  const eventPlayerPool: { id: string; firstName: string; lastName: string; isGuest: boolean }[] =
    compositionQuery.data && compositionQuery.data.length > 0
      ? compositionQuery.data
          .filter((entry) => !entry.isSpectator)
          .map((entry) =>
            entry.user
              ? {
                  id: entry.user.id,
                  firstName: entry.user.firstName,
                  lastName: entry.user.lastName,
                  isGuest: false,
                }
              : {
                  id: entry.id,
                  firstName: entry.guestFirstName ?? '',
                  lastName: entry.guestLastName ?? '',
                  isGuest: true,
                },
          )
      : (playersQuery.data ?? [])
          .filter((p) => isRosterPlayer(p))
          .map((p) => ({ id: p.id, firstName: p.firstName, lastName: p.lastName, isGuest: false }))

  const OTHER_SCORER = '__other__'
  // Tap the event type, then tap the player — no dropdowns, no minute up front (it used to be
  // required before anything else could be logged; now it's an optional add-on from the event
  // list itself, see the minute-editing state further down). A goal walks through two more
  // quick, skippable taps (passeur, type de but) instead of asking for everything at once.
  const [eventType, setEventType] = useState<EventFlowType>('GOAL')
  const [eventFlowStep, setEventFlowStep] = useState<'scorer' | 'assist'>('scorer')
  const [eventUserId, setEventUserId] = useState('')
  const [eventScorerName, setEventScorerName] = useState('')
  const [showOtherScorerInput, setShowOtherScorerInput] = useState(false)
  const [eventPanelOpen, setEventPanelOpen] = useState(false)
  // The vote modal opens on a short match summary first — scorers, cards, who played where.
  const [voteSummarySeen, setVoteSummarySeen] = useState(false)
  const [copyLastNotice, setCopyLastNotice] = useState<string | null>(null)

  function resetEventFlow() {
    setEventFlowStep('scorer')
    setEventUserId('')
    setEventScorerName('')
    setShowOtherScorerInput(false)
  }

  function selectEventType(type: EventFlowType) {
    setEventType(type)
    resetEventFlow()
  }

  const addEventMutation = useMutation({
    mutationFn: (vars: {
      type: MatchEventType
      userId?: string
      scorerName?: string
      assistUserId?: string
      assistName?: string
      goalType?: GoalType
    }) =>
      addEvent(matchId, {
        type: vars.type,
        userId: vars.userId,
        scorerName: vars.scorerName,
        assistUserId: vars.assistUserId,
        assistName: vars.assistName,
        goalType: vars.goalType,
      }),
    // Waits for the fresh event list before the flow moves on: the next goal's number, the
    // "score reached" check and the second-yellow rule all read it.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['events', matchId] }).then(resetEventFlow),
    onSettled: () => {
      savingEventRef.current = false
    },
  })
  // One event per tap: a double tap (or a slow network on the touchline) must not save the
  // same goal or card twice. A ref, not isPending, so even two taps in the same frame count once.
  const savingEventRef = useRef(false)
  function saveEvent(vars: Parameters<typeof addEventMutation.mutate>[0]) {
    if (savingEventRef.current) return
    savingEventRef.current = true
    addEventMutation.mutate(vars)
  }

  // A second yellow for the same player this match is a red, not a second yellow — the coach
  // shouldn't have to remember that rule and switch the type themselves.
  function alreadyHasYellow(userId: string | undefined, scorerName: string | undefined): boolean {
    return (eventsQuery.data ?? []).some(
      (e) =>
        e.type === 'YELLOW_CARD' &&
        ((userId && e.userId === userId) || (!userId && scorerName && e.scorerName === scorerName)),
    )
  }

  function pickScorer(pool: { id: string; firstName: string; lastName: string; isGuest: boolean }) {
    const userId = pool.isGuest ? undefined : pool.id
    const scorerName = pool.isGuest ? `${pool.firstName} ${pool.lastName}`.trim() : undefined
    if (eventType === 'GOAL') {
      setEventUserId(pool.id)
      setEventFlowStep('assist')
      return
    }
    if (eventType === 'OWN_GOAL') {
      saveEvent({ type: 'GOAL', userId, scorerName, goalType: 'OWN_GOAL' })
      return
    }
    const effectiveType: MatchEventType =
      eventType === 'YELLOW_CARD' && alreadyHasYellow(userId, scorerName) ? 'RED_CARD' : eventType
    saveEvent({ type: effectiveType, userId, scorerName })
  }

  function confirmOtherScorer() {
    const name = eventScorerName.trim()
    if (!name) return
    if (eventType === 'GOAL') {
      setEventUserId(OTHER_SCORER)
      setEventFlowStep('assist')
      return
    }
    if (eventType === 'OWN_GOAL') {
      saveEvent({ type: 'GOAL', scorerName: name, goalType: 'OWN_GOAL' })
      return
    }
    const effectiveType: MatchEventType =
      eventType === 'YELLOW_CARD' && alreadyHasYellow(undefined, name) ? 'RED_CARD' : eventType
    saveEvent({ type: effectiveType, scorerName: name })
  }

  // Second and last tap of a goal: who passed, no pass, or a penalty (which never has one).
  function pickAssist(
    assist?: { id: string; firstName: string; lastName: string; isGuest: boolean },
    goalType?: GoalType,
  ) {
    const assistUserId = assist && !assist.isGuest ? assist.id : undefined
    const assistName = assist?.isGuest ? guestFullName(assist.firstName, assist.lastName) : undefined
    const selected = eventPlayerPool.find((p) => p.id === eventUserId)
    const userId = eventUserId !== OTHER_SCORER && !selected?.isGuest ? eventUserId : undefined
    const scorerName =
      eventUserId === OTHER_SCORER
        ? eventScorerName.trim()
        : selected?.isGuest
          ? `${selected.firstName} ${selected.lastName}`.trim()
          : undefined
    saveEvent({ type: 'GOAL', userId, scorerName, assistUserId, assistName, goalType })
  }

  const deleteEventMutation = useMutation({
    mutationFn: (eventId: string) => deleteEvent(matchId, eventId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['events', matchId] }),
  })

  // Minute, added after the fact from the event list — see updateEventMinute's own doc
  // comment for why it's no longer asked up front.
  const [editingMinuteEventId, setEditingMinuteEventId] = useState<string | null>(null)
  const [minuteDraft, setMinuteDraft] = useState('')
  const updateMinuteMutation = useMutation({
    mutationFn: (vars: { eventId: string; minute: number | null }) =>
      updateEventMinute(matchId, vars.eventId, vars.minute),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['events', matchId] })
      setEditingMinuteEventId(null)
    },
  })

  const myRatingsQuery = useQuery({
    queryKey: ['my-ratings', matchId],
    queryFn: () => fetchMyRatings(matchId),
  })

  const attendanceQuery = useQuery({
    queryKey: ['match-attendance', matchId],
    queryFn: () => fetchMatchAttendance(matchId),
  })

  const lineupQuery = useQuery({
    queryKey: ['match-lineup', matchId],
    queryFn: () => fetchMatchLineup(matchId),
    enabled: isCoach,
  })

  // No composition saved yet: start from the starting XI the coach validated before the
  // match instead of an empty sheet — they then only correct what actually changed.
  const lineupPrefilledRef = useRef(false)
  useEffect(() => {
    const lineup = lineupQuery.data
    if (lineupPrefilledRef.current || !lineup?.slots?.length || !lineup.validatedAt) return
    if (compositionQuery.data === undefined || compositionQuery.data.length > 0) return
    lineupPrefilledRef.current = true
    const map: Record<string, { played: boolean; starter: boolean; spectator: boolean }> = {}
    for (const a of attendanceQuery.data ?? []) {
      // A guest pre-declared before the match (MatchAttendance.guestFirstName) isn't known
      // to the composition step's own, separate guest mechanism — the coach re-adds them
      // there via "Ajouter un joueur non inscrit", same as before this existed.
      if (a.called && a.userId) {
        map[a.userId] = { played: true, starter: lineup.slots.includes(a.id), spectator: false }
      }
    }
    setSelectedPlayers(map)
    const lineupFormation = lineup.formation && FORMATIONS[lineup.formation] ? lineup.formation : DEFAULT_FORMATION
    setFormation(lineupFormation)
    // lineup.slots holds attendance row ids (see MatchConvocationCard) — back to user ids.
    const userIdByAttendance = new Map((attendanceQuery.data ?? []).map((a) => [a.id, a.userId]))
    setLineupSlots(slotsFromOrder(lineupFormation, lineup.slots.map((id) => userIdByAttendance.get(id) ?? null)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lineupQuery.data, compositionQuery.data, attendanceQuery.data])

  const attendanceMutation = useMutation({
    mutationFn: (vars: { status: AttendanceStatus; guests: { firstName: string; lastName?: string }[] }) =>
      setMyMatchAttendance(matchId, vars.status, vars.guests),
    ...optimisticAttendance<MatchAttendance, { status: AttendanceStatus; guests: { firstName: string; lastName?: string }[] }>(
      queryClient,
      ['match-attendance', matchId],
      user ?? null,
      (u) => ({ id: `optimistic-${u.id}`, matchId, userId: u.id, user: u, status: 'PRESENT', guestCount: 0, guests: [], guestFirstName: null, guestLastName: null, guestPosition: null, called: false, respondedAt: new Date().toISOString() }),
    ),
  })

  // Guests only make sense for a friendly — an officially licensed match can't field an
  // informal +1 (see MatchesService.setMyAttendance).
  const isFriendlyMatch = matchQuery.data?.source === 'FRIENDLY'
  const myMatchAttendance = attendanceQuery.data?.find((a) => a.userId === user?.id)
  const [matchGuests, setMatchGuests] = useState<{ firstName: string; lastName?: string }[]>([])
  const [newMatchGuestFirstName, setNewMatchGuestFirstName] = useState('')
  const [newMatchGuestLastName, setNewMatchGuestLastName] = useState('')
  useEffect(() => {
    setMatchGuests(
      myMatchAttendance?.guests.map((g) => ({
        firstName: g.firstName,
        lastName: g.lastName ?? undefined,
      })) ?? [],
    )
  }, [myMatchAttendance?.guests])

  const ratingsSummaryQuery = useQuery({
    queryKey: ['ratings-summary', matchId],
    queryFn: () => fetchRatingsSummary(matchId),
  })

  const ratingsSubmittedQuery = useQuery({
    queryKey: ['ratings-submitted', matchId],
    queryFn: () => fetchRatingsSubmitted(matchId),
  })

  const levelsQuery = useAllAccountLevels()

  const [ratingDrafts, setRatingDrafts] = useState<Record<string, number>>({})
  // The note being dragged right now, previewed on the legend's scale (see RatingLegend).
  const [previewRating, setPreviewRating] = useState<number | undefined>(undefined)
  // "compo" keeps the match sheet's order; "note" ranks teammates by the note being given, so
  // the gaps between them can be checked and adjusted against each other before validating.
  const [ratingsOrder, setRatingsOrder] = useState<'compo' | 'note'>('compo')

  const submitRatingsMutation = useMutation({
    mutationFn: (ratings: { ratedUserId?: string; ratedGuestId?: string; rating: number }[]) =>
      submitRatings(matchId, ratings),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['my-ratings', matchId] })
      queryClient.invalidateQueries({ queryKey: ['ratings-summary', matchId] })
      queryClient.invalidateQueries({ queryKey: ['ratings-submitted', matchId] })
      setRatingDrafts({})
      setPreviewRating(undefined)
    },
  })

  const motmQuery = useQuery({
    queryKey: ['motm', matchId],
    queryFn: () => fetchMotm(matchId),
    refetchInterval: 30000,
  })

  const [motmSelection, setMotmSelection] = useState('')
  const motmMutation = useMutation({
    mutationFn: (votedForId: string) => voteMotm(matchId, votedForId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['motm', matchId] }),
  })

  const { active: motmCelebration, trigger: triggerMotmCelebration } = useCelebration()
  useEffect(() => {
    if (!motmQuery.data?.revealed || !user) return
    const results = motmQuery.data.results
    // A tie means several joint winners — everyone tied for the top vote count, not just
    // whoever happens to be first in the array, gets the celebration.
    const topVotes = results?.[0]?.votes
    const amWinner = topVotes != null && results!.some((r) => r.votes === topVotes && r.userId === user.id)
    if (!amWinner) return

    const flagKey = `motm-celebrated-${matchId}-${user.id}`
    try {
      if (localStorage.getItem(flagKey)) return
      localStorage.setItem(flagKey, '1')
    } catch {
      // ignore — celebration just won't be deduplicated across visits.
    }
    triggerMotmCelebration()
  }, [motmQuery.data, matchId, user, triggerMotmCelebration])

  const defenseBossQuery = useQuery({
    queryKey: ['defense-boss', matchId],
    queryFn: () => fetchDefenseBoss(matchId),
    refetchInterval: 30000,
  })

  const [defenseBossSelection, setDefenseBossSelection] = useState('')
  const defenseBossMutation = useMutation({
    // Omitting votedForId casts a "vote blanc" — see voteDefenseBoss's own doc comment.
    mutationFn: (votedForId?: string) => voteDefenseBoss(matchId, votedForId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['defense-boss', matchId] }),
  })

  const { active: defenseBossCelebration, trigger: triggerDefenseBossCelebration } = useCelebration()
  useEffect(() => {
    if (!defenseBossQuery.data?.revealed || !user) return
    const results = defenseBossQuery.data.results
    const topVotes = results?.[0]?.votes
    const amWinner = topVotes != null && results!.some((r) => r.votes === topVotes && r.userId === user.id)
    if (!amWinner) return

    const flagKey = `defense-boss-celebrated-${matchId}-${user.id}`
    try {
      if (localStorage.getItem(flagKey)) return
      localStorage.setItem(flagKey, '1')
    } catch {
      // ignore — celebration just won't be deduplicated across visits.
    }
    triggerDefenseBossCelebration()
  }, [defenseBossQuery.data, matchId, user, triggerDefenseBossCelebration])

  // Per-player goals/assists/cards for this match — no such aggregation exists server-side
  // for a single match, so it's derived client-side from the raw event list.
  const eventStatsByUser = useMemo(() => {
    const map: Record<
      string,
      { goals: number; ownGoals: number; assists: number; yellow: number; red: number }
    > = {}
    const bump = (id: string, key: 'goals' | 'ownGoals' | 'assists' | 'yellow' | 'red') => {
      map[id] ??= { goals: 0, ownGoals: 0, assists: 0, yellow: 0, red: 0 }
      map[id][key] += 1
    }
    // A guest scorer has no userId — keyed by their name instead so their goals still show
    // up against their composition row (see guestStatsKey below).
    for (const event of eventsQuery.data ?? []) {
      const scorerKey = event.userId ?? (event.scorerName ? `name:${event.scorerName}` : null)
      if (event.type === 'GOAL') {
        // A CSC is not a positive contribution — kept separate so it never inflates the
        // scorer's goal tally, but still tracked (the pitch view marks it distinctly).
        if (scorerKey) bump(scorerKey, event.goalType === 'OWN_GOAL' ? 'ownGoals' : 'goals')
        if (event.goalType !== 'OWN_GOAL') {
          const assistKey = event.assistUserId ?? (event.assistName ? `name:${event.assistName}` : null)
          if (assistKey) bump(assistKey, 'assists')
        }
      } else if (event.type === 'YELLOW_CARD') {
        if (scorerKey) bump(scorerKey, 'yellow')
      } else if (event.type === 'RED_CARD') {
        if (scorerKey) bump(scorerKey, 'red')
      }
    }
    return map
  }, [eventsQuery.data])

  // "⚽ x2 🎯 🟨" plus the red CSC ball — what a player did this match, shown under his name
  // wherever teammates vote for or rate him, so nobody has to remember who scored.
  function statsLine(entry: { userId: string | null; guestFirstName: string | null; guestLastName: string | null }): ReactNode {
    const guestKey = entry.guestFirstName ? `name:${guestFullName(entry.guestFirstName, entry.guestLastName)}` : null
    const key = entry.userId ?? guestKey
    const st = key ? eventStatsByUser[key] : undefined
    if (!st) return null
    const times = (n: number) => (n > 1 ? ` x${n}` : '')
    const text = [
      st.goals ? `⚽${times(st.goals)}` : '',
      st.assists ? `🎯${times(st.assists)}` : '',
      st.yellow ? '🟨' : '',
      st.red ? '🟥' : '',
    ]
      .filter(Boolean)
      .join(' ')
    if (!text && !st.ownGoals) return null
    return (
      <>
        {text}
        {st.ownGoals > 0 && (
          <>
            {text && ' '}
            <OwnGoalIcon size={11} label="contre son camp" />
            {times(st.ownGoals)}
          </>
        )}
      </>
    )
  }

  const match = matchQuery.data

  const iPlayed = compositionQuery.data?.some((entry) => entry.userId === user?.id) ?? false
  // Guests (no account yet) CAN be voted for MOTM/patron de la défense — the vote resolves
  // to them automatically once their entry is linked to a real account (see LinkGuestButton).
  // A spectator (came to watch, didn't play) can vote/rate others but is never a candidate —
  // see MatchComposition.isSpectator's own doc comment.
  const teammates =
    compositionQuery.data?.filter((entry) => entry.userId !== user?.id && !entry.isSpectator) ?? []
  const hasComposition = (compositionQuery.data?.length ?? 0) > 0
  // Requires resultConfirmedAt, not just status PLAYED — status flips as early as the
  // score-entry step, well before the coach has been through composition AND events. Voting
  // used to unlock the moment composition alone was saved, before scorers/cards even existed.
  // Read off matchQuery.data directly (not the possibly-undefined `match` below) so this
  // whole gate block — and the badge-busy effect that follows it — can run unconditionally,
  // above the `if (!match) return null` guard; React requires every hook to run on every
  // render regardless of that guard.
  const resultConfirmed = matchQuery.data?.resultConfirmedAt != null
  // Voting/rating is mandatory for anyone who played, coach included — no role exception.
  const votingApplies = resultConfirmed && iPlayed && hasComposition
  const hasVotedMotm = motmQuery.data?.myVoteCompositionId != null
  const motmRevealed = motmQuery.data?.revealed ?? false
  // "submitted" means no pending targets remain — it naturally flips back to false (reopening
  // the vote step) if the coach adds a new teammate to the composition after this rater
  // already validated once (see MatchesService.getPendingRatingTargets).
  const ratingsSubmitted = ratingsSubmittedQuery.data?.submitted ?? false
  const pendingRatingIds = new Set(ratingsSubmittedQuery.data?.pendingCompositionIds ?? [])
  // Two independent gates: the MOTM vote is only forced while its window is still open
  // (motmRevealed — everyone voted, or the 24h window elapsed — means voting is closed,
  // forcing it would just soft-lock anyone who missed the window). Ratings have no such
  // time window — they stay mandatory regardless of whether MOTM has been revealed.
  const needsMotmVote = !hasVotedMotm && !motmRevealed
  // Undefined while loading defaults to "applies" so the step never flickers past before
  // we actually know whether a defender played — same fail-safe as the other two gates.
  const defenseBossApplies = defenseBossQuery.data ? defenseBossQuery.data.hasEligibleTargets : true
  // A blank vote (vote blanc) is a vote too — it stores no composition id, so checking only
  // myVoteCompositionId left this step mandatory forever after voting blanc.
  const hasVotedDefenseBoss =
    defenseBossQuery.data?.myVoteCompositionId != null || (defenseBossQuery.data?.myVoteIsBlank ?? false)
  const defenseBossRevealed = defenseBossQuery.data?.revealed ?? false
  const needsDefenseBossVote = defenseBossApplies && !hasVotedDefenseBoss && !defenseBossRevealed
  const needsRatings = !ratingsSubmitted
  // Each gate above defaults to "needs it" while its own query is still loading (so the
  // step never flickers past before we actually know) — but that same default made the
  // modal itself flash open then instantly close on arrival, for anyone who'd already
  // voted: it opened optimistically before any of the three queries had resolved, then
  // closed the moment they did. Hold off showing it at all until all three are in.
  const votingDataReady =
    motmQuery.data !== undefined &&
    defenseBossQuery.data !== undefined &&
    ratingsSubmittedQuery.data !== undefined
  const showVoteModal =
    votingApplies && votingDataReady && (needsMotmVote || needsDefenseBossVote || needsRatings)
  const votesTabApplies = resultConfirmed && hasComposition

  // A badge can become earnable mid-fill — the coach mid-wizard (configOpen) or any player
  // mid mandatory-vote/notes (showVoteModal, e.g. a win-streak badge only knowable once the
  // score they just voted around is saved) — hold off the full-screen reveal until they're
  // done with whichever one is open, same as it already waits out the onboarding tour. See
  // wizard-busy-store's own doc comment.
  useEffect(() => {
    setWizardBusy(configOpen || showVoteModal)
    return () => setWizardBusy(false)
  }, [configOpen, showVoteModal, setWizardBusy])

  if (!match) return null

  // The coach can only configure a match (score, composition, events) once it has
  // actually kicked off — no pre-announcing the lineup, everything is entered after
  // the fact. Falls back to midnight on the match date when no kick-off time is set.
  const matchTimeHasPassed =
    parisWallTimeToDate(match.date, match.kickOffTime).getTime() <= Date.now()

  const scoreCard = (
    <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center justify-between gap-2">
            <span>vs {match.opponent}</span>
            <div className="flex items-center gap-1.5">
              <Badge variant={match.status === 'PLAYED' ? 'success' : 'outline'}>
                {match.status === 'PLAYED' ? 'Joué' : 'À venir'}
              </Badge>
              {isCoach && !editingMatch && (
                <>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="size-7"
                    onClick={() => setEditingMatch(true)}
                    aria-label="Modifier le match"
                  >
                    <Pencil className="size-3.5" />
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="text-destructive hover:text-destructive size-7"
                    disabled={deleteMatchMutation.isPending}
                    onClick={() => setConfirmingDelete(true)}
                    aria-label="Supprimer le match"
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </>
              )}
            </div>
          </CardTitle>
          <MatchMetaLines match={match} />
        </CardHeader>
        {editingMatch && (
          <CardContent>
            <form
              className="grid grid-cols-1 gap-3 sm:grid-cols-2"
              onSubmit={(e) => {
                e.preventDefault()
                updateMatchMutation.mutate()
              }}
            >
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="editOpponent">Adversaire</Label>
                <Input
                  id="editOpponent"
                  value={editOpponent}
                  onChange={(e) => setEditOpponent(e.target.value)}
                  required
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="editDate">Date</Label>
                <Input
                  id="editDate"
                  type="date"
                  value={editDate}
                  onChange={(e) => setEditDate(e.target.value)}
                  required
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="editKickOffTime">Heure (optionnel)</Label>
                <Input
                  id="editKickOffTime"
                  type="time"
                  value={editKickOffTime}
                  onChange={(e) => setEditKickOffTime(e.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label>Domicile / Extérieur</Label>
                <Select
                  value={editHomeAway}
                  onValueChange={(v) => setEditHomeAway(v as MatchHomeAway)}
                >
                  <SelectTrigger aria-label="Domicile ou extérieur" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="HOME">Domicile</SelectItem>
                    <SelectItem value="AWAY">Extérieur</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="flex flex-col gap-1.5 sm:col-span-2">
                <Label htmlFor="editVenue">Lieu (optionnel)</Label>
                <Input
                  id="editVenue"
                  value={editVenue}
                  onChange={(e) => setEditVenue(e.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5 sm:col-span-2">
                <Label>Type de pelouse (optionnel)</Label>
                <Select value={editSurface} onValueChange={setEditSurface}>
                  <SelectTrigger aria-label="Type de pelouse" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="unspecified">Non précisé</SelectItem>
                    <SelectItem value="Pelouse Naturelle">Naturelle</SelectItem>
                    <SelectItem value="Synthétique">Synthétique</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="flex gap-2 sm:col-span-2">
                <Button type="submit" size="sm" disabled={updateMatchMutation.isPending}>
                  {updateMatchMutation.isPending ? 'Enregistrement...' : 'Enregistrer'}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setEditingMatch(false)}
                >
                  Annuler
                </Button>
              </div>
            </form>
          </CardContent>
        )}
        {isCoach && matchTimeHasPassed && (!configOpen || configStep === 'score') && (
          <CardContent>
            <ScoreEditor
              match={match}
              scoreHome={scoreHome}
              scoreAway={scoreAway}
              onChange={(next) => {
                setScoreHome(next.scoreHome)
                setScoreAway(next.scoreAway)
              }}
              onSave={() =>
                scoreMutation.mutate(undefined, {
                  // In the wizard, saving the score is the step's action: straight on to the compo.
                  onSuccess: () => {
                    if (configOpen) setConfigStep('lineup')
                  },
                })
              }
              onNext={configOpen ? () => setConfigStep('lineup') : undefined}
              saving={scoreMutation.isPending}
              saved={
                match.status === 'PLAYED' &&
                match.scoreHome === scoreHome &&
                match.scoreAway === scoreAway
              }
            />
          </CardContent>
        )}
      </Card>
  )

  const deleteMatchDialog = (
    <ConfirmDialog
      open={confirmingDelete}
      onOpenChange={setConfirmingDelete}
      title={`Supprimer le match contre ${match.opponent} ?`}
      description="Le match, sa composition, ses événements, ses votes et ses notes seront définitivement supprimés."
      confirmLabel="Supprimer"
      destructive
      isPending={deleteMatchMutation.isPending}
      onConfirm={() => deleteMatchMutation.mutate()}
    />
  )

  const presenceCard = match.status !== 'PLAYED' && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <CalendarCheck className="text-club-blue size-4" />
              Ma présence
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <div className="flex gap-2">
              {(['PRESENT', 'MAYBE', 'ABSENT'] as AttendanceStatus[]).map((status) => (
                <Button
                  key={status}
                  size="sm"
                  variant="outline"
                  aria-pressed={myMatchAttendance?.status === status}
                  className={attendanceButtonClass(status, myMatchAttendance?.status === status)}
                  disabled={attendanceMutation.isPending || matchTimeHasPassed}
                  onClick={() => attendanceMutation.mutate({ status, guests: matchGuests })}
                >
                  {ATTENDANCE_STATUS_LABELS[status]}
                </Button>
              ))}
            </div>
            {match.convocationAnnouncedAt && myMatchAttendance?.status === 'PRESENT' && (
              <div
                className={cn(
                  'flex items-center gap-2.5 rounded-lg border px-3 py-2.5 text-sm font-medium',
                  myMatchAttendance.called
                    ? 'border-emerald-600/30 bg-emerald-50 text-emerald-700'
                    : 'bg-muted text-muted-foreground',
                )}
              >
                {myMatchAttendance.called ? (
                  <>Tu es convoqué pour ce match — sois à l'heure !</>
                ) : (
                  <>Tu n'es pas retenu pour ce match cette fois.</>
                )}
              </div>
            )}
            {matchTimeHasPassed && (
              <p className="text-muted-foreground text-xs">
                Le match a commencé — la présence ne peut plus être modifiée.
              </p>
            )}
            {attendanceMutation.isError && (
              <p role="alert" className="text-destructive text-xs">{errorMessage(attendanceMutation.error, "Échec — réessaie.")}</p>
            )}
            {isFriendlyMatch && myMatchAttendance?.status && (
              <div className="flex flex-col gap-1.5 text-xs">
                <span className="text-muted-foreground">
                  Quelqu'un vient avec toi (ou à ta place) ?
                </span>
                {matchGuests.length > 0 && (
                  <ul className="flex flex-col gap-1">
                    {matchGuests.map((g, i) => (
                      <li key={i} className="flex items-center gap-1.5">
                        <span className="bg-muted/60 rounded-full px-2 py-1">
                          {g.firstName}
                          {g.lastName ? ` ${g.lastName}` : ''}
                        </span>
                        <button
                          type="button"
                          disabled={attendanceMutation.isPending || matchTimeHasPassed}
                          onClick={() => {
                            const next = matchGuests.filter((_, idx) => idx !== i)
                            setMatchGuests(next)
                            attendanceMutation.mutate({ status: myMatchAttendance!.status!, guests: next })
                          }}
                          className="text-muted-foreground hover:text-foreground disabled:opacity-40"
                          aria-label="Retirer cet invité"
                        >
                          <X className="size-3" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="flex flex-wrap items-center gap-1.5">
                  <Input
                    placeholder="Prénom"
                    className="h-7 w-24 text-xs"
                    disabled={matchTimeHasPassed}
                    value={newMatchGuestFirstName}
                    onChange={(e) => setNewMatchGuestFirstName(e.target.value)}
                  />
                  <Input
                    placeholder="Nom (optionnel)"
                    className="h-7 w-28 text-xs"
                    disabled={matchTimeHasPassed}
                    value={newMatchGuestLastName}
                    onChange={(e) => setNewMatchGuestLastName(e.target.value)}
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs"
                    disabled={
                      attendanceMutation.isPending ||
                      matchTimeHasPassed ||
                      !newMatchGuestFirstName.trim()
                    }
                    onClick={() => {
                      const next = [
                        ...matchGuests,
                        {
                          firstName: newMatchGuestFirstName.trim(),
                          lastName: newMatchGuestLastName.trim() || undefined,
                        },
                      ]
                      setMatchGuests(next)
                      setNewMatchGuestFirstName('')
                      setNewMatchGuestLastName('')
                      attendanceMutation.mutate({ status: myMatchAttendance!.status!, guests: next })
                    }}
                  >
                    Ajouter
                  </Button>
                </div>
              </div>
            )}
            {attendanceQuery.data && attendanceQuery.data.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {attendanceQuery.data.map((a) => (
                  <Badge key={a.id} variant={ATTENDANCE_STATUS_VARIANTS[a.status]} className="animate-pop-in">
                    <AttendanceMark status={a.status} />
                    {a.user ? shortName(a.user.firstName, a.user.lastName) : `${a.guestFirstName} (invité)`}
                    {a.guests.length > 0 && ` +${a.guests.map((g) => g.firstName).join(', ')}`}
                  </Badge>
                ))}
              </div>
            )}
            {(() => {
              const presentCount = attendanceQuery.data?.filter((a) => a.status === 'PRESENT').length ?? 0
              const guestTotal = attendanceQuery.data?.reduce((sum, a) => sum + a.guestCount, 0) ?? 0
              if (presentCount === 0 && guestTotal === 0) return null
              return (
                <p className="text-muted-foreground text-xs">
                  {presentCount} joueur{presentCount > 1 ? 's' : ''}
                  {guestTotal > 0 && (
                    <>
                      {' '}
                      + {guestTotal} invité{guestTotal > 1 ? 's' : ''}
                    </>
                  )}
                  {' = '}
                  <strong className="text-foreground">{presentCount + guestTotal} sur le terrain</strong>
                </p>
              )
            })()}
          </CardContent>
        </Card>
      )


  // Our side of the score, whichever of home/away we were — what the goals entered in the
  // events step are checked against.
  const ourScore = match.homeAway === 'HOME' ? scoreHome : scoreAway

  function renderScoreStepCard() {
    return (
      scoreMutation.isError && (
        <p role="alert" className="text-destructive text-sm">
          Échec de l'enregistrement du score. Réessaie.
        </p>
      )
    )
  }

  const attendanceByUser = new Map(
    (attendanceQuery.data ?? []).filter((a) => a.userId).map((a) => [a.userId as string, a.status]),
  )
  const lineupCandidates: LineupCandidate[] = [
    ...(playersQuery.data ?? [])
      .filter((p) => isRosterPlayer(p) || selectedPlayers[p.id])
      .map((p): LineupCandidate => {
        const status = attendanceByUser.get(p.id)
        return {
          key: p.id,
          firstName: p.firstName,
          lastName: p.lastName,
          positions: positionCodes(p.positions),
          response: status ?? 'NONE',
          isGuest: false,
        }
      }),
    ...Object.entries(guests).map(
      ([key, g]): LineupCandidate => ({
        key,
        firstName: g.firstName,
        lastName: g.lastName,
        positions: [],
        response: 'PRESENT',
        isGuest: true,
      }),
    ),
  ]
  const filledSpots = lineupValue.slots.filter(Boolean).length

  // "Reprendre la compo du dernier match": the most recent played match before this one that
  // has a composition — its players with an account, in the same spots.
  async function copyLastComposition() {
    setCopyLastNotice(null)
    // Strictly before this match: an earlier day, or the same day with an earlier kick-off
    // (two matches the same day, a tournament) — never one played after it.
    const kickOff = (m: { kickOffTime: string | null }) => m.kickOffTime ?? ''
    const isBefore = (m: { date: string; kickOffTime: string | null }) =>
      m.date < match!.date || (m.date === match!.date && kickOff(m) < kickOff(match!))
    try {
      const matches = await queryClient.fetchQuery({ queryKey: ['matches'], queryFn: fetchMatches })
      const previous = matches
        .filter((m) => m.id !== matchId && m.status === 'PLAYED' && isBefore(m))
        .sort((a, b) => b.date.localeCompare(a.date) || kickOff(b).localeCompare(kickOff(a)))
        .slice(0, 5)
      for (const m of previous) {
        const entries = (
          await queryClient.fetchQuery({ queryKey: ['composition', m.id], queryFn: () => fetchComposition(m.id) })
        ).filter((e) => e.userId)
        if (entries.length === 0) continue
        const restored = slotsFromSaved(
          entries.filter((e) => e.isStarter).map((e) => ({ key: e.userId as string, x: e.formationX, y: e.formationY })),
        )
        // Players without an account added for this match don't exist in the old compo: they
        // stay, on the bench (or still watching), rather than popping up as "not placed".
        const keptGuests = Object.keys(guests).filter((k) => !lineupValue.spectators.includes(k))
        const keptWatching = Object.keys(guests).filter((k) => lineupValue.spectators.includes(k))
        setFormation(restored.formation)
        applyLineup({
          slots: restored.slots,
          bench: [...entries.filter((e) => !e.isStarter && !e.isSpectator).map((e) => e.userId as string), ...keptGuests],
          spectators: [...entries.filter((e) => e.isSpectator).map((e) => e.userId as string), ...keptWatching],
        })
        setCopyLastNotice(
          `Compo reprise du match contre ${m.opponent} — ajuste ce qui a changé.` +
            (keptGuests.length > 0 ? ` Joueurs non inscrits gardés sur le banc.` : ''),
        )
        return
      }
      setCopyLastNotice('Aucune compo trouvée sur les derniers matchs.')
    } catch {
      setCopyLastNotice('Impossible de récupérer la compo du dernier match. Réessaie.')
    }
  }

  function renderLineupStepCard() {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Users className="text-club-blue size-4" />
            Présence et composition
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <LineupPitchEditor
            candidates={lineupCandidates}
            formation={formation}
            value={lineupValue}
            notes={playerNotes}
            onChange={applyLineup}
            onFormationChange={(next, state) => {
              setFormation(next)
              applyLineup(state)
            }}
            onNoteChange={(key, note) => setPlayerNotes((prev) => ({ ...prev, [key]: note }))}
            onAddGuest={addGuestByName}
            onRemoveGuest={removeGuest}
            onCopyLast={() => void copyLastComposition()}
          />
          {copyLastNotice && <p className="text-muted-foreground text-sm">{copyLastNotice}</p>}
          {compositionMutation.isError && (
            <p role="alert" className="text-destructive text-sm">
              Échec de l'enregistrement de la composition. Réessaie — si ça persiste,
              vérifie ta connexion ou reconnecte-toi.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => setConfigStep('score')}>
              Précédent
            </Button>
            <Button
              disabled={compositionMutation.isPending}
              onClick={() =>
                compositionMutation.mutate(undefined, {
                  onSuccess: () => setConfigStep('events'),
                })
              }
            >
              {compositionMutation.isPending
                ? 'Enregistrement...'
                : filledSpots === pitchSpots.length
                  ? 'Enregistrer et continuer'
                  : `Enregistrer (${filledSpots}/${pitchSpots.length} titulaires) et continuer`}
            </Button>
          </div>
        </CardContent>
      </Card>
    )
  }

  function renderCompositionCard() {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Users className="text-club-blue size-4" />
            Composition
          </CardTitle>
        </CardHeader>
        <CardContent>
          {(compositionQuery.data ?? []).some((e) => e.isStarter && e.formationX != null) ? (
            <div className="flex w-full flex-col gap-5">
              <div className="w-full">
                {resultConfirmed ? (
                  // Once the whole post-match setup is done (events + ratings open), the plain
                  // colored-dot formation gives way to the real recap: who scored, assisted,
                  // got carded, and their live rating average — PitchFormationEditor stays the
                  // picking/editing tool for before that point (and for the coach's own wizard).
                  // The gradient frame lifts the pitch off the plain card background, like a
                  // trophy case for the recap rather than a plain embedded widget.
                  <div className="from-club-blue/15 via-club-gold/10 to-club-blue/15 rounded-[26px] bg-gradient-to-br p-1.5 shadow-md">
                    <PostMatchPitchView
                      players={(compositionQuery.data ?? [])
                        .filter((e) => e.isStarter && e.formationX != null && e.formationY != null)
                        .map((e) => {
                          const guestStatsKey = e.guestFirstName
                            ? `name:${guestFullName(e.guestFirstName, e.guestLastName)}`
                            : null
                          const statsKey = e.userId ?? guestStatsKey
                          const stats = (statsKey ? eventStatsByUser[statsKey] : undefined) ?? {
                            goals: 0,
                            ownGoals: 0,
                            assists: 0,
                            yellow: 0,
                            red: 0,
                          }
                          const summary = ratingsSummaryQuery.data?.find(
                            (s) => s.compositionId === e.id,
                          )
                          return {
                            compositionId: e.id,
                            firstName: e.user?.firstName ?? e.guestFirstName ?? '',
                            lastName: e.user?.lastName ?? e.guestLastName ?? '',
                            x: e.formationX!,
                            y: e.formationY!,
                            rating: summary?.average ?? null,
                            goals: stats.goals,
                            ownGoals: stats.ownGoals,
                            assists: stats.assists,
                            yellow: stats.yellow,
                            red: stats.red,
                          }
                        })}
                    />
                  </div>
                ) : (
                  <PitchFormationEditor
                    readOnly
                    players={(compositionQuery.data ?? [])
                      .filter((e) => e.isStarter && e.formationX != null && e.formationY != null)
                      .map((e) => ({
                        userId: e.userId ?? e.id,
                        firstName: e.user?.firstName ?? e.guestFirstName ?? '',
                        lastName: e.user?.lastName ?? e.guestLastName ?? '',
                        x: e.formationX!,
                        y: e.formationY!,
                      }))}
                    onSwap={() => {}}
                  />
                )}
              </div>
              {(compositionQuery.data ?? []).some((e) => e.isStarter && !e.user) && isCoach && (
                <div className="flex w-full flex-col gap-1.5">
                  <p className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">
                    Titulaires à lier
                  </p>
                  {/* PitchFormationEditor draws starters on the pitch itself with no per-slot
                      link-account affordance — a guest starter (unlike a guest sub, listed
                      below) had no way to be linked once a formation was saved. */}
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {(compositionQuery.data ?? [])
                      .filter((entry) => entry.isStarter && !entry.user)
                      .map((entry) => (
                        <div key={entry.id} className="flex flex-col gap-0.5">
                          <div className="flex items-center gap-2 text-sm">
                            <PlayerAvatar
                              avatarUrl={undefined}
                              firstName={entry.guestFirstName ?? ''}
                              lastName={entry.guestLastName ?? ''}
                              size="sm"
                            />
                            {guestFullName(entry.guestFirstName, entry.guestLastName)}
                          </div>
                          <LinkGuestButton matchId={matchId} compositionId={entry.id} />
                        </div>
                      ))}
                  </div>
                </div>
              )}
              {/* Substitutes and spectators lay out as a wrapping grid, not a single stacked
                  column — a bench of a dozen names in one narrow file read like a pile of
                  plates, not a roster. */}
              {(compositionQuery.data ?? []).some((e) => !e.isStarter && !e.isSpectator) && (
                <div className="flex flex-col gap-2.5">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="from-club-blue to-club-blue-dark flex size-6 items-center justify-center rounded-full bg-gradient-to-br text-white shadow-sm">
                        <ArrowLeftRight className="size-3.5" />
                      </span>
                      <p className="text-foreground text-sm font-bold tracking-wide">Remplaçants</p>
                    </div>
                    <span className="bg-club-blue/10 text-club-blue rounded-full px-2 py-0.5 text-xs font-bold tabular-nums">
                      {
                        (compositionQuery.data ?? []).filter((e) => !e.isStarter && !e.isSpectator)
                          .length
                      }
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                    {(compositionQuery.data ?? [])
                      .filter((entry) => !entry.isStarter && !entry.isSpectator)
                      .map((entry) => {
                        const summary = resultConfirmed
                          ? ratingsSummaryQuery.data?.find((s) => s.compositionId === entry.id)
                          : undefined
                        return (
                          <div key={entry.id} className="flex flex-col gap-0.5">
                            <div
                              className={cn(
                                'flex items-center gap-2.5 text-sm',
                                resultConfirmed &&
                                  'border-club-blue/15 from-card to-club-blue/[0.04] justify-between rounded-2xl border bg-gradient-to-br px-3 py-2.5 shadow-sm',
                              )}
                            >
                              <div className="flex min-w-0 items-center gap-2.5">
                                <PlayerAvatar
                                  avatarUrl={entry.user?.avatarUrl}
                                  firstName={entry.user?.firstName ?? entry.guestFirstName ?? ''}
                                  lastName={entry.user?.lastName ?? entry.guestLastName ?? ''}
                                  size="sm"
                                  className="ring-club-blue/20 ring-offset-card border-0 ring-2 ring-offset-2"
                                />
                                <span className="truncate font-semibold">
                                  {entry.user
                                    ? `${entry.user.firstName} ${entry.user.lastName}`
                                    : guestFullName(entry.guestFirstName, entry.guestLastName)}
                                </span>
                              </div>
                              {resultConfirmed && (
                                <span
                                  className="flex h-6 min-w-[30px] shrink-0 items-center justify-center rounded-full px-1.5 text-[13px] font-extrabold text-white shadow-[0_1px_3px_rgba(0,0,0,0.35),0_0_0_2px_var(--card)] tabular-nums"
                                  style={{
                                    background:
                                      summary?.average == null ? '#94a3b8' : ratingColor(summary.average),
                                  }}
                                >
                                  {formatRatingAverage(summary?.average ?? null)}
                                </span>
                              )}
                            </div>
                            {!entry.user && isCoach && (
                              <LinkGuestButton matchId={matchId} compositionId={entry.id} />
                            )}
                          </div>
                        )
                      })}
                  </div>
                </div>
              )}
              {/* Present but not playing (injured, between clubs...) — kept out of
                  "Remplaçants" (see MatchComposition.isSpectator's own doc comment: a
                  spectator never enters the game, unlike a genuine substitute). Styled as a
                  deliberately quieter "on the bench, not on the pitch" card — same shape as a
                  substitute's but neutral-toned with an eye badge instead of a rating, so the
                  two read as different categories at a glance, not just "substitute with a
                  bug". */}
              {(compositionQuery.data ?? []).some((e) => e.isSpectator) && (
                <div className="flex flex-col gap-2.5">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="from-muted-foreground/70 to-muted-foreground flex size-6 items-center justify-center rounded-full bg-gradient-to-br text-white shadow-sm">
                        <Eye className="size-3.5" />
                      </span>
                      <p className="text-muted-foreground text-sm font-bold tracking-wide">
                        Spectateurs
                      </p>
                    </div>
                    <span className="bg-muted text-muted-foreground rounded-full px-2 py-0.5 text-xs font-bold tabular-nums">
                      {(compositionQuery.data ?? []).filter((e) => e.isSpectator).length}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                    {(compositionQuery.data ?? [])
                      .filter((entry) => entry.isSpectator)
                      .map((entry) => (
                        <div key={entry.id} className="flex flex-col gap-0.5">
                          <div
                            className={cn(
                              'flex items-center gap-2.5 text-sm',
                              resultConfirmed &&
                                'bg-muted/30 justify-between rounded-2xl border border-dashed px-3 py-2.5',
                            )}
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <PlayerAvatar
                                avatarUrl={entry.user?.avatarUrl}
                                firstName={entry.user?.firstName ?? entry.guestFirstName ?? ''}
                                lastName={entry.user?.lastName ?? entry.guestLastName ?? ''}
                                size="sm"
                                className="border-0 opacity-80 ring-2 ring-slate-400/20 ring-offset-2 ring-offset-transparent"
                              />
                              <span className="text-muted-foreground truncate font-medium">
                                {entry.user
                                  ? `${entry.user.firstName} ${entry.user.lastName}`
                                  : guestFullName(entry.guestFirstName, entry.guestLastName)}
                              </span>
                            </div>
                            {resultConfirmed && (
                              <span className="bg-muted text-muted-foreground flex size-6 shrink-0 items-center justify-center rounded-full">
                                <Eye className="size-3.5" />
                              </span>
                            )}
                          </div>
                          {!entry.user && isCoach && (
                            <LinkGuestButton matchId={matchId} compositionId={entry.id} />
                          )}
                        </div>
                      ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {compositionQuery.data?.map((entry) => (
                <div key={entry.id} className="flex flex-col items-start gap-0.5">
                  <Badge variant={entry.isStarter ? 'default' : entry.isSpectator ? 'outline' : 'secondary'}>
                    {entry.user
                      ? `${entry.user.firstName} ${entry.user.lastName}`
                      : guestFullName(entry.guestFirstName, entry.guestLastName)}
                    {entry.isSpectator && ' · Spectateur'}
                  </Badge>
                  {!entry.user && isCoach && (
                    <LinkGuestButton matchId={matchId} compositionId={entry.id} />
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    )
  }

  const eventName = (e: MatchEvent) => (e.user ? `${e.user.firstName} ${e.user.lastName}` : (e.scorerName ?? ''))
  const assistNameOf = (e: MatchEvent) =>
    e.assistUser ? `${e.assistUser.firstName} ${e.assistUser.lastName}` : (e.assistName ?? '')
  const allEvents = eventsQuery.data ?? []
  const ourGoals = allEvents.filter((e) => e.type === 'GOAL' && e.goalType !== 'OWN_GOAL')
  const otherEvents = allEvents.filter((e) => e.type !== 'GOAL' || e.goalType === 'OWN_GOAL')
  const goalGap = ourScore - ourGoals.length
  const goalCheckHint =
    goalGap === 0
      ? ''
      : goalGap > 0
        ? `Il manque ${goalGap} but${goalGap > 1 ? 's' : ''}`
        : `${-goalGap} but${goalGap < -1 ? 's' : ''} de trop`

  // Scorer picker: forwards first, then midfielders, defenders, the goalkeeper, then whoever
  // came off the bench — where a goal most likely comes from.
  const LINE_ORDER: Record<string, number> = { FORWARD: 0, MIDFIELDER: 1, DEFENDER: 2, GOALKEEPER: 3 }
  const positionByKey = new Map((compositionQuery.data ?? []).map((e) => [e.userId ?? e.id, e.position]))
  const scorerPool = [...eventPlayerPool].sort(
    (a, b) => (LINE_ORDER[positionByKey.get(a.id) ?? ''] ?? 4) - (LINE_ORDER[positionByKey.get(b.id) ?? ''] ?? 4),
  )

  function openEventPanel(type: EventFlowType) {
    selectEventType(type)
    setEventPanelOpen(true)
  }

  function minuteControl(event: MatchEvent) {
    return editingMinuteEventId === event.id ? (
      <span className="inline-flex items-center gap-1">
        <Input
          autoFocus
          type="number"
          inputMode="numeric"
          min={0}
          max={130}
          aria-label="Minute"
          value={minuteDraft}
          onChange={(e) => setMinuteDraft(e.target.value)}
          onKeyDown={(e) =>
            e.key === 'Enter' &&
            updateMinuteMutation.mutate({ eventId: event.id, minute: minuteDraft ? Number(minuteDraft) : null })
          }
          className="h-7 w-14 px-1 text-xs"
        />
        <Button
          size="sm"
          variant="ghost"
          className="h-7 px-1.5 text-xs"
          onClick={() =>
            updateMinuteMutation.mutate({ eventId: event.id, minute: minuteDraft ? Number(minuteDraft) : null })
          }
        >
          OK
        </Button>
      </span>
    ) : (
      <button
        type="button"
        onClick={() => {
          setEditingMinuteEventId(event.id)
          setMinuteDraft(event.minute != null ? String(event.minute) : '')
        }}
        className="text-muted-foreground hover:text-foreground border-b border-dashed text-xs"
      >
        {event.minute != null ? `${event.minute}'` : '+ minute'}
      </button>
    )
  }

  const playerChip = (player: (typeof eventPlayerPool)[number], onPick: () => void) => (
    <button
      key={player.id}
      type="button"
      onClick={onPick}
      disabled={addEventMutation.isPending}
      className="border-input hover:bg-accent flex items-center gap-1.5 rounded-full border bg-white py-1.5 pr-3 pl-1.5 text-sm font-medium disabled:opacity-50"
    >
      <PlayerAvatar firstName={player.firstName} lastName={player.lastName} size="sm" />
      {guestFullName(player.firstName, player.lastName)}
      {player.isGuest && <span className="text-muted-foreground text-xs">(non inscrit)</span>}
    </button>
  )

  function renderEventPanel() {
    const scorer =
      eventUserId === OTHER_SCORER ? eventScorerName.trim() : guestFullName(
        eventPlayerPool.find((p) => p.id === eventUserId)?.firstName,
        eventPlayerPool.find((p) => p.id === eventUserId)?.lastName,
      )
    const title =
      eventType === 'GOAL'
        ? eventFlowStep === 'scorer'
          ? `⚽ But ${ourGoals.length + 1} — étape 1/2 : qui a marqué ?`
          : `🎯 Étape 2/2 : qui a fait la passe à ${scorer} ?`
        : eventType === 'YELLOW_CARD'
          ? '🟨 Carton jaune — quel joueur ?'
          : eventType === 'RED_CARD'
            ? '🟥 Carton rouge — quel joueur ?'
            : 'Contre son camp — quel joueur de chez nous ?'
    return (
      <div className="border-club-blue/30 bg-club-blue/5 flex flex-col gap-3 rounded-xl border p-3">
        <div className="flex items-center justify-between gap-2">
          <p className="text-club-blue-dark text-sm font-semibold">{title}</p>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              resetEventFlow()
              setEventPanelOpen(false)
            }}
          >
            Annuler
          </Button>
        </div>
        {eventFlowStep === 'assist' ? (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => pickAssist(undefined, 'PENALTY')}
              disabled={addEventMutation.isPending}
              className="border-club-blue bg-club-blue/10 text-club-blue-dark rounded-full border px-3 py-1.5 text-sm font-medium disabled:opacity-50"
            >
              ⚽ Penalty
            </button>
            <button
              type="button"
              onClick={() => pickAssist(undefined)}
              disabled={addEventMutation.isPending}
              className="border-club-blue bg-club-blue/10 text-club-blue-dark rounded-full border px-3 py-1.5 text-sm font-medium disabled:opacity-50"
            >
              Sans passe
            </button>
            {scorerPool.filter((p) => p.id !== eventUserId).map((p) => playerChip(p, () => pickAssist(p)))}
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            {scorerPool.map((p) =>
              playerChip(p, () => {
                pickScorer(p)
                if (eventType !== 'GOAL') setEventPanelOpen(false)
              }),
            )}
            {showOtherScorerInput ? (
              <div className="flex items-center gap-1.5">
                <Input
                  autoFocus
                  placeholder="Nom du joueur"
                  aria-label="Nom du joueur non inscrit"
                  value={eventScorerName}
                  onChange={(e) => setEventScorerName(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && confirmOtherScorer()}
                  className="h-9 w-40"
                />
                <Button
                  size="sm"
                  disabled={!eventScorerName.trim()}
                  onClick={() => {
                    confirmOtherScorer()
                    if (eventType !== 'GOAL') setEventPanelOpen(false)
                  }}
                >
                  OK
                </Button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setShowOtherScorerInput(true)}
                className="text-muted-foreground hover:bg-accent rounded-full border border-dashed bg-white px-3 py-1.5 text-sm"
              >
                + Joueur non inscrit
              </button>
            )}
          </div>
        )}
      </div>
    )
  }

  function renderEventsStepCard() {
    const goalRows = Array.from({ length: Math.max(ourScore, ourGoals.length) }, (_, i) => ourGoals[i] ?? null)
    // The goal panel never asks for a goal past the score (it closes itself after the last one).
    const goalPanel =
      eventPanelOpen && eventType === 'GOAL' && (eventFlowStep === 'assist' || ourGoals.length < ourScore)
    const otherPanel = eventPanelOpen && eventType !== 'GOAL'
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ListChecks className="text-club-blue size-4" />
            Événements
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div
            role="status"
            className={cn(
              'flex flex-col gap-0.5 rounded-xl px-3 py-2.5',
              goalGap === 0 ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-900',
            )}
          >
            <div className="flex items-baseline justify-between gap-2 font-semibold">
              <span>Buts saisis pour {CLUB_NAME}</span>
              <span className="font-display text-2xl">
                {ourGoals.length} / {ourScore}
              </span>
            </div>
            {goalCheckHint && <p className="text-sm">{goalCheckHint}</p>}
          </div>

          <div className="flex flex-col gap-2">
            <p className="font-display text-lg font-bold">Buts de {CLUB_NAME}</p>
            {goalRows.map((event, i) =>
              event ? (
                <div
                  key={event.id}
                  className={cn(
                    'flex items-center gap-3 rounded-xl px-3 py-2',
                    i >= ourScore ? 'bg-amber-50' : 'bg-muted/60',
                  )}
                >
                  <span
                    className={cn(
                      'flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white',
                      i >= ourScore ? 'bg-amber-600' : 'bg-club-blue',
                    )}
                  >
                    {i + 1}
                  </span>
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="font-semibold">
                      ⚽ {eventName(event)}
                      {event.goalType === 'PENALTY' && <span className="text-muted-foreground text-xs font-normal"> (penalty)</span>}
                    </span>
                    <span className="text-muted-foreground flex flex-wrap items-center gap-2 text-xs">
                      {i >= ourScore
                        ? 'En trop par rapport au score'
                        : event.assistUser || event.assistName
                          ? `🎯 Passe : ${assistNameOf(event)}`
                          : 'Sans passe décisive'}
                      {minuteControl(event)}
                    </span>
                  </div>
                  <Button size="sm" variant="ghost" className="text-destructive" onClick={() => deleteEventMutation.mutate(event.id)}>
                    Supprimer
                  </Button>
                </div>
              ) : (
                <button
                  key={`empty-${i}`}
                  type="button"
                  onClick={() => openEventPanel('GOAL')}
                  className="flex min-h-12 items-center gap-3 rounded-xl border-2 border-dashed border-amber-400 bg-amber-50/60 px-3 py-2 text-left text-amber-900"
                >
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-full border-2 border-dashed border-amber-400 text-xs font-bold">
                    {i + 1}
                  </span>
                  <span className="text-sm font-semibold">⚽ But {i + 1} à saisir</span>
                </button>
              ),
            )}
            {goalRows.length === 0 && <p className="text-muted-foreground text-sm">Aucun but marqué.</p>}
            {/* No "add a goal" once the score is reached: one more goal means the score is wrong,
                fixed on the score step, which then opens the next empty goal here. */}
            {goalPanel && renderEventPanel()}
          </div>

          <div className="flex flex-col gap-2">
            <p className="font-display text-lg font-bold">Cartons et contre son camp</p>
            {otherEvents.map((event) => (
              <div key={event.id} className="bg-muted/60 flex items-center gap-3 rounded-xl px-3 py-2">
                <span className="flex w-6 justify-center text-lg" aria-hidden="true">
                  {event.type === 'YELLOW_CARD' ? '🟨' : event.type === 'RED_CARD' ? '🟥' : <OwnGoalIcon size={18} />}
                </span>
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="font-semibold">{eventName(event)}</span>
                  <span className="text-muted-foreground flex items-center gap-2 text-xs">
                    {event.type === 'GOAL' ? 'Contre son camp' : EVENT_LABELS[event.type]}
                    {minuteControl(event)}
                  </span>
                </div>
                <Button size="sm" variant="ghost" className="text-destructive" onClick={() => deleteEventMutation.mutate(event.id)}>
                  Supprimer
                </Button>
              </div>
            ))}
            {otherPanel ? (
              renderEventPanel()
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={() => openEventPanel('YELLOW_CARD')}>
                  + 🟨 Carton jaune
                </Button>
                <Button variant="outline" size="sm" onClick={() => openEventPanel('RED_CARD')}>
                  + 🟥 Carton rouge
                </Button>
                <Button variant="outline" size="sm" onClick={() => openEventPanel('OWN_GOAL')}>
                  + <OwnGoalIcon size={14} /> Contre son camp
                </Button>
              </div>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => setConfigStep('lineup')}>
              Précédent
            </Button>
            <Button onClick={() => setConfigStep('recap')}>Suivant : récap</Button>
          </div>
        </CardContent>
      </Card>
    )
  }

  // "Yann C. x2, Soulimane K." — one entry per player, with a count past one.
  function tally(names: string[]): string {
    const counts = new Map<string, number>()
    for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1)
    return [...counts].map(([n, k]) => (k > 1 ? `${n} x${k}` : n)).join(', ') || 'Aucun'
  }

  function renderRecapStepCard() {
    const ownGoals = allEvents.filter((e) => e.type === 'GOAL' && e.goalType === 'OWN_GOAL')
    const rows: { label: ReactNode; value: string }[] = [
      { label: '⚽ Buteurs', value: tally(ourGoals.map(eventName)) },
      { label: '🎯 Passeurs', value: tally(ourGoals.filter((e) => e.assistUser || e.assistName).map(assistNameOf)) },
      { label: '🟨 Jaunes', value: tally(allEvents.filter((e) => e.type === 'YELLOW_CARD').map(eventName)) },
      { label: '🟥 Rouges', value: tally(allEvents.filter((e) => e.type === 'RED_CARD').map(eventName)) },
      ...(ownGoals.length > 0 ? [{ label: ownGoalLabel, value: tally(ownGoals.map(eventName)) }] : []),
      {
        label: 'Effectif',
        value: `${filledSpots} titulaires, ${lineupValue.bench.length} remplaçants, ${lineupValue.spectators.length} spectateurs · ${FORMATIONS[formation]?.label ?? formation}`,
      },
    ]
    const result = ourScore > (match!.homeAway === 'HOME' ? scoreAway : scoreHome) ? 'Victoire' : ourScore < (match!.homeAway === 'HOME' ? scoreAway : scoreHome) ? 'Défaite' : 'Match nul'
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ListChecks className="text-club-blue size-4" />
            Récap
          </CardTitle>
          <CardDescription>
            {result} · {match!.homeAway === 'HOME' ? `${CLUB_NAME} ${scoreHome} – ${scoreAway} ${match!.opponent}` : `${match!.opponent} ${scoreHome} – ${scoreAway} ${CLUB_NAME}`}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {goalGap !== 0 && (
            <p role="status" className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
              {goalCheckHint}
            </p>
          )}
          <dl className="flex flex-col divide-y">
            {rows.map((r, i) => (
              <div key={i} className="flex gap-3 py-2 text-sm">
                <dt className="text-muted-foreground w-28 shrink-0">{r.label}</dt>
                <dd className="font-medium">{r.value}</dd>
              </div>
            ))}
          </dl>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => setConfigStep('events')}>
              Précédent
            </Button>
            <Button disabled={confirmResultMutation.isPending} onClick={() => confirmResultMutation.mutate()}>
              {confirmResultMutation.isPending ? 'Enregistrement...' : 'Terminer'}
            </Button>
          </div>
        </CardContent>
      </Card>
    )
  }

  // Side by side only reads well when each column is a single card — a tie spills the
  // MOTM carousel into its own scroll right at the column's edge, half-covered by the
  // "Patron de la défense" card next to it. A tie on either side falls back to full width
  // so the carousel actually has room to be a carousel.
  const motmWinnerCount =
    motmQuery.data?.revealed && motmQuery.data.results && motmQuery.data.results.length > 0
      ? motmQuery.data.results.filter((r) => r.votes === motmQuery.data!.results![0].votes).length
      : 1
  const defenseBossWinnerCount =
    defenseBossQuery.data?.revealed &&
    defenseBossQuery.data.results &&
    defenseBossQuery.data.results.length > 0
      ? defenseBossQuery.data.results.filter(
          (r) => r.votes === defenseBossQuery.data!.results![0].votes,
        ).length
      : 1
  const awardsSideBySide = motmWinnerCount <= 1 && defenseBossWinnerCount <= 1

  const motmCard = resultConfirmed && hasComposition && (
        <div className="flex h-full flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <p className="flex items-center gap-2 text-sm font-semibold">
              <Crown className="text-club-gold size-4" />
              Homme du match
            </p>
            {!motmQuery.data?.revealed && motmQuery.data && (
              <VoteProgress
                totalVotes={motmQuery.data.totalVotes}
                totalPlayers={motmQuery.data.totalPlayers}
                votingClosesAt={motmQuery.data.votingClosesAt}
              />
            )}
          </div>
          <div className="flex flex-1 flex-col gap-4">
            {motmQuery.data?.revealed ? (
              motmQuery.data.results && motmQuery.data.results.length > 0 ? (
                <PlayerSpotlightCarousel>
                  {/* A tie means several joint winners, each gets their own card — no
                      "shared" card that would have to squeeze two names into one. */}
                  {motmQuery.data.results
                    .filter((r) => r.votes === motmQuery.data!.results![0].votes)
                    .map((r) => {
                      const entry = compositionQuery.data?.find((e) => e.userId === r.userId)
                      const summary = ratingsSummaryQuery.data?.find((s) => s.compositionId === entry?.id)
                      return (
                        <PlayerSpotlightCard
                          key={r.userId ?? `${r.firstName}-${r.lastName}`}
                          role="motm"
                          player={{
                            compositionId: entry?.id ?? r.userId ?? `${r.firstName}-${r.lastName}`,
                            firstName: r.firstName,
                            lastName: r.lastName,
                            avatarUrl: entry?.user?.avatarUrl,
                            rating: summary?.average ?? null,
                            votes: r.votes,
                          }}
                        />
                      )
                    })}
                </PlayerSpotlightCarousel>
              ) : (
                <p className="text-muted-foreground text-sm">Aucun vote exprimé.</p>
              )
            ) : iPlayed ? (
              motmQuery.data?.myVoteCompositionId ? (
                <div className="flex items-center gap-3">
                  {(() => {
                    const voted = teammates.find((t) => t.id === motmQuery.data?.myVoteCompositionId)
                    return voted ? (
                      <PlayerAvatar
                        avatarUrl={voted.user?.avatarUrl}
                        firstName={voted.user?.firstName ?? voted.guestFirstName ?? ''}
                        lastName={voted.user?.lastName ?? voted.guestLastName ?? ''}
                        size="lg"
                        className="border-club-gold ring-club-gold/40 border-2 ring-4"
                      />
                    ) : null
                  })()}
                  <p className="text-sm">
                    <span className="font-medium">Vote enregistré</span>
                    <br />
                    <span className="text-muted-foreground text-xs">
                      Définitif — impossible de le modifier.
                    </span>
                  </p>
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                    {teammates.map((entry) => {
                      const selected = motmSelection === entry.id
                      return (
                        <button
                          key={entry.id}
                          type="button"
                          onClick={() => setMotmSelection(entry.id)}
                          aria-pressed={selected}
                          className={cn(
                            'flex flex-col items-center gap-1.5 rounded-2xl border-2 p-2 transition-colors',
                            selected ? 'border-club-gold bg-club-gold/10' : 'bg-card hover:bg-accent border-transparent',
                          )}
                        >
                          <PlayerAvatar
                            avatarUrl={entry.user?.avatarUrl}
                            firstName={entry.user?.firstName ?? entry.guestFirstName ?? ''}
                            lastName={entry.user?.lastName ?? entry.guestLastName ?? ''}
                            size="lg"
                            className={cn(
                              'transition-all duration-150',
                              selected ? 'border-club-gold ring-club-gold/40 border-2 ring-4' : 'opacity-80',
                            )}
                          />
                          <span className="w-full truncate text-center text-xs font-semibold">
                            {entry.user?.firstName ?? entry.guestFirstName}
                          </span>
                          <span className="text-muted-foreground min-h-4 text-[11px] leading-4">{statsLine(entry)}</span>
                        </button>
                      )
                    })}
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      disabled={!motmSelection || motmMutation.isPending}
                      onClick={() => motmMutation.mutate(motmSelection)}
                    >
                      Voter
                    </Button>
                    <span className="text-muted-foreground text-xs">
                      Ton vote sera définitif.
                    </span>
                  </div>
                </>
              )
            ) : (
              <p className="text-muted-foreground text-sm">
                Seuls les joueurs ayant participé peuvent voter.
              </p>
            )}
          </div>
        </div>
      )

  // A defender or the goalkeeper, not a spectator — see MatchesService.isDefenseBossEligible's
  // own doc comment for why this can't capture a positional switch mid-match.
  const defenseBossCandidates = teammates.filter(
    (entry) => entry.position === 'DEFENDER' || entry.position === 'GOALKEEPER',
  )
  const defenseBossCard = resultConfirmed && hasComposition && defenseBossApplies && (
        <div className="flex h-full flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <p className="flex items-center gap-2 text-sm font-semibold">
              <Shield className="text-club-blue size-4" />
              Patron de la défense
            </p>
            {!defenseBossQuery.data?.revealed && defenseBossQuery.data && (
              <VoteProgress
                totalVotes={defenseBossQuery.data.totalVotes}
                totalPlayers={defenseBossQuery.data.totalPlayers}
                votingClosesAt={defenseBossQuery.data.votingClosesAt}
              />
            )}
          </div>
          <div className="flex flex-1 flex-col gap-4">
            {defenseBossQuery.data?.revealed ? (
              <>
                {defenseBossQuery.data.results && defenseBossQuery.data.results.length > 0 ? (
                  <PlayerSpotlightCarousel>
                    {defenseBossQuery.data.results
                      .filter((r) => r.votes === defenseBossQuery.data!.results![0].votes)
                      .map((r) => {
                        const entry = compositionQuery.data?.find((e) => e.userId === r.userId)
                        const summary = ratingsSummaryQuery.data?.find(
                          (s) => s.compositionId === entry?.id,
                        )
                        return (
                          <PlayerSpotlightCard
                            key={r.userId ?? `${r.firstName}-${r.lastName}`}
                            role="defense"
                            player={{
                              compositionId: entry?.id ?? r.userId ?? `${r.firstName}-${r.lastName}`,
                              firstName: r.firstName,
                              lastName: r.lastName,
                              avatarUrl: entry?.user?.avatarUrl,
                              rating: summary?.average ?? null,
                              votes: r.votes,
                            }}
                          />
                        )
                      })}
                  </PlayerSpotlightCarousel>
                ) : (
                  <p className="text-muted-foreground text-sm">Aucun vote exprimé.</p>
                )}
                {defenseBossQuery.data.blankVotes > 0 && (
                  <p className="text-muted-foreground text-xs">
                    {defenseBossQuery.data.blankVotes} vote{defenseBossQuery.data.blankVotes > 1 ? 's' : ''} blanc
                    {defenseBossQuery.data.blankVotes > 1 ? 's' : ''}.
                  </p>
                )}
              </>
            ) : iPlayed ? (
              defenseBossQuery.data?.myVoteCompositionId || defenseBossQuery.data?.myVoteIsBlank ? (
                defenseBossQuery.data.myVoteIsBlank ? (
                  <p className="text-sm">
                    <span className="font-medium">Vote blanc enregistré</span>
                    <br />
                    <span className="text-muted-foreground text-xs">
                      Définitif — impossible de le modifier.
                    </span>
                  </p>
                ) : (
                  <div className="flex items-center gap-3">
                    {(() => {
                      const voted = defenseBossCandidates.find(
                        (t) => t.id === defenseBossQuery.data?.myVoteCompositionId,
                      )
                      return voted ? (
                        <PlayerAvatar
                          avatarUrl={voted.user?.avatarUrl}
                          firstName={voted.user?.firstName ?? voted.guestFirstName ?? ''}
                          lastName={voted.user?.lastName ?? voted.guestLastName ?? ''}
                          size="lg"
                          className="border-club-blue ring-club-blue/40 border-2 ring-4"
                        />
                      ) : null
                    })()}
                    <p className="text-sm">
                      <span className="font-medium">Vote enregistré</span>
                      <br />
                      <span className="text-muted-foreground text-xs">
                        Définitif — impossible de le modifier.
                      </span>
                    </p>
                  </div>
                )
              ) : defenseBossCandidates.length > 0 ? (
                <>
                  <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                    {defenseBossCandidates.map((entry) => {
                      const selected = defenseBossSelection === entry.id
                      return (
                        <button
                          key={entry.id}
                          type="button"
                          onClick={() => setDefenseBossSelection(entry.id)}
                          aria-pressed={selected}
                          className={cn(
                            'flex flex-col items-center gap-1.5 rounded-2xl border-2 p-2 transition-colors',
                            selected ? 'border-club-blue bg-club-blue/10' : 'bg-card hover:bg-accent border-transparent',
                          )}
                        >
                          <PlayerAvatar
                            avatarUrl={entry.user?.avatarUrl}
                            firstName={entry.user?.firstName ?? entry.guestFirstName ?? ''}
                            lastName={entry.user?.lastName ?? entry.guestLastName ?? ''}
                            size="lg"
                            className={cn(
                              'transition-all duration-150',
                              selected ? 'border-club-blue ring-club-blue/40 border-2 ring-4' : 'opacity-80',
                            )}
                          />
                          <span className="w-full truncate text-center text-xs font-semibold">
                            {entry.user?.firstName ?? entry.guestFirstName}
                          </span>
                          <span className="text-muted-foreground min-h-4 text-[11px] leading-4">{statsLine(entry)}</span>
                        </button>
                      )
                    })}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      disabled={!defenseBossSelection || defenseBossMutation.isPending}
                      onClick={() => defenseBossMutation.mutate(defenseBossSelection)}
                    >
                      Voter
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={defenseBossMutation.isPending}
                      onClick={() => defenseBossMutation.mutate(undefined)}
                    >
                      Vote blanc
                    </Button>
                    <span className="text-muted-foreground text-xs">
                      Ton vote sera définitif.
                    </span>
                  </div>
                </>
              ) : (
                <p className="text-muted-foreground text-sm">
                  Aucun défenseur ou gardien n'a joué ce match.
                </p>
              )
            ) : (
              <p className="text-muted-foreground text-sm">
                Seuls les joueurs ayant participé peuvent voter.
              </p>
            )}
          </div>
        </div>
      )

  // Guests (no account yet) can be rated like anyone else — they still played — just not
  // as the rater, since that requires being logged in as someone. Keyed by the composition
  // entry's own id throughout (stable for both a real player and a guest), not userId.
  // Only the still-pending ones (see pendingRatingIds) — everyone already rated is locked and
  // excluded here, whether that's from an initial submission or an earlier incremental one.
  const teammatesToRate = (compositionQuery.data ?? []).filter((entry) => pendingRatingIds.has(entry.id))
  const allDraftsFilled = teammatesToRate.every((entry) => ratingDrafts[entry.id] != null)

  const ratingsCard = resultConfirmed && hasComposition && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Star className="text-club-blue size-4" />
              Notes des joueurs
            </CardTitle>
            <CardDescription>
              {ratingsSubmitted
                ? "Tes notes sont validées et définitives — voici la moyenne de chacun calculée avec les notes des autres joueurs."
                : "Note chaque coéquipier de 0 à 10, puis valide une fois pour toutes — la moyenne d'un joueur ne s'affiche qu'une fois que tu as validé tes notes, pour ne pas t'influencer."}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {iPlayed && pendingRatingIds.size > 0 && <RatingLegend key={previewRating} value={previewRating} />}
            {iPlayed && pendingRatingIds.size > 0 && (
              <>
                <RatingsOverview
                  notes={teammatesToRate
                    .filter((entry) => ratingDrafts[entry.id] != null)
                    .map((entry) => {
                      const first = entry.user?.firstName ?? entry.guestFirstName ?? ''
                      const last = entry.user?.lastName ?? entry.guestLastName ?? ''
                      return {
                        id: entry.id,
                        initials: `${first.charAt(0)}${last.charAt(0)}`.toUpperCase() || '?',
                        name: `${first} ${last}`.trim(),
                        value: ratingDrafts[entry.id]!,
                      }
                    })}
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground text-xs font-semibold">
                    {teammatesToRate.filter((entry) => ratingDrafts[entry.id] != null).length} / {teammatesToRate.length} notés
                  </span>
                  <div role="group" aria-label="Ordre des joueurs" className="bg-muted flex rounded-full p-0.5">
                    {(['compo', 'note'] as const).map((order) => (
                      <button
                        key={order}
                        type="button"
                        aria-pressed={ratingsOrder === order}
                        onClick={() => setRatingsOrder(order)}
                        className={cn(
                          'min-h-8 rounded-full px-3 text-xs font-semibold transition-colors',
                          ratingsOrder === order ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground',
                        )}
                      >
                        {order === 'compo' ? 'Compo' : 'Par note'}
                      </button>
                    ))}
                  </div>
                </div>
              </>
            )}
            <div className="divide-y">
            {(compositionQuery.data ?? [])
              .filter((entry) => !entry.isSpectator)
              .map((entry, index) => ({ entry, index }))
              .sort((a, b) =>
                ratingsOrder === 'note'
                  ? (ratingDrafts[b.entry.id] ?? -1) - (ratingDrafts[a.entry.id] ?? -1) || a.index - b.index
                  : a.index - b.index,
              )
              .map(({ entry }) => {
              const isSelf = entry.userId === user?.id
              // A teammate added to the composition after this rater already validated once
              // stays pending on its own — everyone else rated earlier is locked, regardless
              // of the overall ratingsSubmitted flag (see getPendingRatingTargets).
              const isPending = pendingRatingIds.has(entry.id)
              const summary = ratingsSummaryQuery.data?.find((s) => s.compositionId === entry.id)
              // Match by whichever field is set on each rating row, not by the entry's
              // *current* link state — a rating cast before a guest gets linked to a real
              // account is stored with ratedGuestId forever (see getRatingsSummary).
              const myRating = myRatingsQuery.data?.find(
                (r) => (entry.userId && r.ratedUserId === entry.userId) || r.ratedGuestId === entry.id,
              )

              // Own line above a full-width slider (rather than squeezed next to the name)
              // — a fixed-width picker crammed onto the same row as the name overflowed the
              // vote modal's own padding on a real phone.
              const draftValue = ratingDrafts[entry.id]
              return (
                <div key={entry.id} className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-2 text-sm font-medium">
                      {entry.user ? (
                        <AccountLevelRing
                          userId={entry.userId!}
                          tier={levelsQuery.data?.[entry.userId!]?.tier}
                          ringWidth={2}
                        >
                          <PlayerAvatar
                            avatarUrl={entry.user.avatarUrl}
                            firstName={entry.user.firstName}
                            lastName={entry.user.lastName}
                            size="sm"
                          />
                        </AccountLevelRing>
                      ) : (
                        <PlayerAvatar
                          firstName={entry.guestFirstName ?? ''}
                          lastName={entry.guestLastName ?? ''}
                          size="sm"
                        />
                      )}
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate">
                          {entry.user
                            ? `${entry.user.firstName} ${entry.user.lastName}`
                            : guestFullName(entry.guestFirstName, entry.guestLastName)}
                        </span>
                        {statsLine(entry) && (
                          <span className="text-muted-foreground text-xs font-normal">{statsLine(entry)}</span>
                        )}
                      </span>
                    </span>

                    {!iPlayed ? (
                      <span className="text-muted-foreground shrink-0 text-xs">
                        Seuls les joueurs ayant participé peuvent noter
                      </span>
                    ) : isSelf ? (
                      <span className="text-muted-foreground shrink-0 text-xs">
                        {ratingsSubmitted && summary?.average != null
                          ? `Moyenne : ${summary.average.toFixed(1)}/10`
                          : ratingsSubmitted
                            ? 'Pas encore de note'
                            : 'Tu ne peux pas te noter toi-même'}
                      </span>
                    ) : isPending ? (
                      <span className="flex shrink-0 flex-col items-end">
                        <span
                          className="font-display text-xl leading-none font-extrabold tabular-nums"
                          style={{ color: draftValue != null ? ratingColor(draftValue) : undefined }}
                        >
                          {draftValue != null ? `${formatNote(draftValue)} / 10` : 'Non noté'}
                        </span>
                        {draftValue != null && (
                          <span className="text-muted-foreground text-[11px]">{ratingLabel(draftValue)}</span>
                        )}
                      </span>
                    ) : (
                      <span className="flex shrink-0 items-center gap-2 text-xs">
                        <Badge variant="secondary">Ta note : {myRating?.rating}/10</Badge>
                        <span className="text-muted-foreground">
                          {summary?.average != null
                            ? `Moyenne : ${summary.average.toFixed(1)}/10 (${summary.count})`
                            : ''}
                        </span>
                      </span>
                    )}
                  </div>
                  {isPending && (
                    <RatingSlider
                      value={draftValue}
                      onChange={(value) => {
                        setRatingDrafts((prev) => ({ ...prev, [entry.id]: value }))
                        setPreviewRating(value)
                      }}
                    />
                  )}
                </div>
              )
            })}
            </div>

            {iPlayed && !ratingsSubmitted && (
              <div className="flex flex-col gap-2 border-t pt-4">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-muted-foreground text-xs">
                    Une fois validées, tes notes sont définitives et ne pourront plus être modifiées.
                  </p>
                  <Button
                    size="sm"
                    disabled={!allDraftsFilled || submitRatingsMutation.isPending}
                    onClick={() =>
                      submitRatingsMutation.mutate(
                        teammatesToRate.map((entry) => ({
                          ratedUserId: entry.userId ?? undefined,
                          ratedGuestId: entry.userId ? undefined : entry.id,
                          rating: ratingDrafts[entry.id]!,
                        })),
                      )
                    }
                  >
                    {submitRatingsMutation.isPending ? 'Validation...' : 'Valider mes notes'}
                  </Button>
                </div>
                {/* Previously silent on failure — a submission that errored (network hiccup,
                    stale composition) looked exactly like a frozen page, with nothing telling
                    the player their notes hadn't actually been sent. */}
                {submitRatingsMutation.isError && (
                  <p role="alert" className="text-destructive text-xs">
                    {isAxiosError(submitRatingsMutation.error) &&
                    submitRatingsMutation.error.response?.data &&
                    typeof submitRatingsMutation.error.response.data === 'object' &&
                    'message' in submitRatingsMutation.error.response.data
                      ? String(submitRatingsMutation.error.response.data.message)
                      : 'Échec de la validation des notes. Réessaie.'}
                  </p>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      )

  // Leaderboard by live rating average — same idea as MPG's "Meilleurs joueurs", built from
  // what this app actually tracks (rating + goals/assists/cards) rather than duels/interceptions
  // it has no data for. Spectators never played, so they can't have a match rating.
  const topPlayers = (compositionQuery.data ?? [])
    .filter((entry) => !entry.isSpectator)
    .map((entry) => {
      const summary = ratingsSummaryQuery.data?.find((s) => s.compositionId === entry.id)
      const guestStatsKey = entry.guestFirstName
        ? `name:${guestFullName(entry.guestFirstName, entry.guestLastName)}`
        : null
      const statsKey = entry.userId ?? guestStatsKey
      const stats = statsKey ? eventStatsByUser[statsKey] : undefined
      return { entry, rating: summary?.average ?? null, stats }
    })
    .filter((p): p is typeof p & { rating: number } => p.rating != null)
    .sort((a, b) => b.rating - a.rating)
    .slice(0, 5)

  const topPlayersSection = resultConfirmed && hasComposition && topPlayers.length > 0 && (
    <div className="flex flex-col gap-2.5 border-t pt-4">
      <p className="flex items-center gap-2 text-sm font-semibold">
        <Star className="size-4 text-slate-500" />
        Meilleurs joueurs
      </p>
      <PlayerSpotlightCarousel>
        {topPlayers.map(({ entry, rating, stats }) => {
          const statChips = [
            stats && stats.goals > 0 && { icon: '⚽', label: `${stats.goals} but${stats.goals > 1 ? 's' : ''}` },
            stats && stats.assists > 0 && { icon: '🎯', label: `${stats.assists} passe${stats.assists > 1 ? 's' : ''}` },
            stats && stats.yellow > 0 && { icon: '🟨', label: `${stats.yellow}` },
            stats && stats.red > 0 && { icon: '🟥', label: `${stats.red}` },
          ].filter((s): s is { icon: string; label: string } => Boolean(s))
          return (
            <PlayerSpotlightCard
              key={entry.id}
              role="top"
              player={{
                compositionId: entry.id,
                firstName: entry.user?.firstName ?? entry.guestFirstName ?? '',
                lastName: entry.user?.lastName ?? entry.guestLastName ?? '',
                avatarUrl: entry.user?.avatarUrl,
                rating,
                votes: 0,
                stats: statChips.length > 0 ? statChips : undefined,
              }}
            />
          )
        })}
      </PlayerSpotlightCarousel>
    </div>
  )

  const recapHeader = (
    <Card className="bg-club-blue-dark relative z-0 gap-3 border-0 py-4 text-white shadow-lg">
      <CardHeader className="gap-1 px-4">
        <CardTitle className="flex flex-wrap items-center justify-between gap-2 text-base">
          <span>vs {match.opponent}</span>
          <Badge
            variant={match.status === 'PLAYED' ? 'success' : 'outline'}
            className={match.status === 'PLAYED' ? undefined : 'border-white/40 text-white'}
          >
            {match.status === 'PLAYED' ? 'Joué' : 'À venir'}
          </Badge>
        </CardTitle>
        <MatchMetaLines match={match} tone="dark" />
      </CardHeader>
      <CardContent className="px-4">
        <FinalScore match={match} tone="dark" />
      </CardContent>
    </Card>
  )

  const eventsList = (eventsQuery.data?.length ?? 0) > 0 && (
    <div className="flex flex-col gap-1.5">
      {[...(eventsQuery.data ?? [])]
        .sort((a, b) => (a.minute ?? 0) - (b.minute ?? 0))
        .map((event) => (
          <div key={event.id} className="flex items-center gap-2 text-sm">
            {event.minute != null && (
              <span className="text-muted-foreground w-8 shrink-0 text-xs">{event.minute}'</span>
            )}
            {event.type === 'GOAL' && event.goalType === 'OWN_GOAL' && <OwnGoalIcon size={14} />}
            {event.type === 'GOAL' && event.goalType !== 'OWN_GOAL' && <span>⚽</span>}
            {event.type === 'YELLOW_CARD' && <span>🟨</span>}
            {event.type === 'RED_CARD' && <span>🟥</span>}
            <span>
              {event.user ? `${event.user.firstName} ${event.user.lastName}` : event.scorerName}
              {event.goalType === 'OWN_GOAL' && (
                <span className="text-muted-foreground text-xs"> (CSC)</span>
              )}
            </span>
            {(event.assistUser || event.assistName) && (
              <span className="text-muted-foreground flex items-center gap-1">
                🎯 {event.assistUser ? `${event.assistUser.firstName} ${event.assistUser.lastName}` : event.assistName}
              </span>
            )}
          </div>
        ))}
    </div>
  )

  const statsRows = compositionQuery.data?.filter((entry) => !entry.isSpectator).map((entry) => {
    const isSelf = entry.userId === user?.id
    const summary = ratingsSummaryQuery.data?.find((s) => s.compositionId === entry.id)
    // Match by whichever field is set on each rating row, not by the entry's
    // *current* link state — a rating cast before a guest gets linked to a real
    // account is stored with ratedGuestId forever (see getRatingsSummary).
    const myRating = myRatingsQuery.data?.find(
      (r) => (entry.userId && r.ratedUserId === entry.userId) || r.ratedGuestId === entry.id,
    )
    const guestStatsKey = entry.guestFirstName
      ? `name:${guestFullName(entry.guestFirstName, entry.guestLastName)}`
      : null
    const statsKey = entry.userId ?? guestStatsKey
    const stats = (statsKey ? eventStatsByUser[statsKey] : undefined) ?? {
      goals: 0,
      ownGoals: 0,
      assists: 0,
      yellow: 0,
      red: 0,
    }
    const name = entry.user
      ? `${entry.user.lastName} ${entry.user.firstName}`
      : `${entry.guestLastName} ${entry.guestFirstName}`
    return { entry, isSelf, summary, myRating, stats, name }
  })

  const MATCH_STATS_SORT_VALUE: Record<
    MatchStatSortKey,
    (r: NonNullable<typeof statsRows>[number]) => number | string
  > = {
    name: (r) => r.name.toLowerCase(),
    avgRating: (r) => r.summary?.average ?? -1,
    myRating: (r) => (r.isSelf || r.myRating == null ? -1 : r.myRating.rating),
    goals: (r) => r.stats.goals,
    assists: (r) => r.stats.assists,
    yellow: (r) => r.stats.yellow,
    red: (r) => r.stats.red,
  }

  const sortedStatsRows = [...(statsRows ?? [])].sort((a, b) => {
    const va = MATCH_STATS_SORT_VALUE[statsSortKey](a)
    const vb = MATCH_STATS_SORT_VALUE[statsSortKey](b)
    const cmp = typeof va === 'string' ? va.localeCompare(vb as string) : va - (vb as number)
    return statsSortDir === 'asc' ? cmp : -cmp
  })

  const ratedAverages = (ratingsSummaryQuery.data ?? [])
    .map((s) => s.average)
    .filter((a): a is number => a != null)
  const teamAverageRating =
    ratedAverages.length > 0
      ? ratedAverages.reduce((sum, a) => sum + a, 0) / ratedAverages.length
      : null

  const statsTable = (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Stats du match</CardTitle>
        {teamAverageRating != null && (
          <CardDescription>Moyenne d'équipe : {teamAverageRating.toFixed(1)}/10</CardDescription>
        )}
      </CardHeader>
      <CardContent>
        <div className="-mx-2 overflow-x-auto px-2">
          <Table className="text-xs sm:text-sm">
            <TableHeader>
              <TableRow>
                <SortableTableHead
                  label="Joueur"
                  sortKey="name"
                  activeKey={statsSortKey}
                  dir={statsSortDir}
                  onSort={handleStatsSort}
                  align="left"
                  stickyLeft
                />
                <SortableTableHead label="Note moy." sortKey="avgRating" activeKey={statsSortKey} dir={statsSortDir} onSort={handleStatsSort} />
                <SortableTableHead label="Ma note" sortKey="myRating" activeKey={statsSortKey} dir={statsSortDir} onSort={handleStatsSort} />
                <SortableTableHead label="Buts" sortKey="goals" activeKey={statsSortKey} dir={statsSortDir} onSort={handleStatsSort} />
                <SortableTableHead label="Passes D." sortKey="assists" activeKey={statsSortKey} dir={statsSortDir} onSort={handleStatsSort} />
                <SortableTableHead label="🟨" sortKey="yellow" activeKey={statsSortKey} dir={statsSortDir} onSort={handleStatsSort} />
                <SortableTableHead label="🟥" sortKey="red" activeKey={statsSortKey} dir={statsSortDir} onSort={handleStatsSort} />
              </TableRow>
            </TableHeader>
            <TableBody>
              {sortedStatsRows.map(({ entry, isSelf, summary, myRating, stats }) => {
                return (
                  <TableRow key={entry.id}>
                    <TableCell className="bg-card sticky left-0 z-10 px-1.5 font-medium sm:px-2">
                      <span className="flex items-center gap-1.5 sm:gap-2">
                        {entry.user ? (
                          <AccountLevelRing
                            userId={entry.userId!}
                            tier={levelsQuery.data?.[entry.userId!]?.tier}
                            ringWidth={2}
                          >
                            {/* This table is read as a stat sheet, one row per player, not as a
                                lineup — the jersey number belongs on the pitch/composition
                                views, not repeated here on every row. */}
                            <PlayerAvatar
                              avatarUrl={entry.user.avatarUrl}
                              firstName={entry.user.firstName}
                              lastName={entry.user.lastName}
                              size="sm"
                            />
                          </AccountLevelRing>
                        ) : (
                          <PlayerAvatar
                            firstName={entry.guestFirstName ?? ''}
                            lastName={entry.guestLastName ?? ''}
                            size="sm"
                          />
                        )}
                        {/* A table cell doesn't shrink like a flex row does — truncate needs its
                            own max-width to kick in regardless of the column's auto layout, or a
                            long name like "Mehdi Choloux Mezrag" just widens the whole table. */}
                        <span
                          className="max-w-24 truncate sm:max-w-32"
                          title={
                            entry.user
                              ? `${entry.user.firstName} ${entry.user.lastName}`
                              : guestFullName(entry.guestFirstName, entry.guestLastName)
                          }
                        >
                          {entry.user
                            ? `${entry.user.firstName} ${entry.user.lastName}`
                            : guestFullName(entry.guestFirstName, entry.guestLastName)}
                        </span>
                      </span>
                    </TableCell>
                    <TableCell className="px-1.5 text-right sm:px-2">
                      {summary?.average != null ? `${summary.average.toFixed(1)}/10` : '—'}
                    </TableCell>
                    <TableCell className="px-1.5 text-right sm:px-2">
                      {isSelf || myRating == null ? '—' : `${myRating.rating}/10`}
                    </TableCell>
                    <TableCell className="px-1.5 text-right sm:px-2">{stats.goals}</TableCell>
                    <TableCell className="px-1.5 text-right sm:px-2">{stats.assists}</TableCell>
                    <TableCell className="px-1.5 text-right sm:px-2">{stats.yellow}</TableCell>
                    <TableCell className="px-1.5 text-right sm:px-2">{stats.red}</TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  )

  const compositionSummaryView = renderCompositionCard()

  // MOTM vote, then patron de la défense (skipped if no defender played), then ratings —
  // advancing is implicit, driven by each gate rather than separate local step state.
  const voteSteps = [
    {
      needed: needsMotmVote,
      node: motmCard,
      heading: 'Homme du match',
      title: 'Vote obligatoire',
      description: 'Touche un joueur : ses stats du match sont sous son nom. Ton vote est définitif.',
    },
    ...(defenseBossApplies
      ? [
          {
            needed: needsDefenseBossVote,
            node: defenseBossCard,
            heading: 'Patron de la défense',
            title: 'Vote obligatoire',
            description: 'Gardien et défenseurs seulement. Ton vote est définitif.',
          },
        ]
      : []),
    {
      needed: needsRatings,
      node: ratingsCard,
      heading: 'Note tes coéquipiers',
      title: 'Notes obligatoires',
      description: 'Leurs stats du match sont rappelées sous chaque nom.',
    },
  ]
  const activeStepIndex = voteSteps.findIndex((s) => s.needed)
  const activeStep = activeStepIndex >= 0 ? voteSteps[activeStepIndex] : null

  const voteModal = (
    <Dialog open={showVoteModal}>
      <DialogContent
        showCloseButton={false}
        className="flex max-h-[85vh] flex-col gap-6 overflow-y-auto"
        onInteractOutside={(e) => e.preventDefault()}
        onEscapeKeyDown={(e) => e.preventDefault()}
      >
        {activeStep && !voteSummarySeen && (
          <>
            <DialogHeader className="gap-3">
              <span className="bg-club-gold text-club-blue-dark self-start rounded-full px-3 py-1 text-xs font-extrabold tracking-wide uppercase">
                Le match en bref
              </span>
              {/* Read out as one sentence; shown as the team | score | team scoreboard. */}
              <DialogTitle className="sr-only">
                {match.homeAway === 'HOME'
                  ? `${CLUB_NAME} ${match.scoreHome ?? 0} – ${match.scoreAway ?? 0} ${match.opponent}`
                  : `${match.opponent} ${match.scoreHome ?? 0} – ${match.scoreAway ?? 0} ${CLUB_NAME}`}
              </DialogTitle>
              <div aria-hidden="true">
                <FinalScore match={match} />
              </div>
              <DialogDescription>
                Petit rappel avant de voter : l'homme du match{defenseBossApplies ? ', le patron de la défense' : ''} puis tes notes.
              </DialogDescription>
            </DialogHeader>
            <dl className="flex flex-col divide-y text-sm">
              {[
                { label: '⚽ Buteurs', value: tally(ourGoals.map(eventName)) },
                { label: '🎯 Passeurs', value: tally(ourGoals.filter((e) => e.assistUser || e.assistName).map(assistNameOf)) },
                { label: '🟨 Jaunes', value: tally(allEvents.filter((e) => e.type === 'YELLOW_CARD').map(eventName)) },
                { label: '🟥 Rouges', value: tally(allEvents.filter((e) => e.type === 'RED_CARD').map(eventName)) },
                ...(allEvents.some((e) => e.type === 'GOAL' && e.goalType === 'OWN_GOAL')
                  ? [
                      {
                        label: ownGoalLabel,
                        value: tally(allEvents.filter((e) => e.type === 'GOAL' && e.goalType === 'OWN_GOAL').map(eventName)),
                      },
                    ]
                  : []),
              ].map((r, i) => (
                <div key={i} className="flex gap-3 py-2">
                  <dt className="text-muted-foreground w-24 shrink-0">{r.label}</dt>
                  <dd className="font-medium">{r.value}</dd>
                </div>
              ))}
            </dl>
            <div className="flex flex-col gap-1 text-sm">
              <p className="font-semibold">Qui a joué</p>
              {(
                [
                  ['Gardien', 'GOALKEEPER'],
                  ['Défense', 'DEFENDER'],
                  ['Milieu', 'MIDFIELDER'],
                  ['Attaque', 'FORWARD'],
                ] as const
              ).map(([label, position]) => {
                const names = (compositionQuery.data ?? [])
                  .filter((e) => e.isStarter && e.position === position)
                  .map((e) => e.user?.firstName ?? e.guestFirstName ?? '')
                return names.length > 0 ? (
                  <p key={label} className="grid grid-cols-[6rem_1fr]">
                    <span className="text-muted-foreground">{label}</span>
                    <span>{names.join(', ')}</span>
                  </p>
                ) : null
              })}
              {(() => {
                const subs = (compositionQuery.data ?? [])
                  .filter((e) => !e.isStarter && !e.isSpectator)
                  .map((e) => e.user?.firstName ?? e.guestFirstName ?? '')
                return subs.length > 0 ? (
                  <p className="grid grid-cols-[6rem_1fr]">
                    <span className="text-muted-foreground">Remplaçants</span>
                    <span>{subs.join(', ')}</span>
                  </p>
                ) : null
              })()}
            </div>
            <Button onClick={() => setVoteSummarySeen(true)}>Commencer le vote</Button>
          </>
        )}
        {activeStep && voteSummarySeen && (
          <>
            <DialogHeader className="gap-3">
              <div className="flex items-center justify-between gap-2">
                <span className="bg-club-gold text-club-blue-dark rounded-full px-3 py-1 text-xs font-extrabold tracking-wide uppercase">
                  {activeStep.title}
                </span>
                <span className="text-muted-foreground text-xs font-semibold">
                  Étape {activeStepIndex + 1} sur {voteSteps.length}
                </span>
              </div>
              <div
                className="bg-muted h-1.5 overflow-hidden rounded-full"
                role="progressbar"
                aria-label="Avancement du vote"
                aria-valuemin={1}
                aria-valuemax={voteSteps.length}
                aria-valuenow={activeStepIndex + 1}
              >
                <div
                  className="bg-club-gold h-full rounded-full transition-all"
                  style={{ width: `${((activeStepIndex + 1) / voteSteps.length) * 100}%` }}
                />
              </div>
              <DialogTitle className="font-display text-2xl font-extrabold uppercase italic">
                {activeStep.heading}
              </DialogTitle>
              <DialogDescription>{activeStep.description}</DialogDescription>
            </DialogHeader>
            {/* motmCard/defenseBossCard/ratingsCard are plain <Card>s so they read well
                stacked in the Résumé tab — but reused as-is here they stacked a second
                bordered/shadowed box inside the dialog's own frame. Strip that chrome only
                in this context rather than forking each card into a "bare" variant.
                The rating legend sticks to the dialog's very top edge (-top-6 = the dialog's
                p-6), else the list scrolled visibly through the padding above it. */}
            <div className="[&_[data-rating-legend]]:-top-6 [&_[data-slot=card]]:gap-4 [&_[data-slot=card]]:border-none [&_[data-slot=card]]:bg-transparent [&_[data-slot=card]]:p-0 [&_[data-slot=card]]:shadow-none [&_[data-slot=card-content]]:px-0 [&_[data-slot=card-header]]:px-0">
              {activeStep.node}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  )

  return (
    <div className="flex flex-col gap-8">
      <Confetti active={motmCelebration || defenseBossCelebration} />
      {voteModal}
      {deleteMatchDialog}

      {isCoach && matchTimeHasPassed && (
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          onClick={() => {
            setConfigOpen((v) => !v)
            // Resume where it's actually useful instead of forcing a walk back through
            // steps already done — composition already saved almost always means "I came
            // back to finish the events step", not "let me redo who was present".
            setConfigStep(hasComposition ? 'events' : 'score')
          }}
        >
          {configOpen ? 'Fermer la configuration' : 'Configurer le match'}
        </Button>
      )}

      {isCoach && matchTimeHasPassed && configOpen ? (
        <div className="flex flex-col gap-8">
          {/* A real stepper rather than four flat pills: a numbered disc per step (a check once
              that step is filled in), the label underneath on one line, and a rail joining
              them, so where you are and what is left reads at a glance on a phone. */}
          <nav aria-label="Étapes de la saisie" className="bg-card rounded-2xl border px-2 pt-3 pb-2 shadow-sm">
            <ol className="grid grid-cols-4" role="tablist" aria-label="Étape de configuration">
              {(
                [
                  ['score', 'Score', match.status === 'PLAYED' && match.scoreHome != null],
                  ['lineup', 'Compo', hasComposition],
                  ['events', 'Événements', hasComposition && goalGap === 0],
                  ['recap', 'Récap', resultConfirmed],
                ] as const
              ).map(([step, label, done], index) => {
                const current = configStep === step
                return (
                  <li key={step} className="relative flex justify-center">
                    {index > 0 && (
                      // Only the gap between two discs: from the previous disc's edge to this
                      // one's (half a column each side, minus the disc radius + 6px of air).
                      <span
                        aria-hidden="true"
                        className="bg-border absolute top-4 h-0.5 -translate-y-1/2 rounded-full"
                        style={{ left: 'calc(-50% + 22px)', right: 'calc(50% + 22px)' }}
                      />
                    )}
                    <button
                      type="button"
                      role="tab"
                      aria-selected={current}
                      aria-label={`${index + 1}. ${label}${done ? ' (fait)' : ''}`}
                      onClick={() => setConfigStep(step)}
                      className="group focus-visible:ring-ring relative flex min-w-0 flex-col items-center gap-1 rounded-lg px-1 pb-1 focus-visible:ring-2 focus-visible:outline-none"
                    >
                      <span
                        className={cn(
                          'flex size-8 items-center justify-center rounded-full border-2 text-sm font-bold tabular-nums transition-colors',
                          current
                            ? 'bg-club-blue border-club-blue ring-club-blue/25 text-white ring-4'
                            : done
                              ? 'border-emerald-600 bg-emerald-600 text-white'
                              : 'bg-card border-muted-foreground/40 text-muted-foreground group-hover:border-club-blue',
                        )}
                      >
                        {done && !current ? <Check className="size-4" strokeWidth={3} /> : index + 1}
                      </span>
                      <span
                        className={cn(
                          'text-[12px] leading-tight whitespace-nowrap',
                          current ? 'text-club-blue font-bold' : done ? 'text-foreground font-medium' : 'text-muted-foreground font-medium',
                        )}
                      >
                        {label}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ol>
          </nav>
          {scoreCard}
          {configStep === 'score' && renderScoreStepCard()}
          {configStep === 'lineup' && renderLineupStepCard()}
          {configStep === 'events' && renderEventsStepCard()}
          {configStep === 'recap' && renderRecapStepCard()}
        </div>
      ) : votesTabApplies ? (
        <div className="flex flex-col gap-8">
          <Tabs defaultValue="resume" className="flex flex-col gap-8">
            {/* The big score card scrolls away; a slim crest + score bar then stays pinned
                with the tab bar under it, so the score is always in view without eating the
                screen. */}
            <PinnedScore match={match}>{recapHeader}</PinnedScore>
            <div className="bg-background sticky top-14 z-20 -mx-4 -mt-4 flex justify-center px-4 py-2">
              <TabsList>
                <TabsTrigger value="resume">Résumé</TabsTrigger>
                <TabsTrigger value="composition">Composition</TabsTrigger>
                <TabsTrigger value="stats">Stats</TabsTrigger>
              </TabsList>
            </div>
            <TabsContent value="resume" className="flex flex-col gap-5">
              {eventsList || (
                <div className="flex flex-col items-center gap-2 py-8 text-center">
                  <span className="text-3xl">🧤</span>
                  <p className="text-muted-foreground text-sm">
                    Aucun but, carton ou passe décisive — un match propre, sans fioritures.
                  </p>
                </div>
              )}
              <div
                className={cn(
                  awardsSideBySide ? 'grid grid-cols-2 gap-3' : 'flex flex-col gap-5',
                  (motmCard || defenseBossCard) && 'border-t pt-4',
                )}
              >
                {motmCard}
                {defenseBossCard}
              </div>
              {topPlayersSection}
            </TabsContent>
            <TabsContent value="composition" className="flex flex-col gap-8">
              {compositionSummaryView}
            </TabsContent>
            <TabsContent value="stats" className="flex flex-col gap-8">
              {statsTable}
            </TabsContent>
          </Tabs>
        </div>
      ) : isCoach && hasComposition ? (
        // Composition already saved but "Terminer" hasn't been clicked yet (setup still
        // mid-way, e.g. events not entered) — coach-only, since votes aren't open and
        // players shouldn't see a partial composition with no scorers/cards yet. Without
        // this the composition seemed to vanish entirely between saving it and finishing
        // the wizard, as if it had to be redone from scratch (it's still all there —
        // "Configurer le match" resumes with everything pre-filled).
        <>
          {scoreCard}
          {presenceCard}
          {compositionSummaryView}
        </>
      ) : (
        // Match not played yet: only the score card and "who's available" attendance —
        // the composition is the coach's internal prep and shouldn't leak to players
        // before kickoff. It reappears in the Résumé tab once the match is PLAYED.
        <>
          {scoreCard}
          {presenceCard}
          {isCoach && match.status !== 'PLAYED' && <MatchConvocationCard match={match} />}
        </>
      )}
    </div>
  )
}
