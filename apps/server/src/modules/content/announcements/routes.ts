import {
  type AnnouncementCreateInput,
  type AnnouncementListQuery,
  type AnnouncementTargetOptionsQuery,
  type AnnouncementUpdateInput,
  announcementCreateSchema,
  announcementListQuerySchema,
  announcementSchema,
  announcementTargetOptionsQuerySchema,
  announcementUpdateSchema,
} from '@rev30/contracts'
import { zValidator } from '@hono/zod-validator'
import { Hono, type Context } from 'hono'
import type { Db } from '../../../db'
import { requireAccess } from '../../../middleware/access'
import type { AuthEnv } from '../../../middleware/auth'
import { operationLog, type OperationLogEnv } from '../../../middleware/operation-log'
import type { RequestContextEnv } from '../../../middleware/request-context'
import {
  AnnouncementContentImageInvalidError,
  AnnouncementContentInvalidError,
  AnnouncementDraftArchiveError,
  AnnouncementInvalidTargetError,
  AnnouncementNotFoundError,
  AnnouncementVisibilityTargetRequiredError,
} from './errors'
import { createMyAnnouncementRoutes } from './my/routes'
import { createAnnouncementService } from './service'

const announcementIdParamSchema = announcementSchema.pick({ id: true })
const announcementListRequestQuerySchema = announcementListQuerySchema
  .optional()
  .transform((query) => query ?? announcementListQuerySchema.parse({}))

const announcementIdValidator = zValidator('param', announcementIdParamSchema, (result, c) => {
  if (!result.success) {
    return c.json({ message: '通知公告 ID 无效' }, 400)
  }
})

const announcementListQueryValidator = zValidator(
  'query',
  announcementListRequestQuerySchema,
  (result, c) => {
    if (!result.success) {
      return c.json({ message: '查询参数无效' }, 400)
    }
  },
)

const announcementTargetOptionsQueryValidator = zValidator(
  'query',
  announcementTargetOptionsQuerySchema,
  (result, c) => {
    if (!result.success) {
      return c.json({ message: '查询参数无效' }, 400)
    }
  },
)

const announcementCreateBodyValidator = zValidator(
  'json',
  announcementCreateSchema,
  (result, c) => {
    if (!result.success) {
      return c.json({ message: '请求体无效' }, 400)
    }
  },
)

const announcementUpdateBodyValidator = zValidator(
  'json',
  announcementUpdateSchema,
  (result, c) => {
    if (!result.success) {
      return c.json({ message: '请求体无效' }, 400)
    }
  },
)

function announcementErrorResponse(error: unknown, c: Context) {
  if (
    error instanceof AnnouncementContentInvalidError ||
    error instanceof AnnouncementContentImageInvalidError ||
    error instanceof AnnouncementVisibilityTargetRequiredError ||
    error instanceof AnnouncementInvalidTargetError
  ) {
    return c.json({ field: error.field, message: error.message }, 400)
  }

  if (error instanceof AnnouncementDraftArchiveError) {
    return c.json({ message: error.message }, 400)
  }

  if (error instanceof AnnouncementNotFoundError) {
    return c.json({ message: error.message }, 404)
  }

  throw error
}

export function createAnnouncementRoutes(database: Db) {
  const service = createAnnouncementService(database)
  const app = new Hono<AuthEnv & RequestContextEnv & OperationLogEnv>()

  app.onError((error, c) => announcementErrorResponse(error, c))

  return app
    .route('/my', createMyAnnouncementRoutes(database))
    .get(
      '/',
      requireAccess('content:announcement:list'),
      announcementListQueryValidator,
      async (c) => {
        const query: AnnouncementListQuery = c.req.valid('query')

        return c.json(await service.list(query))
      },
    )
    .get(
      '/target-options',
      requireAccess('content:announcement:list'),
      announcementTargetOptionsQueryValidator,
      (c: Context<AuthEnv, string, { out: { query: AnnouncementTargetOptionsQuery } }>, next) => {
        const { announcementId } = c.req.valid('query')
        const checkAccess = requireAccess(
          announcementId === undefined
            ? 'content:announcement:create'
            : 'content:announcement:update',
        )

        return checkAccess(c, next)
      },
      async (c) => {
        const query: AnnouncementTargetOptionsQuery = c.req.valid('query')

        return c.json(await service.targetOptions(query))
      },
    )
    .get('/:id', requireAccess('content:announcement:list'), announcementIdValidator, async (c) => {
      const { id } = c.req.valid('param')

      return c.json(await service.get(id))
    })
    .post(
      '/',
      requireAccess('content:announcement:create'),
      announcementCreateBodyValidator,
      (c, next) =>
        operationLog(
          c,
          next,
          () =>
            c.req.valid('json').publish
              ? 'content:announcement:publish'
              : 'content:announcement:create',
          () => ({ targetLabel: c.req.valid('json').title }),
        ),
      async (c) => {
        const body: AnnouncementCreateInput = c.req.valid('json')

        return c.json(await service.create(body), 201)
      },
    )
    .patch(
      '/:id',
      requireAccess('content:announcement:update', 'content:announcement:list'),
      announcementIdValidator,
      announcementUpdateBodyValidator,
      (c, next) =>
        operationLog(
          c,
          next,
          () =>
            c.req.valid('json').publish
              ? 'content:announcement:publish'
              : 'content:announcement:update',
          () => ({
            targetKey: c.req.valid('param').id,
            targetLabel: c.req.valid('json').title,
          }),
        ),
      async (c) => {
        const { id } = c.req.valid('param')
        const body: AnnouncementUpdateInput = c.req.valid('json')

        return c.json(await service.update(id, body))
      },
    )
    .post(
      '/:id/publish',
      requireAccess('content:announcement:update', 'content:announcement:list'),
      announcementIdValidator,
      (c, next) =>
        operationLog(c, next, 'content:announcement:publish', () => ({
          targetKey: c.req.valid('param').id,
        })),
      async (c) => {
        const { id } = c.req.valid('param')

        await service.publish(id)

        return c.body(null, 204)
      },
    )
    .post(
      '/:id/archive',
      requireAccess('content:announcement:update', 'content:announcement:list'),
      announcementIdValidator,
      (c, next) =>
        operationLog(c, next, 'content:announcement:archive', () => ({
          targetKey: c.req.valid('param').id,
        })),
      async (c) => {
        const { id } = c.req.valid('param')

        await service.archive(id)

        return c.body(null, 204)
      },
    )
    .delete(
      '/:id',
      requireAccess('content:announcement:delete'),
      announcementIdValidator,
      (c, next) =>
        operationLog(c, next, 'content:announcement:delete', () => ({
          targetKey: c.req.valid('param').id,
        })),
      async (c) => {
        const { id } = c.req.valid('param')

        await service.delete(id)

        return c.body(null, 204)
      },
    )
}
