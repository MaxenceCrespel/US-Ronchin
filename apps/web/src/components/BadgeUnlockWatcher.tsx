import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useAuthStore } from '@/lib/auth-store'
import { useOnboardingUiStore } from '@/lib/onboarding-store'
import { useWizardBusyStore } from '@/lib/wizard-busy-store'
import { hasNeverSeenBadges, loadSeenBadges, saveSeenBadges, seenBadgeKey } from '@/lib/badge-seen'
import { BadgePackReveal, type BadgeReveal } from '@/components/BadgePackReveal'
import type { BadgeCard } from '@/lib/types'
import { badgeCardKey, fetchMyBadges } from '@/features/badges/api'

const POLL_INTERVAL_MS = 60_000

/** Every earned badge of the card, keyed like the seen map, with its number of tiers reached. */
function earnedTiers(card: BadgeCard): { id: string; tiers: number; reveal: BadgeReveal; tierIndex: number }[] {
  return card.badges
    .filter((b) => b.earned)
    .map((b) => ({
      id: seenBadgeKey(b.key, b.scope === 'SEASON' ? card.season : ''),
      tiers: b.tierIndex + 1,
      tierIndex: b.tierIndex,
      reveal: {
        key: b.key,
        rarity: b.rarity,
        title: b.title,
        emoji: b.emoji,
        description: b.description,
        tierIndex: b.tierIndex,
        tierCount: b.tiers.length,
      },
    }))
}

/** Mounted once at the app root — surfaces newly-earned badges and tier upgrades as a
 * pack-opening reveal no matter which page the player is on, not just on the Badges page. */
export function BadgeUnlockWatcher() {
  const user = useAuthStore((s) => s.user)
  const tourActive = useOnboardingUiStore((s) => s.active)
  const wizardBusy = useWizardBusyStore((s) => s.busy)
  const [queue, setQueue] = useState<(BadgeReveal & { id: string; tiers: number })[]>([])
  const queuedRef = useRef<Record<string, number>>({})

  const badgesQuery = useQuery({
    queryKey: badgeCardKey(user?.id ?? ''),
    queryFn: () => fetchMyBadges(),
    enabled: !!user && !tourActive,
    refetchInterval: POLL_INTERVAL_MS,
    refetchOnWindowFocus: true,
  })

  useEffect(() => {
    // The query cache may briefly hold the tour's demo badges (same key) — never diff
    // or celebrate against those, and never record them as "seen".
    if (!user || !badgesQuery.data || tourActive) return
    const card = badgesQuery.data
    const earned = earnedTiers(card)

    // Only skip the diff when this device has literally never recorded a badge
    // state for this user — every other load (including page reloads) must
    // compare against the persisted "seen" set, or newly-earned badges get
    // silently swallowed on the next refresh instead of being celebrated.
    if (hasNeverSeenBadges(user.id)) {
      saveSeenBadges(user.id, Object.fromEntries(earned.map((e) => [e.id, e.tiers])))
      return
    }

    // "Seen" is only recorded once the reveal has actually been played through (see
    // handleDone) — recording it here, at detection time, meant a reveal that couldn't be
    // tapped (or an app closed mid-reveal) still marked the badge as celebrated, so it
    // never replayed. queuedRef keeps the 60s poll from re-queuing what's already waiting.
    const seen = loadSeenBadges(user.id)
    const moved = earned.filter((e) => e.tiers > Math.max(seen[e.id] ?? 0, queuedRef.current[e.id] ?? 0))
    if (moved.length > 0) {
      for (const e of moved) queuedRef.current[e.id] = e.tiers
      setQueue((prev) => [
        ...prev,
        ...moved.map((e) => {
          const badge = card.badges.find((b) => b.key === e.reveal.key)!
          const seenTiers = seen[e.id] ?? 0
          const before = seenTiers > 0 ? badge.tiers[seenTiers - 1] : undefined
          return {
            ...e.reveal,
            id: e.id,
            tiers: e.tiers,
            previous: before
              ? { tierIndex: seenTiers - 1, title: before.title, emoji: before.emoji, rarity: before.rarity }
              : null,
          }
        }),
      ])
    }
  }, [badgesQuery.data, user, tourActive])

  // Still detect and queue while the coach is mid-wizard (configuring a match) — just don't
  // take over the screen until they're done with it. See wizard-busy-store's own doc comment.
  if (queue.length === 0 || wizardBusy) return null

  const handleDone = () => {
    if (user) {
      saveSeenBadges(user.id, {
        ...loadSeenBadges(user.id),
        ...Object.fromEntries(queue.map((b) => [b.id, b.tiers])),
      })
    }
    queuedRef.current = {}
    setQueue([])
  }

  return <BadgePackReveal queue={queue} onDone={handleDone} />
}
