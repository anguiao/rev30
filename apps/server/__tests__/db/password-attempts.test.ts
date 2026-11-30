import { sql } from 'drizzle-orm'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from 'vitest'
import { defaultMigrationsDir } from '../../src/db/migrate'
import { authPasswordAttemptBuckets } from '../../src/db/schema'
import { dbTest } from '../fixtures/database'

dbTest('preserves a login cooldown when adding password-change limits', async ({ db }) => {
  await db.execute(sql`create schema before_password_limits`)
  await db.execute(sql`set local search_path to before_password_limits`)
  async function applyMigration(name: string) {
    const migration = await readFile(join(defaultMigrationsDir, name, 'migration.sql'), 'utf8')
    for (const statement of migration.split('--> statement-breakpoint')) {
      await db.execute(sql.raw(statement))
    }
  }

  await applyMigration('20260603025407_baseline')
  const identifier = '75c1f1f3-c551-4edc-9b9e-46786112edc8'
  const now = new Date()
  const lockedUntil = new Date(now.getTime() + 60_000)
  await db.execute(sql`
    insert into auth_login_attempt_buckets (username, failed_count, window_started_at, last_failed_at, locked_until)
    values (${identifier}, 5, ${now}, ${now}, ${lockedUntil})
  `)
  await applyMigration('20261130000100_password_attempt_limits')

  await db.insert(authPasswordAttemptBuckets).values({
    operation: 'password_change',
    identifier,
    failedCount: 1,
    windowStartedAt: now,
    lastFailedAt: now,
  })
  const rows = await db
    .select()
    .from(authPasswordAttemptBuckets)
    .orderBy(authPasswordAttemptBuckets.operation)
  expect(rows).toMatchObject([
    {
      operation: 'login',
      identifier,
      failedCount: 5,
      windowStartedAt: now,
      lastFailedAt: now,
      lockedUntil,
    },
    { operation: 'password_change', identifier, failedCount: 1, lockedUntil: null },
  ])
})
