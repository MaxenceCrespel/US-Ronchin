import { apiClient } from '@/lib/api-client'
import type {
  AttendanceStatus,
  GoalType,
  Match,
  MatchAttendance,
  MatchLineup,
  MatchComposition,
  MatchEvent,
  MatchEventType,
  MatchHomeAway,
  MatchSource,
  MatchStatus,
  MatchTrophyEntry,
  MatchTrophyWinners,
  MotmResponse,
  DefenseBossResponse,
  PlayerPosition,
  PlayerSubPosition,
  PlayerRating,
  RatingSummaryEntry,
} from '@/lib/types'

export async function fetchMatches(): Promise<Match[]> {
  const { data } = await apiClient.get<Match[]>('/matches')
  return data
}

export async function fetchMyMatchTrophies(): Promise<MatchTrophyEntry[]> {
  const { data } = await apiClient.get<MatchTrophyEntry[]>('/matches/my-trophies')
  return data
}

export async function fetchRecentMatchTrophyWinners(): Promise<MatchTrophyWinners[]> {
  const { data } = await apiClient.get<MatchTrophyWinners[]>('/matches/recent-trophy-winners')
  return data
}

export async function fetchMatch(id: string): Promise<Match> {
  const { data } = await apiClient.get<Match>(`/matches/${id}`)
  return data
}

export interface CreateMatchInput {
  date: string
  kickOffTime?: string
  opponent: string
  homeAway: MatchHomeAway
  competition?: string
  venue?: string
  surface?: string
  source?: MatchSource
  fffMatchId?: string
}

export async function createMatch(input: CreateMatchInput): Promise<Match> {
  const { data } = await apiClient.post<Match>('/matches', input)
  return data
}

export interface UpdateMatchInput {
  date?: string
  kickOffTime?: string
  opponent?: string
  homeAway?: MatchHomeAway
  competition?: string
  venue?: string
  surface?: string
  scoreHome?: number
  scoreAway?: number
  status?: MatchStatus
  resultConfirmed?: boolean
}

export async function updateMatch(id: string, input: UpdateMatchInput): Promise<Match> {
  const { data } = await apiClient.patch<Match>(`/matches/${id}`, input)
  return data
}

export async function deleteMatch(id: string): Promise<void> {
  await apiClient.delete(`/matches/${id}`)
}

export async function fetchComposition(matchId: string): Promise<MatchComposition[]> {
  const { data } = await apiClient.get<MatchComposition[]>(`/matches/${matchId}/composition`)
  return data
}

export interface CompositionEntryInput {
  id?: string
  userId?: string
  guestFirstName?: string
  guestLastName?: string
  isStarter: boolean
  isSpectator?: boolean
  position?: PlayerPosition
  shirtNumber?: number
  formationX?: number
  formationY?: number
  /** Exact position of the formation slot ("DG", "MDF", "BU"...) — starters only. */
  slotCode?: string
  note?: string
}

export async function setComposition(
  matchId: string,
  entries: CompositionEntryInput[],
): Promise<MatchComposition[]> {
  const { data } = await apiClient.post<MatchComposition[]>(`/matches/${matchId}/composition`, {
    entries,
  })
  return data
}

export async function linkCompositionGuest(
  matchId: string,
  compositionId: string,
  userId: string,
): Promise<MatchComposition> {
  const { data } = await apiClient.patch<MatchComposition>(
    `/matches/${matchId}/composition/${compositionId}/link`,
    { userId },
  )
  return data
}

export async function fetchEvents(matchId: string): Promise<MatchEvent[]> {
  const { data } = await apiClient.get<MatchEvent[]>(`/matches/${matchId}/events`)
  return data
}

export interface CreateEventInput {
  type: MatchEventType
  userId?: string
  scorerName?: string
  assistUserId?: string
  assistName?: string
  minute?: number
  goalType?: GoalType
}

export async function addEvent(matchId: string, input: CreateEventInput): Promise<MatchEvent> {
  const { data } = await apiClient.post<MatchEvent>(`/matches/${matchId}/events`, input)
  return data
}

export async function deleteEvent(matchId: string, eventId: string): Promise<void> {
  await apiClient.delete(`/matches/${matchId}/events/${eventId}`)
}

/** Minute only, added after the fact — see the backend's UpdateMatchEventDto. */
export async function updateEventMinute(
  matchId: string,
  eventId: string,
  minute: number | null,
): Promise<MatchEvent> {
  const { data } = await apiClient.patch<MatchEvent>(`/matches/${matchId}/events/${eventId}`, { minute })
  return data
}

export async function fetchMyRatings(matchId: string): Promise<PlayerRating[]> {
  const { data } = await apiClient.get<PlayerRating[]>(`/matches/${matchId}/ratings/me`)
  return data
}

export async function ratePlayer(
  matchId: string,
  ratedUserId: string,
  rating: number,
): Promise<PlayerRating> {
  const { data } = await apiClient.post<PlayerRating>(`/matches/${matchId}/ratings`, {
    ratedUserId,
    rating,
  })
  return data
}

export interface RatingsSubmissionState {
  submitted: boolean
  /** Composition entry ids (besides the rater) not yet rated by them — covers a first-time
   * visit as well as a teammate added to the composition after they already validated once. */
  pendingCompositionIds: string[]
}

export async function fetchRatingsSubmitted(matchId: string): Promise<RatingsSubmissionState> {
  const { data } = await apiClient.get<RatingsSubmissionState>(
    `/matches/${matchId}/ratings/submitted`,
  )
  return data
}

export async function submitRatings(
  matchId: string,
  ratings: { ratedUserId?: string; ratedGuestId?: string; rating: number }[],
): Promise<PlayerRating[]> {
  const { data } = await apiClient.post<PlayerRating[]>(`/matches/${matchId}/ratings/submit`, {
    ratings,
  })
  return data
}

export async function fetchMatchAttendance(matchId: string): Promise<MatchAttendance[]> {
  const { data } = await apiClient.get<MatchAttendance[]>(`/matches/${matchId}/attendance`)
  return data
}

/** Coach-only — declares a real, licensed player with no app account as present. See
 * MatchAttendance.guestFirstName's own doc comment for how this differs from the friendly-
 * match "+1" guest. */
export async function addMatchGuest(
  matchId: string,
  guest: { firstName: string; lastName?: string; position?: PlayerSubPosition },
): Promise<MatchAttendance> {
  const { data } = await apiClient.post<MatchAttendance>(`/matches/${matchId}/attendance/guest`, guest)
  return data
}

export async function setMyMatchAttendance(
  matchId: string,
  status: AttendanceStatus,
  guests?: { firstName: string; lastName?: string }[],
): Promise<MatchAttendance> {
  const { data } = await apiClient.put<MatchAttendance>(`/matches/${matchId}/attendance`, {
    status,
    guests,
  })
  return data
}

export async function fetchRatingsSummary(matchId: string): Promise<RatingSummaryEntry[]> {
  const { data } = await apiClient.get<RatingSummaryEntry[]>(`/matches/${matchId}/ratings/summary`)
  return data
}

export async function fetchMotm(matchId: string): Promise<MotmResponse> {
  const { data } = await apiClient.get<MotmResponse>(`/matches/${matchId}/motm`)
  return data
}

export async function voteMotm(matchId: string, votedForId: string): Promise<void> {
  await apiClient.put(`/matches/${matchId}/motm`, { votedForId })
}

export async function fetchDefenseBoss(matchId: string): Promise<DefenseBossResponse> {
  const { data } = await apiClient.get<DefenseBossResponse>(`/matches/${matchId}/defense-boss`)
  return data
}

/** Omit votedForId entirely for a "vote blanc" (deliberate abstention). */
export async function voteDefenseBoss(matchId: string, votedForId?: string): Promise<void> {
  await apiClient.put(`/matches/${matchId}/defense-boss`, { votedForId })
}

export async function setMatchConvocation(
  matchId: string,
  calledUserIds: string[],
): Promise<MatchAttendance[]> {
  const { data } = await apiClient.put<MatchAttendance[]>(`/matches/${matchId}/convocation`, {
    calledUserIds,
  })
  return data
}

export async function fetchMatchLineup(matchId: string): Promise<MatchLineup> {
  const { data } = await apiClient.get<MatchLineup>(`/matches/${matchId}/lineup`)
  return data
}

export async function saveMatchLineup(
  matchId: string,
  lineup: { formation: string; slots: string[]; validate: boolean },
): Promise<MatchLineup> {
  const { data } = await apiClient.put<MatchLineup>(`/matches/${matchId}/lineup`, lineup)
  return data
}
