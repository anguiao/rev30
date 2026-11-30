import { afterEach, describe, expect, vi } from 'vitest'
import { authPasswordAttemptBuckets, systemConfigOverrides } from '../../../src/db/schema'
import {
  AuthInvalidCurrentPasswordError,
  AuthPasswordChangeRateLimitedError,
} from '../../../src/modules/auth/errors'
import { withPasswordAttempt } from '../../../src/modules/auth/password-attempts'
import { dbTest } from '../../fixtures/database'

const key = { operation: 'password_change', identifier: 'reader' } as const
const failure = async () => undefined

afterEach(() => vi.useRealTimers())

describe('password attempt limits', () => {
  dbTest('starts a new failure window at its boundary', async ({ db }) => {
    vi.setSystemTime(new Date('2026-05-14T00:00:00Z'))
    await expect(withPasswordAttempt(db, key, failure)).rejects.toBeInstanceOf(
      AuthInvalidCurrentPasswordError,
    )
    vi.setSystemTime(new Date('2026-05-14T00:01:00Z'))
    await expect(withPasswordAttempt(db, key, failure)).rejects.toBeInstanceOf(
      AuthInvalidCurrentPasswordError,
    )
    expect(await db.select().from(authPasswordAttemptBuckets)).toMatchObject([
      {
        ...key,
        failedCount: 2,
        windowStartedAt: new Date('2026-05-14T00:00:00Z'),
        lastFailedAt: new Date('2026-05-14T00:01:00Z'),
        lockedUntil: null,
      },
    ])

    const nextWindow = new Date('2026-05-14T00:15:00Z')
    vi.setSystemTime(nextWindow)
    await expect(withPasswordAttempt(db, key, failure)).rejects.toBeInstanceOf(
      AuthInvalidCurrentPasswordError,
    )
    expect(await db.select().from(authPasswordAttemptBuckets)).toMatchObject([
      {
        failedCount: 1,
        windowStartedAt: nextWindow,
        lastFailedAt: nextWindow,
        lockedUntil: null,
      },
    ])
  })

  dbTest(
    'honors a cooldown past the end of the counting window and restarts after expiry',
    async ({ db }) => {
      await db
        .insert(systemConfigOverrides)
        .values({ key: 'auth.loginFailureMaxAttempts', value: '2' })
      vi.setSystemTime(new Date('2026-05-14T00:00:00Z'))
      await expect(withPasswordAttempt(db, key, failure)).rejects.toBeInstanceOf(
        AuthInvalidCurrentPasswordError,
      )
      const lastFailure = new Date('2026-05-14T00:01:00Z')
      vi.setSystemTime(lastFailure)
      await expect(withPasswordAttempt(db, key, failure)).rejects.toBeInstanceOf(
        AuthInvalidCurrentPasswordError,
      )
      vi.setSystemTime(new Date('2026-05-14T00:15:00Z'))
      const verify = vi.fn(async () => 'ok')
      await expect(withPasswordAttempt(db, key, verify)).rejects.toBeInstanceOf(
        AuthPasswordChangeRateLimitedError,
      )
      expect(verify).not.toHaveBeenCalled()
      const lockEnd = new Date('2026-05-14T00:16:00Z')
      expect(await db.select().from(authPasswordAttemptBuckets)).toMatchObject([
        {
          failedCount: 2,
          lastFailedAt: lastFailure,
          lockedUntil: lockEnd,
        },
      ])

      vi.setSystemTime(lockEnd)
      await expect(withPasswordAttempt(db, key, failure)).rejects.toBeInstanceOf(
        AuthInvalidCurrentPasswordError,
      )
      expect(await db.select().from(authPasswordAttemptBuckets)).toMatchObject([
        {
          failedCount: 1,
          windowStartedAt: lockEnd,
          lockedUntil: null,
        },
      ])
      await expect(withPasswordAttempt(db, key, verify)).resolves.toBe('ok')
      expect(await db.select().from(authPasswordAttemptBuckets)).toEqual([])
    },
  )
})
