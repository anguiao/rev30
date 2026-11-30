import { iconDataParamSchema, iconDataQuerySchema } from '@rev30/contracts'
import { zValidator } from '@hono/zod-validator'
import { Hono, type MiddlewareHandler } from 'hono'
import { cors } from 'hono/cors'
import type { Db } from '../../db'
import type { AuthEnv } from '../../middleware/auth'
import { BuiltinIconReaderBusyError } from './errors'
import { createIconSearchRoutes } from './search/routes'
import { createIconDataService } from './service'

const builtinIconDataCacheControl = 'public, max-age=604800, min-refresh=604800, immutable'
const customIconDataCacheControl = 'public, max-age=3600'
const missingIconDataCacheControl = 'public, max-age=60'

const iconParamValidator = zValidator('param', iconDataParamSchema, (result, c) => {
  if (!result.success) {
    c.header('cache-control', missingIconDataCacheControl)

    return c.text('404', 404)
  }
})

const iconQueryValidator = zValidator('query', iconDataQuerySchema, (result, c) => {
  if (!result.success) {
    c.header('cache-control', missingIconDataCacheControl)

    return c.text('404', 404)
  }
})

function createIconDataRoutes(database: Db) {
  const service = createIconDataService(database)

  return new Hono()
    .onError((error, c) => {
      if (!(error instanceof BuiltinIconReaderBusyError)) throw error
      c.header('cache-control', 'no-store')
      return c.text('503', 503)
    })
    .use('*', (c, next) => {
      c.header('cross-origin-resource-policy', 'cross-origin')

      return next()
    })
    .use(
      '*',
      cors({
        origin: '*',
        allowMethods: ['GET', 'OPTIONS'],
        allowHeaders: ['Origin', 'X-Requested-With', 'Content-Type', 'Accept', 'Accept-Encoding'],
        maxAge: 86400,
      }),
    )
    .get('/:filename', iconParamValidator, iconQueryValidator, async (c) => {
      const { prefix } = c.req.valid('param')
      const { icons, pretty } = c.req.valid('query')
      const result = await service.getIconSubset(prefix, icons)

      if (!result) {
        c.header('cache-control', missingIconDataCacheControl)

        return c.text('404', 404)
      }

      c.header(
        'cache-control',
        result.source === 'custom' ? customIconDataCacheControl : builtinIconDataCacheControl,
      )
      c.header('content-type', 'application/json; charset=utf-8')

      return c.body(JSON.stringify(result.subset, null, pretty ? 4 : undefined), 200)
    })
}

export function createIconRoutes(database: Db, authMiddleware: MiddlewareHandler<AuthEnv>) {
  return new Hono()
    .route('/search', createIconSearchRoutes(database, authMiddleware))
    .route('/', createIconDataRoutes(database))
}
