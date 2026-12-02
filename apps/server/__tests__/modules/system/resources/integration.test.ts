import { randomUUID } from 'node:crypto'
import { describe, expect, vi } from 'vitest'
import type { z } from 'zod'
import { Hono } from 'hono'
import { eq, inArray } from 'drizzle-orm'
import {
  RESOURCE_OPEN_TARGET_BLANK,
  RESOURCE_OPEN_TARGET_SELF,
  RESOURCE_STATUS_DISABLED,
  RESOURCE_STATUS_ENABLED,
  RESOURCE_TYPE_ACTION,
  RESOURCE_TYPE_DIRECTORY,
  RESOURCE_TYPE_EXTERNAL,
  RESOURCE_TYPE_MENU,
  resourceCreateSchema,
  type ErrorResponse,
  type Resource,
  type ResourceListResponse,
  type ResourceTreeOptionsResponse,
  type ResourceTreeNode,
} from '@rev30/contracts'
import { systemRoleResources, systemRoles, systemResources } from '../../../../src/db/schema'
import { createProtectedSystemRouteTestApp, createSystemAccessFixture } from '../../../helpers/auth'
import { dbTest, type TestDatabase } from '../../../fixtures/database'
import { createSystemResourceFixture } from '../../../helpers/system'
import { ResourceMutationForbiddenError } from '../../../../src/modules/system/resources/errors'
import { createResourceRepository } from '../../../../src/modules/system/resources/repository'
import { createResourceRoutes } from '../../../../src/modules/system/resources/routes'
import { expectJsonResponse, jsonRequest } from '../../../helpers/http'

async function createTestApp(database: TestDatabase, authHeaders?: Record<string, string>) {
  const headers =
    authHeaders ??
    (
      await createSystemAccessFixture(database, {
        admin: true,
        usernamePrefix: 'resource-routes-admin',
      })
    ).authHeaders

  return createProtectedSystemRouteTestApp(
    database,
    '/api/system/resources',
    createResourceRoutes(database),
    headers,
  )
}

async function createResource(app: Hono, body: z.input<typeof resourceCreateSchema>) {
  const response = await app.request('/api/system/resources', jsonRequest(body, { method: 'POST' }))
  expect(response.status).toBe(201)

  return { body: (await response.json()) as Resource, response }
}

describe('resource routes', () => {
  dbTest(
    'creates resources in the database and returns paginated resources',
    async ({ db: database }) => {
      const app = await createTestApp(database)

      const { body, response } = await createResource(app, {
        type: RESOURCE_TYPE_DIRECTORY,
        name: 'System',
        code: 'test-system',
        icon: 'lucide:settings',
        sortOrder: 10,
      })

      expect(response.status).toBe(201)
      expect(body).toMatchObject({
        parentId: null,
        type: RESOURCE_TYPE_DIRECTORY,
        name: 'System',
        code: 'test-system',
        path: null,
        externalUrl: null,
        openTarget: RESOURCE_OPEN_TARGET_SELF,
        icon: 'lucide:settings',
        hidden: false,
        status: RESOURCE_STATUS_ENABLED,
        sortOrder: 10,
      })
      expect(body.createdAt).toEqual(expect.any(String))
      expect(body.updatedAt).toEqual(expect.any(String))

      const storedResources = await database.select().from(systemResources)
      expect(storedResources.some((resource) => resource.code === 'test-system')).toBe(true)

      const listResponse = await app.request('/api/system/resources?page=1&pageSize=10')
      const listBody = (await listResponse.json()) as ResourceListResponse

      expect(listResponse.status).toBe(200)
      expect(listBody.page).toBe(1)
      expect(listBody.pageSize).toBe(10)
      expect(listBody.total).toBeGreaterThanOrEqual(1)
      expect(listBody.list).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: body.id, code: 'test-system' })]),
      )
    },
  )

  dbTest(
    'limits non-admin resource mutations to the actor access scope',
    async ({ db: database }) => {
      const actor = await createSystemAccessFixture(database, {
        accessCodes: [
          'system',
          'system:user',
          'system:user:list',
          'system:user:create',
          'system:user:update',
          'system:user:delete',
          'system:user:reset-password',
          'system:resource:create',
          'system:resource:list',
          'system:resource:update',
          'system:resource:delete',
        ],
        usernamePrefix: 'limited-resource-manager',
      })
      const app = await createTestApp(database, actor.authHeaders)
      const resources = await database
        .select()
        .from(systemResources)
        .where(
          inArray(systemResources.code, [
            'system',
            'system:user',
            'system:user:list',
            'system:resource',
            'system:resource:update',
            'system:config:update',
          ]),
        )
      const resourcesByCode = new Map(resources.map((resource) => [resource.code, resource]))
      const systemRoot = resourcesByCode.get('system')
      const userMenu = resourcesByCode.get('system:user')
      const userList = resourcesByCode.get('system:user:list')
      const resourceMenu = resourcesByCode.get('system:resource')
      const resourceUpdate = resourcesByCode.get('system:resource:update')
      const configUpdate = resourcesByCode.get('system:config:update')

      if (
        !systemRoot ||
        !userMenu ||
        !userList ||
        !resourceMenu ||
        !resourceUpdate ||
        !configUpdate
      ) {
        throw new Error('Expected seeded resources')
      }

      const scopedCreate = await createResource(app, {
        type: RESOURCE_TYPE_ACTION,
        name: 'Scoped Custom Action',
        code: 'system:user:scoped-custom',
        parentId: userMenu.id,
      })
      expect(scopedCreate.response.status).toBe(201)

      const rootCreate = await app.request('/api/system/resources', {
        method: 'POST',
        body: JSON.stringify({
          type: RESOURCE_TYPE_DIRECTORY,
          name: 'Unauthorized Root',
          code: 'unauthorized-root',
        }),
        headers: { 'content-type': 'application/json' },
      })
      expect(rootCreate.status).toBe(403)

      const incompleteParentSubtreeCreate = await app.request('/api/system/resources', {
        method: 'POST',
        body: JSON.stringify({
          type: RESOURCE_TYPE_ACTION,
          name: 'Incomplete Parent Subtree Child',
          code: 'system:incomplete-parent-subtree-child',
          parentId: systemRoot.id,
        }),
        headers: { 'content-type': 'application/json' },
      })
      expect(incompleteParentSubtreeCreate.status).toBe(403)

      const outOfScopeCreate = await app.request('/api/system/resources', {
        method: 'POST',
        body: JSON.stringify({
          type: RESOURCE_TYPE_ACTION,
          name: 'Out-of-scope Child',
          code: 'system:resource:out-of-scope-child',
          parentId: resourceMenu.id,
        }),
        headers: { 'content-type': 'application/json' },
      })
      expect(outOfScopeCreate.status).toBe(403)

      const missingParentCreate = await app.request('/api/system/resources', {
        method: 'POST',
        body: JSON.stringify({
          type: RESOURCE_TYPE_ACTION,
          name: 'Missing Parent',
          code: 'missing-parent-child',
          parentId: randomUUID(),
        }),
        headers: { 'content-type': 'application/json' },
      })
      expect(missingParentCreate.status).toBe(400)
      expect(await missingParentCreate.json()).toEqual({ message: '上级权限资源不存在' })

      const scopedUpdate = await app.request(`/api/system/resources/${resourceUpdate.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: 'Scoped Edit Resources',
          code: resourceUpdate.code,
          parentId: resourceMenu.id,
        }),
        headers: { 'content-type': 'application/json' },
      })
      expect(scopedUpdate.status).toBe(200)

      const codeChange = await app.request(`/api/system/resources/${userList.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ code: 'system:user:list-renamed' }),
        headers: { 'content-type': 'application/json' },
      })
      expect(codeChange.status).toBe(403)
      expect(await codeChange.json()).toEqual({ message: '非管理员不能修改权限编码' })

      for (const parentId of [null, systemRoot.id, resourceMenu.id]) {
        const response = await app.request(`/api/system/resources/${userList.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ parentId }),
          headers: { 'content-type': 'application/json' },
        })
        expect(response.status).toBe(403)
      }

      const outOfScopeUpdate = await app.request(`/api/system/resources/${configUpdate.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: 'Unauthorized Update' }),
        headers: { 'content-type': 'application/json' },
      })
      expect(outOfScopeUpdate.status).toBe(403)

      const outOfScopeDelete = await app.request(`/api/system/resources/${configUpdate.id}`, {
        method: 'DELETE',
      })
      expect(outOfScopeDelete.status).toBe(403)

      for (const body of [
        { status: RESOURCE_STATUS_DISABLED },
        { type: RESOURCE_TYPE_ACTION },
        { parentId: userMenu.id },
      ]) {
        const response = await app.request(`/api/system/resources/${systemRoot.id}`, {
          method: 'PATCH',
          body: JSON.stringify(body),
          headers: { 'content-type': 'application/json' },
        })

        expect(response.status).toBe(403)
        expect(await response.json()).toEqual({
          message: '不能管理超出自身权限范围的资源',
        })
      }

      const ancestorDelete = await app.request(`/api/system/resources/${systemRoot.id}`, {
        method: 'DELETE',
      })
      expect(ancestorDelete.status).toBe(403)
    },
  )

  dbTest(
    'rejects an out-of-scope target before the tree lock and checks descendants in one query',
    async ({ db }) => {
      const root = await createSystemResourceFixture(db, { code: 'root', name: 'Root' })
      const child = await createSystemResourceFixture(db, {
        code: 'child',
        name: 'Child',
        parentId: root.id,
      })
      const leaf = await createSystemResourceFixture(db, {
        code: 'leaf',
        name: 'Leaf',
        parentId: child.id,
        status: RESOURCE_STATUS_DISABLED,
      })
      const repository = createResourceRepository(db)
      const access = { isAdmin: false, accessCodes: [root.code, child.code] }
      const prepare = vi.spyOn(db._.session, 'prepareQuery')
      const resourceQueries = () =>
        prepare.mock.calls
          .map(([query]) => query.sql)
          .filter(
            (query) =>
              query.includes('"system_resources"') || query.includes('pg_advisory_xact_lock'),
          )

      await expect(repository.update(leaf.id, { name: 'Renamed' }, access)).rejects.toThrow(
        ResourceMutationForbiddenError,
      )
      expect(resourceQueries()).toEqual([expect.stringContaining('from "system_resources"')])
      expect(resourceQueries()[0]).not.toMatch(/for update/i)

      prepare.mockClear()
      await expect(repository.update(root.id, { name: 'Renamed' }, access)).rejects.toThrow(
        ResourceMutationForbiddenError,
      )
      const queries = resourceQueries()
      expect(queries).toEqual([
        expect.stringContaining('from "system_resources"'),
        expect.stringContaining('pg_advisory_xact_lock'),
        expect.stringMatching(/with recursive/i),
      ])
      expect(queries.join('\n')).not.toMatch(/for update/i)
    },
  )

  dbTest(
    'creates typed menus, external links, and action permission points',
    async ({ db: database }) => {
      const app = await createTestApp(database)
      const { body: root } = await createResource(app, {
        type: RESOURCE_TYPE_DIRECTORY,
        name: 'System',
        code: 'test-system',
        path: '/stale-directory-path',
        externalUrl: 'https://example.com/system',
        openTarget: RESOURCE_OPEN_TARGET_BLANK,
      })

      const { body: menu } = await createResource(app, {
        type: RESOURCE_TYPE_MENU,
        name: 'Users',
        code: 'test-system:user',
        parentId: root.id,
        path: '/system/users',
        hidden: true,
      })
      const { body: external } = await createResource(app, {
        type: RESOURCE_TYPE_EXTERNAL,
        name: 'Docs',
        code: 'test-system:docs',
        externalUrl: 'https://example.com/docs',
      })
      const { body: externalWithStaleFields } = await createResource(app, {
        type: RESOURCE_TYPE_EXTERNAL,
        name: 'Self-targeted Docs',
        code: 'test-system:self-targeted-docs',
        path: '/stale-path',
        externalUrl: 'https://example.com/self-targeted-docs',
        openTarget: RESOURCE_OPEN_TARGET_SELF,
      })
      const { body: action } = await createResource(app, {
        type: RESOURCE_TYPE_ACTION,
        name: 'Export Users',
        code: 'test-system:user:export',
      })

      expect(root).toMatchObject({
        path: null,
        externalUrl: null,
        openTarget: RESOURCE_OPEN_TARGET_SELF,
      })
      expect(menu).toMatchObject({
        parentId: root.id,
        path: '/system/users',
        externalUrl: null,
        openTarget: RESOURCE_OPEN_TARGET_SELF,
        hidden: true,
      })
      expect(external).toMatchObject({
        path: null,
        externalUrl: 'https://example.com/docs',
        openTarget: RESOURCE_OPEN_TARGET_BLANK,
      })
      expect(externalWithStaleFields).toMatchObject({
        path: null,
        externalUrl: 'https://example.com/self-targeted-docs',
        openTarget: RESOURCE_OPEN_TARGET_SELF,
      })
      expect(action).toMatchObject({
        parentId: null,
        path: null,
        externalUrl: null,
      })
    },
  )

  dbTest(
    'returns field errors when creating resources with invalid type-specific fields',
    async ({ db: database }) => {
      const app = await createTestApp(database)

      const missingPathResponse = await app.request('/api/system/resources', {
        method: 'POST',
        body: JSON.stringify({
          type: RESOURCE_TYPE_MENU,
          name: 'Users',
          code: 'test-system:user',
        }),
        headers: { 'content-type': 'application/json' },
      })
      expect(missingPathResponse.status).toBe(400)
      expect((await missingPathResponse.json()) as ErrorResponse).toEqual({
        field: 'path',
        message: '内部菜单路径不能为空',
      })

      const invalidExternalUrlResponse = await app.request('/api/system/resources', {
        method: 'POST',
        body: JSON.stringify({
          type: RESOURCE_TYPE_EXTERNAL,
          name: 'Docs',
          code: 'test-system:docs',
          externalUrl: 'not-a-url',
        }),
        headers: { 'content-type': 'application/json' },
      })
      expect(invalidExternalUrlResponse.status).toBe(400)
      expect((await invalidExternalUrlResponse.json()) as ErrorResponse).toEqual({
        field: 'externalUrl',
        message: '外链地址无效',
      })

      const unsupportedExternalUrlResponse = await app.request('/api/system/resources', {
        method: 'POST',
        body: JSON.stringify({
          type: RESOURCE_TYPE_EXTERNAL,
          name: 'Unsafe Docs',
          code: 'test-system:unsafe-docs',
          externalUrl: 'javascript:alert(1)',
        }),
        headers: { 'content-type': 'application/json' },
      })
      expect(unsupportedExternalUrlResponse.status).toBe(400)
      expect((await unsupportedExternalUrlResponse.json()) as ErrorResponse).toEqual({
        field: 'externalUrl',
        message: '外链地址无效',
      })
    },
  )

  dbTest(
    'filters resource lists by keyword, type, status, and parent id',
    async ({ db: database }) => {
      const app = await createTestApp(database)
      const { body: root } = await createResource(app, {
        type: RESOURCE_TYPE_DIRECTORY,
        name: 'System',
        code: 'test-system',
      })
      const { body: users } = await createResource(app, {
        type: RESOURCE_TYPE_MENU,
        name: 'Users',
        code: 'test-system:user',
        parentId: root.id,
        path: '/system/users',
        status: RESOURCE_STATUS_DISABLED,
      })
      await createResource(app, {
        type: RESOURCE_TYPE_MENU,
        name: 'Departments',
        code: 'test-system:department',
        parentId: root.id,
        path: '/system/departments',
        status: RESOURCE_STATUS_DISABLED,
      })
      await createResource(app, {
        type: RESOURCE_TYPE_DIRECTORY,
        name: 'Users Directory',
        code: 'test-system:user-directory',
        parentId: root.id,
        status: RESOURCE_STATUS_DISABLED,
      })
      await createResource(app, {
        type: RESOURCE_TYPE_MENU,
        name: 'Users Enabled',
        code: 'test-system:user-enabled',
        parentId: root.id,
        path: '/system/users-enabled',
        status: RESOURCE_STATUS_ENABLED,
      })
      await createResource(app, {
        type: RESOURCE_TYPE_MENU,
        name: 'Users Other Parent',
        code: 'test-system:user-other-parent',
        path: '/system/users-other-parent',
        status: RESOURCE_STATUS_DISABLED,
      })

      const listResponse = await app.request(
        `/api/system/resources?keyword=user&type=menu&status=0&parentId=${root.id}`,
      )
      const listBody = (await listResponse.json()) as ResourceListResponse

      expect(listResponse.status).toBe(200)
      expect(listBody.total).toBe(1)
      expect(listBody.list).toHaveLength(1)
      expect(listBody.list[0]).toMatchObject({
        id: users.id,
        code: 'test-system:user',
        type: RESOURCE_TYPE_MENU,
        status: RESOURCE_STATUS_DISABLED,
      })
    },
  )

  dbTest('returns resource details and resource trees', async ({ db: database }) => {
    const app = await createTestApp(database)
    const { body: root } = await createResource(app, {
      type: RESOURCE_TYPE_DIRECTORY,
      name: 'System',
      code: 'test-system',
      sortOrder: 1,
    })
    const { body: child } = await createResource(app, {
      type: RESOURCE_TYPE_ACTION,
      name: 'Create User',
      code: 'test-system:user:create',
      parentId: root.id,
      sortOrder: 2,
    })

    const detailResponse = await app.request(`/api/system/resources/${child.id}`)
    const detailBody = (await detailResponse.json()) as Resource

    expect(detailResponse.status).toBe(200)
    expect(detailBody).toMatchObject({
      id: child.id,
      parentId: root.id,
      code: 'test-system:user:create',
    })

    const treeResponse = await app.request('/api/system/resources/tree')
    const treeBody = (await treeResponse.json()) as ResourceTreeNode[]

    expect(treeResponse.status).toBe(200)
    const treeRoot = treeBody.find((resource) => resource.id === root.id)
    expect(treeRoot).toMatchObject({
      id: root.id,
      code: 'test-system',
    })
    expect(treeRoot?.children).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: child.id,
          parentId: root.id,
          code: 'test-system:user:create',
          children: [],
        }),
      ]),
    )
  })

  dbTest(
    'returns lightweight resource tree options with enabled and non-deleted nodes by default',
    async ({ db: database }) => {
      const app = await createTestApp(database)
      const { body: root } = await createResource(app, {
        type: RESOURCE_TYPE_DIRECTORY,
        name: 'System',
        code: 'test-system',
        status: RESOURCE_STATUS_ENABLED,
        sortOrder: 1,
      })
      const { body: enabledChild } = await createResource(app, {
        type: RESOURCE_TYPE_ACTION,
        name: 'Create',
        code: 'test-system:create',
        parentId: root.id,
        status: RESOURCE_STATUS_ENABLED,
        sortOrder: 2,
      })
      const { body: disabledChild } = await createResource(app, {
        type: RESOURCE_TYPE_ACTION,
        name: 'Disabled',
        code: 'test-system:disabled',
        parentId: root.id,
        status: RESOURCE_STATUS_DISABLED,
        sortOrder: 3,
      })

      const { body: deletedChild } = await createResource(app, {
        type: RESOURCE_TYPE_ACTION,
        name: 'Deleted Enabled',
        code: 'test-system:deleted',
        parentId: root.id,
        status: RESOURCE_STATUS_ENABLED,
        sortOrder: 4,
      })

      const deleteResponse = await app.request(`/api/system/resources/${deletedChild.id}`, {
        method: 'DELETE',
      })
      expect(deleteResponse.status).toBe(204)

      const response = await app.request('/api/system/resources/options/tree')
      const body = (await response.json()) as ResourceTreeOptionsResponse

      expect(response.status).toBe(200)
      expect(JSON.stringify(body)).not.toContain(disabledChild.id)
      expect(JSON.stringify(body)).not.toContain(deletedChild.id)
      const rootNode = body.find((item) => item.id === root.id)
      expect(rootNode).toMatchObject({
        id: root.id,
        parentId: null,
        type: RESOURCE_TYPE_DIRECTORY,
        name: 'System',
        code: 'test-system',
        status: RESOURCE_STATUS_ENABLED,
        children: [
          {
            id: enabledChild.id,
            parentId: root.id,
            type: RESOURCE_TYPE_ACTION,
            name: 'Create',
            code: 'test-system:create',
            status: RESOURCE_STATUS_ENABLED,
            children: [],
          },
        ],
      })
      expect(rootNode).not.toHaveProperty('path')
      expect(rootNode).not.toHaveProperty('externalUrl')
      expect(rootNode).not.toHaveProperty('openTarget')
      expect(rootNode).not.toHaveProperty('icon')
      expect(rootNode).not.toHaveProperty('hidden')
      expect(rootNode).not.toHaveProperty('sortOrder')
      expect(rootNode).not.toHaveProperty('createdAt')
      expect(rootNode).not.toHaveProperty('updatedAt')
    },
  )

  dbTest(
    'does not expose disabled parent when only enabled descendant matches default options tree',
    async ({ db: database }) => {
      const app = await createTestApp(database)
      const { body: disabledParent } = await createResource(app, {
        type: RESOURCE_TYPE_DIRECTORY,
        name: 'Disabled Parent',
        code: 'disabled-parent-default',
        status: RESOURCE_STATUS_DISABLED,
      })
      const { body: enabledChild } = await createResource(app, {
        type: RESOURCE_TYPE_ACTION,
        name: 'Enabled Child',
        code: 'enabled-child-default',
        parentId: disabledParent.id,
        status: RESOURCE_STATUS_ENABLED,
      })

      const response = await app.request('/api/system/resources/options/tree')
      const body = (await response.json()) as ResourceTreeOptionsResponse

      expect(response.status).toBe(200)
      expect(JSON.stringify(body)).not.toContain(disabledParent.id)
      expect(JSON.stringify(body)).not.toContain(enabledChild.id)
    },
  )

  dbTest(
    'includes disabled resources and required non-deleted ancestors when includeIds is provided',
    async ({ db: database }) => {
      const app = await createTestApp(database)
      const { body: enabledRoot } = await createResource(app, {
        type: RESOURCE_TYPE_DIRECTORY,
        name: 'Enabled Root',
        code: 'enabled-root',
        status: RESOURCE_STATUS_ENABLED,
        sortOrder: 10,
      })
      const { body: disabledRoot } = await createResource(app, {
        type: RESOURCE_TYPE_DIRECTORY,
        name: 'Disabled Root',
        code: 'disabled-root',
        status: RESOURCE_STATUS_DISABLED,
        sortOrder: 20,
      })
      const { body: disabledParent } = await createResource(app, {
        type: RESOURCE_TYPE_MENU,
        name: 'Disabled Parent',
        code: 'disabled-parent',
        parentId: disabledRoot.id,
        path: '/disabled-parent',
        status: RESOURCE_STATUS_DISABLED,
        sortOrder: 1,
      })
      const { body: disabledLeaf } = await createResource(app, {
        type: RESOURCE_TYPE_ACTION,
        name: 'Disabled Leaf',
        code: 'disabled-leaf',
        parentId: disabledParent.id,
        status: RESOURCE_STATUS_DISABLED,
        sortOrder: 1,
      })
      const { body: deletedLeaf } = await createResource(app, {
        type: RESOURCE_TYPE_ACTION,
        name: 'Deleted Leaf',
        code: 'deleted-leaf',
        parentId: enabledRoot.id,
        status: RESOURCE_STATUS_DISABLED,
      })

      const deleteResponse = await app.request(`/api/system/resources/${deletedLeaf.id}`, {
        method: 'DELETE',
      })
      expect(deleteResponse.status).toBe(204)

      const response = await app.request(
        `/api/system/resources/options/tree?includeIds=${disabledLeaf.id},${deletedLeaf.id},${randomUUID()}`,
      )
      const body = (await response.json()) as ResourceTreeOptionsResponse

      expect(response.status).toBe(200)
      const disabledRootNode = body.find((item) => item.id === disabledRoot.id)
      const enabledRootNode = body.find((item) => item.id === enabledRoot.id)
      expect(disabledRootNode).toMatchObject({
        id: disabledRoot.id,
        status: RESOURCE_STATUS_DISABLED,
        children: [
          {
            id: disabledParent.id,
            status: RESOURCE_STATUS_DISABLED,
            children: [
              {
                id: disabledLeaf.id,
                status: RESOURCE_STATUS_DISABLED,
                children: [],
              },
            ],
          },
        ],
      })
      expect(enabledRootNode).toMatchObject({
        id: enabledRoot.id,
        status: RESOURCE_STATUS_ENABLED,
      })
      expect(JSON.stringify(body)).not.toContain(deletedLeaf.id)
    },
  )

  dbTest(
    'does not include includeIds nodes when required ancestor is deleted',
    async ({ db: database }) => {
      const app = await createTestApp(database)
      const { body: deletedParent } = await createResource(app, {
        type: RESOURCE_TYPE_DIRECTORY,
        name: 'Deleted Parent',
        code: 'deleted-parent',
        status: RESOURCE_STATUS_DISABLED,
      })
      const { body: includedChild } = await createResource(app, {
        type: RESOURCE_TYPE_ACTION,
        name: 'Included Child',
        code: 'included-child',
        parentId: deletedParent.id,
        status: RESOURCE_STATUS_DISABLED,
      })

      await database
        .update(systemResources)
        .set({
          deletedAt: new Date(),
        })
        .where(eq(systemResources.id, deletedParent.id))

      const response = await app.request(
        `/api/system/resources/options/tree?includeIds=${includedChild.id}`,
      )
      const body = (await response.json()) as ResourceTreeOptionsResponse

      expect(response.status).toBe(200)
      expect(JSON.stringify(body)).not.toContain(deletedParent.id)
      expect(JSON.stringify(body)).not.toContain(includedChild.id)
    },
  )

  dbTest(
    'normalizes UUIDs when updating resource fields and rejects circular moves',
    async ({ db: database }) => {
      const app = await createTestApp(database)
      const { body: root } = await createResource(app, {
        type: RESOURCE_TYPE_DIRECTORY,
        name: 'System',
        code: 'test-system',
      })
      const { body: child } = await createResource(app, {
        type: RESOURCE_TYPE_MENU,
        name: 'Users',
        code: 'test-system:user',
        parentId: root.id,
        path: '/system/users',
      })
      const { body: grandchild } = await createResource(app, {
        type: RESOURCE_TYPE_ACTION,
        name: 'Export Users',
        code: 'test-system:user:export',
        parentId: child.id,
      })

      const updateResponse = await app.request(`/api/system/resources/${child.id.toUpperCase()}`, {
        method: 'PATCH',
        body: JSON.stringify({
          type: RESOURCE_TYPE_EXTERNAL,
          name: 'User Docs',
          code: 'test-system:user-docs',
          externalUrl: ' https://example.com/users ',
          parentId: root.id.toUpperCase(),
          sortOrder: 20,
        }),
        headers: { 'content-type': 'application/json' },
      })
      const updateBody = (await updateResponse.json()) as Resource

      expect(updateResponse.status).toBe(200)
      expect(updateBody).toMatchObject({
        id: child.id,
        type: RESOURCE_TYPE_EXTERNAL,
        name: 'User Docs',
        code: 'test-system:user-docs',
        path: null,
        externalUrl: 'https://example.com/users',
        openTarget: RESOURCE_OPEN_TARGET_BLANK,
        parentId: root.id,
        sortOrder: 20,
      })

      const selfMoveResponse = await app.request(`/api/system/resources/${child.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ parentId: child.id.toUpperCase() }),
        headers: { 'content-type': 'application/json' },
      })
      expect(selfMoveResponse.status).toBe(409)
      expect(await selfMoveResponse.json()).toEqual({ message: '不能移动到自己或子级权限资源下' })

      const descendantMoveResponse = await app.request(`/api/system/resources/${root.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ parentId: grandchild.id.toUpperCase() }),
        headers: { 'content-type': 'application/json' },
      })
      expect(descendantMoveResponse.status).toBe(409)
      expect(await descendantMoveResponse.json()).toEqual({
        message: '不能移动到自己或子级权限资源下',
      })

      const rootDetailResponse = await app.request(`/api/system/resources/${root.id}`)

      expect(rootDetailResponse.status).toBe(200)
      expect(await rootDetailResponse.json()).toEqual(
        expect.objectContaining({ id: root.id, parentId: null }),
      )
    },
  )

  dbTest(
    'defaults open target to self when updating an external link to an internal menu',
    async ({ db: database }) => {
      const app = await createTestApp(database)
      const { body } = await createResource(app, {
        type: RESOURCE_TYPE_EXTERNAL,
        name: 'Docs',
        code: 'test-system:docs',
        externalUrl: 'https://example.com/docs',
        openTarget: RESOURCE_OPEN_TARGET_BLANK,
      })

      const response = await app.request(`/api/system/resources/${body.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          type: RESOURCE_TYPE_MENU,
          path: '/system/docs',
        }),
        headers: { 'content-type': 'application/json' },
      })
      const responseBody = (await response.json()) as Resource

      expect(response.status).toBe(200)
      expect(responseBody).toMatchObject({
        type: RESOURCE_TYPE_MENU,
        path: '/system/docs',
        externalUrl: null,
        openTarget: RESOURCE_OPEN_TARGET_SELF,
      })
    },
  )

  dbTest('preserves external open target on partial updates', async ({ db: database }) => {
    const app = await createTestApp(database)
    const { body } = await createResource(app, {
      type: RESOURCE_TYPE_EXTERNAL,
      name: 'Docs',
      code: 'test-system:docs',
      externalUrl: 'https://example.com/docs',
      openTarget: RESOURCE_OPEN_TARGET_SELF,
    })

    const response = await app.request(`/api/system/resources/${body.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        name: 'Documentation',
      }),
      headers: { 'content-type': 'application/json' },
    })
    const responseBody = (await response.json()) as Resource

    expect(response.status).toBe(200)
    expect(responseBody).toMatchObject({
      type: RESOURCE_TYPE_EXTERNAL,
      name: 'Documentation',
      externalUrl: 'https://example.com/docs',
      openTarget: RESOURCE_OPEN_TARGET_SELF,
    })
  })

  dbTest('rejects invalid final type fields on update', async ({ db: database }) => {
    const app = await createTestApp(database)
    const { body } = await createResource(app, {
      type: RESOURCE_TYPE_DIRECTORY,
      name: 'System',
      code: 'test-system',
    })

    const response = await app.request(`/api/system/resources/${body.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ type: RESOURCE_TYPE_MENU }),
      headers: { 'content-type': 'application/json' },
    })

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({
      field: 'path',
      message: '内部菜单路径不能为空',
    })
  })

  dbTest(
    'normalizes omitted-type update fields against the existing resource type',
    async ({ db: database }) => {
      const app = await createTestApp(database)
      const { body: menu } = await createResource(app, {
        type: RESOURCE_TYPE_MENU,
        name: 'Users',
        code: 'test-system:user',
        path: '/system/users',
      })
      const { body: directory } = await createResource(app, {
        type: RESOURCE_TYPE_DIRECTORY,
        name: 'System',
        code: 'test-system',
      })
      const { body: action } = await createResource(app, {
        type: RESOURCE_TYPE_ACTION,
        name: 'Export Users',
        code: 'test-system:user:export',
      })

      for (const resource of [menu, directory, action]) {
        const response = await app.request(`/api/system/resources/${resource.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ externalUrl: 'not-a-url' }),
          headers: { 'content-type': 'application/json' },
        })
        const responseBody = (await response.json()) as Resource

        expect(response.status).toBe(200)
        expect(responseBody.externalUrl).toBe(null)
      }
    },
  )

  dbTest(
    'rejects invalid external urls when updating an existing external resource',
    async ({ db: database }) => {
      const app = await createTestApp(database)
      const { body } = await createResource(app, {
        type: RESOURCE_TYPE_EXTERNAL,
        name: 'Docs',
        code: 'test-system:docs',
        externalUrl: 'https://example.com/docs',
      })

      const response = await app.request(`/api/system/resources/${body.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ externalUrl: 'not-a-url' }),
        headers: { 'content-type': 'application/json' },
      })

      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({
        field: 'externalUrl',
        message: '外链地址无效',
      })
    },
  )

  dbTest('rejects duplicate resource codes on create and update', async ({ db: database }) => {
    const app = await createTestApp(database)
    await createResource(app, {
      type: RESOURCE_TYPE_DIRECTORY,
      name: 'System',
      code: 'test-system',
    })
    const { body: userMenu } = await createResource(app, {
      type: RESOURCE_TYPE_MENU,
      name: 'Users',
      code: 'test-system:user',
      path: '/system/users',
    })

    const createConflict = await app.request(
      '/api/system/resources',
      jsonRequest(
        { type: RESOURCE_TYPE_ACTION, name: 'Duplicate', code: 'test-system' },
        { method: 'POST' },
      ),
    )
    await expectJsonResponse(createConflict, {
      status: 409,
      body: { message: '权限编码已存在' },
    })

    const updateConflict = await app.request(`/api/system/resources/${userMenu.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ code: 'test-system' }),
      headers: { 'content-type': 'application/json' },
    })
    expect(updateConflict.status).toBe(409)
    expect(await updateConflict.json()).toEqual({ message: '权限编码已存在' })
  })

  dbTest('allows recreating a resource code after soft delete', async ({ db: database }) => {
    const app = await createTestApp(database)
    const { body: created } = await createResource(app, {
      type: RESOURCE_TYPE_ACTION,
      name: 'Export User',
      code: 'test-system:user:export-recreated',
    })

    const deleteResponse = await app.request(`/api/system/resources/${created.id}`, {
      method: 'DELETE',
    })
    expect(deleteResponse.status).toBe(204)

    const recreated = await createResource(app, {
      type: RESOURCE_TYPE_ACTION,
      name: 'Export User Recreated',
      code: 'test-system:user:export-recreated',
    })
    expect(recreated.response.status).toBe(201)
    expect(recreated.body).toMatchObject({
      name: 'Export User Recreated',
      code: 'test-system:user:export-recreated',
    })
  })

  dbTest(
    'soft deletes empty resources and rejects deleting resources with children',
    async ({ db: database }) => {
      const app = await createTestApp(database)
      const { body: root } = await createResource(app, {
        type: RESOURCE_TYPE_DIRECTORY,
        name: 'System',
        code: 'test-system',
      })
      const { body: child } = await createResource(app, {
        type: RESOURCE_TYPE_ACTION,
        name: 'Create User',
        code: 'test-system:user:create',
        parentId: root.id,
      })

      const rootDeleteResponse = await app.request(`/api/system/resources/${root.id}`, {
        method: 'DELETE',
      })
      expect(rootDeleteResponse.status).toBe(409)
      expect(await rootDeleteResponse.json()).toEqual({
        message: '权限资源存在子级权限资源，不能删除',
      })

      const childDeleteResponse = await app.request(`/api/system/resources/${child.id}`, {
        method: 'DELETE',
      })
      expect(childDeleteResponse.status).toBe(204)

      const storedRows = await database
        .select()
        .from(systemResources)
        .where(eq(systemResources.id, child.id))
      expect(storedRows).toHaveLength(1)
      expect(storedRows[0]?.deletedAt).toBeInstanceOf(Date)
      expect(storedRows[0]?.status).toBe(RESOURCE_STATUS_ENABLED)

      const detailResponse = await app.request(`/api/system/resources/${child.id}`)
      expect(detailResponse.status).toBe(404)
      expect(await detailResponse.json()).toEqual({ message: '权限资源不存在' })

      const listAfterDeleteResponse = await app.request('/api/system/resources?page=1&pageSize=10')
      const listAfterDeleteBody = (await listAfterDeleteResponse.json()) as ResourceListResponse

      expect(listAfterDeleteResponse.status).toBe(200)
      expect(listAfterDeleteBody.page).toBe(1)
      expect(listAfterDeleteBody.pageSize).toBe(10)
      expect(listAfterDeleteBody.total).toBeGreaterThanOrEqual(1)
      expect(listAfterDeleteBody.list).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: root.id })]),
      )

      const treeAfterDeleteResponse = await app.request('/api/system/resources/tree')
      const treeAfterDeleteBody = (await treeAfterDeleteResponse.json()) as ResourceTreeNode[]

      expect(treeAfterDeleteResponse.status).toBe(200)
      const deletedTreeRoot = treeAfterDeleteBody.find((resource) => resource.id === root.id)
      expect(deletedTreeRoot).toMatchObject({
        id: root.id,
        children: [],
      })
    },
  )

  dbTest('rejects deleting resources assigned to roles', async ({ db: database }) => {
    const app = await createTestApp(database)
    const { body: resource } = await createResource(app, {
      type: RESOURCE_TYPE_ACTION,
      name: 'Export Users',
      code: 'test-system:user:export',
    })

    const roleId = randomUUID()
    await database.insert(systemRoles).values({
      id: roleId,
      name: 'Role With Resource',
      code: 'resource-linked-role',
    })
    await database.insert(systemRoleResources).values({
      roleId,
      resourceId: resource.id,
      createdAt: new Date(),
    })

    const response = await app.request(`/api/system/resources/${resource.id}`, {
      method: 'DELETE',
    })
    expect(response.status).toBe(409)

    const body = (await response.json()) as ErrorResponse
    expect(body).toEqual({ message: '权限资源存在角色授权，不能删除' })
  })

  dbTest(
    'returns invalid parent errors for create and update requests',
    async ({ db: database }) => {
      const app = await createTestApp(database)
      const missingParentId = randomUUID()

      const createResponse = await app.request('/api/system/resources', {
        method: 'POST',
        body: JSON.stringify({
          type: RESOURCE_TYPE_ACTION,
          name: 'Ghost Action',
          code: 'ghost:action',
          parentId: missingParentId,
        }),
        headers: { 'content-type': 'application/json' },
      })
      expect(createResponse.status).toBe(400)
      expect(await createResponse.json()).toEqual({ message: '上级权限资源不存在' })

      const { body: existing } = await createResource(app, {
        type: RESOURCE_TYPE_ACTION,
        name: 'Existing',
        code: 'existing',
      })
      const updateResponse = await app.request(`/api/system/resources/${existing.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ parentId: missingParentId }),
        headers: { 'content-type': 'application/json' },
      })
      expect(updateResponse.status).toBe(400)
      expect(await updateResponse.json()).toEqual({ message: '上级权限资源不存在' })
    },
  )

  dbTest('returns siblings sorted by sortOrder in ascending order', async ({ db: database }) => {
    const app = await createTestApp(database)
    const { body: root } = await createResource(app, {
      type: RESOURCE_TYPE_DIRECTORY,
      name: 'System',
      code: 'test-system',
    })

    const { body: later } = await createResource(app, {
      type: RESOURCE_TYPE_MENU,
      name: 'Later',
      code: 'test-system:later',
      parentId: root.id,
      path: '/system/later',
      sortOrder: 20,
    })
    const { body: first } = await createResource(app, {
      type: RESOURCE_TYPE_MENU,
      name: 'First',
      code: 'test-system:first',
      parentId: root.id,
      path: '/system/first',
      sortOrder: 10,
    })

    const listResponse = await app.request(
      `/api/system/resources?parentId=${root.id}&page=1&pageSize=10`,
    )
    const listBody = (await listResponse.json()) as ResourceListResponse

    expect(listResponse.status).toBe(200)
    expect(listBody.list).toHaveLength(2)
    expect(listBody.list[0]?.id).toBe(first.id)
    expect(listBody.list[1]?.id).toBe(later.id)
  })
})
