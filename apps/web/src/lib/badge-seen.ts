// v2: one entry per badge and season ("buteur|2026-2027", "motm|"), holding the number of
// tiers reached. A different key from the pre-tier "seen-badges-" one, so the switch to tiered
// badges starts from a fresh baseline instead of replaying every badge as new.
function seenKey(userId: string) {
  return `seen-badges-v2-${userId}`
}

/** Key of one badge in the seen map — season '' for a career badge. */
export function seenBadgeKey(key: string, season: string) {
  return `${key}|${season}`
}

/** True only if this device has never recorded a badge state for this user —
 * the one case where new badges shouldn't be celebrated (nothing to compare against). */
export function hasNeverSeenBadges(userId: string): boolean {
  try {
    return localStorage.getItem(seenKey(userId)) === null
  } catch {
    return true
  }
}

/** Maps seenBadgeKey(...) to the number of tiers last seen on this device — a tier going up
 * re-triggers the unlock celebration, not just the first one. */
export function loadSeenBadges(userId: string): Record<string, number> {
  try {
    const raw = localStorage.getItem(seenKey(userId))
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, number>
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

export function saveSeenBadges(userId: string, tiers: Record<string, number>) {
  try {
    localStorage.setItem(seenKey(userId), JSON.stringify(tiers))
  } catch {
    // localStorage unavailable — badge unlock celebration just won't replay correctly, non-critical.
  }
}
