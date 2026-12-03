import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import { expect } from 'vitest'
import { defaultMigrationsDir } from '../../src/db/migrate'
import { systemResources, systemRoleResources } from '../../src/db/schema'
import { dbTest } from '../fixtures/database'
import { createSystemResourceFixture, createSystemRoleFixture } from '../helpers/system'

dbTest(
  'retires resource write permissions while preserving custom descendants and their grants',
  async ({ db }) => {
    const retiredCodes = [
      'system:resource:create',
      'system:resource:update',
      'system:resource:delete',
    ]
    const activeWritePermissions = () =>
      db
        .select()
        .from(systemResources)
        .where(and(inArray(systemResources.code, retiredCodes), isNull(systemResources.deletedAt)))
    expect(await activeWritePermissions()).toEqual([])

    const root = await createSystemResourceFixture(db, { name: 'Custom directory', code: 'custom' })
    const create = await createSystemResourceFixture(db, {
      name: 'Create',
      code: 'system:resource:create',
      parentId: root.id,
    })
    const edit = await createSystemResourceFixture(db, {
      name: 'Edit',
      code: 'system:resource:update',
      parentId: create.id,
    })
    const child = await createSystemResourceFixture(db, {
      name: 'Custom entry',
      code: 'custom:entry',
      parentId: edit.id,
    })
    const role = await createSystemRoleFixture(db, { name: 'Custom role', code: 'custom-role' })
    await db
      .insert(systemRoleResources)
      .values([root, create, edit, child].map(({ id }) => ({ roleId: role.id, resourceId: id })))

    const migration = await readFile(
      join(
        defaultMigrationsDir,
        '20261203000100_retire_resource_write_permissions',
        'migration.sql',
      ),
      'utf8',
    )
    await db.execute(sql.raw(migration))

    expect(await activeWritePermissions()).toEqual([])
    const [entry] = await db.select().from(systemResources).where(eq(systemResources.id, child.id))
    expect(entry).toMatchObject({ parentId: root.id, deletedAt: null })
    const grants = await db
      .select({ id: systemRoleResources.resourceId })
      .from(systemRoleResources)
      .where(eq(systemRoleResources.roleId, role.id))
    expect(grants.map(({ id }) => id).sort()).toEqual([root.id, child.id].sort())
  },
)
