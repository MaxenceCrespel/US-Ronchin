import { apiClient } from '@/lib/api-client'
import type { AccountLevel, BadgeCard, BadgeHolderGroup } from '@/lib/types'

/** Query key of a player's badge card — `season` undefined means the season in progress, the
 * one BadgeUnlockWatcher and the profile use. */
export function badgeCardKey(userId: string, season?: string) {
  return ['badges', userId, season ?? 'current'] as const
}

export async function fetchMyBadges(season?: string): Promise<BadgeCard> {
  const { data } = await apiClient.get<BadgeCard>('/badges/me', { params: season ? { season } : undefined })
  return data
}

/** Admin-only — another player's card. */
export async function fetchBadgesForUser(userId: string, season?: string): Promise<BadgeCard> {
  const { data } = await apiClient.get<BadgeCard>(`/badges/users/${userId}`, {
    params: season ? { season } : undefined,
  })
  return data
}

/** Admin-only — for every badge, who currently holds it and at which tier. */
export async function fetchBadgeHolders(): Promise<BadgeHolderGroup[]> {
  const { data } = await apiClient.get<BadgeHolderGroup[]>('/badges/holders')
  return data
}

/** Admin-only override — grants a tier outright (the player's next one when `tier` is omitted),
 * bypassing the history. */
export async function grantBadge(badgeKey: string, userId: string, tier?: number): Promise<void> {
  await apiClient.post(`/badges/holders/${badgeKey}/grant`, tier === undefined ? { userId } : { userId, tier })
}

/** Admin-only override — removes a badge (every tier) from one player. */
export async function revokeBadge(badgeKey: string, userId: string): Promise<void> {
  await apiClient.delete(`/badges/holders/${badgeKey}/${userId}`)
}

/** Admin-only override — removes a badge from every current holder at once. */
export async function revokeBadgeFromEveryone(badgeKey: string): Promise<{ removedCount: number }> {
  const { data } = await apiClient.delete<{ removedCount: number }>(`/badges/holders/${badgeKey}`)
  return data
}

export async function fetchAccountLevel(userId: string): Promise<AccountLevel> {
  const { data } = await apiClient.get<AccountLevel>(`/badges/users/${userId}/level`)
  return data
}

export async function fetchAllAccountLevels(): Promise<Record<string, AccountLevel>> {
  const { data } = await apiClient.get<Record<string, AccountLevel>>('/badges/levels')
  return data
}
