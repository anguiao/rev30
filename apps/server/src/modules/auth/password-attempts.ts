import { addSeconds, subSeconds } from '@rev30/utils'
import { and, eq, sql } from 'drizzle-orm'
import type { Db, DbExecutor } from '../../db'
import { authPasswordAttemptBuckets } from '../../db/schema'
import { readNumberConfigValue } from '../system/configs/values'
import {
  AuthInvalidCredentialsError,
  AuthInvalidCurrentPasswordError,
  AuthLoginRateLimitedError,
  AuthPasswordChangeRateLimitedError,
} from './errors'

type AttemptBucket = typeof authPasswordAttemptBuckets.$inferSelect
type AttemptKey = Pick<AttemptBucket, 'operation' | 'identifier'>

function matchesAttempt(key: AttemptKey) {
  return and(
    eq(authPasswordAttemptBuckets.operation, key.operation),
    eq(authPasswordAttemptBuckets.identifier, key.identifier),
  )
}

export async function clearPasswordAttempts(tx: DbExecutor, key: AttemptKey) {
  await tx.delete(authPasswordAttemptBuckets).where(matchesAttempt(key))
}

async function recordFailure(
  tx: Db,
  key: AttemptKey,
  bucket: AttemptBucket | undefined,
  now: Date,
) {
  const [maxAttempts, windowSeconds, lockSeconds] = await Promise.all([
    readNumberConfigValue(tx, 'auth.loginFailureMaxAttempts'),
    readNumberConfigValue(tx, 'auth.loginFailureWindowSeconds'),
    readNumberConfigValue(tx, 'auth.loginFailureLockSeconds'),
  ])
  const sameWindow =
    bucket?.lockedUntil === null && bucket.windowStartedAt > subSeconds(now, windowSeconds)
  const failedCount = sameWindow ? bucket.failedCount + 1 : 1
  const failure = {
    failedCount,
    windowStartedAt: sameWindow ? bucket.windowStartedAt : now,
    lastFailedAt: now,
    lockedUntil: failedCount >= maxAttempts ? addSeconds(now, lockSeconds) : null,
  }

  await tx
    .insert(authPasswordAttemptBuckets)
    .values({ ...key, ...failure })
    .onConflictDoUpdate({
      target: [authPasswordAttemptBuckets.operation, authPasswordAttemptBuckets.identifier],
      set: failure,
    })
}

export async function withPasswordAttempt<T>(
  database: Db,
  key: AttemptKey,
  attempt: (tx: Db, now: Date) => Promise<T | undefined>,
  onLimited?: (tx: Db, now: Date) => Promise<void>,
): Promise<T> {
  const result = await database.transaction(async (tx) => {
    // Serialize verification even when this identifier has no failure record yet.
    const lockKey = `auth:password:${key.operation}:${key.identifier}`
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`)
    const [bucket] = await tx.select().from(authPasswordAttemptBuckets).where(matchesAttempt(key))
    const now = new Date()
    if (bucket?.lockedUntil && bucket.lockedUntil > now) {
      await onLimited?.(tx, now)
      return key.operation === 'login'
        ? new AuthLoginRateLimitedError()
        : new AuthPasswordChangeRateLimitedError()
    }

    const verified = await attempt(tx, now)
    if (verified === undefined) {
      await recordFailure(tx, key, bucket, now)
      return key.operation === 'login'
        ? new AuthInvalidCredentialsError()
        : new AuthInvalidCurrentPasswordError()
    }

    if (bucket) await clearPasswordAttempts(tx, key)
    return verified
  })

  // Returning credential failures from the transaction commits the counter and any login log.
  if (result instanceof Error) throw result
  return result
}
