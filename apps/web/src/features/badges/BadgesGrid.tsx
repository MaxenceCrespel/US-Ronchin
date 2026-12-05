import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useAuthStore } from '@/lib/auth-store'
import { cn } from '@/lib/utils'
import type { BadgeCategory, BadgeRarity, BadgeStatus } from '@/lib/types'
import { badgeCardKey, fetchBadgesForUser, fetchMyBadges } from './api'

export const CATEGORY_LABELS: Record<BadgeCategory, string> = {
  GOALS: 'Buts',
  ASSISTS: 'Passes décisives',
  CLEAN_SHEETS: 'Clean sheets',
  POSITIONS: 'Polyvalence',
  RECOGNITION: 'Reconnaissance',
  CONTEXT: 'Contexte',
  ATTENDANCE: 'Assiduité',
  EXPERIENCE: 'Expérience',
  DISCIPLINE: 'Discipline',
  SPECIAL: 'Spécial',
}

export const CATEGORY_ORDER: BadgeCategory[] = [
  'GOALS',
  'ASSISTS',
  'CLEAN_SHEETS',
  'POSITIONS',
  'RECOGNITION',
  'CONTEXT',
  'ATTENDANCE',
  'EXPERIENCE',
  'DISCIPLINE',
  'SPECIAL',
]

/** How the season badges are shown on a card: a few families rather than one heading per
 * category, which left a scatter of one- or two-badge groups. */
const SEASON_FAMILIES: { label: string; categories: BadgeCategory[] }[] = [
  { label: 'Attaque', categories: ['GOALS', 'ASSISTS'] },
  { label: 'Défense', categories: ['CLEAN_SHEETS', 'POSITIONS'] },
  { label: 'Présence', categories: ['ATTENDANCE', 'EXPERIENCE'] },
  { label: 'Reconnaissance', categories: ['RECOGNITION', 'SPECIAL'] },
  { label: 'Discipline', categories: ['DISCIPLINE'] },
  { label: 'Insolites', categories: ['CONTEXT'] },
]

export const RARITY_LABELS: Record<BadgeRarity, string> = {
  COMMON: 'Commun',
  RARE: 'Rare',
  EPIC: 'Épique',
  LEGENDARY: 'Légendaire',
}

/** Rarity drives the visual weight of a badge everywhere — gray/bronze for common,
 * up through a shimmering gold ring for legendary — independent of its category. */
export const RARITY_RING: Record<BadgeRarity, string> = {
  COMMON: 'border-stone-400 bg-stone-100',
  RARE: 'border-sky-500 bg-sky-500/10',
  EPIC: 'border-purple-500 bg-purple-500/10',
  LEGENDARY:
    'border-amber-400 bg-gradient-to-br from-amber-200 via-yellow-100 to-amber-300 shadow-[0_0_16px_rgba(251,191,36,0.55)]',
}

export const RARITY_TEXT: Record<BadgeRarity, string> = {
  COMMON: 'text-stone-500',
  RARE: 'text-sky-600',
  EPIC: 'text-purple-600',
  LEGENDARY: 'text-amber-600',
}

const RARITY_DOT: Record<BadgeRarity, string> = {
  COMMON: 'bg-stone-400',
  RARE: 'bg-sky-500',
  EPIC: 'bg-purple-500',
  LEGENDARY: 'bg-amber-400',
}

/** "2026-2027" → "2026-27". */
const points = (n: number) => `${n} ${n > 1 ? 'pts' : 'pt'}`

function SectionTitle({ title, score }: { title: string; score?: number }) {
  return (
    <h3 className="flex items-baseline gap-2 text-sm font-bold">
      {title}
      {score != null && <span className="text-muted-foreground text-xs font-medium">{points(score)}</span>}
    </h3>
  )
}

export function shortSeason(season: string) {
  const [start, end] = season.split('-')
  return end ? `${start}-${end.slice(2)}` : season
}

function formatNumber(value: number) {
  return value.toLocaleString('fr-FR', { maximumFractionDigits: 2 })
}

function formatEarnedDate(iso: string) {
  return new Date(iso).toLocaleDateString('fr-FR', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })
}

/** Small dots under an evolving badge, one per tier, filled in the tier's rarity once reached. */
function TierPips({ badge }: { badge: BadgeStatus }) {
  if (badge.tiers.length < 2) return null
  return (
    <span className="flex gap-0.5" aria-label={`Palier ${badge.tierIndex + 1} sur ${badge.tiers.length}`}>
      {badge.tiers.map((tier, i) => (
        <span
          key={i}
          className={cn(
            'size-1.5 rounded-full',
            i <= badge.tierIndex ? RARITY_DOT[tier.rarity] : 'bg-muted-foreground/25',
          )}
        />
      ))}
    </span>
  )
}

function BadgeMedal({ badge, onOpen }: { badge: BadgeStatus; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className="flex flex-col items-center gap-1.5 text-center">
      <div
        className={cn(
          'flex size-16 items-center justify-center rounded-full border-2 text-2xl transition-all duration-200 active:scale-95',
          badge.earned
            ? cn(
                RARITY_RING[badge.rarity],
                'animate-pop-in shadow-sm',
                badge.rarity === 'LEGENDARY' && 'animate-legendary-pulse',
              )
            : 'border-dashed border-muted-foreground/25 bg-muted grayscale opacity-45',
        )}
      >
        {badge.emoji}
      </div>
      <TierPips badge={badge} />
      <span className="w-20 text-xs leading-tight font-semibold">{badge.title}</span>
    </button>
  )
}

function BadgeRow({ badges, onOpen }: { badges: BadgeStatus[]; onOpen: (badge: BadgeStatus) => void }) {
  return (
    <div className="flex flex-wrap gap-4">
      {badges.map((badge) => (
        <BadgeMedal key={badge.key} badge={badge} onOpen={() => onOpen(badge)} />
      ))}
    </div>
  )
}

function BadgeFamilies({ badges, onOpen }: { badges: BadgeStatus[]; onOpen: (badge: BadgeStatus) => void }) {
  const families = SEASON_FAMILIES.map((family) => ({
    label: family.label,
    badges: family.categories.flatMap((category) => badges.filter((b) => b.category === category)),
  })).filter((f) => f.badges.length > 0)
  return (
    <div className="flex flex-col gap-5">
      {families.map((family) => (
        <div key={family.label} className="flex flex-col gap-2.5">
          <h4 className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">
            {family.label} · {family.badges.filter((b) => b.earned).length}/{family.badges.length}
          </h4>
          <BadgeRow badges={family.badges} onOpen={onOpen} />
        </div>
      ))}
    </div>
  )
}

/** The tiers of an evolving badge as visible steps — a row of medals joined by a line, the
 * reached ones in their rarity, the current one ringed — doubling as the carousel's navigation. */
function TierSteps({
  badge,
  selected,
  onSelect,
}: {
  badge: BadgeStatus
  selected: number
  onSelect: (index: number) => void
}) {
  return (
    <ol className="flex w-full items-center px-1 py-1.5" aria-label="Paliers">
      {badge.tiers.map((tier, i) => {
        const reached = i <= badge.tierIndex
        return (
          <li key={i} className={cn('flex items-center', i > 0 && 'flex-1')}>
            {i > 0 && (
              <span
                aria-hidden
                className={cn(
                  'mx-1 h-0.5 flex-1 rounded-full',
                  reached ? RARITY_DOT[tier.rarity] : 'bg-muted-foreground/20',
                )}
              />
            )}
            <button
              type="button"
              onClick={() => onSelect(i)}
              aria-label={`${tier.title} — ${RARITY_LABELS[tier.rarity]}${reached ? '' : ', pas encore atteint'}`}
              aria-current={i === selected ? 'step' : undefined}
              className={cn(
                'relative flex shrink-0 items-center justify-center rounded-full border-2 transition-all',
                i === selected ? 'size-11 text-xl' : 'size-9 text-base',
                reached ? RARITY_RING[tier.rarity] : 'border-dashed border-muted-foreground/30 bg-muted',
                i === selected && 'ring-club-blue/40 ring-2 ring-offset-2',
              )}
            >
              <span className={cn(!reached && 'opacity-40 grayscale')}>{tier.emoji}</span>
              {!reached && (
                <span aria-hidden className="absolute -right-1 -bottom-1 text-[10px]">
                  🔒
                </span>
              )}
            </button>
          </li>
        )
      })}
    </ol>
  )
}

/** One tier at a time, swipeable — its medal, name, condition and where the player stands. */
function TierCarousel({ badge }: { badge: BadgeStatus }) {
  const last = badge.tiers.length - 1
  const [selected, setSelected] = useState(Math.max(badge.tierIndex, 0))
  const [direction, setDirection] = useState<'left' | 'right'>('right')
  const [touchX, setTouchX] = useState<number | null>(null)
  const go = (index: number) => {
    const next = Math.min(Math.max(index, 0), last)
    if (next === selected) return
    setDirection(next > selected ? 'right' : 'left')
    setSelected(next)
  }
  const tier = badge.tiers[selected]
  const reached = selected <= badge.tierIndex
  // How far along the player is toward this tier — the badge's live metric against its threshold.
  const current = badge.progress?.current
  const towards =
    !reached && current !== undefined && tier.threshold !== null ? { current, target: tier.threshold } : null

  return (
    <div className="flex w-full flex-col items-center gap-4">
      <TierSteps badge={badge} selected={selected} onSelect={go} />
      <div
        className="flex w-full items-center gap-1"
        onTouchStart={(e) => setTouchX(e.touches[0].clientX)}
        onTouchEnd={(e) => {
          if (touchX === null) return
          const dx = e.changedTouches[0].clientX - touchX
          if (Math.abs(dx) > 40) go(selected + (dx < 0 ? 1 : -1))
          setTouchX(null)
        }}
      >
        <button
          type="button"
          onClick={() => go(selected - 1)}
          disabled={selected === 0}
          aria-label="Palier précédent"
          className="text-muted-foreground hover:text-foreground shrink-0 rounded-full p-1 disabled:invisible"
        >
          <ChevronLeft className="size-5" />
        </button>
        <div
          key={selected}
          className={cn(
            'animate-in fade-in-0 flex min-w-0 flex-1 flex-col items-center gap-1.5 text-center duration-200',
            direction === 'right' ? 'slide-in-from-right-4' : 'slide-in-from-left-4',
          )}
        >
          <div
            className={cn(
              'flex size-20 items-center justify-center rounded-full border-2 text-4xl',
              reached ? RARITY_RING[tier.rarity] : 'border-dashed border-muted-foreground/25 bg-muted',
            )}
          >
            <span className={cn(!reached && 'opacity-50 grayscale')}>{tier.emoji}</span>
          </div>
          <span className={cn('text-xs font-bold tracking-wide uppercase', RARITY_TEXT[tier.rarity])}>
            Palier {selected + 1}/{last + 1} · {RARITY_LABELS[tier.rarity]}
          </span>
          <p className="text-base leading-tight font-semibold">{tier.title}</p>
          <p className="text-muted-foreground text-sm leading-snug">{tier.description}</p>
          {reached ? (
            <p className="text-xs font-medium text-emerald-600">
              ✅ Atteint
              {tier.reachedAt ? ` le ${formatEarnedDate(tier.reachedAt)}` : ''}
            </p>
          ) : towards ? (
            <div className="flex w-full flex-col gap-1 pt-1">
              <div className="bg-muted h-1.5 w-full overflow-hidden rounded-full">
                <div
                  className="bg-club-blue h-full rounded-full transition-all"
                  style={{
                    width: `${Math.min(100, (towards.current / towards.target) * 100)}%`,
                  }}
                />
              </div>
              <p className="text-muted-foreground text-xs font-medium">
                {formatNumber(Math.min(towards.current, towards.target))}/{formatNumber(towards.target)}
              </p>
            </div>
          ) : (
            <p className="text-muted-foreground text-xs">🔒 Pas encore atteint</p>
          )}
        </div>
        <button
          type="button"
          onClick={() => go(selected + 1)}
          disabled={selected === last}
          aria-label="Palier suivant"
          className="text-muted-foreground hover:text-foreground shrink-0 rounded-full p-1 disabled:invisible"
        >
          <ChevronRight className="size-5" />
        </button>
      </div>
    </div>
  )
}

function BadgeDialog({ badge, onClose }: { badge: BadgeStatus | null; onClose: () => void }) {
  const evolving = (badge?.tiers.length ?? 0) > 1
  return (
    <Dialog open={badge !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[85dvh] max-w-xs flex-col">
        {badge && evolving ? (
          <>
            <DialogHeader className="shrink-0 items-center text-center">
              <DialogTitle>{badge.title}</DialogTitle>
              {badge.scope === 'SEASON' && (
                <span className="text-muted-foreground text-xs font-medium">
                  Badge de saison · repart de zéro le 1er août
                </span>
              )}
            </DialogHeader>
            {/* Keyed on the badge so reopening another one starts on its own current tier. */}
            <div className="-mx-2 min-h-0 overflow-y-auto px-2 pb-1">
              <TierCarousel key={badge.key} badge={badge} />
            </div>
          </>
        ) : (
          <>
            <DialogHeader className="shrink-0 items-center text-center">
              <div
                className={cn(
                  'mb-1 flex size-20 items-center justify-center rounded-full border-2 text-4xl',
                  badge?.earned
                    ? RARITY_RING[badge.rarity]
                    : 'border-dashed border-muted-foreground/25 bg-muted grayscale opacity-60',
                )}
              >
                {badge?.emoji}
              </div>
              {badge && (
                <span className={cn('text-xs font-bold tracking-wide uppercase', RARITY_TEXT[badge.rarity])}>
                  {RARITY_LABELS[badge.rarity]}
                  {badge.scope === 'SEASON' && ' · badge de saison'}
                </span>
              )}
              <DialogTitle>{badge?.title}</DialogTitle>
            </DialogHeader>
            {badge && (
              <div className="flex flex-col items-center gap-3 text-center">
                <p className="text-muted-foreground text-sm">{badge.description}</p>
                {badge.progress && (
                  <div className="flex w-full flex-col gap-1">
                    <div className="bg-muted h-1.5 w-full overflow-hidden rounded-full">
                      <div
                        className="bg-club-blue h-full rounded-full transition-all"
                        style={{
                          width: `${Math.min(100, (badge.progress.current / badge.progress.target) * 100)}%`,
                        }}
                      />
                    </div>
                    <p className="text-muted-foreground text-xs font-medium">
                      {formatNumber(Math.min(badge.progress.current, badge.progress.target))}/
                      {formatNumber(badge.progress.target)}
                    </p>
                  </div>
                )}
                {badge.earned ? (
                  <p className="text-xs font-medium text-emerald-600">
                    ✅ Débloqué
                    {badge.earnedAt ? ` le ${formatEarnedDate(badge.earnedAt)}` : ''}
                  </p>
                ) : (
                  <p className="text-muted-foreground text-xs">🔒 Pas encore débloqué</p>
                )}
              </div>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

export function BadgesGrid({ userId }: { userId: string }) {
  const me = useAuthStore((s) => s.user)
  const isMe = me?.id === userId
  const fetchCard = (season?: string) => (isMe ? fetchMyBadges(season) : fetchBadgesForUser(userId, season))
  const [season, setSeason] = useState<string | undefined>(undefined)
  const [activeBadge, setActiveBadge] = useState<BadgeStatus | null>(null)

  // The season in progress always backs the career section; a past season is a second card.
  const currentQuery = useQuery({
    queryKey: badgeCardKey(userId),
    queryFn: () => fetchCard(),
  })
  const current = currentQuery.data
  const viewingPast = !!season && season !== current?.currentSeason
  const pastQuery = useQuery({
    queryKey: badgeCardKey(userId, season),
    queryFn: () => fetchCard(season),
    enabled: viewingPast,
  })
  const seasonCard = viewingPast ? pastQuery.data : current

  const careerBadges = useMemo(() => (current?.badges ?? []).filter((b) => b.scope === 'CAREER'), [current])
  const seasonBadges = useMemo(() => (seasonCard?.badges ?? []).filter((b) => b.scope === 'SEASON'), [seasonCard])
  const allBadges = current?.badges ?? []
  const earnedCount = allBadges.filter((b) => b.earned).length
  const shownSeason = seasonCard?.season ?? current?.currentSeason

  return (
    <Card data-tour="profile-badges">
      <CardHeader>
        <CardTitle>Badges</CardTitle>
        <CardDescription>
          {earnedCount}/{allBadges.length} débloqués — touche un badge pour voir ses paliers
        </CardDescription>
      </CardHeader>
      {current && (
        <CardContent className="flex flex-col gap-6">
          <section className="flex flex-col gap-3">
            <SectionTitle title="Carrière" score={viewingPast ? undefined : current.level.careerScore} />
            <BadgeRow badges={careerBadges} onOpen={setActiveBadge} />
          </section>

          <section className="flex flex-col gap-3 border-t pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SectionTitle
                title={`Saison ${shownSeason ? shortSeason(shownSeason) : ''}`}
                score={seasonCard?.level.seasonScore}
              />
              {current.seasons.length > 1 && (
                <Select value={shownSeason} onValueChange={(value) => setSeason(value)}>
                  <SelectTrigger aria-label="Choisir la saison" className="h-8 w-28 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {current.seasons.map((s) => (
                      <SelectItem key={s} value={s}>
                        {shortSeason(s)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
            {viewingPast && !pastQuery.data ? (
              <p className="text-muted-foreground text-xs">Chargement…</p>
            ) : (
              <BadgeFamilies badges={seasonBadges} onOpen={setActiveBadge} />
            )}
          </section>
        </CardContent>
      )}

      <BadgeDialog badge={activeBadge} onClose={() => setActiveBadge(null)} />
    </Card>
  )
}
