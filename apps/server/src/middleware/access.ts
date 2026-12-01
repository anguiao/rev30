import type { MiddlewareHandler } from 'hono'
import type { AuthEnv } from './auth'

export function requireAccess(...requiredCodes: [string, ...string[]]): MiddlewareHandler<AuthEnv> {
  return async (c, next) => {
    const currentUser = c.get('currentUser')
    const accessCodes = c.get('accessCodes')
    const isAdmin = c.get('isAdmin')

    if (!currentUser || !Array.isArray(accessCodes) || typeof isAdmin !== 'boolean') {
      return c.json({ message: '未授权' }, 401)
    }

    if (isAdmin || requiredCodes.every((code) => accessCodes.includes(code))) {
      await next()
      return
    }

    return c.json({ message: '无权访问' }, 403)
  }
}
