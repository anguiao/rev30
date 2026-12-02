import { describe, expect } from 'vitest'
import { Hono } from 'hono'
import { eq } from 'drizzle-orm'
import { CONFIG_VALUE_TYPE_NUMBER, type Config, type ConfigListResponse } from '@rev30/contracts'
import { systemConfigOverrides } from '../../../../src/db/schema'
import { configRegistry } from '../../../../src/modules/system/configs/registry'
import { createConfigRoutes } from '../../../../src/modules/system/configs/routes'
import { createProtectedSystemRouteTestApp, createSystemAccessFixture } from '../../../helpers/auth'
import { dbTest, type TestDatabase } from '../../../fixtures/database'
import { expectJsonResponse, jsonRequest } from '../../../helpers/http'

const configKey = 'auth.loginFailureMaxAttempts'

async function createTestApp(database: TestDatabase, authHeaders?: Record<string, string>) {
  const headers =
    authHeaders ??
    (
      await createSystemAccessFixture(database, {
        admin: true,
        usernamePrefix: 'config-routes-admin',
      })
    ).authHeaders

  return createProtectedSystemRouteTestApp(
    database,
    '/api/system/configs',
    createConfigRoutes(database),
    headers,
  )
}

async function updateConfig(app: Hono, key: string, customValue: string | null) {
  const response = await app.request(
    `/api/system/configs/${key}`,
    jsonRequest({ customValue }, { method: 'PUT' }),
  )
  await expectJsonResponse(response, { status: 200 })

  return { body: (await response.json()) as Config, response }
}

describe('config routes', () => {
  dbTest(
    'lists every registry config without requiring override rows',
    async ({ db: database }) => {
      const app = await createTestApp(database)

      const response = await app.request('/api/system/configs')
      const body = (await response.json()) as ConfigListResponse

      expect(response.status).toBe(200)
      expect(body).toHaveLength(configRegistry.length)
      expect(body).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            key: configKey,
            valueType: CONFIG_VALUE_TYPE_NUMBER,
            defaultValue: '5',
            customValue: null,
            value: '5',
          }),
        ]),
      )
    },
  )

  dbTest('gets a single registry config by key', async ({ db: database }) => {
    const app = await createTestApp(database)

    const response = await app.request(`/api/system/configs/${configKey}`)
    const body = (await response.json()) as Config

    expect(response.status).toBe(200)
    expect(body).toMatchObject({
      key: configKey,
      name: '密码验证失败最大次数（次）',
      customValue: null,
      value: '5',
    })
  })

  dbTest('normalizes numeric overrides on insert and update', async ({ db: database }) => {
    const app = await createTestApp(database)

    const { body: created, response: createResponse } = await updateConfig(app, configKey, '0008')
    expect(createResponse.status).toBe(200)
    expect(created).toMatchObject({
      key: configKey,
      customValue: '8',
      value: '8',
    })

    const [createdRow] = await database
      .select()
      .from(systemConfigOverrides)
      .where(eq(systemConfigOverrides.key, configKey))
    expect(createdRow?.value).toBe('8')

    const { body: updated, response: updateResponse } = await updateConfig(app, configKey, '9.0')
    expect(updateResponse.status).toBe(200)
    expect(updated).toMatchObject({
      key: configKey,
      customValue: '9',
      value: '9',
    })

    const rows = await database
      .select()
      .from(systemConfigOverrides)
      .where(eq(systemConfigOverrides.key, configKey))
    expect(rows).toHaveLength(1)
    expect(rows[0]!.value).toBe('9')
  })

  dbTest('clears a custom value by submitting null', async ({ db: database }) => {
    const app = await createTestApp(database)

    await updateConfig(app, configKey, '8')
    const { body, response } = await updateConfig(app, configKey, null)

    expect(response.status).toBe(200)
    expect(body).toMatchObject({
      key: configKey,
      customValue: null,
      value: '5',
    })

    const rows = await database
      .select()
      .from(systemConfigOverrides)
      .where(eq(systemConfigOverrides.key, configKey))
    expect(rows).toHaveLength(0)
  })

  dbTest('returns not found for unregistered config keys', async ({ db: database }) => {
    const app = await createTestApp(database)

    const detailResponse = await app.request('/api/system/configs/auth.unknown')
    expect(detailResponse.status).toBe(404)
    expect(await detailResponse.json()).toEqual({ message: '配置不存在' })

    const updateResponse = await app.request('/api/system/configs/auth.unknown', {
      method: 'PUT',
      body: JSON.stringify({ customValue: '1' }),
      headers: { 'content-type': 'application/json' },
    })
    expect(updateResponse.status).toBe(404)
    expect(await updateResponse.json()).toEqual({ message: '配置不存在' })
  })

  dbTest('returns field error for invalid custom values', async ({ db: database }) => {
    const app = await createTestApp(database)

    const response = await app.request(`/api/system/configs/${configKey}`, {
      method: 'PUT',
      body: JSON.stringify({ customValue: '100' }),
      headers: { 'content-type': 'application/json' },
    })

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({
      field: 'customValue',
      message: '配置值必须是 1 到 20 之间的整数',
    })
  })

  dbTest.for([
    { key: 'auth.loginFailureWindowSeconds', min: 1, max: 86_400 },
    { key: 'auth.loginFailureLockSeconds', min: 1, max: 86_400 },
    { key: 'attachment.uploadSessionTtlSeconds', min: 60, max: 86_400 },
    { key: 'attachment.contentUrlTtlSeconds', min: 60, max: 604_800 },
  ])('enforces inclusive duration limits for $key', async ({ key, min, max }, { db }) => {
    const app = await createTestApp(db)
    const path = `/api/system/configs/${key}`

    await updateConfig(app, key, String(min))
    await updateConfig(app, key, String(max))

    for (const value of new Set([max + 1, min - 1, -1, 0, min + 0.5])) {
      const response = await app.request(
        path,
        jsonRequest({ customValue: String(value) }, { method: 'PUT' }),
      )
      await expectJsonResponse(response, {
        status: 400,
        body: { field: 'customValue', message: `配置值必须是 ${min} 到 ${max} 之间的整数` },
      })
    }

    const saved = await app.request(path)
    expect(await saved.json()).toMatchObject({ customValue: String(max), value: String(max) })
  })
})
