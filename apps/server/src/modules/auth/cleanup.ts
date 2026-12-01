import { subMilliseconds, subSeconds } from '@rev30/utils'
import { and, isNotNull, isNull, lte, or } from 'drizzle-orm'
import type { Db } from '../../db'
import { authPasswordAttemptBuckets, authSessions } from '../../db/schema'
import { getDeletedRowCount } from '../../db/utils'
import { readNumberConfigValue } from '../system/configs/values'

export async function cleanupAuthSessions(
  database: Db,
  revokedRetentionMs: number,
): Promise<number> {
  const now = new Date()
  const revokedCutoff = subMilliseconds(now, revokedRetentionMs)
  const result = await database
    .delete(authSessions)
    .where(
      or(
        lte(authSessions.expiresAt, now),
        and(isNotNull(authSessions.revokedAt), lte(authSessions.revokedAt, revokedCutoff)),
      ),
    )

  return getDeletedRowCount(result)
}

export async function cleanupAuthPasswordAttemptBuckets(
  database: Db,
  retentionMs: number,
): Promise<number> {
  const now = new Date()
  const cutoff = subMilliseconds(now, retentionMs)
  const windowSeconds = await readNumberConfigValue(database, 'auth.loginFailureWindowSeconds')
  const windowCutoff = subSeconds(now, windowSeconds)
  const result = await database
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

  return getDeletedRowCount(result)
}
