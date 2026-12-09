import { errorMessage } from '@/lib/error-message'
import { shortName } from '@/features/matches/name-format'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import {
  addWeeks,
  eachDayOfInterval,
  endOfWeek,
  format,
  isSameDay,
  isToday,
  isYesterday,
  startOfWeek,
  subWeeks,
} from 'date-fns'
import { fr } from 'date-fns/locale'
import {
  ArrowDown,
  ArrowRightLeft,
  ArrowUp,
  CalendarX2,
  Check,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Clock,
  Dumbbell,
  History,
  MapPin,
  Pencil,
  Settings2,
  Shuffle,
  Trash2,
  Trophy,
  UserMinus,
  UserPlus,
  X,
} from 'lucide-react'
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardHeader, CardTitle, CardFooter } from '@/components/ui/card'
import { MatchResultBadge } from '@/components/MatchResultBadge'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { PlayerAvatar } from '@/components/PlayerAvatar'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { useAuthStore } from '@/lib/auth-store'
import { fetchPlayerStats } from '@/features/stats/api'
import { hasCoachAccess } from '@/lib/roles'
import { ATTENDANCE_STATUS_LABELS, ATTENDANCE_STATUS_VARIANTS, SUB_POSITION_ABBR, SUB_POSITION_LABELS } from '@/lib/labels'
import { describeAttendanceChange } from './attendance-history'
import { SESSION_KIND, sessionKindOf } from './session-kind'
import { optimisticAttendance } from '@/lib/optimistic-attendance'
import { AttendanceMark } from '@/components/AttendanceMark'
import { attendanceSegmentClass } from '@/lib/attendance-styles'
import { FootballSpinner } from '@/components/FootballSpinner'
import type {
  Attendance,
  AttendanceStatus,
  Match,
  PlayerSubPosition,
  SessionKind,
  TrainingSession,
  TrainingType,
} from '@/lib/types'
import { isRosterPlayer } from '@/lib/roster'
import { getMatchCategory, MATCH_CATEGORY_BORDER, MATCH_CATEGORY_LABELS } from '@/lib/match-category'
import {
  coachSetAttendance,
  createTraining,
  deleteSession,
  deleteTraining,
  fetchAttendanceHistory,
  fetchAttendances,
  fetchSessions,
  fetchTrainingRanking,
  fetchTrainings,
  setMyAttendance,
  updateSession,
  updateTraining,
  validateAttendance,
} from './api'
import {
  addPlayerToTeam,
  addWalkIn,
  confirmFinalTeams,
  deleteTeams,
  fetchTeams,
  generateTeams,
  moveTeamPlayer,
  removeFromTeam,
} from './teams-api'
import { PlayerLevelChip, TeamLevelLine, useTeamLevels } from './TeamLevels'
import { fetchMatchAttendance, fetchMatches, setMyMatchAttendance } from '@/features/matches/api'
import { fetchPlayers } from '@/features/players/api'
import { parisWallTimeToDate } from '@/lib/paris-time'

interface GuestNameInput {
  firstName: string
  lastName?: string
  position?: PlayerSubPosition
}

// Solid team colours, white text — muted text and icon buttons inside are lifted to white so
// they stay readable on the fill.
const TEAM_STYLES = [
  'border-club-blue bg-club-blue text-white [&_.text-muted-foreground]:text-white/80',
  'border-result-loss bg-result-loss text-white [&_.text-muted-foreground]:text-white/80',
]
const TEAM_LABELS = ['Équipe Bleue', 'Équipe Rouge']
const DAYS = ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi']

function formatDate(date: string) {
  return new Date(`${date}T00:00:00`).toLocaleDateString('fr-FR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  })
}

/** Pure arrival order — whoever last answered (or changed their answer) first shows up
 * first, full stop, regardless of what they answered or whether they're confirmed or
 * waitlisted. `respondedAt` is bumped on every re-declaration (see setAttendance), so
 * changing your answer moves you to your new position in the queue instead of keeping your
 * original spot. No grouping by status/confirmed here on purpose — the badge's own color
 * and "(attente)" tag already say what someone answered; this list is only about order. */
function sortAttendancesForDisplay(attendances: Attendance[]): Attendance[] {
  return [...attendances].sort(
    (a, b) => new Date(a.respondedAt).getTime() - new Date(b.respondedAt).getTime(),
  )
}

export function AttendanceToggle({
  value,
  onChange,
  disabled,
}: {
  value?: AttendanceStatus | null
  onChange: (status: AttendanceStatus) => void
  disabled?: boolean
}) {
  return (
    <div className="bg-muted/70 grid w-full max-w-sm grid-cols-3 items-center gap-0.5 rounded-full p-1">
      {(['PRESENT', 'MAYBE', 'ABSENT'] as AttendanceStatus[]).map((status) => (
        <button
          key={status}
          type="button"
          disabled={disabled}
          onClick={() => onChange(status)}
          aria-pressed={value === status}
          className={attendanceSegmentClass(status, value === status)}
        >
          {ATTENDANCE_STATUS_LABELS[status]}
        </button>
      ))}
    </div>
  )
}

function ManageTrainingsDialog() {
  const [open, setOpen] = useState(false)
  const queryClient = useQueryClient()
  const trainingsQuery = useQuery({ queryKey: ['trainings'], queryFn: fetchTrainings, enabled: open })

  const [editingId, setEditingId] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [type, setType] = useState<TrainingType>('RECURRING')
  const [kind, setKind] = useState<SessionKind>('TRAINING')
  const [location, setLocation] = useState('')
  const [dayOfWeek, setDayOfWeek] = useState('2')
  const [startTime, setStartTime] = useState('19:00')
  const [endTime, setEndTime] = useState('20:30')
  const [startDate, setStartDate] = useState(new Date().toISOString().slice(0, 10))
  const [endDate, setEndDate] = useState('')
  const [maxPresentPlayers, setMaxPresentPlayers] = useState('')
  const [confirmingDelete, setConfirmingDelete] = useState<{ id: string; title: string } | null>(null)

  function resetForm() {
    setEditingId(null)
    setTitle('')
    setType('RECURRING')
    setKind('TRAINING')
    setLocation('')
    setDayOfWeek('2')
    setStartTime('19:00')
    setEndTime('20:30')
    setStartDate(new Date().toISOString().slice(0, 10))
    setEndDate('')
    setMaxPresentPlayers('')
  }

  function startEdit(training: NonNullable<typeof trainingsQuery.data>[number]) {
    setEditingId(training.id)
    setTitle(training.title)
    setType(training.type)
    setKind(sessionKindOf(training))
    setLocation(training.location)
    setDayOfWeek(String(training.dayOfWeek ?? 2))
    setStartTime(training.startTime.slice(0, 5))
    setEndTime(training.endTime.slice(0, 5))
    setStartDate(training.startDate)
    setEndDate(training.endDate ?? '')
    setMaxPresentPlayers(training.maxPresentPlayers != null ? String(training.maxPresentPlayers) : '')
  }

  const formInput = () => ({
    title,
    type,
    kind,
    location,
    dayOfWeek: type === 'RECURRING' ? Number(dayOfWeek) : undefined,
    startTime,
    endTime,
    startDate,
    endDate: endDate || undefined,
    maxPresentPlayers: maxPresentPlayers ? Number(maxPresentPlayers) : null,
  })

  const createMutation = useMutation({
    mutationFn: () => createTraining(formInput()),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['trainings'] })
      queryClient.invalidateQueries({ queryKey: ['training-sessions'] })
      resetForm()
    },
  })

  const updateMutation = useMutation({
    mutationFn: () => updateTraining(editingId!, formInput()),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['trainings'] })
      queryClient.invalidateQueries({ queryKey: ['training-sessions'] })
      // Raising maxPresentPlayers here can silently promote waitlisted players/guests across
      // every future session of this training (AttendancesService.syncCapPromotions) —
      // without this, any attendance list already on screen keeps showing the stale
      // pre-save waitlist state. No single sessionId to target (this affects the whole
      // series), so invalidate the whole ['attendances', ...] family.
      queryClient.invalidateQueries({ queryKey: ['attendances'] })
      resetForm()
    },
  })

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteTraining(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['trainings'] })
      queryClient.invalidateQueries({ queryKey: ['training-sessions'] })
      if (editingId) resetForm()
      setConfirmingDelete(null)
    },
  })

  return (
    <>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" data-tour="trainings-manage">
          <Settings2 className="size-4" />
          Gérer les entraînements
        </Button>
      </DialogTrigger>
      <DialogContent className="flex max-h-[85vh] max-w-2xl flex-col overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Gérer les entraînements</DialogTitle>
        </DialogHeader>

        <div className="bg-muted/40 flex flex-col gap-4 rounded-xl p-4">
          <div className="flex items-center gap-2.5">
            <span className="bg-club-blue/10 text-club-blue flex size-8 shrink-0 items-center justify-center rounded-full">
              {editingId ? <Pencil className="size-4" /> : <Dumbbell className="size-4" />}
            </span>
            <h3 className="text-sm font-semibold">
              {editingId ? "Modifier l'entraînement" : 'Nouvel entraînement'}
            </h3>
          </div>
          <form
            className="grid grid-cols-1 gap-4 sm:grid-cols-2"
            onSubmit={(e) => {
              e.preventDefault()
              if (editingId) updateMutation.mutate()
              else createMutation.mutate()
            }}
          >
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="title">Titre</Label>
              <Input
                id="title"
                className="bg-background"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
              />
            </div>

            <div className="flex flex-col gap-1.5 sm:col-span-2">
              <Label id="session-kind-label">Catégorie</Label>
              <div
                role="radiogroup"
                aria-labelledby="session-kind-label"
                className="bg-muted grid grid-cols-2 gap-1 rounded-xl p-1"
              >
                {(['TRAINING', 'FIVE'] as const).map((value) => {
                  const { label, Icon } = SESSION_KIND[value]
                  return (
                    <button
                      key={value}
                      type="button"
                      role="radio"
                      aria-checked={kind === value}
                      onClick={() => setKind(value)}
                      className={cn(
                        'inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg text-sm font-semibold transition-colors',
                        kind === value ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground',
                      )}
                    >
                      <Icon className="size-4" />
                      {label}
                    </button>
                  )
                })}
              </div>
              {kind === 'FIVE' && (
                <p className="text-muted-foreground text-xs">
                  Présences, équipes et score comme un entraînement, mais ne compte ni dans le classement ni
                  dans l'assiduité.
                </p>
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <Label id="training-type-label">Type</Label>
              <div
                role="radiogroup"
                aria-labelledby="training-type-label"
                className="bg-muted grid grid-cols-2 gap-1 rounded-xl p-1"
              >
                {(
                  [
                    ['ONE_OFF', 'Ponctuel'],
                    ['RECURRING', 'Récurrent (hebdo)'],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={type === value}
                    onClick={() => setType(value)}
                    className={cn(
                      'min-h-10 rounded-lg text-sm font-semibold transition-colors',
                      type === value ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground',
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="location">Lieu</Label>
              <Input
                id="location"
                className="bg-background"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                required
              />
            </div>

            {type === 'RECURRING' && (
              <div className="flex flex-col gap-1.5">
                <Label id="training-day-label">Jour de la semaine</Label>
                <div role="radiogroup" aria-labelledby="training-day-label" className="grid grid-cols-7 gap-1">
                  {/* Monday first, like the week strip; DAYS itself stays Sunday-indexed (the API's). */}
                  {[1, 2, 3, 4, 5, 6, 0].map((index) => (
                    <button
                      key={index}
                      type="button"
                      role="radio"
                      aria-checked={dayOfWeek === String(index)}
                      aria-label={DAYS[index]}
                      onClick={() => setDayOfWeek(String(index))}
                      className={cn(
                        'min-h-11 rounded-lg border text-sm font-bold transition-colors',
                        dayOfWeek === String(index)
                          ? 'bg-club-blue border-club-blue text-white'
                          : 'bg-background hover:bg-accent',
                      )}
                    >
                      {DAYS[index].charAt(0)}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="startTime">Heure de début</Label>
              <Input
                id="startTime"
                className="bg-background"
                type="time"
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
                required
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="endTime">Heure de fin</Label>
              <Input
                id="endTime"
                className="bg-background"
                type="time"
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
                required
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="startDate">
                {type === 'RECURRING' ? 'Début de la récurrence' : 'Date'}
              </Label>
              <Input
                id="startDate"
                className="bg-background"
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                required
              />
            </div>

            {type === 'RECURRING' && (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="endDate">Fin de la récurrence (optionnel)</Label>
                <Input
                  id="endDate"
                  className="bg-background"
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                />
              </div>
            )}

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="maxPresentPlayers">Nombre de présents max (optionnel)</Label>
              <Input
                id="maxPresentPlayers"
                className="bg-background"
                type="number"
                inputMode="numeric"
                min={2}
                placeholder="ex. 16 pour du 8v8"
                value={maxPresentPlayers}
                onChange={(e) => setMaxPresentPlayers(e.target.value)}
              />
            </div>

            <div className="flex gap-2 sm:col-span-2">
              <Button type="submit" disabled={createMutation.isPending || updateMutation.isPending}>
                {editingId
                  ? updateMutation.isPending
                    ? 'Enregistrement...'
                    : 'Enregistrer les modifications'
                  : createMutation.isPending
                    ? 'Création...'
                    : "Créer l'entraînement"}
              </Button>
              {editingId && (
                <Button type="button" variant="outline" onClick={resetForm}>
                  Annuler
                </Button>
              )}
            </div>
          </form>
        </div>

        <div className="flex flex-col gap-3">
          <h3 className="text-sm font-semibold">
            Entraînements existants
            {trainingsQuery.data && trainingsQuery.data.length > 0 && (
              <span className="text-muted-foreground ml-1.5 font-normal">
                ({trainingsQuery.data.length})
              </span>
            )}
          </h3>

          {trainingsQuery.data?.length === 0 && (
            <p className="text-muted-foreground rounded-xl border border-dashed py-6 text-center text-sm">
              Aucun entraînement récurrent pour l'instant.
            </p>
          )}

          <div className="flex flex-col gap-2">
            {trainingsQuery.data?.map((training) => (
              <div
                key={training.id}
                className={cn(
                  'flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3',
                  editingId === training.id && 'border-club-blue bg-club-blue/5',
                )}
              >
                <div className="flex items-center gap-3">
                  {(() => {
                    const { Icon, bubbleClass } = SESSION_KIND[sessionKindOf(training)]
                    return (
                      <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-full', bubbleClass)}>
                        <Icon className="size-4" />
                      </span>
                    )
                  })()}
                  <div className="flex flex-col">
                    <span className="text-sm font-semibold">{training.title}</span>
                    <span className="text-muted-foreground flex flex-wrap items-center gap-x-3 text-xs">
                      <span>
                        {training.type === 'RECURRING'
                          ? `Chaque ${DAYS[training.dayOfWeek ?? 0]}`
                          : 'Ponctuel'}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Clock className="size-3" />
                        {training.startTime.slice(0, 5)} - {training.endTime.slice(0, 5)}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="size-3" />
                        {training.location}
                      </span>
                    </span>
                  </div>
                </div>
                <div className="flex gap-1.5">
                  <Button size="sm" variant="outline" onClick={() => startEdit(training)}>
                    Modifier
                  </Button>
                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={deleteMutation.isPending}
                    onClick={() => setConfirmingDelete({ id: training.id, title: training.title })}
                  >
                    Supprimer
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </DialogContent>
    </Dialog>
    <ConfirmDialog
      open={confirmingDelete !== null}
      onOpenChange={(next) => !next && setConfirmingDelete(null)}
      title="Supprimer cet entraînement ?"
      description={confirmingDelete ? `« ${confirmingDelete.title} » — toutes ses séances passées et à venir seront supprimées.` : undefined}
      confirmLabel="Supprimer"
      destructive
      isPending={deleteMutation.isPending}
      onConfirm={() => confirmingDelete && deleteMutation.mutate(confirmingDelete.id)}
    />
    </>
  )
}

/** Read-only — editing (move/remove/walk-in/régénérer/score) lives entirely in
 * ManageSessionDialog now. Just reflects the current state for whoever's looking,
 * coach included, without a second, competing set of edit controls on the card itself. */
function TeamsSection({
  sessionId,
  scoreTeam0,
  scoreTeam1,
}: {
  sessionId: string
  scoreTeam0: number | null
  scoreTeam1: number | null
}) {
  const teamsQuery = useQuery({ queryKey: ['teams', sessionId], queryFn: () => fetchTeams(sessionId) })
  const teams = teamsQuery.data ?? []

  if (teams.length === 0) return null

  return (
    <div className="flex flex-col gap-2 border-t pt-3">
      <p className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">Équipes</p>
      <div className="grid grid-cols-2 gap-2">
        {TEAM_LABELS.map((label, teamIndex) => (
          <div
            key={teamIndex}
            className={cn('rounded-2xl border p-3', TEAM_STYLES[teamIndex % TEAM_STYLES.length])}
          >
            <p className="font-display mb-1.5 text-lg font-extrabold uppercase">{label}</p>
            <ul className="flex flex-col gap-1">
              {teams
                .filter((t) => t.teamIndex === teamIndex)
                .map((t) => (
                  <li key={t.id} className="truncate py-0.5 text-xs">
                    <span className={cn(!t.user && 'text-muted-foreground italic')}>
                      {t.user ? `${t.user.firstName} ${t.user.lastName}` : t.guestLabel}
                      {!t.user && t.guestPosition && (
                        <span className="text-muted-foreground"> · {SUB_POSITION_ABBR[t.guestPosition]}</span>
                      )}
                    </span>
                  </li>
                ))}
            </ul>
          </div>
        ))}
      </div>
      {scoreTeam0 !== null && scoreTeam1 !== null && (
        <div className="flex items-center gap-2 text-xs">
          <Trophy className="text-muted-foreground size-3.5 shrink-0" />
          <span className="text-muted-foreground">
            Score : {TEAM_LABELS[0]} {scoreTeam0} – {scoreTeam1} {TEAM_LABELS[1]}
          </span>
        </div>
      )}
    </div>
  )
}

function attendanceHistoryDayLabel(date: Date): string {
  if (isToday(date)) return "Aujourd'hui"
  if (isYesterday(date)) return 'Hier'
  return format(date, 'EEEE d MMMM', { locale: fr })
}

/** Chronological trail of every declared-status change for a session — see
 * AttendanceStatusChange. Exists to settle "I never touched it" disputes (e.g. a player
 * ending up on the waitlist despite believing their status never changed) with actual
 * evidence instead of guessing from the current state alone. Grouped by day with a header
 * between each — a bare "19:42" followed by "10:23" reads as the same evening getting later
 * without one, when it's actually the next morning. */
function AttendanceHistoryDialog({ sessionId }: { sessionId: string }) {
  const [open, setOpen] = useState(false)
  const listRef = useRef<HTMLUListElement>(null)
  const historyQuery = useQuery({
    queryKey: ['attendance-history', sessionId],
    queryFn: () => fetchAttendanceHistory(sessionId),
    enabled: open,
  })

  // The list reads oldest-first (so the day headers below make sense), which means the
  // current state — what everyone actually wants first when checking "who's in right now" —
  // sits at the bottom. Jump straight there once the list has something to scroll to.
  useEffect(() => {
    if (open && historyQuery.data && historyQuery.data.length > 0) {
      listRef.current?.scrollTo({ top: listRef.current.scrollHeight })
    }
  }, [open, historyQuery.data])

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline" className="h-10 gap-2">
          <History className="size-3.5" />
          Historique
        </Button>
      </DialogTrigger>
      <DialogContent className="flex max-h-[80vh] flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>Historique des réponses</DialogTitle>
        </DialogHeader>
        {historyQuery.isLoading ? (
          <p className="text-muted-foreground text-sm">Chargement...</p>
        ) : !historyQuery.data || historyQuery.data.length === 0 ? (
          <p className="text-muted-foreground text-sm">Aucun changement enregistré.</p>
        ) : (
          <ul ref={listRef} className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto text-sm">
            {historyQuery.data.map((entry, index) => {
              const entryDate = new Date(entry.createdAt)
              const previousDate = index > 0 ? new Date(historyQuery.data[index - 1].createdAt) : null
              const isNewDay = !previousDate || !isSameDay(entryDate, previousDate)
              return (
                <li key={entry.id} className="flex flex-col gap-2.5">
                  {isNewDay && (
                    <p className={cn('text-muted-foreground text-xs font-semibold uppercase', index > 0 && 'mt-1 border-t pt-2.5')}>
                      {attendanceHistoryDayLabel(entryDate)}
                    </p>
                  )}
                  <div className="flex items-start gap-2.5">
                    <span className="text-muted-foreground w-12 shrink-0 text-xs">{format(entryDate, 'HH:mm')}</span>
                    <span>
                      <strong className="font-medium">
                        {entry.user.firstName} {entry.user.lastName}
                      </strong>{' '}
                      <span className="text-muted-foreground">{describeAttendanceChange(entry)}</span>
                    </span>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  )
}

/** Post-training coach checklist, in its own dialog rather than a cramped inline panel —
 * gives the list room to breathe (avatars, full names, bigger tap targets) and a "Tout
 * présent" bulk action, since most sessions the whole declared list actually did show up. */
type ManageSessionStep = 1 | 2 | 3

const MANAGE_STEP_LABELS: Record<ManageSessionStep, string> = {
  1: 'Pointage',
  2: 'Équipes',
  3: 'Score',
}

/** Shown once, before any team exists yet — a single confirm-and-go dialog, since there's
 * nothing to configure beyond "do it now" (team count is fixed at 2, see TEAM_LABELS).
 * Once teams exist, SessionCard swaps this out for AdjustTeamsDialog below. */
function GenerateTeamsDialog({ sessionId }: { sessionId: string }) {
  const [open, setOpen] = useState(false)
  const queryClient = useQueryClient()
  const generateMutation = useMutation({
    mutationFn: () => generateTeams(sessionId, 2),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['teams', sessionId] })
      setOpen(false)
    },
  })

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="h-10 gap-2">
          <Shuffle className="size-3.5" />
          Générer les équipes
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Générer les équipes</DialogTitle>
        </DialogHeader>
        <Button type="button" disabled={generateMutation.isPending} onClick={() => generateMutation.mutate()}>
          <Shuffle className="size-3.5" />
          {generateMutation.isPending ? 'Génération...' : 'Générer maintenant'}
        </Button>
        {generateMutation.isError && (
          <p role="alert" className="text-destructive text-xs">Aucun joueur « Présent » pour générer des équipes.</p>
        )}
      </DialogContent>
    </Dialog>
  )
}

/** Once teams exist and before the session has ended: move people between teams (arriving
 * late, sorting out who gets which chasuble color), drop someone who said "Présent" but
 * isn't actually there, force-add or force-mark-absent a roster player who never answered
 * (or answered something else), or régénérer from scratch — all available right up until
 * the session ends, since a coach arriving at training needs the full toolkit, not just a
 * preview. No walk-in here: adding someone unplanned is a post-training correction against
 * actual attendance, which doesn't exist yet — see ManageSessionDialog below, once the
 * session has ended, for that plus pointage and score. */
function AdjustTeamsDialog({ sessionId }: { sessionId: string }) {
  const [open, setOpen] = useState(false)
  const queryClient = useQueryClient()
  const teamsQuery = useQuery({ queryKey: ['teams', sessionId], queryFn: () => fetchTeams(sessionId) })
  const generateMutation = useMutation({
    mutationFn: () => generateTeams(sessionId, 2),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['teams', sessionId] }),
  })
  const moveMutation = useMutation({
    mutationFn: ({ assignmentId, teamIndex }: { assignmentId: string; teamIndex: number }) =>
      moveTeamPlayer(sessionId, assignmentId, teamIndex),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['teams', sessionId] }),
  })
  const [confirmingRemove, setConfirmingRemove] = useState<{ assignmentId: string; label: string } | null>(null)
  // Just drops the assignment — doesn't touch the player's declared status (see
  // TeamBalancingService.removeFromTeam for why that matters).
  const removeMutation = useMutation({
    mutationFn: (assignmentId: string) => removeFromTeam(sessionId, assignmentId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['teams', sessionId] })
      queryClient.invalidateQueries({ queryKey: ['attendances', sessionId] })
      setConfirmingRemove(null)
    },
  })

  // Anyone on the roster who never answered (or answered something other than "Présent")
  // and isn't already on a team — the coach forcing "il vient" or "il vient pas" for them,
  // same meaning as if they'd answered themselves.
  const playersQuery = useQuery({ queryKey: ['players'], queryFn: fetchPlayers, enabled: open })
  const attendancesQuery = useQuery({
    queryKey: ['attendances', sessionId],
    queryFn: () => fetchAttendances(sessionId),
    enabled: open,
  })
  const addPresentMutation = useMutation({
    mutationFn: (userId: string) => addPlayerToTeam(sessionId, userId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['teams', sessionId] })
      queryClient.invalidateQueries({ queryKey: ['attendances', sessionId] })
    },
  })
  const forceAbsentMutation = useMutation({
    mutationFn: (userId: string) => coachSetAttendance(sessionId, userId, 'ABSENT'),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['attendances', sessionId] }),
  })

  const teams = teamsQuery.data ?? []
  const levelsQuery = useTeamLevels(sessionId, teams.length > 0)
  const teamCount = teams.length > 0 ? TEAM_LABELS.length : 0
  const teamUserIds = new Set(teams.filter((t) => t.user).map((t) => t.user!.id))
  const otherRosterPlayers = (playersQuery.data ?? [])
    .filter((p) => isRosterPlayer(p) && !teamUserIds.has(p.id))
    .map((p) => ({ player: p, declared: attendancesQuery.data?.find((a) => a.userId === p.id)?.status ?? null }))

  return (
    <>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="h-10 gap-2">
          <ArrowRightLeft className="size-3.5" />
          Modifier les équipes
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Équipes</DialogTitle>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-2">
          {TEAM_LABELS.map((label, teamIndex) => (
            <div key={teamIndex} className={cn('rounded-2xl border p-3', TEAM_STYLES[teamIndex % TEAM_STYLES.length])}>
              <p className="font-display text-base font-extrabold whitespace-nowrap uppercase">{label}</p>
              <TeamLevelLine levels={levelsQuery.data} teamIndex={teamIndex} />
              <ul className="flex flex-col gap-1">
                {teams
                  .filter((t) => t.teamIndex === teamIndex)
                  .map((t) => (
                    <li key={t.id} className="flex h-14 items-center gap-1.5 border-b border-white/15 text-xs last:border-b-0">
                      <div className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                        <span className="line-clamp-2 min-w-0 font-medium leading-tight [overflow-wrap:anywhere]">{t.user ? `${t.user.firstName} ${t.user.lastName}` : t.guestLabel}</span>
                        <PlayerLevelChip levels={levelsQuery.data} assignmentId={t.id} />
                      </div>
                      <span className="flex shrink-0 flex-col items-center gap-0.5">
                        <button
                          type="button"
                          title="Déplacer dans l'autre équipe"
                          aria-label="Déplacer dans l'autre équipe"
                          className="text-muted-foreground hover:bg-white/20 flex size-7 items-center justify-center rounded-full transition-colors"
                          onClick={() => moveMutation.mutate({ assignmentId: t.id, teamIndex: (teamIndex + 1) % teamCount })}
                        >
                          <ArrowRightLeft className="size-3.5" />
                        </button>
                        <button
                          type="button"
                          title={t.user ? 'Ne vient finalement pas' : 'Retirer cet invité'}
                          aria-label={t.user ? 'Ne vient finalement pas' : 'Retirer cet invité'}
                          disabled={removeMutation.isPending}
                          className="text-muted-foreground hover:bg-white/20 flex size-7 items-center justify-center rounded-full transition-colors disabled:opacity-40"
                          onClick={() =>
                            setConfirmingRemove({
                              assignmentId: t.id,
                              label: t.user ? `${t.user.firstName} ${t.user.lastName}` : t.guestLabel!,
                            })
                          }
                        >
                          <UserMinus className="size-3.5" />
                        </button>
                      </span>
                    </li>
                  ))}
              </ul>
            </div>
          ))}
        </div>
        {otherRosterPlayers.length > 0 && (
          <div className="flex flex-col gap-1.5 rounded-md border border-dashed p-2">
            <p className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">
              Autres joueurs du roster
            </p>
            <ul className="flex flex-col divide-y">
              {otherRosterPlayers.map(({ player, declared }) => (
                <li key={player.id} className="flex items-center justify-between gap-2 py-1.5 text-xs">
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate font-medium">
                      {player.firstName} {player.lastName}
                    </span>
                    <span className="text-muted-foreground">
                      {declared ? `Déclaré ${ATTENDANCE_STATUS_LABELS[declared].toLowerCase()}` : 'Aucune réponse'}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      title="Marquer présent et ajouter à l'équipe"
                      aria-label="Marquer présent et ajouter à l'équipe"
                      disabled={addPresentMutation.isPending}
                      className="flex size-10 items-center justify-center rounded-xl border border-muted-foreground/30 text-muted-foreground transition-colors hover:border-result-win hover:text-result-win disabled:opacity-40"
                      onClick={() => addPresentMutation.mutate(player.id)}
                    >
                      <Check className="size-4" />
                    </button>
                    <button
                      type="button"
                      title="Marquer absent"
                      aria-label="Marquer absent"
                      disabled={forceAbsentMutation.isPending}
                      className="flex size-10 items-center justify-center rounded-xl border border-muted-foreground/30 text-muted-foreground transition-colors hover:border-result-loss hover:text-result-loss disabled:opacity-40"
                      onClick={() => forceAbsentMutation.mutate(player.id)}
                    >
                      <X className="size-4" />
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <WalkInForm sessionId={sessionId} />
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="gap-1.5 self-start text-xs"
          disabled={generateMutation.isPending}
          onClick={() => generateMutation.mutate()}
        >
          <Shuffle className="size-3.5" />
          {generateMutation.isPending ? 'Régénération...' : 'Tout régénérer'}
        </Button>
        <Button type="button" variant="secondary" className="mt-1" onClick={() => setOpen(false)}>
          Fermer
        </Button>
      </DialogContent>
    </Dialog>
    <ConfirmDialog
      open={confirmingRemove !== null}
      onOpenChange={(next) => !next && setConfirmingRemove(null)}
      title="Retirer de l'équipe ?"
      description={confirmingRemove ? `${confirmingRemove.label} sera retiré de l'équipe.` : undefined}
      confirmLabel="Retirer"
      destructive
      isPending={removeMutation.isPending}
      onConfirm={() => confirmingRemove && removeMutation.mutate(confirmingRemove.assignmentId)}
    />
    </>
  )
}

/** Someone who showed up without being on the original list at all — no account (can't have
 * declared PRESENT themselves) and nobody registered them as a guest either. Added straight to
 * the thinnest team; the coach can then move them like anyone else. */
function WalkInForm({ sessionId }: { sessionId: string }) {
  const queryClient = useQueryClient()
  const [walkInOpen, setWalkInOpen] = useState(false)
  const [walkInFirstName, setWalkInFirstName] = useState('')
  const [walkInLastName, setWalkInLastName] = useState('')
  const [walkInPosition, setWalkInPosition] = useState<PlayerSubPosition | ''>('')
  const walkInMutation = useMutation({
    mutationFn: () =>
      addWalkIn(sessionId, {
        firstName: walkInFirstName.trim(),
        lastName: walkInLastName.trim() || undefined,
        position: walkInPosition || undefined,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['teams', sessionId] })
      setWalkInFirstName('')
      setWalkInLastName('')
      setWalkInPosition('')
      setWalkInOpen(false)
    },
  })

  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-dashed p-2">
      {!walkInOpen ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="gap-1.5 self-start text-xs"
          onClick={() => setWalkInOpen(true)}
        >
          <UserPlus className="size-3.5" />
          Ajouter quelqu'un qui n'était pas prévu
        </Button>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-1.5">
            <Input
              placeholder="Prénom"
              className="h-7 w-24 text-xs"
              value={walkInFirstName}
              onChange={(e) => setWalkInFirstName(e.target.value)}
            />
            <Input
              placeholder="Nom (optionnel)"
              className="h-7 w-28 text-xs"
              value={walkInLastName}
              onChange={(e) => setWalkInLastName(e.target.value)}
            />
            <Select value={walkInPosition} onValueChange={(v) => setWalkInPosition(v as PlayerSubPosition)}>
              <SelectTrigger aria-label="Poste du joueur" className="h-7 w-32 text-xs">
                <SelectValue placeholder="Poste (optionnel)" />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(SUB_POSITION_LABELS).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              type="button"
              size="sm"
              className="h-7 text-xs"
              disabled={walkInMutation.isPending || !walkInFirstName.trim()}
              onClick={() => walkInMutation.mutate()}
            >
              {walkInMutation.isPending ? 'Ajout...' : 'Ajouter'}
            </Button>
            <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setWalkInOpen(false)}>
              Annuler
            </Button>
          </div>
          {walkInMutation.isError && <p role="alert" className="text-destructive text-xs">{errorMessage(walkInMutation.error, "Échec — réessaie.")}</p>}
        </>
      )}
    </div>
  )
}

/** Post-training coach flow: pointage réel, then reconciling the pre-generated teams
 * against who actually showed up, then the score — in that order, as three steps of one
 * dialog instead of a separate pointage dialog plus an always-open teams/score card
 * underneath it. Only ever rendered once the session has ended (see SessionCard) — before
 * that, GenerateTeamsDialog / AdjustTeamsDialog above are what a coach needs. */
function ManageSessionDialog({
  sessionId,
  attendances,
  scoreTeam0,
  scoreTeam1,
}: {
  sessionId: string
  attendances: Attendance[]
  scoreTeam0: number | null
  scoreTeam1: number | null
}) {
  const [open, setOpen] = useState(false)
  const [step, setStep] = useState<ManageSessionStep>(1)
  const queryClient = useQueryClient()
  const currentUser = useAuthStore((s) => s.user)

  const playersQuery = useQuery({ queryKey: ['players'], queryFn: fetchPlayers })
  const teamsQuery = useQuery({ queryKey: ['teams', sessionId], queryFn: () => fetchTeams(sessionId) })

  const validateMutation = useMutation({
    mutationFn: ({ userId, status }: { userId: string; status: AttendanceStatus }) =>
      validateAttendance(sessionId, userId, status),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['attendances', sessionId] }),
  })

  const bulkPresentMutation = useMutation({
    mutationFn: (userIds: string[]) =>
      Promise.all(userIds.map((userId) => validateAttendance(sessionId, userId, 'PRESENT'))),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['attendances', sessionId] }),
  })

  const generateMutation = useMutation({
    mutationFn: () => generateTeams(sessionId, 2),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['teams', sessionId] }),
  })

  const [confirmingDeleteTeams, setConfirmingDeleteTeams] = useState(false)
  const deleteTeamsMutation = useMutation({
    mutationFn: () => deleteTeams(sessionId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['teams', sessionId] })
      setConfirmingDeleteTeams(false)
    },
  })

  const moveMutation = useMutation({
    mutationFn: ({ assignmentId, teamIndex }: { assignmentId: string; teamIndex: number }) =>
      moveTeamPlayer(sessionId, assignmentId, teamIndex),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['teams', sessionId] }),
  })

  const [confirmingRemove, setConfirmingRemove] = useState<{ assignmentId: string; label: string } | null>(null)
  // Just drops the assignment — doesn't touch the player's declared status (see
  // TeamBalancingService.removeFromTeam for why that matters).
  const removeMutation = useMutation({
    mutationFn: (assignmentId: string) => removeFromTeam(sessionId, assignmentId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['teams', sessionId] })
      queryClient.invalidateQueries({ queryKey: ['attendances', sessionId] })
      setConfirmingRemove(null)
    },
  })

  // Reconciles the pre-match split against the real pointage (drops no-shows, adds anyone
  // present but not already listed) — run automatically the moment the Équipes step opens
  // (see the effect below), not gated behind a button click. Requiring a click just to make
  // the list match reality was exactly the confusing part: a coach who'd just pointed
  // someone present still saw them missing until they hit "Valider". Now that button only
  // ever moves you on to the score.
  const confirmTeamsMutation = useMutation({
    mutationFn: () => confirmFinalTeams(sessionId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['teams', sessionId] })
      queryClient.invalidateQueries({ queryKey: ['training-ranking'] })
    },
  })
  // Fires once per entry into step 2 (reset whenever the coach steps away), so returning to
  // Pointage to fix someone and coming back re-reconciles instead of showing a stale list.
  const reconciledOnEntryRef = useRef(false)
  useEffect(() => {
    if (step !== 2) {
      reconciledOnEntryRef.current = false
      return
    }
    if (reconciledOnEntryRef.current) return
    reconciledOnEntryRef.current = true
    if ((teamsQuery.data?.length ?? 0) > 0) confirmTeamsMutation.mutate()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step])

  const [scoreInput0, setScoreInput0] = useState(scoreTeam0 !== null ? String(scoreTeam0) : '')
  const [scoreInput1, setScoreInput1] = useState(scoreTeam1 !== null ? String(scoreTeam1) : '')
  const scoreMutation = useMutation({
    mutationFn: () =>
      updateSession(sessionId, { scoreTeam0: Number(scoreInput0), scoreTeam1: Number(scoreInput1) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['training-sessions'] })
      queryClient.invalidateQueries({ queryKey: ['training-ranking'] })
    },
  })

  // A non-playing coach isn't a "roster player" and would otherwise never see themselves
  // here — but a coach who actually attended still needs to be able to point themselves.
  const rosterPlayers = (playersQuery.data ?? []).filter((p) => isRosterPlayer(p))
  const me = playersQuery.data?.find((p) => p.id === currentUser?.id)
  const players =
    me && !rosterPlayers.some((p) => p.id === me.id) ? [me, ...rosterPlayers] : rosterPlayers

  const actualByUserId = new Map(attendances.map((a) => [a.userId, a.actualStatus ?? null] as const))
  const pointedCount = players.filter((p) => actualByUserId.get(p.id)).length
  const allPointed = players.length > 0 && pointedCount === players.length
  const unpointedIds = players.filter((p) => !actualByUserId.get(p.id)).map((p) => p.id)

  const teams = teamsQuery.data ?? []
  const levelsQuery = useTeamLevels(sessionId, teams.length > 0)
  const teamCount = teams.length > 0 ? TEAM_LABELS.length : 0

  // The stepper is a guide, not a lock: teams can (and normally do) get built well before
  // kickoff, completely independent of pointage réel, which only exists once training has
  // actually happened — so unlike step 3 (no score without teams), step 2 is never gated
  // on step 1 being done.
  function canGoStep(target: ManageSessionStep) {
    if (target === 3) return teams.length > 0
    return true
  }

  function openDialog() {
    setStep(!allPointed ? 1 : teams.length === 0 ? 2 : 3)
    setOpen(true)
  }

  const statusLine = !allPointed
    ? { label: 'Pointage à faire', small: `${pointedCount}/${players.length} pointés` }
    : teams.length === 0
      ? { label: 'Pointage terminé', small: 'équipe à valider' }
      : scoreTeam0 === null || scoreTeam1 === null
        ? { label: 'Équipe prête', small: 'score à saisir' }
        : { label: 'Séance traitée', small: 'tout est à jour' }
  const fullyDone = allPointed && teams.length > 0 && scoreTeam0 !== null && scoreTeam1 !== null

  return (
    <>
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) openDialog()
        else setOpen(false)
      }}
    >
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={cn('h-auto min-h-10 justify-start gap-2 rounded-2xl py-1.5', fullyDone && 'border-emerald-500/40 text-emerald-700')}
        >
          <ClipboardCheck className="size-3.5" />
          <span className="flex flex-col items-start leading-tight">
            <span className="font-semibold">Gérer la séance</span>
            <span className="text-xs opacity-70">{statusLine.label} · {statusLine.small}</span>
          </span>
          {players.length > 0 && (
            <Badge variant={allPointed ? 'default' : 'secondary'} className="ml-auto">
              {pointedCount}/{players.length}
            </Badge>
          )}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Gérer la séance</DialogTitle>
        </DialogHeader>
        <div className="flex items-center gap-1">
          {([1, 2, 3] as ManageSessionStep[]).map((s, i) => {
            // A green check means that step's own task is actually done, not just "you've
            // clicked past it" — the tabs are freely navigable, so position alone would be
            // misleading (e.g. jumping to "Équipes" before pointage is finished).
            const done = s === 1 ? allPointed : s === 2 ? teams.length > 0 : scoreTeam0 !== null && scoreTeam1 !== null
            return (
              <div key={s} className="flex flex-1 items-center gap-1">
                <button
                  type="button"
                  disabled={!canGoStep(s)}
                  onClick={() => canGoStep(s) && setStep(s)}
                  className={cn(
                    'flex size-6 shrink-0 items-center justify-center rounded-full border-2 text-xs font-bold transition-colors',
                    s === step
                      ? 'border-club-blue bg-club-blue text-white'
                      : done
                        ? 'border-emerald-500 bg-emerald-500 text-white'
                        : 'text-muted-foreground border-border',
                  )}
                >
                  {done && s !== step ? '✓' : s}
                </button>
                <span className={cn('text-xs font-semibold', s === step ? 'text-foreground' : 'text-muted-foreground')}>
                  {MANAGE_STEP_LABELS[s]}
                </span>
                {i < 2 && <div className={cn('h-0.5 flex-1', done ? 'bg-emerald-500' : 'bg-border')} />}
              </div>
            )
          })}
        </div>

        {step === 1 && (
          <div className="flex flex-col gap-3">
            <div
              className={cn(
                'flex items-center gap-2 rounded-md border p-2 text-xs',
                allPointed ? 'border-emerald-500/30 bg-emerald-50' : 'border-club-blue/30 bg-accent',
              )}
            >
              <span className={cn('text-base font-bold', allPointed ? 'text-emerald-700' : 'text-club-blue')}>
                {pointedCount}/{players.length}
              </span>
              <span className="text-muted-foreground">
                {allPointed
                  ? 'Tout le monde est pointé.'
                  : `joueurs pointés, ${unpointedIds.length} restant${unpointedIds.length > 1 ? 's' : ''}.`}
              </span>
            </div>
            {unpointedIds.length > 0 && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="gap-1.5 self-start"
                disabled={bulkPresentMutation.isPending}
                onClick={() => bulkPresentMutation.mutate(unpointedIds)}
              >
                <CheckCheck className="size-3.5" />
                {bulkPresentMutation.isPending
                  ? 'Enregistrement...'
                  : `Tous présents (${unpointedIds.length} restant${unpointedIds.length > 1 ? 's' : ''})`}
              </Button>
            )}
            <div className="flex flex-col divide-y">
              {players.map((player) => {
                const declared = attendances.find((a) => a.userId === player.id)
                const actual = declared?.actualStatus ?? null
                const mismatch = declared?.status && actual && declared.status !== actual

                return (
                  <div key={player.id} className="flex items-center justify-between gap-2 py-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <PlayerAvatar
                        firstName={player.firstName}
                        lastName={player.lastName}
                        avatarUrl={player.avatarUrl}
                        size="sm"
                      />
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate text-sm font-medium">
                          {player.firstName} {player.lastName}
                        </span>
                        {declared?.status && (
                          <span className={cn('text-muted-foreground text-xs', mismatch && 'text-amber-600')}>
                            Déclaré {ATTENDANCE_STATUS_LABELS[declared.status].toLowerCase()}
                            {mismatch && ' — à vérifier'}
                          </span>
                        )}
                      </span>
                    </div>
                    <div className="flex shrink-0 gap-1.5">
                      <button
                        type="button"
                        disabled={validateMutation.isPending || bulkPresentMutation.isPending}
                        onClick={() => validateMutation.mutate({ userId: player.id, status: 'PRESENT' })}
                        className={cn(
                          'flex size-11 items-center justify-center rounded-xl border transition-colors',
                          actual === 'PRESENT'
                            ? 'border-result-win bg-result-win text-white'
                            : 'border-muted-foreground/30 bg-muted/50 text-muted-foreground hover:border-result-win hover:text-result-win',
                        )}
                        aria-label="Marquer présent"
                      >
                        <Check className="size-5" strokeWidth={2.6} />
                      </button>
                      <button
                        type="button"
                        disabled={validateMutation.isPending || bulkPresentMutation.isPending}
                        onClick={() => validateMutation.mutate({ userId: player.id, status: 'ABSENT' })}
                        className={cn(
                          'flex size-11 items-center justify-center rounded-xl border transition-colors',
                          actual === 'ABSENT'
                            ? 'border-result-loss bg-result-loss text-white'
                            : 'border-muted-foreground/30 bg-muted/50 text-muted-foreground hover:border-result-loss hover:text-result-loss',
                        )}
                        aria-label="Marquer absent"
                      >
                        <X className="size-4" />
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="flex flex-col gap-3">
            {teams.length === 0 ? (
              <div className="flex flex-col items-center gap-2 rounded-md border border-dashed p-4 text-center">
                <p className="text-muted-foreground text-xs">
                  Pas d'équipe générée avant le coup d'envoi.
                </p>
                <Button type="button" size="sm" disabled={generateMutation.isPending} onClick={() => generateMutation.mutate()}>
                  <Shuffle className="size-3.5" />
                  Générer maintenant
                </Button>
                {generateMutation.isError && (
                  <p role="alert" className="text-destructive text-xs">Aucun joueur « Présent » pour générer des équipes.</p>
                )}
              </div>
            ) : (
              <>
                {confirmTeamsMutation.isError && (
                  <p role="alert" className="text-destructive text-xs">
                    Échec de la mise à jour des équipes — réessaie ou vérifie ta connexion.
                  </p>
                )}
                <div className="grid grid-cols-2 gap-2">
                  {Array.from({ length: teamCount }).map((_, teamIndex) => (
                    <div
                      key={teamIndex}
                      className={cn('rounded-2xl border p-3', TEAM_STYLES[teamIndex % TEAM_STYLES.length])}
                    >
                      <p className="font-display text-base font-extrabold whitespace-nowrap uppercase">
                        {TEAM_LABELS[teamIndex] ?? `Équipe ${teamIndex + 1}`}
                      </p>
                      <TeamLevelLine levels={levelsQuery.data} teamIndex={teamIndex} />
                      <ul className="flex flex-col gap-1">
                        {teams
                          .filter((t) => t.teamIndex === teamIndex)
                          .map((t) => (
                            <li key={t.id} className="flex h-14 items-center gap-1.5 border-b border-white/15 text-xs last:border-b-0">
                              <div className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                              <span className={cn('line-clamp-2 min-w-0 font-medium leading-tight [overflow-wrap:anywhere]', !t.user && 'text-muted-foreground italic')}>
                                {t.user ? `${t.user.firstName} ${t.user.lastName}` : t.guestLabel}
                                {!t.user && t.guestPosition && (
                                  <span className="text-muted-foreground"> · {SUB_POSITION_ABBR[t.guestPosition]}</span>
                                )}
                              </span>
                              <PlayerLevelChip levels={levelsQuery.data} assignmentId={t.id} />
                              </div>
                              <span className="flex shrink-0 flex-col items-center gap-0.5">
                                <button
                                  type="button"
                                  title="Déplacer dans l'autre équipe"
                                  aria-label="Déplacer dans l'autre équipe"
                                  className="text-muted-foreground hover:bg-white/20 flex size-7 items-center justify-center rounded-full transition-colors"
                                  onClick={() =>
                                    moveMutation.mutate({ assignmentId: t.id, teamIndex: (teamIndex + 1) % teamCount })
                                  }
                                >
                                  <ArrowRightLeft className="size-3.5" />
                                </button>
                                <button
                                  type="button"
                                  title={t.user ? 'Ne vient finalement pas' : 'Retirer cet invité'}
                                  aria-label={t.user ? 'Ne vient finalement pas' : 'Retirer cet invité'}
                                  disabled={removeMutation.isPending}
                                  className="text-muted-foreground hover:bg-white/20 flex size-7 items-center justify-center rounded-full transition-colors disabled:opacity-40"
                                  onClick={() =>
                                    setConfirmingRemove({
                                      assignmentId: t.id,
                                      label: t.user ? `${t.user.firstName} ${t.user.lastName}` : t.guestLabel!,
                                    })
                                  }
                                >
                                  <UserMinus className="size-3.5" />
                                </button>
                              </span>
                            </li>
                          ))}
                      </ul>
                    </div>
                  ))}
                </div>
                        <WalkInForm sessionId={sessionId} />
                <div className="flex gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="grow gap-1.5 text-xs"
                    disabled={generateMutation.isPending}
                    onClick={() => generateMutation.mutate()}
                  >
                    <Shuffle className="size-3.5" />
                    Tout régénérer
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="text-destructive hover:text-destructive gap-1.5 text-xs"
                    disabled={deleteTeamsMutation.isPending}
                    onClick={() => setConfirmingDeleteTeams(true)}
                  >
                    <Trash2 className="size-3.5" />
                    Supprimer
                  </Button>
                </div>
              </>
            )}
          </div>
        )}

        {step === 3 && (
          <div className="flex flex-col items-center gap-3 py-2">
            <div className="grid w-full grid-cols-2 gap-2">
              {[0, 1].map((teamIndex) => {
                const members = teams.filter((t) => t.teamIndex === teamIndex)
                return (
                  <div
                    key={teamIndex}
                    className={cn('flex flex-col items-center gap-2 rounded-2xl border p-3', TEAM_STYLES[teamIndex])}
                  >
                    <span className="font-display text-sm font-extrabold whitespace-nowrap uppercase">
                      {TEAM_LABELS[teamIndex]}
                    </span>
                    <Input
                      type="number"
                      inputMode="numeric"
                      min={0}
                      value={teamIndex === 0 ? scoreInput0 : scoreInput1}
                      onChange={(e) => (teamIndex === 0 ? setScoreInput0 : setScoreInput1)(e.target.value)}
                      className="text-foreground h-14 w-16 bg-white text-center text-2xl font-bold"
                      placeholder="—"
                      aria-label={`Score ${TEAM_LABELS[teamIndex]}`}
                    />
                    <ul aria-label={`Joueurs ${TEAM_LABELS[teamIndex]}`} className="flex w-full flex-col gap-0.5 text-xs">
                      {members.map((t) => (
                        <li key={t.id} className={cn('truncate text-center', !t.user && 'italic')}>
                          {t.user ? shortName(t.user.firstName, t.user.lastName) : t.guestLabel}
                        </li>
                      ))}
                    </ul>
                  </div>
                )
              })}
            </div>
            <Button
              type="button"
              className="w-full"
              disabled={scoreInput0 === '' || scoreInput1 === '' || scoreMutation.isPending}
              onClick={() => scoreMutation.mutate()}
            >
              {scoreMutation.isPending ? 'Enregistrement...' : 'Enregistrer le score'}
            </Button>
            {scoreMutation.isSuccess && (
              <p className="text-xs font-semibold text-emerald-600">✓ Séance entièrement traitée</p>
            )}
          </div>
        )}

        <div className="flex items-center justify-between border-t pt-3">
          {step === 1 ? (
            <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>
              Fermer
            </Button>
          ) : (
            <Button type="button" variant="ghost" size="sm" className="gap-1" onClick={() => setStep((step - 1) as ManageSessionStep)}>
              <ChevronLeft className="size-3.5" />
              {MANAGE_STEP_LABELS[(step - 1) as ManageSessionStep]}
            </Button>
          )}
          {step === 1 && (
            <Button type="button" size="sm" className="gap-1" onClick={() => setStep(2)}>
              Équipes
              <ChevronRight className="size-3.5" />
            </Button>
          )}
          {step === 2 && (
            <Button
              type="button"
              size="sm"
              className="gap-1"
              disabled={teams.length === 0}
              onClick={() => setStep(3)}
            >
              Passer au score
              <ChevronRight className="size-3.5" />
            </Button>
          )}
          {step === 3 && (
            <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(false)}>
              Terminer ✓
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
    <ConfirmDialog
      open={confirmingRemove !== null}
      onOpenChange={(next) => !next && setConfirmingRemove(null)}
      title="Retirer de l'équipe ?"
      description={confirmingRemove ? `${confirmingRemove.label} sera retiré de l'équipe.` : undefined}
      confirmLabel="Retirer"
      destructive
      isPending={removeMutation.isPending}
      onConfirm={() => confirmingRemove && removeMutation.mutate(confirmingRemove.assignmentId)}
    />
    <ConfirmDialog
      open={confirmingDeleteTeams}
      onOpenChange={setConfirmingDeleteTeams}
      title="Supprimer les équipes de cette séance ?"
      description="Retour à « pas encore générées »."
      confirmLabel="Supprimer"
      destructive
      isPending={deleteTeamsMutation.isPending}
      onConfirm={() => deleteTeamsMutation.mutate()}
    />
    </>
  )
}

export function SessionCard({
  sessionId,
  date,
  startTime,
  endTime,
  location,
  cancelled,
  cancellationNote = null,
  kind = 'TRAINING',
  scoreTeam0 = null,
  scoreTeam1 = null,
  trainingType = null,
  maxPresentPlayers = null,
  inDialog,
}: {
  sessionId: string
  date: string
  startTime: string
  endTime: string
  location: string
  cancelled: boolean
  cancellationNote?: string | null
  kind?: SessionKind
  scoreTeam0?: number | null
  scoreTeam1?: number | null
  trainingType?: TrainingType | null
  maxPresentPlayers?: number | null
  inDialog?: boolean
}) {
  const queryClient = useQueryClient()
  const currentUser = useAuthStore((s) => s.user)
  const isCoach = hasCoachAccess(currentUser)
  const [editing, setEditing] = useState(false)
  const [editDate, setEditDate] = useState(date)
  const [editStartTime, setEditStartTime] = useState(startTime.slice(0, 5))
  const [editEndTime, setEditEndTime] = useState(endTime.slice(0, 5))
  const [editLocation, setEditLocation] = useState(location)
  // Only a ONE_OFF training's cap can be edited from right here — a session doesn't own
  // this field (it lives on the Training template, see TrainingSessionWithTraining), and
  // for a RECURRING training editing it from a single week would silently change the whole
  // series, so that stays exclusively in "Gérer les entraînements". A ONE_OFF has no
  // separate "series" screen to reach for, so this card is the only realistic place.
  const [editMaxPresentPlayers, setEditMaxPresentPlayers] = useState(
    maxPresentPlayers != null ? String(maxPresentPlayers) : '',
  )

  const attendancesQuery = useQuery({
    queryKey: ['attendances', sessionId],
    queryFn: () => fetchAttendances(sessionId),
  })

  const mutation = useMutation({
    mutationFn: (vars: { status: AttendanceStatus; guests: GuestNameInput[] }) =>
      setMyAttendance(sessionId, vars.status, vars.guests),
    ...optimisticAttendance<Attendance, { status: AttendanceStatus; guests: GuestNameInput[] }>(
      queryClient,
      ['attendances', sessionId],
      currentUser ?? null,
      (u) => ({ id: `optimistic-${u.id}`, trainingSessionId: sessionId, userId: u.id, user: u, status: 'PRESENT', actualStatus: null, guestCount: 0, guests: [], confirmed: true, confirmedGuestCount: 0, respondedAt: new Date().toISOString() }) as Attendance,
    ),
  })

  const invalidateSessions = () => {
    queryClient.invalidateQueries({ queryKey: ['training-sessions'] })
  }

  const updateSessionMutation = useMutation({
    mutationFn: () =>
      updateSession(sessionId, {
        date: editDate,
        startTime: editStartTime,
        endTime: editEndTime,
        location: editLocation,
        maxPresentPlayersOverride: editMaxPresentPlayers ? Number(editMaxPresentPlayers) : null,
      }),
    onSuccess: () => {
      invalidateSessions()
      // A cap change can silently promote waitlisted players/guests server-side
      // (AttendancesService.syncCapPromotions) — without this, the list below kept showing
      // the stale pre-save waitlist state until some unrelated action happened to refetch it,
      // making a cap raise that actually worked look like it did nothing.
      queryClient.invalidateQueries({ queryKey: ['attendances', sessionId] })
      setEditing(false)
    },
  })

  const [confirmingDeleteSession, setConfirmingDeleteSession] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const cancelMutation = useMutation({
    mutationFn: (vars: { cancelled: boolean; cancellationNote?: string }) => updateSession(sessionId, vars),
    onSuccess: () => {
      invalidateSessions()
      setCancelling(false)
    },
  })
  const deleteSessionMutation = useMutation({
    mutationFn: () => deleteSession(sessionId),
    onSuccess: () => {
      invalidateSessions()
      setConfirmingDeleteSession(false)
    },
  })

  // Presence can be changed right up until the session starts — teams generated earlier just
  // follow (see AttendancesService.syncTeamMembership: placed on a team if there's room,
  // waitlisted if not). Same instant as isPast; kept as its own name for the lock's meaning.
  const isPast = parisWallTimeToDate(date, startTime).getTime() <= Date.now()
  const hasStarted = isPast
  // "Gérer la séance" (pointage réel, équipe jouée, score) only makes sense once training
  // is actually over — same moment PushNotificationsScheduler.handleMissingAttendanceReminders
  // nudges the coach/admin if nobody's pointed yet. Before that, GenerateTeamsDialog /
  // AdjustTeamsDialog below cover generating and adjusting teams.
  const hasEnded = parisWallTimeToDate(date, endTime).getTime() <= Date.now()
  const cardTeamsQuery = useQuery({ queryKey: ['teams', sessionId], queryFn: () => fetchTeams(sessionId) })

  const myAttendance = attendancesQuery.data?.find((a) => a.userId === currentUser?.id)
  // Who answered what — the bar and line under the title, so the turnout reads at a glance.
  const answered = attendancesQuery.data?.filter((a) => a.status) ?? []
  const presentAnswers = answered.filter((a) => a.status === 'PRESENT').length
  const maybeAnswers = answered.filter((a) => a.status === 'MAYBE').length
  const absentAnswers = answered.filter((a) => a.status === 'ABSENT').length
  const [guests, setGuests] = useState<GuestNameInput[]>([])
  const [newGuestFirstName, setNewGuestFirstName] = useState('')
  const [newGuestLastName, setNewGuestLastName] = useState('')
  const [newGuestPosition, setNewGuestPosition] = useState<PlayerSubPosition | ''>('')
  useEffect(() => {
    setGuests(
      myAttendance?.guests.map((g) => ({ firstName: g.firstName, lastName: g.lastName ?? undefined })) ??
        [],
    )
  }, [myAttendance?.guests])

  const dimmed = cancelled || isPast
  const KindIcon = SESSION_KIND[kind].Icon

  return (
    <>
    <Card
      className={cn(
        'gap-4 overflow-hidden rounded-2xl py-5 shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:shadow-lg',
        dimmed && 'bg-muted',
      )}
    >
      <CardHeader>
        <CardTitle className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span
              className={cn(
                'flex size-9 shrink-0 items-center justify-center rounded-full',
                dimmed
                  ? 'bg-background text-muted-foreground'
                  : cn(SESSION_KIND[kind].bubbleClass, 'animate-net-wobble'),
              )}
            >
              <KindIcon className="size-4.5" />
            </span>
            <span className={cn('text-xl', dimmed && 'text-muted-foreground')}>{SESSION_KIND[kind].label}</span>
          </div>
          <div className={cn('flex items-center gap-1.5', inDialog && 'mr-5')}>
            {cancelled ? (
              <Badge variant="destructive">Annulée</Badge>
            ) : (
              isPast && <Badge variant="secondary">Terminé</Badge>
            )}
            {isCoach && !editing && (
              <>
                <Button
                  size="icon"
                  variant="ghost"
                  className="size-9"
                  onClick={() => setEditing(true)}
                  aria-label="Modifier"
                >
                  <Pencil className="size-3.5" />
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  className="text-destructive hover:text-destructive size-9"
                  disabled={deleteSessionMutation.isPending}
                  onClick={() => setConfirmingDeleteSession(true)}
                  aria-label="Supprimer"
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </>
            )}
          </div>
        </CardTitle>
        {editing ? (
          <form
            className="flex flex-col gap-2 pt-1"
            onSubmit={(e) => {
              e.preventDefault()
              updateSessionMutation.mutate()
            }}
          >
            <div className="flex gap-2">
              <Input
                type="date"
                value={editDate}
                onChange={(e) => setEditDate(e.target.value)}
                required
              />
            </div>
            <div className="flex gap-2">
              <Input
                type="time"
                value={editStartTime}
                onChange={(e) => setEditStartTime(e.target.value)}
                required
              />
              <Input
                type="time"
                value={editEndTime}
                onChange={(e) => setEditEndTime(e.target.value)}
                required
              />
            </div>
            <Input
              value={editLocation}
              onChange={(e) => setEditLocation(e.target.value)}
              placeholder="Lieu"
              required
            />
            <div className="flex flex-col gap-1">
              <Input
                type="number"
                inputMode="numeric"
                min={2}
                placeholder="Nombre de présents max pour cette séance (optionnel)"
                value={editMaxPresentPlayers}
                onChange={(e) => setEditMaxPresentPlayers(e.target.value)}
              />
              <p className="text-muted-foreground text-xs">
                {trainingType === 'RECURRING'
                  ? "Ne change que cette séance, pas le reste de la série — vide pour reprendre la valeur par défaut du modèle."
                  : "Au-delà, les non-licenciés passent en liste d'attente."}
              </p>
            </div>
            <div className="flex gap-2">
              <Button size="sm" type="submit" disabled={updateSessionMutation.isPending}>
                {updateSessionMutation.isPending ? 'Enregistrement...' : 'Enregistrer'}
              </Button>
              <Button size="sm" type="button" variant="outline" onClick={() => setEditing(false)}>
                Annuler
              </Button>
            </div>
          </form>
        ) : (
          <div className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 pl-11.5 text-sm capitalize">
            {!cancelled && !isPast && attendancesQuery.data && (
              <span className="basis-full sm:basis-auto">
              <span
                className={cn(
                  'inline-block rounded-full px-2.5 py-1 text-xs font-bold whitespace-nowrap normal-case',
                  myAttendance?.status === 'PRESENT'
                    ? 'bg-club-blue/10 text-club-blue-dark'
                    : myAttendance?.status === 'ABSENT'
                      ? 'bg-result-loss/10 text-result-loss'
                      : myAttendance?.status === 'MAYBE'
                        ? 'bg-amber-100 text-amber-900'
                        : 'bg-club-gold text-club-blue-dark',
                )}
              >
                {myAttendance?.status ? ATTENDANCE_STATUS_LABELS[myAttendance.status] : 'À répondre'}
              </span>
              </span>
            )}
            <span>{formatDate(date)}</span>
            <span className="inline-flex items-center gap-1">
              <Clock className="size-3.5" />
              {startTime.slice(0, 5)} - {endTime.slice(0, 5)}
            </span>
            <span className="inline-flex items-center gap-1">
              <MapPin className="size-3.5" />
              {location}
            </span>
          </div>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {cancelled && (
          <div className="border-result-loss/30 bg-result-loss/10 flex flex-col gap-1 rounded-xl border p-3 text-sm">
            <p className="text-result-loss flex items-center gap-1.5 font-semibold">
              <CalendarX2 className="size-4" /> Séance annulée
            </p>
            {cancellationNote && <p className="[overflow-wrap:anywhere] whitespace-pre-line">{cancellationNote}</p>}
            {isCoach && !hasEnded && (
              <Button
                size="sm"
                variant="outline"
                className="mt-1 self-start"
                disabled={cancelMutation.isPending}
                onClick={() => cancelMutation.mutate({ cancelled: false })}
              >
                {cancelMutation.isPending ? 'En cours…' : 'Rétablir la séance'}
              </Button>
            )}
          </div>
        )}
        {!cancelled && answered.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <div className="bg-muted flex h-2 overflow-hidden rounded-full" aria-hidden="true">
              <span className="bg-club-blue" style={{ width: `${(presentAnswers / answered.length) * 100}%` }} />
              <span className="bg-club-gold" style={{ width: `${(maybeAnswers / answered.length) * 100}%` }} />
              <span className="bg-result-loss" style={{ width: `${(absentAnswers / answered.length) * 100}%` }} />
            </div>
            <p className="text-muted-foreground text-xs">
              {presentAnswers} présent{presentAnswers > 1 ? 's' : ''} · {maybeAnswers} peut-être · {absentAnswers} absent
              {absentAnswers > 1 ? 's' : ''}
            </p>
          </div>
        )}
        {!cancelled && (
          <div className="flex flex-col gap-2" data-tour="attendance-toggle">
            <AttendanceToggle
              value={myAttendance?.status}
              disabled={mutation.isPending || hasStarted}
              onChange={(status) => {
                // Guests aren't wiped on a status change anymore — a friend can still come
                // even if you end up Absent/Incertain yourself, so there's no reason to
                // force them out just because your own answer changed.
                mutation.mutate({ status, guests })
              }}
            />
            {hasStarted && (
              <p className="text-muted-foreground text-xs">
                L'entraînement a commencé — la présence ne peut plus être modifiée.
              </p>
            )}
            {mutation.isError && (
              <p role="alert" className="text-destructive text-xs">{errorMessage(mutation.error, "Échec — réessaie.")}</p>
            )}
            {myAttendance?.status === 'PRESENT' && !myAttendance.confirmed && (
              <p className="text-amber-600 text-xs font-medium">
                Séance complète — tu es sur liste d'attente, tu seras confirmé automatiquement
                si une place se libère.
              </p>
            )}
            {myAttendance?.status && (
              <div className="flex flex-col gap-1.5 text-xs">
                <span className="text-muted-foreground">
                  Quelqu'un vient avec toi (ou à ta place) ?
                </span>
                {guests.length > 0 && (
                  <ul className="flex flex-col gap-1">
                    {guests.map((g, i) => (
                      <li key={i} className="flex items-center gap-1.5">
                        <span className="bg-muted/60 rounded-full px-2 py-1">
                          {g.firstName}
                          {g.lastName ? ` ${g.lastName}` : ''}
                          {g.position && (
                            <span className="text-muted-foreground"> · {SUB_POSITION_ABBR[g.position]}</span>
                          )}
                        </span>
                        <button
                          type="button"
                          disabled={mutation.isPending || hasStarted}
                          onClick={() => {
                            const next = guests.filter((_, idx) => idx !== i)
                            setGuests(next)
                            mutation.mutate({ status: myAttendance!.status!, guests: next })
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
                    disabled={hasStarted}
                    value={newGuestFirstName}
                    onChange={(e) => setNewGuestFirstName(e.target.value)}
                  />
                  <Input
                    placeholder="Nom (optionnel)"
                    className="h-7 w-28 text-xs"
                    disabled={hasStarted}
                    value={newGuestLastName}
                    onChange={(e) => setNewGuestLastName(e.target.value)}
                  />
                  <Select
                    value={newGuestPosition}
                    onValueChange={(v) => setNewGuestPosition(v as PlayerSubPosition)}
                    disabled={hasStarted}
                  >
                    <SelectTrigger aria-label="Poste du joueur invité" className="h-7 w-32 text-xs">
                      <SelectValue placeholder="Poste (optionnel)" />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(SUB_POSITION_LABELS).map(([value, label]) => (
                        <SelectItem key={value} value={value}>
                          {label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs"
                    disabled={mutation.isPending || hasStarted || !newGuestFirstName.trim()}
                    onClick={() => {
                      const next = [
                        ...guests,
                        {
                          firstName: newGuestFirstName.trim(),
                          lastName: newGuestLastName.trim() || undefined,
                          position: newGuestPosition || undefined,
                        },
                      ]
                      setGuests(next)
                      setNewGuestFirstName('')
                      setNewGuestLastName('')
                      setNewGuestPosition('')
                      mutation.mutate({ status: myAttendance!.status!, guests: next })
                    }}
                  >
                    Ajouter
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
        {attendancesQuery.data && attendancesQuery.data.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {sortAttendancesForDisplay(attendancesQuery.data)
              .filter((a) => a.status)
              .flatMap((a) => [
                <Badge
                  key={a.id}
                  variant={a.confirmed ? ATTENDANCE_STATUS_VARIANTS[a.status!] : 'outline'}
                  className="animate-pop-in"
                >
                  <AttendanceMark status={a.status} />
                  {shortName(a.user.firstName, a.user.lastName)}
                  {!a.confirmed && ' (attente)'}
                </Badge>,
                // Each guest gets its own badge — a "+2" tucked into the inviter's own badge
                // read as an afterthought, not as someone who's actually coming and counts
                // toward the headcount/cap exactly like a real player.
                ...a.guests.map((g, i) => {
                  const guestConfirmed = a.confirmed && i < a.confirmedGuestCount
                  return (
                    <Badge
                      key={`${a.id}-guest-${g.id}`}
                      variant={guestConfirmed ? ATTENDANCE_STATUS_VARIANTS.PRESENT : 'outline'}
                      className="animate-pop-in"
                    >
                      {g.firstName}
                      {g.lastName ? ` ${g.lastName}` : ''}
                      <span className={guestConfirmed ? 'text-white' : 'text-muted-foreground'}>
                        {' '}
                        · invité de {a.user.firstName}
                      </span>
                      {!guestConfirmed && ' (attente)'}
                    </Badge>
                  )
                }),
              ])}
          </div>
        )}
        {(() => {
          const presentAttendances = attendancesQuery.data?.filter((a) => a.status === 'PRESENT') ?? []
          const confirmedCount = presentAttendances.filter((a) => a.confirmed).length
          const waitlistedPlayerCount = presentAttendances.length - confirmedCount
          // Guests count regardless of the inviting player's own status — they can still
          // show up even if whoever registered them ends up not coming themselves. Split the
          // same way as players — confirmedGuestCount is the cap-respecting figure, the rest
          // (guestCount - confirmedGuestCount) is waitlisted right alongside the player.
          const guestTotal = attendancesQuery.data?.reduce((sum, a) => sum + a.confirmedGuestCount, 0) ?? 0
          const waitlistedGuestTotal =
            attendancesQuery.data?.reduce((sum, a) => sum + (a.guestCount - a.confirmedGuestCount), 0) ?? 0
          const waitlistedCount = waitlistedPlayerCount + waitlistedGuestTotal
          if (confirmedCount === 0 && guestTotal === 0) return null
          return (
            <p className="text-muted-foreground text-xs">
              {confirmedCount} joueur{confirmedCount > 1 ? 's' : ''}
              {guestTotal > 0 && (
                <>
                  {' '}
                  + {guestTotal} invité{guestTotal > 1 ? 's' : ''}
                </>
              )}
              {' = '}
              <strong className="text-foreground">{confirmedCount + guestTotal} sur le terrain</strong>
              {waitlistedCount > 0 && (
                <>
                  {' · '}
                  {waitlistedCount} en liste d'attente
                </>
              )}
            </p>
          )
        })()}
        {!cancelled && isCoach && (
          // Coach-only actions get their own tinted block, set apart from the self-service
          // attendance controls above — previously the pointage trigger was a tiny
          // collapsed text link buried at the bottom of an otherwise undifferentiated stack.
          <div className="bg-muted/40 flex flex-col gap-2 rounded-xl border p-3">
            <p className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">
              Espace coach
            </p>
            <div className="flex flex-wrap gap-2 [&>button]:flex-1">
              {hasEnded ? (
                <ManageSessionDialog
                  sessionId={sessionId}
                  attendances={attendancesQuery.data ?? []}
                  scoreTeam0={scoreTeam0}
                  scoreTeam1={scoreTeam1}
                />
              ) : (cardTeamsQuery.data?.length ?? 0) === 0 ? (
                <GenerateTeamsDialog sessionId={sessionId} />
              ) : (
                <AdjustTeamsDialog sessionId={sessionId} />
              )}
              <AttendanceHistoryDialog sessionId={sessionId} />
            </div>
            {!hasEnded && (
              <Button
                size="sm"
                variant="ghost"
                className="text-destructive hover:text-destructive self-start"
                onClick={() => setCancelling(true)}
              >
                <CalendarX2 className="size-4" /> Annuler la séance
              </Button>
            )}
          </div>
        )}
        {!cancelled && <TeamsSection sessionId={sessionId} scoreTeam0={scoreTeam0} scoreTeam1={scoreTeam1} />}
      </CardContent>
    </Card>
    <ConfirmDialog
      open={confirmingDeleteSession}
      onOpenChange={setConfirmingDeleteSession}
      title="Supprimer cet entraînement ?"
      confirmLabel="Supprimer"
      destructive
      isPending={deleteSessionMutation.isPending}
      onConfirm={() => deleteSessionMutation.mutate()}
    />
    <CancelSessionDialog
      open={cancelling}
      onOpenChange={setCancelling}
      isPending={cancelMutation.isPending}
      error={cancelMutation.isError ? errorMessage(cancelMutation.error, "Échec — réessaie.") : null}
      onConfirm={(note) => cancelMutation.mutate({ cancelled: true, cancellationNote: note })}
    />
    </>
  )
}

/** Coach confirmation for calling off one session — with room for the "what instead"
 * (a five, another time...), which every player sees on the card, in the home-screen banner
 * and in the push the API sends (TrainingsService.notifyCancellationChange). */
function CancelSessionDialog({
  open,
  onOpenChange,
  isPending,
  error,
  onConfirm,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  isPending: boolean
  error: string | null
  onConfirm: (note: string) => void
}) {
  const [note, setNote] = useState('')
  useEffect(() => {
    if (open) setNote('')
  }, [open])
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Annuler cette séance ?</DialogTitle>
          <DialogDescription>
            Tous les joueurs reçoivent une notification, sauf ceux qui avaient répondu absent. Tu pourras la
            rétablir tant qu'elle n'a pas eu lieu.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="cancellation-note">Message aux joueurs (facultatif)</Label>
          <textarea
            id="cancellation-note"
            rows={3}
            maxLength={200}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Ex. : remplacé par un five à 20h au Urban Soccer"
            className="border-input placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 w-full resize-none rounded-md border bg-transparent px-3 py-2 text-base shadow-xs outline-none focus-visible:ring-[3px] md:text-sm"
          />
          <p className="text-muted-foreground text-right text-xs tabular-nums">{note.length}/200</p>
          {error && <p className="text-destructive text-sm">{error}</p>}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={isPending}>
            Retour
          </Button>
          <Button type="button" variant="destructive" disabled={isPending} onClick={() => onConfirm(note)}>
            {isPending ? 'En cours…' : 'Annuler la séance'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function MatchCard({ match, inDialog }: { match: Match; inDialog?: boolean }) {
  const queryClient = useQueryClient()
  const currentUser = useAuthStore((s) => s.user)

  const attendanceQuery = useQuery({
    queryKey: ['match-attendance', match.id],
    queryFn: () => fetchMatchAttendance(match.id),
  })

  const mutation = useMutation({
    mutationFn: (vars: { status: AttendanceStatus; guests: GuestNameInput[] }) =>
      setMyMatchAttendance(match.id, vars.status, vars.guests),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['match-attendance', match.id] }),
  })

  const myAttendance = attendanceQuery.data?.find((a) => a.userId === currentUser?.id)
  const played = match.status === 'PLAYED'
  const hasKickedOff =
    parisWallTimeToDate(match.date, match.kickOffTime).getTime() <= Date.now()
  const category = getMatchCategory(match)
  const dimmed = !played && hasKickedOff

  // Guests only make sense for a friendly — an officially licensed match can't field an
  // informal +1 (see MatchesService.setMyAttendance).
  const isFriendly = match.source === 'FRIENDLY'
  const [guests, setGuests] = useState<GuestNameInput[]>([])
  const [newGuestFirstName, setNewGuestFirstName] = useState('')
  const [newGuestLastName, setNewGuestLastName] = useState('')
  useEffect(() => {
    setGuests(
      myAttendance?.guests.map((g) => ({ firstName: g.firstName, lastName: g.lastName ?? undefined })) ??
        [],
    )
  }, [myAttendance?.guests])

  const presentCount = attendanceQuery.data?.filter((a) => a.status === 'PRESENT').length ?? 0
  const guestTotal = attendanceQuery.data?.reduce((sum, a) => sum + a.guestCount, 0) ?? 0

  return (
    <Card
      className={cn(
        'gap-4 overflow-hidden rounded-2xl border-l-4 py-5 shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:shadow-lg',
        dimmed ? 'bg-muted border-muted-foreground/30' : MATCH_CATEGORY_BORDER[category],
      )}
    >
      <CardHeader>
        <CardTitle className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span
              className={cn(
                'flex size-9 shrink-0 items-center justify-center rounded-full',
                dimmed
                  ? 'bg-background text-muted-foreground'
                  : 'bg-club-gold/15 text-amber-700 animate-net-wobble',
              )}
            >
              <Trophy className="size-4.5" />
            </span>
            <span className={cn('text-base font-semibold', dimmed && 'text-muted-foreground')}>
              vs {match.opponent}
            </span>
          </div>
          <div className={cn('flex items-center gap-1.5', inDialog && 'mr-5')}>
            {dimmed && <Badge variant="secondary">Terminé</Badge>}
            <Badge variant="outline">{MATCH_CATEGORY_LABELS[category]}</Badge>
          </div>
        </CardTitle>
        <div className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 pl-11.5 text-sm">
          {match.kickOffTime && (
            <span className="inline-flex items-center gap-1">
              <Clock className="size-3.5" />
              {match.kickOffTime.slice(0, 5)}
            </span>
          )}
          <span>{match.homeAway === 'HOME' ? 'Domicile' : 'Extérieur'}</span>
          {match.venue && (
            <span className="inline-flex items-center gap-1">
              <MapPin className="size-3.5" />
              {match.venue}
            </span>
          )}
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {played ? (
          <p className="animate-pop-in flex items-center gap-2 text-2xl font-semibold">
            {match.scoreHome ?? '-'} - {match.scoreAway ?? '-'}
            <MatchResultBadge match={match} />
          </p>
        ) : (
          <>
            <AttendanceToggle
              value={myAttendance?.status}
              disabled={mutation.isPending || hasKickedOff}
              onChange={(status) => mutation.mutate({ status, guests })}
            />
            {hasKickedOff && (
              <p className="text-muted-foreground text-xs">
                Le match a commencé — la présence ne peut plus être modifiée.
              </p>
            )}
            {mutation.isError && (
              <p role="alert" className="text-destructive text-xs">{errorMessage(mutation.error, "Échec — réessaie.")}</p>
            )}
            {isFriendly && myAttendance?.status && (
              <div className="flex flex-col gap-1.5 text-xs">
                <span className="text-muted-foreground">
                  Quelqu'un vient avec toi (ou à ta place) ?
                </span>
                {guests.length > 0 && (
                  <ul className="flex flex-col gap-1">
                    {guests.map((g, i) => (
                      <li key={i} className="flex items-center gap-1.5">
                        <span className="bg-muted/60 rounded-full px-2 py-1">
                          {g.firstName}
                          {g.lastName ? ` ${g.lastName}` : ''}
                        </span>
                        <button
                          type="button"
                          disabled={mutation.isPending || hasKickedOff}
                          onClick={() => {
                            const next = guests.filter((_, idx) => idx !== i)
                            setGuests(next)
                            mutation.mutate({ status: myAttendance!.status!, guests: next })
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
                    disabled={hasKickedOff}
                    value={newGuestFirstName}
                    onChange={(e) => setNewGuestFirstName(e.target.value)}
                  />
                  <Input
                    placeholder="Nom (optionnel)"
                    className="h-7 w-28 text-xs"
                    disabled={hasKickedOff}
                    value={newGuestLastName}
                    onChange={(e) => setNewGuestLastName(e.target.value)}
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs"
                    disabled={mutation.isPending || hasKickedOff || !newGuestFirstName.trim()}
                    onClick={() => {
                      const next = [
                        ...guests,
                        { firstName: newGuestFirstName.trim(), lastName: newGuestLastName.trim() || undefined },
                      ]
                      setGuests(next)
                      setNewGuestFirstName('')
                      setNewGuestLastName('')
                      mutation.mutate({ status: myAttendance!.status!, guests: next })
                    }}
                  >
                    Ajouter
                  </Button>
                </div>
              </div>
            )}
          </>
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
        {(presentCount > 0 || guestTotal > 0) && (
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
        )}
      </CardContent>
      <CardFooter>
        <Link to={`/matches/${match.id}`} className="text-club-blue text-sm hover:underline">
          Voir la fiche du match →
        </Link>
      </CardFooter>
    </Card>
  )
}

function toDateKey(date: Date) {
  return format(date, 'yyyy-MM-dd')
}

/** Classement des matchs d'entraînement — points cumulés sur toutes les séances où un
 * score a été saisi (voir TeamsSection). Repliée par défaut, tout le monde peut la voir. */
function TrainingRankingCard() {
  const [open, setOpen] = useState(false)
  const rankingQuery = useQuery({
    queryKey: ['training-ranking'],
    queryFn: fetchTrainingRanking,
    enabled: open,
  })
  const ranking = rankingQuery.data ?? []

  return (
    <Card className="rounded-2xl py-4 shadow-sm">
      <CardContent className="flex flex-col gap-3">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="flex items-center gap-1.5 text-sm font-semibold"
        >
          <Trophy className="size-4 text-amber-500" />
          Classement des matchs d'entraînement
        </button>
        {open &&
          (rankingQuery.isLoading ? (
            <FootballSpinner />
          ) : ranking.length === 0 ? (
            <p className="text-muted-foreground text-xs">
              Aucun score de match d'entraînement enregistré pour l'instant.
            </p>
          ) : (
            <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
              <table className="w-full min-w-[460px] text-sm">
                <thead>
                  <tr className="text-muted-foreground text-left text-xs">
                    <th className="py-1 pr-2">#</th>
                    <th className="py-1 pr-2">Joueur</th>
                    <th className="py-1 pr-2 text-right">Pts</th>
                    <th className="py-1 pr-2 text-right" title="Points par entraînement">
                      Pts/J
                    </th>
                    <th className="py-1 pr-2 text-right">J</th>
                    <th className="py-1 pr-2 text-right">V</th>
                    <th className="py-1 pr-2 text-right">N</th>
                    <th className="py-1 text-right">D</th>
                  </tr>
                </thead>
                <tbody>
                  {ranking.map((entry) => (
                    <tr key={entry.userId} className="border-t">
                      <td className="text-muted-foreground py-1 pr-2 whitespace-nowrap tabular-nums">
                        {entry.rank}
                        <RankChange change={entry.rankChange} />
                      </td>
                      <td className="py-1 pr-2 font-medium">
                        {entry.firstName} {entry.lastName}
                      </td>
                      <td className="py-1 pr-2 text-right font-semibold">{entry.points}</td>
                      <td className="py-1 pr-2 text-right tabular-nums">
                        {formatPointsPerSession(entry.points, entry.sessionsPlayed)}
                      </td>
                      <td className="text-muted-foreground py-1 pr-2 text-right">
                        {entry.sessionsPlayed}
                      </td>
                      <td className="text-muted-foreground py-1 pr-2 text-right">{entry.wins}</td>
                      <td className="text-muted-foreground py-1 pr-2 text-right">{entry.draws}</td>
                      <td className="text-muted-foreground py-1 text-right">{entry.losses}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
      </CardContent>
    </Card>
  )
}

/** Average points per scored session, one decimal ("4,3") — "–" before any session. */
function formatPointsPerSession(points: number, sessionsPlayed: number) {
  if (sessionsPlayed === 0) return '–'
  return (points / sessionsPlayed).toLocaleString('fr-FR', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })
}

/** Green up / red down arrow next to a ranking position, with the number of places moved
 * since the previous scored session. Nothing when the rank didn't change or is new. */
function RankChange({ change }: { change: number | null }) {
  if (!change) return null
  const up = change > 0
  const places = Math.abs(change)
  return (
    <span
      className={cn(
        'ml-1 inline-flex items-center text-[11px] font-semibold',
        up ? 'text-emerald-600' : 'text-red-600',
      )}
      aria-label={`${up ? 'Gagne' : 'Perd'} ${places} place${places > 1 ? 's' : ''}`}
      title={`${up ? '+' : '−'}${places} place${places > 1 ? 's' : ''} depuis la dernière séance`}
    >
      {up ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />}
      {places}
    </span>
  )
}

/** "Ton assiduité" — the player's own training attendance this season, as a ring. Same query
 * key as the home page's stats, so it's usually already cached. Hidden until they've answered
 * at least once (a 0% ring on day one would only discourage). */
function MyAttendanceCard({ userId }: { userId: string }) {
  const statsQuery = useQuery({ queryKey: ['stats', 'players'], queryFn: () => fetchPlayerStats() })
  const me = statsQuery.data?.find((p) => p.userId === userId)
  if (!me || me.trainingsResponded === 0) return null
  const rate = Math.round((me.trainingAttendanceRate ?? 0) * 100)
  return (
    <div className="bg-card flex items-center gap-3 rounded-2xl border p-3.5">
      <div
        className="flex size-14 shrink-0 items-center justify-center rounded-full"
        style={{ background: `conic-gradient(var(--club-blue) 0 ${rate}%, var(--muted) ${rate}% 100%)` }}
        aria-hidden="true"
      >
        <span className="bg-card font-display flex size-11 items-center justify-center rounded-full text-base font-extrabold">
          {rate}%
        </span>
      </div>
      <div className="flex flex-col">
        <span className="font-semibold">Ton assiduité cette saison</span>
        <span className="text-muted-foreground text-sm">
          {me.trainingsPresent} séance{me.trainingsPresent > 1 ? 's' : ''} sur {me.trainingsResponded}
          {me.presenceStreak > 1 && ` · 🔥 ${me.presenceStreak} d'affilée`}
        </span>
      </div>
    </div>
  )
}

export function TrainingsPage() {
  const user = useAuthStore((s) => s.user)
  const isCoach = hasCoachAccess(user)

  const todayKey = toDateKey(new Date())
  const [weekStart, setWeekStart] = useState(() => startOfWeek(new Date(), { weekStartsOn: 1 }))
  const [selectedDate, setSelectedDate] = useState(todayKey)

  const weekEnd = endOfWeek(weekStart, { weekStartsOn: 1 })
  const weekDays = useMemo(
    () => eachDayOfInterval({ start: weekStart, end: weekEnd }),
    [weekStart, weekEnd],
  )

  const sessionsQuery = useQuery({
    queryKey: ['training-sessions', toDateKey(weekStart), toDateKey(weekEnd)],
    queryFn: () => fetchSessions(toDateKey(weekStart), toDateKey(weekEnd)),
  })

  const matchesQuery = useQuery({ queryKey: ['matches'], queryFn: fetchMatches })
  const weekMatches = useMemo(() => {
    const startKey = toDateKey(weekStart)
    const endKey = toDateKey(weekEnd)
    return (matchesQuery.data ?? []).filter((m) => m.date >= startKey && m.date <= endKey)
  }, [matchesQuery.data, weekStart, weekEnd])

  const sessionsByDate = useMemo(() => {
    const map = new Map<string, NonNullable<typeof sessionsQuery.data>>()
    for (const session of sessionsQuery.data ?? []) {
      const list = map.get(session.date) ?? []
      list.push(session)
      map.set(session.date, list)
    }
    return map
  }, [sessionsQuery.data])

  const matchesByDate = useMemo(() => {
    const map = new Map<string, Match[]>()
    for (const match of weekMatches) {
      const list = map.get(match.date) ?? []
      list.push(match)
      map.set(match.date, list)
    }
    return map
  }, [weekMatches])

  // Within a day, a cancelled session always sinks below the ones still happening — when a
  // training is called off and replaced (a five the same evening), the replacement is what
  // players need to see first, whatever the two start times.
  const bySessionOrder = (a: TrainingSession, b: TrainingSession) =>
    a.date.localeCompare(b.date) || Number(a.cancelled) - Number(b.cancelled) || a.startTime.localeCompare(b.startTime)
  const selectedDaySessions = [...(sessionsByDate.get(selectedDate) ?? [])].sort(bySessionOrder)
  const selectedDayMatches = matchesByDate.get(selectedDate) ?? []
  // A day with nothing on it shows what's left of the week instead of an empty box — on a
  // phone the strip above no longer lists the sessions, so this is where they're found.
  const showRestOfWeek = selectedDaySessions.length === 0 && selectedDayMatches.length === 0
  const selectedSessions = showRestOfWeek
    ? (sessionsQuery.data ?? [])
        .filter((s) => s.date > selectedDate)
        .sort(bySessionOrder)
    : selectedDaySessions
  const selectedMatches = showRestOfWeek ? weekMatches.filter((m) => m.date > selectedDate) : selectedDayMatches

  const [activeSessionId, setActiveSessionId] = useState<string | null>(null)
  const [activeMatchId, setActiveMatchId] = useState<string | null>(null)
  const activeSession = (sessionsQuery.data ?? []).find((s) => s.id === activeSessionId) ?? null
  const activeMatch = (matchesQuery.data ?? []).find((m) => m.id === activeMatchId) ?? null

  // Deep link from elsewhere (e.g. the home page's "Programme de la semaine") straight to
  // one training's detail dialog, instead of just landing on this page generically.
  const [searchParams, setSearchParams] = useSearchParams()
  const deepLinkSessionId = searchParams.get('session')

  // sessionsQuery only ever covers the currently displayed week — a target session from a
  // different week (e.g. next week's) is never in sessionsQuery.data, so the effect below
  // used to silently no-op forever. This unscoped lookup (only runs while a deep link is
  // pending) finds the session regardless of week so its week can be jumped to first.
  const deepLinkLookupQuery = useQuery({
    queryKey: ['training-sessions', 'deep-link', deepLinkSessionId],
    queryFn: () => fetchSessions(),
    enabled: !!deepLinkSessionId,
  })

  useEffect(() => {
    if (!deepLinkSessionId || !deepLinkLookupQuery.data) return
    const target = deepLinkLookupQuery.data.find((s) => s.id === deepLinkSessionId)
    if (!target) return
    setWeekStart(startOfWeek(new Date(`${target.date}T00:00:00`), { weekStartsOn: 1 }))
    setSelectedDate(target.date)
    setActiveSessionId(target.id)
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev)
      next.delete('session')
      return next
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deepLinkSessionId, deepLinkLookupQuery.data])

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="font-display text-3xl leading-tight font-extrabold uppercase">Entraînements &amp; matchs</h1>
        {isCoach && <ManageTrainingsDialog />}
      </div>

      {!isCoach && user && <MyAttendanceCard userId={user.id} />}

      <TrainingRankingCard />

      <Card className="min-w-0 rounded-2xl py-5 shadow-sm" data-tour="trainings-calendar">
        <CardContent className="flex min-w-0 flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-display text-xl font-bold uppercase">
              {format(weekStart, 'd MMM', { locale: fr })} – {format(weekEnd, 'd MMM yyyy', { locale: fr })}
            </p>
            <div className="flex items-center gap-1">
              <Button
                variant="outline"
                size="sm"
                className="rounded-full"
                onClick={() => {
                  setWeekStart(startOfWeek(new Date(), { weekStartsOn: 1 }))
                  setSelectedDate(todayKey)
                }}
              >
                Aujourd'hui
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="size-8 rounded-full"
                aria-label="Semaine précédente"
                onClick={() => setWeekStart((d) => subWeeks(d, 1))}
              >
                <ChevronLeft className="size-4" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="size-8 rounded-full"
                aria-label="Semaine suivante"
                onClick={() => setWeekStart((d) => addWeeks(d, 1))}
              >
                <ChevronRight className="size-4" />
              </Button>
            </div>
          </div>

          <div>
          <div className="grid grid-cols-7 gap-1 sm:gap-2">
            {weekDays.map((day) => {
              const key = toDateKey(day)
              const daySessions = sessionsByDate.get(key) ?? []
              const dayMatches = matchesByDate.get(key) ?? []
              const selected = isSameDay(day, new Date(`${selectedDate}T00:00:00`))
              const today = isToday(day)

              return (
                <div
                  key={key}
                  data-tour={daySessions.length > 0 ? 'training-day-with-session' : undefined}
                  onClick={() => setSelectedDate(key)}
                  className={cn(
                    'flex min-h-20 cursor-pointer flex-col items-stretch gap-1.5 rounded-xl border p-1 text-left align-top transition-all duration-150 sm:min-h-32 sm:p-2',
                    selected
                      ? 'border-club-blue bg-club-blue shadow-md'
                      : 'border-transparent bg-muted/40 hover:bg-muted/70',
                    today && !selected && 'ring-club-blue/60 ring-2',
                  )}
                >
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      setSelectedDate(key)
                    }}
                    aria-pressed={selected}
                    aria-label={format(day, 'EEEE d MMMM', { locale: fr })}
                    className="flex flex-col items-stretch gap-1.5 rounded-lg outline-none focus-visible:ring-ring focus-visible:ring-2 focus-visible:ring-offset-1"
                  >
                  <span
                    className={cn(
                      'text-center text-xs font-semibold tracking-wide uppercase',
                      selected ? 'text-white' : 'text-muted-foreground',
                    )}
                  >
                    {format(day, 'EEE', { locale: fr })}
                  </span>
                  <span
                    className={cn(
                      'font-display mx-auto flex size-8 items-center justify-center rounded-full text-lg font-bold',
                      selected
                        ? 'bg-white text-club-blue-dark'
                        : today
                          ? 'bg-club-blue text-white'
                          : 'text-foreground',
                    )}
                  >
                    {format(day, 'd')}
                  </span>
                  </button>
                  {/* On a phone the day is just a tappable date with a dot per event (blue =
                      training, green = five, gold = match); the selected day's cards below carry
                      the detail. */}
                  <div className="flex justify-center gap-1 sm:hidden" aria-hidden="true">
                    {daySessions.map((s) => (
                      <span
                        key={s.id}
                        className={cn(
                          'size-1.5 rounded-full',
                          s.cancelled
                            ? 'bg-muted-foreground/40'
                            : sessionKindOf(s) === 'FIVE'
                              ? selected
                                ? 'bg-emerald-300'
                                : SESSION_KIND.FIVE.dotClass
                              : selected
                                ? 'bg-white'
                                : SESSION_KIND.TRAINING.dotClass,
                        )}
                      />
                    ))}
                    {dayMatches.map((m) => (
                      <span key={m.id} className="bg-club-gold size-1.5 rounded-full" />
                    ))}
                  </div>
                  <div className="hidden flex-col gap-1 sm:flex">
                    {daySessions.map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          setActiveSessionId(s.id)
                        }}
                        className={cn(
                          'flex min-h-7 items-center gap-1 truncate rounded-full px-2 py-1 text-left text-xs font-medium transition-all duration-150 hover:scale-105',
                          s.cancelled
                            ? 'bg-muted text-muted-foreground line-through'
                            : selected
                              ? 'bg-white/20 text-white hover:bg-white/30'
                              : SESSION_KIND[sessionKindOf(s)].chipClass,
                        )}
                      >
                        {(() => {
                          const ChipIcon = SESSION_KIND[sessionKindOf(s)].Icon
                          return <ChipIcon className="size-2.5 shrink-0" />
                        })()}
                        {s.startTime.slice(0, 5)}
                      </button>
                    ))}
                    {dayMatches.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          setActiveMatchId(m.id)
                        }}
                        className={cn(
                          'flex min-h-7 items-center gap-1 truncate rounded-full px-2 py-1 text-left text-xs font-medium transition-all duration-150 hover:scale-105',
                          selected
                            ? 'bg-white/20 text-white hover:bg-white/30'
                            : 'bg-club-gold/25 text-amber-900 hover:bg-club-gold/40',
                        )}
                      >
                        <Trophy className="size-2.5 shrink-0" />
                        <span className="truncate">vs {m.opponent}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )
            })}
          </div>
          </div>
        </CardContent>
      </Card>

      <div className="flex flex-col gap-4">
        <h2 className="text-muted-foreground text-sm font-semibold capitalize">
          {format(new Date(`${selectedDate}T00:00:00`), 'EEEE d MMMM yyyy', { locale: fr })}
          {showRestOfWeek && (selectedSessions.length > 0 || selectedMatches.length > 0) && (
            <span className="normal-case"> — rien ce jour-là, voici la suite de la semaine</span>
          )}
        </h2>
        {sessionsQuery.isLoading || matchesQuery.isLoading ? (
          <FootballSpinner />
        ) : selectedSessions.length === 0 && selectedMatches.length === 0 ? (
          <div className="text-muted-foreground flex flex-col items-center gap-2 rounded-2xl border border-dashed py-10 text-sm">
            <CalendarX2 className="size-6 opacity-60" />
            Rien de prévu ce jour-là.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {selectedSessions.map((session) => (
              <SessionCard
                key={session.id}
                sessionId={session.id}
                date={session.date}
                startTime={session.startTime}
                endTime={session.endTime}
                location={session.location}
                cancelled={session.cancelled}
                cancellationNote={session.cancellationNote}
                kind={sessionKindOf(session)}
                scoreTeam0={session.scoreTeam0}
                scoreTeam1={session.scoreTeam1}
                trainingType={session.trainingType}
                maxPresentPlayers={session.maxPresentPlayers}
              />
            ))}
            {selectedMatches.map((match) => (
              <MatchCard key={match.id} match={match} />
            ))}
          </div>
        )}
      </div>

      {/* max-h + overflow-hidden on DialogContent itself keeps its box (and the close
          button pinned to its top-right corner) within the viewport no matter how tall
          the card gets — teams generated on a session, or a long composition on a match,
          used to push DialogContent past both edges of the screen with nothing capping
          its height, leaving the close button off-screen and unreachable on mobile. Only
          the inner wrapper scrolls, so the close button never moves. */}
      <Dialog open={activeSessionId !== null} onOpenChange={(open) => !open && setActiveSessionId(null)}>
        <DialogContent className="max-h-[85vh] max-w-md overflow-hidden border-0 bg-transparent p-0 shadow-none">
          <DialogHeader className="sr-only">
            <DialogTitle>{activeSession ? SESSION_KIND[sessionKindOf(activeSession)].label : 'Entraînement'}</DialogTitle>
          </DialogHeader>
          <div className="max-h-[85vh] overflow-y-auto">
            {activeSession && (
              <SessionCard
                sessionId={activeSession.id}
                date={activeSession.date}
                startTime={activeSession.startTime}
                endTime={activeSession.endTime}
                location={activeSession.location}
                cancelled={activeSession.cancelled}
                cancellationNote={activeSession.cancellationNote}
                kind={sessionKindOf(activeSession)}
                scoreTeam0={activeSession.scoreTeam0}
                scoreTeam1={activeSession.scoreTeam1}
                trainingType={activeSession.trainingType}
                maxPresentPlayers={activeSession.maxPresentPlayers}
                inDialog
              />
            )}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={activeMatchId !== null} onOpenChange={(open) => !open && setActiveMatchId(null)}>
        <DialogContent className="max-h-[85vh] max-w-md overflow-hidden border-0 bg-transparent p-0 shadow-none">
          <DialogHeader className="sr-only">
            <DialogTitle>Match</DialogTitle>
          </DialogHeader>
          <div className="max-h-[85vh] overflow-y-auto">
            {activeMatch && <MatchCard match={activeMatch} inDialog />}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
