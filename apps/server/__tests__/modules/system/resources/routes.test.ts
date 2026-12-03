import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  RESOURCE_OPEN_TARGET_SELF,
  RESOURCE_STATUS_DISABLED,
  RESOURCE_STATUS_ENABLED,
  RESOURCE_TYPE_DIRECTORY,
  RESOURCE_TYPE_MENU,
  type Resource,
} from '@rev30/contracts'
import type { UserAccess } from '../../../../src/modules/auth/access'
import type { createResourceService } from '../../../../src/modules/system/resources/service'
import { createResourceRoutes } from '../../../../src/modules/system/resources/routes'
import { expectMissingAccessDenied, jsonRequest } from '../../../helpers/http'
import { createOperationLogRouteTestApp } from '../../../helpers/operation-log'

type ResourceService = ReturnType<typeof createResourceService>

const resourceId = '55555555-5555-4555-8555-555555555555'
const parentId = '66666666-6666-4666-8666-666666666666'
const resource = {
  id: resourceId,
  parentId: null,
  type: RESOURCE_TYPE_DIRECTORY,
  name: 'System',
  code: 'test-system',
  path: null,
  externalUrl: null,
  openTarget: RESOURCE_OPEN_TARGET_SELF,
  icon: null,
  hidden: false,
  status: RESOURCE_STATUS_ENABLED,
  sortOrder: 10,
  createdAt: '2026-05-06T00:00:00.000Z',
  updatedAt: '2026-05-06T00:00:00.000Z',
} satisfies Resource

const mocks = vi.hoisted(() => {
  const service = {
    create: vi.fn<ResourceService['create']>(),
    delete: vi.fn<ResourceService['delete']>(),
    get: vi.fn<ResourceService['get']>(),
    list: vi.fn<ResourceService['list']>(),
    tree: vi.fn<ResourceService['tree']>(),
    treeOptions: vi.fn<ResourceService['treeOptions']>(),
    update: vi.fn<ResourceService['update']>(),
  }

  return {
    createResourceService: vi.fn(() => service),
    service,
  }
})

vi.mock('../../../../src/modules/system/resources/service', () => ({
  createResourceService: mocks.createResourceService,
}))

function createTestApp(access: UserAccess = { isAdmin: true, accessCodes: [] }) {
  return createOperationLogRouteTestApp([], access).route(
    '/api/system/resources',
    createResourceRoutes({} as never),
  )
}

describe('resource routes', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    Object.values(mocks.service).forEach((mock) => mock.mockReset())
    mocks.createResourceService.mockReturnValue(mocks.service)
    mocks.service.list.mockResolvedValue({ list: [resource], total: 1, page: 2, pageSize: 5 })
    mocks.service.tree.mockResolvedValue([{ ...resource, children: [] }])
    mocks.service.treeOptions.mockResolvedValue([
      { ...resource, status: RESOURCE_STATUS_DISABLED, children: [] },
    ])
    mocks.service.get.mockResolvedValue(resource)
    mocks.service.create.mockResolvedValue(resource)
    mocks.service.update.mockResolvedValue({ ...resource, name: 'Settings' })
    mocks.service.delete.mockResolvedValue(undefined)
  })

  it.each([
    ['', 'list'],
    ['/tree', 'tree'],
    ['/options/tree', 'treeOptions'],
    [`/${resourceId}`, 'get'],
  ] as const)('requires resource list access to read %s', async (path, service) => {
    const request = (accessCodes: string[]) =>
      createTestApp({ isAdmin: false, accessCodes }).request(`/api/system/resources${path}`)

    await expectMissingAccessDenied(['system:resource:list'], request)
    expect(mocks.service[service]).not.toHaveBeenCalled()
    expect((await request(['system:resource:list'])).status).toBe(200)
    expect(mocks.service[service]).toHaveBeenCalledOnce()
  })

  it.each([
    ['', 'POST', 'create', { type: 'directory', name: 'System', code: 'test-system' }],
    [`/${resourceId}`, 'PATCH', 'update', { name: 'Settings' }],
    [`/${resourceId}`, 'DELETE', 'delete', null],
  ] as const)(
    'rejects non-admin %s %s even with former write permissions',
    async (path, method, service, body) => {
      const app = createTestApp({
        isAdmin: false,
        accessCodes: [
          'system:resource:list',
          'system:resource:create',
          'system:resource:update',
          'system:resource:delete',
        ],
      })
      const init = body === null ? { method } : jsonRequest(body, { method })
      const response = await app.request(`/api/system/resources${path}`, init)

      expect(response.status).toBe(403)
      expect(mocks.service[service]).not.toHaveBeenCalled()
    },
  )

  it('parses list query and delegates to the resource service', async () => {
    const app = createTestApp()

    const listResponse = await app.request(
      `/api/system/resources?page=2&pageSize=5&keyword=sys&type=menu&status=1&parentId=${parentId}`,
    )
    expect(listResponse.status).toBe(200)
    expect(mocks.service.list).toHaveBeenCalledWith({
      keyword: 'sys',
      page: 2,
      pageSize: 5,
      parentId,
      status: RESOURCE_STATUS_ENABLED,
      type: RESOURCE_TYPE_MENU,
    })
  })

  it.each([[[]], [[resourceId]]])(
    'parses tree options includeIds %j without routing to detail',
    async (includeIds) => {
      const app = createTestApp()

      const optionsResponse = await app.request(
        `/api/system/resources/options/tree${includeIds.length ? `?includeIds=${includeIds.join(',')}` : ''}`,
      )
      expect(optionsResponse.status).toBe(200)
      expect(mocks.service.treeOptions).toHaveBeenCalledWith({
        includeIds,
      })
      expect(mocks.service.get).not.toHaveBeenCalled()
    },
  )

  it('returns tree options query validation errors before calling the resource service', async () => {
    const app = createTestApp()

    const optionsResponse = await app.request('/api/system/resources/options/tree?includeIds=bad')
    expect(optionsResponse.status).toBe(400)
    expect(await optionsResponse.json()).toEqual({ message: '查询参数无效' })
    expect(mocks.service.treeOptions).not.toHaveBeenCalled()
  })

  it('delegates create requests to the resource service', async () => {
    const app = createTestApp()

    const createResponse = await app.request('/api/system/resources', {
      method: 'POST',
      body: JSON.stringify({
        type: RESOURCE_TYPE_DIRECTORY,
        name: 'System',
        code: 'test-system',
      }),
      headers: { 'content-type': 'application/json' },
    })
    expect(createResponse.status).toBe(201)
    expect(mocks.service.create).toHaveBeenCalledWith({
      type: RESOURCE_TYPE_DIRECTORY,
      name: 'System',
      code: 'test-system',
      parentId: null,
      path: null,
      externalUrl: null,
      openTarget: RESOURCE_OPEN_TARGET_SELF,
      icon: null,
      hidden: false,
      status: RESOURCE_STATUS_ENABLED,
      sortOrder: 0,
    })
  })

  it('delegates update requests by id', async () => {
    const app = createTestApp()

    const updateResponse = await app.request(`/api/system/resources/${resourceId}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: 'Settings' }),
      headers: { 'content-type': 'application/json' },
    })
    expect(updateResponse.status).toBe(200)
    expect(mocks.service.update).toHaveBeenCalledWith(resourceId, { name: 'Settings' })
  })

  it('delegates delete requests by id', async () => {
    const app = createTestApp()

    const deleteResponse = await app.request(`/api/system/resources/${resourceId}`, {
      method: 'DELETE',
    })
    expect(deleteResponse.status).toBe(204)
    expect(mocks.service.delete).toHaveBeenCalledWith(resourceId)
  })

  it('returns query validation errors before calling the resource service', async () => {
    const app = createTestApp()

    const listResponse = await app.request('/api/system/resources?page=0')
    expect(listResponse.status).toBe(400)
    expect(await listResponse.json()).toEqual({ message: '查询参数无效' })
    expect(mocks.service.list).not.toHaveBeenCalled()
  })

  it('returns id validation errors before calling resource service methods', async () => {
    const app = createTestApp()

    const detailResponse = await app.request('/api/system/resources/not-a-uuid')
    expect(detailResponse.status).toBe(400)
    expect(await detailResponse.json()).toEqual({ message: '资源 ID 无效' })
    expect(mocks.service.get).not.toHaveBeenCalled()
  })

  it('returns create body validation errors before calling the resource service', async () => {
    const app = createTestApp()

    const createResponse = await app.request('/api/system/resources', {
      method: 'POST',
      body: JSON.stringify({
        type: RESOURCE_TYPE_DIRECTORY,
        code: 'test-system',
      }),
      headers: { 'content-type': 'application/json' },
    })
    expect(createResponse.status).toBe(400)
    expect(await createResponse.json()).toEqual({ message: '请求体无效' })
    expect(mocks.service.create).not.toHaveBeenCalled()
  })
})
