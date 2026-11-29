import { readPositiveIntegerEnv } from '../../runtime/env'
import { readProductionSigningSecret } from '../../runtime/signing-secrets'

const defaultAccessExpiresInSeconds = 900
const defaultRefreshExpiresInSeconds = 604800
const defaultAttachmentExpiresInSeconds = 86400
// Hono rejects cookies with a Max-Age greater than 400 days.
const maximumCookieMaxAgeInSeconds = 400 * 24 * 60 * 60
const developmentSecrets = {
  JWT_ACCESS_SECRET: 'rev30-development-access-secret',
  JWT_REFRESH_SECRET: 'rev30-development-refresh-secret',
  JWT_ATTACHMENT_SECRET: 'rev30-development-attachment-secret',
}

export type AuthConfig = {
  accessSecret: string
  refreshSecret: string
  attachmentSecret: string
  accessExpiresInSeconds: number
  refreshExpiresInSeconds: number
  attachmentExpiresInSeconds: number
  secureCookies: boolean
}

export function readAuthConfig(env = process.env): AuthConfig {
  const isProduction = env.NODE_ENV === 'production'
  function readSecret(name: keyof typeof developmentSecrets) {
    if (isProduction) return readProductionSigningSecret(env, name)
    const value = env[name] ?? developmentSecrets[name]
    if (!value) throw new Error(`必须设置 ${name}`)
    return value
  }

  const refreshExpiresInSeconds = readPositiveIntegerEnv(
    env,
    'JWT_REFRESH_EXPIRES_IN_SECONDS',
    defaultRefreshExpiresInSeconds,
  )
  const accessExpiresInSeconds = readPositiveIntegerEnv(
    env,
    'JWT_ACCESS_EXPIRES_IN_SECONDS',
    defaultAccessExpiresInSeconds,
  )
  const attachmentExpiresInSeconds = readPositiveIntegerEnv(
    env,
    'JWT_ATTACHMENT_EXPIRES_IN_SECONDS',
    defaultAttachmentExpiresInSeconds,
  )

  if (refreshExpiresInSeconds > maximumCookieMaxAgeInSeconds) {
    throw new Error('JWT_REFRESH_EXPIRES_IN_SECONDS 不能超过 400 天（Cookie 有效期限制）')
  }

  if (accessExpiresInSeconds >= refreshExpiresInSeconds) {
    throw new Error('访问令牌有效期必须短于刷新令牌有效期')
  }

  if (attachmentExpiresInSeconds > refreshExpiresInSeconds) {
    throw new Error('附件读取令牌有效期不能超过刷新令牌有效期')
  }

  return {
    accessSecret: readSecret('JWT_ACCESS_SECRET'),
    refreshSecret: readSecret('JWT_REFRESH_SECRET'),
    attachmentSecret: readSecret('JWT_ATTACHMENT_SECRET'),
    accessExpiresInSeconds,
    refreshExpiresInSeconds,
    attachmentExpiresInSeconds,
    secureCookies: isProduction,
  }
}
