import {
  RESOURCE_OPEN_TARGET_BLANK,
  RESOURCE_OPEN_TARGET_SELF,
  RESOURCE_STATUS_ENABLED,
  RESOURCE_TYPE_ACTION,
  RESOURCE_TYPE_DIRECTORY,
  RESOURCE_TYPE_EXTERNAL,
  RESOURCE_TYPE_MENU,
  type Resource,
  type ResourceCreateInput,
  type ResourceListQuery,
  type ResourceTreeOptionsQuery,
  type ResourceUpdateInput,
  resourceExternalUrlSchema,
} from '@rev30/contracts'
import { and, asc, count, desc, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm'
import { makePgArray } from 'drizzle-orm/pg-core'
import type { Db, DbExecutor, DbReader } from '../../../db'
import { systemRoleResources, systemResources } from '../../../db/schema'
import type { UserAccess } from '../../auth/access'
import {
  ResourceDeleteConflictError,
  ResourceInvalidParentError,
  ResourceInvalidTypeFieldsError,
  ResourceMoveConflictError,
  ResourceMutationForbiddenError,
  ResourceRoleAuthorizationConflictError,
} from './errors'
import type { ResourceRow, ResourceTreeOptionEntry } from './mapper'

const resourceTreeOptionColumns = {
  id: systemResources.id,
  parentId: systemResources.parentId,
  type: systemResources.type,
  name: systemResources.name,
  code: systemResources.code,
  status: systemResources.status,
} satisfies Record<keyof ResourceTreeOptionEntry, unknown>

function resourceAncestryFilter(resourceIds: string[]) {
  const { id, parentId, deletedAt } = systemResources
  const notDeleted = isNull(deletedAt)

  return sql`${id} IN (
    WITH RECURSIVE included_resources(id, parent_id) AS (
      SELECT ${id}, ${parentId} FROM ${systemResources}
      WHERE ${notDeleted} AND ${id} = ANY(${makePgArray(resourceIds)}::uuid[])
      UNION
      SELECT ${id}, ${parentId} FROM ${systemResources}
      JOIN included_resources ON ${id} = included_resources.parent_id
      WHERE ${notDeleted}
    )
    SELECT id FROM included_resources
  )`
}

function resourceTreeOptionFilter(includeIds: string[]) {
  const notDeleted = isNull(systemResources.deletedAt)
  const enabled = eq(systemResources.status, RESOURCE_STATUS_ENABLED)
  if (includeIds.length === 0) return and(notDeleted, enabled)

  return and(notDeleted, or(enabled, resourceAncestryFilter(includeIds)))
}

function resourceSortOrder() {
  return [
    asc(systemResources.sortOrder),
    desc(systemResources.createdAt),
    desc(systemResources.id),
  ] as const
}

export async function lockResourceTree(executor: DbExecutor) {
  // Resource topology and role grants share this transaction-scoped lock before any row locks.
  await executor.execute(sql`SELECT pg_advisory_xact_lock(hashtext('resource-tree'))`)
}

async function assertMutationTargetsInScope(
  executor: DbReader,
  resourceId: string | null,
  access: UserAccess,
  newParentId?: string | null,
) {
  if (access.isAdmin) return
  if (resourceId === null) {
    throw new ResourceMutationForbiddenError('access-scope')
  }

  const { id, parentId, code, deletedAt } = systemResources
  const ids = newParentId ? [resourceId, newParentId] : [resourceId]
  const rows = await executor
    .select({ id, parentId, code })
    .from(systemResources)
    .where(and(inArray(id, ids), isNull(deletedAt)))
  const resource = rows.find((row) => row.id === resourceId)
  if (!resource) return

  const moving = newParentId !== undefined && newParentId !== resource.parentId
  const targets = moving ? rows : [resource]
  if (
    (moving && newParentId === null) ||
    targets.some((row) => !access.accessCodes.includes(row.code))
  ) {
    throw new ResourceMutationForbiddenError('access-scope')
  }
}

// The tree lock keeps the checked subtree stable through the write.
async function findResourceInScope(executor: DbReader, resourceId: string, access: UserAccess) {
  const { id, parentId, code, deletedAt } = systemResources
  const notDeleted = isNull(deletedAt)
  const outsideScope = access.isAdmin
    ? sql<boolean>`false`
    : sql<boolean>`EXISTS (
        WITH RECURSIVE subtree(resource_id, resource_code) AS (
          SELECT ${id}, ${code} FROM ${systemResources}
          WHERE ${id} = ${resourceId} AND ${notDeleted}
          UNION
          SELECT ${id}, ${code} FROM ${systemResources}
          JOIN subtree ON ${parentId} = subtree.resource_id
          WHERE ${notDeleted}
        )
        SELECT 1 FROM subtree WHERE resource_code <> ALL(${makePgArray(access.accessCodes)}::text[])
      )`
  const [row] = await executor
    .select({ resource: systemResources, outsideScope })
    .from(systemResources)
    .where(and(eq(id, resourceId), notDeleted))

  if (row?.outsideScope) {
    throw new ResourceMutationForbiddenError('access-scope')
  }

  return row?.resource
}

async function assertResourceParentInScope(
  executor: DbReader,
  parentId: string | null,
  access: UserAccess,
) {
  if (parentId === null) {
    if (!access.isAdmin) {
      throw new ResourceMutationForbiddenError('access-scope')
    }
  } else if (!(await findResourceInScope(executor, parentId, access))) {
    throw new ResourceInvalidParentError()
  }
}

async function hasActiveChildren(executor: DbReader, id: string) {
  const rows = await executor
    .select({ id: systemResources.id })
    .from(systemResources)
    .where(and(eq(systemResources.parentId, id), isNull(systemResources.deletedAt)))
    .limit(1)

  return rows.length > 0
}

async function hasRoleAuthorizations(executor: DbReader, id: string) {
  const rows = await executor
    .select({ roleId: systemRoleResources.roleId })
    .from(systemRoleResources)
    .where(eq(systemRoleResources.resourceId, id))
    .limit(1)

  return rows.length > 0
}

function normalizeExternalUrl(externalUrl: string) {
  const normalizedExternalUrl = externalUrl.trim()
  const urlResult = resourceExternalUrlSchema.safeParse(normalizedExternalUrl)

  if (!urlResult.success) {
    throw new ResourceInvalidTypeFieldsError('外链地址无效', 'externalUrl')
  }

  return normalizedExternalUrl
}

function normalizeCreateTypeFields(input: ResourceCreateInput): ResourceCreateInput {
  const next: ResourceCreateInput = { ...input }

  if (input.type === RESOURCE_TYPE_MENU) {
    if (input.path === null) {
      throw new ResourceInvalidTypeFieldsError('内部菜单路径不能为空', 'path')
    }

    next.path = input.path
    next.externalUrl = null
    next.openTarget = input.openTarget ?? RESOURCE_OPEN_TARGET_SELF
  }

  if (input.type === RESOURCE_TYPE_EXTERNAL) {
    if (input.externalUrl === null) {
      throw new ResourceInvalidTypeFieldsError('外链地址不能为空', 'externalUrl')
    }

    next.path = null
    next.externalUrl = normalizeExternalUrl(input.externalUrl)
    next.openTarget = input.openTarget ?? RESOURCE_OPEN_TARGET_BLANK
  }

  if (input.type === RESOURCE_TYPE_DIRECTORY || input.type === RESOURCE_TYPE_ACTION) {
    next.path = null
    next.externalUrl = null
    next.openTarget = RESOURCE_OPEN_TARGET_SELF
  }

  return next
}

function normalizeUpdateTypeFields(
  input: ResourceUpdateInput,
  existing: ResourceRow,
): ResourceUpdateInput {
  const type = input.type ?? (existing.type as Resource['type'])
  const existingType = existing.type as Resource['type']
  const next: ResourceUpdateInput = { ...input }
  const path = input.path !== undefined ? input.path : existing.path
  const externalUrl = input.externalUrl !== undefined ? input.externalUrl : existing.externalUrl

  if (type === RESOURCE_TYPE_MENU) {
    if (path === null) {
      throw new ResourceInvalidTypeFieldsError('内部菜单路径不能为空', 'path')
    }

    next.path = path
    next.externalUrl = null

    if (input.openTarget !== undefined) {
      next.openTarget = input.openTarget
    } else if (existingType !== RESOURCE_TYPE_MENU) {
      next.openTarget = RESOURCE_OPEN_TARGET_SELF
    }
  }

  if (type === RESOURCE_TYPE_EXTERNAL) {
    if (externalUrl === null) {
      throw new ResourceInvalidTypeFieldsError('外链地址不能为空', 'externalUrl')
    }

    next.path = null
    next.externalUrl = normalizeExternalUrl(externalUrl)

    if (input.openTarget !== undefined) {
      next.openTarget = input.openTarget
    } else if (existingType !== RESOURCE_TYPE_EXTERNAL) {
      next.openTarget = RESOURCE_OPEN_TARGET_BLANK
    }
  }

  if (type === RESOURCE_TYPE_DIRECTORY || type === RESOURCE_TYPE_ACTION) {
    next.path = null
    next.externalUrl = null
    next.openTarget = RESOURCE_OPEN_TARGET_SELF
  }

  return next
}

async function assertValidResourceMove(executor: DbReader, id: string, parentId: string) {
  const ancestors = await executor
    .select({ id: systemResources.id, parentId: systemResources.parentId })
    .from(systemResources)
    .where(resourceAncestryFilter([parentId]))
  const parents = new Map(ancestors.map((row) => [row.id, row.parentId]))
  if (!parents.has(parentId)) {
    throw new ResourceInvalidParentError()
  }

  const visitedIds = new Set([id])
  let currentId: string | null | undefined = parentId
  while (currentId) {
    if (visitedIds.has(currentId)) {
      throw new ResourceMoveConflictError()
    }
    visitedIds.add(currentId)
    currentId = parents.get(currentId)
  }
}

export function createResourceRepository(database: Db) {
  return {
    async list(query: ResourceListQuery) {
      const { page, pageSize, keyword, type, status, parentId } = query
      const keywordFilter = keyword ? `%${keyword}%` : undefined
      const filters = [
        isNull(systemResources.deletedAt),
        type === undefined ? undefined : eq(systemResources.type, type),
        status === undefined ? undefined : eq(systemResources.status, status),
        parentId === undefined ? undefined : eq(systemResources.parentId, parentId),
        keywordFilter
          ? or(
              ilike(systemResources.name, keywordFilter),
              ilike(systemResources.code, keywordFilter),
              ilike(systemResources.path, keywordFilter),
              ilike(systemResources.externalUrl, keywordFilter),
            )
          : undefined,
      ]
      const where = and(...filters)

      const [list, totalRows] = await Promise.all([
        database
          .select()
          .from(systemResources)
          .where(where)
          .orderBy(...resourceSortOrder())
          .limit(pageSize)
          .offset((page - 1) * pageSize),
        database
          .select({
            total: count(),
          })
          .from(systemResources)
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
        .from(systemResources)
        .where(and(eq(systemResources.id, id), isNull(systemResources.deletedAt)))
        .limit(1)

      return rows[0]
    },

    async findActiveByIds(ids: string[]) {
      if (ids.length === 0) {
        return []
      }

      return await database
        .select()
        .from(systemResources)
        .where(and(inArray(systemResources.id, ids), isNull(systemResources.deletedAt)))
    },

    async listTreeRows() {
      return await database
        .select()
        .from(systemResources)
        .where(isNull(systemResources.deletedAt))
        .orderBy(...resourceSortOrder())
    },

    async treeOptions({ includeIds }: ResourceTreeOptionsQuery) {
      return await database
        .select(resourceTreeOptionColumns)
        .from(systemResources)
        .where(resourceTreeOptionFilter(includeIds))
        .orderBy(...resourceSortOrder())
    },

    async create(input: ResourceCreateInput, access: UserAccess) {
      await assertMutationTargetsInScope(database, input.parentId, access)
      return await database.transaction(async (tx) => {
        await lockResourceTree(tx)
        await assertResourceParentInScope(tx, input.parentId, access)

        const normalizedInput = normalizeCreateTypeFields(input)

        const [created] = await tx.insert(systemResources).values(normalizedInput).returning()

        if (!created) {
          throw new Error('创建资源失败')
        }

        return created
      })
    },

    async update(id: string, input: ResourceUpdateInput, access: UserAccess) {
      await assertMutationTargetsInScope(database, id, access, input.parentId)
      return await database.transaction(async (tx) => {
        await lockResourceTree(tx)
        const existing = await findResourceInScope(tx, id, access)

        if (!existing) {
          return undefined
        }

        if (!access.isAdmin && input.code !== undefined && input.code !== existing.code) {
          throw new ResourceMutationForbiddenError('code')
        }

        if (input.parentId) {
          await assertValidResourceMove(tx, existing.id, input.parentId)
        }

        if (input.parentId !== undefined && input.parentId !== existing.parentId) {
          await assertResourceParentInScope(tx, input.parentId, access)
        }

        const normalizedInput = normalizeUpdateTypeFields(input, existing)

        const [updated] = await tx
          .update(systemResources)
          .set(normalizedInput)
          .where(and(eq(systemResources.id, id), isNull(systemResources.deletedAt)))
          .returning()

        return updated
      })
    },

    async softDelete(id: string, access: UserAccess) {
      await assertMutationTargetsInScope(database, id, access)
      const now = new Date()

      return await database.transaction(async (tx) => {
        await lockResourceTree(tx)
        const resource = await findResourceInScope(tx, id, access)

        if (!resource) {
          return undefined
        }

        if (await hasActiveChildren(tx, id)) {
          throw new ResourceDeleteConflictError()
        }

        if (await hasRoleAuthorizations(tx, id)) {
          throw new ResourceRoleAuthorizationConflictError()
        }

        const [deleted] = await tx
          .update(systemResources)
          .set({
            deletedAt: now,
            updatedAt: now,
          })
          .where(and(eq(systemResources.id, id), isNull(systemResources.deletedAt)))
          .returning()

        return deleted
      })
    },
  }
}
