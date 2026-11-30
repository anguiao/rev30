import { subMilliseconds, subSeconds } from '@rev30/utils'
import { and, isNotNull, isNull, lte, or } from 'drizzle-orm'
import type { Db } from '../../db'
import { authPasswordAttemptBuckets, authSessions } from '../../db/schema'
import { readNumberConfigValue } from '../system/configs/values'

export async function cleanupAuthSessions(
  database: Db,
  revokedRetentionMs: number,
): Promise<number> {
  const now = new Date()
  const revokedCutoff = subMilliseconds(now, revokedRetentionMs)
  const deleted = await database
    .delete(authSessions)
    .where(
      or(
        lte(authSessions.expiresAt, now),
        and(isNotNull(authSessions.revokedAt), lte(authSessions.revokedAt, revokedCutoff)),
      ),
    )
    .returning()

  return deleted.length
}

export async function cleanupAuthPasswordAttemptBuckets(
  database: Db,
  retentionMs: number,
): Promise<number> {
  const now = new Date()
  const cutoff = subMilliseconds(now, retentionMs)
  const windowSeconds = await readNumberConfigValue(database, 'auth.loginFailureWindowSeconds')
  const windowCutoff = subSeconds(now, windowSeconds)
  const deleted = await database
    .delete(authPasswordAttemptBuckets)
    .where(
      or(
        and(
          isNull(authPasswordAttemptBuckets.lockedUntil),
          lte(authPasswordAttemptBuckets.windowStartedAt, cutoff),
          lte(authPasswordAttemptBuckets.windowStartedAt, windowCutoff),
        ),
        and(
          isNotNull(authPasswordAttemptBuckets.lockedUntil),
          lte(authPasswordAttemptBuckets.lockedUntil, cutoff),
        ),
      ),
    )
    .returning()

  return deleted.length
}
