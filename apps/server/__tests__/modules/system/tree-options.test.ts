import { expect, vi } from 'vitest'
import { RESOURCE_TYPE_DIRECTORY } from '@rev30/contracts'
import { systemDepartments, systemResources } from '../../../src/db/schema'
import { createDepartmentRepository } from '../../../src/modules/system/departments/repository'
import { createResourceRepository } from '../../../src/modules/system/resources/repository'
import { dbTest } from '../../fixtures/database'

dbTest('loads each options tree in one query with a bounded parameter count', async ({ db }) => {
  const entries = ['engineering', 'operations', 'support'].map((name) => ({
    name,
    code: `tree-options-${name}`,
  }))
  await db.insert(systemDepartments).values(entries)
  await db
    .insert(systemResources)
    .values(entries.map((entry) => ({ ...entry, type: RESOURCE_TYPE_DIRECTORY })))

  const prepare = vi.spyOn(db._.session, 'prepareQuery')
  for (const repository of [createDepartmentRepository(db), createResourceRepository(db)]) {
    prepare.mockClear()
    const options = await repository.treeOptions({ includeIds: [] })
    await repository.treeOptions({ includeIds: options.map((option) => option.id) })

    expect(prepare.mock.calls.map(([query]) => query.params.length)).toEqual([1, 2])
  }
})
