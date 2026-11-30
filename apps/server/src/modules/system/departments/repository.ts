import {
  DEPARTMENT_STATUS_ENABLED,
  type DepartmentCreateInput,
  type DepartmentListQuery,
  type DepartmentSummary,
  type DepartmentTreeOptionsQuery,
  type DepartmentUpdateInput,
} from '@rev30/contracts'
import { and, asc, count, desc, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm'
import { makePgArray } from 'drizzle-orm/pg-core'
import type { Db, DbReader } from '../../../db'
import { systemDepartments, systemUserDepartments } from '../../../db/schema'
import {
  DepartmentDeleteConflictError,
  DepartmentInvalidParentError,
  DepartmentMoveConflictError,
} from './errors'
import type { DepartmentRow, DepartmentTreeOptionEntry } from './mapper'

const departmentTreeOptionColumns = {
  id: systemDepartments.id,
  parentId: systemDepartments.parentId,
  name: systemDepartments.name,
  code: systemDepartments.code,
  status: systemDepartments.status,
} satisfies Record<keyof DepartmentTreeOptionEntry, unknown>

function departmentTreeOptionFilter(includeIds: string[]) {
  const { id, parentId, deletedAt, status } = systemDepartments
  const notDeleted = isNull(deletedAt)
  const enabled = eq(status, DEPARTMENT_STATUS_ENABLED)
  if (includeIds.length === 0) return and(notDeleted, enabled)

  const included = sql`${id} IN (
    WITH RECURSIVE included_departments(id, parent_id) AS (
      SELECT ${id}, ${parentId} FROM ${systemDepartments}
      WHERE ${notDeleted} AND ${id} = ANY(${makePgArray(includeIds)}::uuid[])
      UNION
      SELECT ${id}, ${parentId} FROM ${systemDepartments}
      JOIN included_departments ON ${id} = included_departments.parent_id
      WHERE ${notDeleted}
    )
    SELECT id FROM included_departments
  )`

  return and(notDeleted, or(enabled, included))
}

function departmentSortOrder() {
  return [
    asc(systemDepartments.sortOrder),
    desc(systemDepartments.createdAt),
    desc(systemDepartments.id),
  ] as const
}

async function hasActiveChildren(executor: DbReader, id: string) {
  const rows = await executor
    .select({ id: systemDepartments.id })
    .from(systemDepartments)
    .where(and(eq(systemDepartments.parentId, id), isNull(systemDepartments.deletedAt)))
    .limit(1)

  return rows.length > 0
}

async function hasUsers(executor: DbReader, id: string) {
  const rows = await executor
    .select({ userId: systemUserDepartments.userId })
    .from(systemUserDepartments)
    .where(eq(systemUserDepartments.departmentId, id))
    .limit(1)

  return rows.length > 0
}

export async function lockActiveDepartmentsByIds(executor: DbReader, ids: string[]) {
  const rows: DepartmentRow[] = []
  const sortedIds = [...new Set(ids)].sort()

  for (const id of sortedIds) {
    const [row] = await executor
      .select()
      .from(systemDepartments)
      .where(and(eq(systemDepartments.id, id), isNull(systemDepartments.deletedAt)))
      .limit(1)
      .for('update')

    if (row) {
      rows.push(row)
    }
  }

  return rows
}

export async function findDepartmentSummariesByUserIds(executor: DbReader, userIds: string[]) {
  const summariesByUserId = new Map<string, DepartmentSummary[]>()

  if (userIds.length === 0) {
    return summariesByUserId
  }

  const rows = await executor
    .select({
      userId: systemUserDepartments.userId,
      departmentId: systemDepartments.id,
      departmentName: systemDepartments.name,
      departmentCode: systemDepartments.code,
    })
    .from(systemUserDepartments)
    .innerJoin(systemDepartments, eq(systemDepartments.id, systemUserDepartments.departmentId))
    .where(and(inArray(systemUserDepartments.userId, userIds), isNull(systemDepartments.deletedAt)))
    .orderBy(...departmentSortOrder())

  for (const row of rows) {
    const existingSummaries = summariesByUserId.get(row.userId) ?? []
    existingSummaries.push({
      id: row.departmentId,
      name: row.departmentName,
      code: row.departmentCode,
    })
    summariesByUserId.set(row.userId, existingSummaries)
  }

  return summariesByUserId
}

export async function findDepartmentSummariesByUserId(executor: DbReader, userId: string) {
  const summariesByUserId = await findDepartmentSummariesByUserIds(executor, [userId])

  return summariesByUserId.get(userId) ?? []
}

async function lockActiveDepartmentById(executor: DbReader, id: string) {
  const rows = await lockActiveDepartmentsByIds(executor, [id])

  return rows[0]
}

async function findActiveDepartmentParentChain(executor: DbReader, parentId: string) {
  const rows: DepartmentRow[] = []
  const visitedIds = new Set<string>()
  let currentId: string | null = parentId

  while (currentId && !visitedIds.has(currentId)) {
    visitedIds.add(currentId)

    const [row] = await executor
      .select()
      .from(systemDepartments)
      .where(and(eq(systemDepartments.id, currentId), isNull(systemDepartments.deletedAt)))
      .limit(1)

    if (!row) {
      break
    }

    rows.push(row)
    currentId = row.parentId
  }

  return rows
}

async function lockDepartmentForUpdate(
  executor: DbReader,
  id: string,
  parentId: string | null | undefined,
) {
  const candidateParentRows =
    parentId === undefined || parentId === null
      ? []
      : await findActiveDepartmentParentChain(executor, parentId)
  const lockedRows = await lockActiveDepartmentsByIds(executor, [
    id,
    ...candidateParentRows.map((row) => row.id),
  ])
  const rowsById = new Map(lockedRows.map((row) => [row.id, row]))
  const department = rowsById.get(id)

  if (!department || parentId === undefined || parentId === null) {
    return department
  }

  if (!rowsById.has(parentId)) {
    throw new DepartmentInvalidParentError()
  }

  for (const candidateParent of candidateParentRows) {
    const lockedParent = rowsById.get(candidateParent.id)

    if (!lockedParent || lockedParent.parentId !== candidateParent.parentId) {
      throw new DepartmentMoveConflictError()
    }
  }

  const visitedIds = new Set<string>()
  let currentId: string | null = parentId

  while (currentId) {
    if (currentId === id || visitedIds.has(currentId)) {
      throw new DepartmentMoveConflictError()
    }

    visitedIds.add(currentId)

    const current = rowsById.get(currentId)

    if (!current) {
      break
    }

    currentId = current.parentId
  }

  return department
}

export function createDepartmentRepository(database: Db) {
  return {
    async list(query: DepartmentListQuery) {
      const { page, pageSize, keyword, status, parentId } = query
      const keywordFilter = keyword ? `%${keyword}%` : undefined
      const filters = [
        isNull(systemDepartments.deletedAt),
        status === undefined ? undefined : eq(systemDepartments.status, status),
        parentId === undefined ? undefined : eq(systemDepartments.parentId, parentId),
        keywordFilter
          ? or(
              ilike(systemDepartments.name, keywordFilter),
              ilike(systemDepartments.code, keywordFilter),
            )
          : undefined,
      ]
      const where = and(...filters)

      const [list, totalRows] = await Promise.all([
        database
          .select()
          .from(systemDepartments)
          .where(where)
          .orderBy(...departmentSortOrder())
          .limit(pageSize)
          .offset((page - 1) * pageSize),
        database
          .select({
            total: count(),
          })
          .from(systemDepartments)
          .where(where),
      ])

      return {
        list,
        total: totalRows[0]?.total ?? 0,
        page,
        pageSize,
      }
    },

    async findActiveById(id: string) {
      const rows = await database
        .select()
        .from(systemDepartments)
        .where(and(eq(systemDepartments.id, id), isNull(systemDepartments.deletedAt)))
        .limit(1)

      return rows[0]
    },

    async findActiveByIds(ids: string[]) {
      if (ids.length === 0) {
        return []
      }

      return await database
        .select()
        .from(systemDepartments)
        .where(and(inArray(systemDepartments.id, ids), isNull(systemDepartments.deletedAt)))
    },

    async findActiveChildren(parentId: string) {
      return await database
        .select()
        .from(systemDepartments)
        .where(and(eq(systemDepartments.parentId, parentId), isNull(systemDepartments.deletedAt)))
        .orderBy(...departmentSortOrder())
    },

    async listTreeRows() {
      return await database
        .select()
        .from(systemDepartments)
        .where(isNull(systemDepartments.deletedAt))
        .orderBy(...departmentSortOrder())
    },

    async treeOptions({ includeIds }: DepartmentTreeOptionsQuery) {
      return await database
        .select(departmentTreeOptionColumns)
        .from(systemDepartments)
        .where(departmentTreeOptionFilter(includeIds))
        .orderBy(...departmentSortOrder())
    },

    async create(input: DepartmentCreateInput) {
      return await database.transaction(async (tx) => {
        if (input.parentId !== null && !(await lockActiveDepartmentById(tx, input.parentId))) {
          throw new DepartmentInvalidParentError()
        }

        const [created] = await tx.insert(systemDepartments).values(input).returning()

        if (!created) {
          throw new Error('创建部门失败')
        }

        return created
      })
    },

    async update(id: string, input: DepartmentUpdateInput) {
      return await database.transaction(async (tx) => {
        const department = await lockDepartmentForUpdate(tx, id, input.parentId)

        if (!department) {
          return undefined
        }

        const [updated] = await tx
          .update(systemDepartments)
          .set(input)
          .where(and(eq(systemDepartments.id, id), isNull(systemDepartments.deletedAt)))
          .returning()

        return updated
      })
    },

    async softDelete(id: string) {
      const now = new Date()

      return await database.transaction(async (tx) => {
        const department = await lockActiveDepartmentById(tx, id)

        if (!department) {
          return undefined
        }

        if (await hasActiveChildren(tx, id)) {
          throw new DepartmentDeleteConflictError('部门存在子部门，不能删除')
        }

        if (await hasUsers(tx, id)) {
          throw new DepartmentDeleteConflictError('部门存在关联用户，不能删除')
        }

        const [deleted] = await tx
          .update(systemDepartments)
          .set({
            deletedAt: now,
            updatedAt: now,
          })
          .where(and(eq(systemDepartments.id, id), isNull(systemDepartments.deletedAt)))
          .returning()

        return deleted
      })
    },
  }
}
