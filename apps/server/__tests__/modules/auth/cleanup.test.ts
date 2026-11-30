import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { authPasswordAttemptBuckets, authSessions } from '../../../src/db/schema'
import {
  cleanupAuthPasswordAttemptBuckets,
  cleanupAuthSessions,
} from '../../../src/modules/auth/cleanup'
import { dbTest } from '../../fixtures/database'
import { createSystemUserFixture } from '../../helpers/system'

const hourMs = 60 * 60 * 1000

describe('auth cleanup', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-09-01T00:00:00.000Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  dbTest(
    'removes expired sessions immediately and revoked sessions at the retention boundary',
    async ({ db: database }) => {
      const now = new Date()
      const userId = randomUUID()

      await createSystemUserFixture(database, {
        id: userId,
        username: `cleanup-user-${userId.slice(0, 8)}`,
        nickname: 'Cleanup User',
        createdAt: now,
        updatedAt: now,
      })

      await database.insert(authSessions).values([
        {
          id: randomUUID(),
          userId,
          refreshTokenHash: 'expired-active',
          expiresAt: now,
          createdAt: now,
          updatedAt: now,
        },
        {
          id: randomUUID(),
          userId,
          refreshTokenHash: 'expired-revoked-recently',
          expiresAt: new Date(now.getTime() - hourMs),
          revokedAt: new Date(now.getTime() - hourMs),
          revocationReason: 'logout',
          createdAt: now,
          updatedAt: now,
        },
        {
          id: randomUUID(),
          userId,
          refreshTokenHash: 'revoked-at-retention',
          expiresAt: new Date(now.getTime() + hourMs),
          revokedAt: new Date(now.getTime() - 24 * hourMs),
          revocationReason: 'logout',
          createdAt: now,
          updatedAt: now,
        },
        {
          id: randomUUID(),
          userId,
          refreshTokenHash: 'revoked-within-retention',
          expiresAt: new Date(now.getTime() + hourMs),
          revokedAt: new Date(now.getTime() - hourMs),
          revocationReason: 'logout',
          createdAt: now,
          updatedAt: now,
        },
        {
          id: randomUUID(),
          userId,
          refreshTokenHash: 'usable',
          expiresAt: new Date(now.getTime() + hourMs),
          createdAt: now,
          updatedAt: now,
        },
      ])

      await expect(cleanupAuthSessions(database, 24 * hourMs)).resolves.toBe(3)
      await expect(
        database
          .select({ refreshTokenHash: authSessions.refreshTokenHash })
          .from(authSessions)
          .where(eq(authSessions.userId, userId))
          .orderBy(authSessions.refreshTokenHash),
      ).resolves.toEqual([
        { refreshTokenHash: 'revoked-within-retention' },
        { refreshTokenHash: 'usable' },
      ])
    },
  )

  dbTest(
    'removes password attempt buckets outside the retention window',
    async ({ db: database }) => {
      const now = new Date()

      await database.insert(authPasswordAttemptBuckets).values([
        {
          operation: 'login',
          identifier: 'expired-open-window',
          failedCount: 1,
          windowStartedAt: new Date(now.getTime() - 25 * hourMs),
          lastFailedAt: new Date(now.getTime() - 25 * hourMs),
          createdAt: now,
          updatedAt: now,
        },
        {
          operation: 'password_change',
          identifier: 'expired-lock',
          failedCount: 5,
          windowStartedAt: new Date(now.getTime() - 48 * hourMs),
          lastFailedAt: new Date(now.getTime() - 48 * hourMs),
          lockedUntil: new Date(now.getTime() - 25 * hourMs),
          createdAt: now,
          updatedAt: now,
        },
        {
          operation: 'login',
          identifier: 'recent-open-window',
          failedCount: 1,
          windowStartedAt: new Date(now.getTime() - hourMs),
          lastFailedAt: new Date(now.getTime() - hourMs),
          createdAt: now,
          updatedAt: now,
        },
        {
          operation: 'password_change',
          identifier: 'recent-lock',
          failedCount: 5,
          windowStartedAt: new Date(now.getTime() - 2 * hourMs),
          lastFailedAt: new Date(now.getTime() - 2 * hourMs),
          lockedUntil: new Date(now.getTime() - hourMs),
          createdAt: now,
          updatedAt: now,
        },
      ])

      await expect(cleanupAuthPasswordAttemptBuckets(database, 24 * hourMs)).resolves.toBe(2)
      await expect(
        database
          .select({ identifier: authPasswordAttemptBuckets.identifier })
          .from(authPasswordAttemptBuckets)
          .orderBy(authPasswordAttemptBuckets.identifier),
      ).resolves.toEqual([{ identifier: 'recent-lock' }, { identifier: 'recent-open-window' }])
    },
  )

  dbTest('keeps active counting windows even with zero retention', async ({ db }) => {
    const now = new Date()
    await db.insert(authPasswordAttemptBuckets).values({
      operation: 'password_change',
      identifier: 'reader',
      failedCount: 1,
      windowStartedAt: now,
      lastFailedAt: now,
    })
    await expect(cleanupAuthPasswordAttemptBuckets(db, 0)).resolves.toBe(0)
  })
})
