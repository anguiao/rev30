import { parse } from 'dotenv'
import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { validateProductionSigningSecrets } from '../../src/runtime/signing-secrets'

const secrets = {
  ATTACHMENT_SIGNING_SECRET: 's'.repeat(32),
  JWT_ACCESS_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'r'.repeat(32),
  JWT_ATTACHMENT_SECRET: 'é'.repeat(16),
}

describe('production signing secrets', () => {
  it('lets the example use development defaults and requires deployment-provided keys in production', async () => {
    const example = parse(await readFile(new URL('../../.env.example', import.meta.url)))
    for (const name of Object.keys(secrets)) expect(example[name], name).toBeUndefined()

    expect(() =>
      validateProductionSigningSecrets({ ...example, NODE_ENV: 'development' }),
    ).not.toThrow()
    const production = { ...example, NODE_ENV: 'production' }
    expect(() => validateProductionSigningSecrets(production)).toThrow(
      '生产环境必须设置 ATTACHMENT_SIGNING_SECRET',
    )
    expect(() => validateProductionSigningSecrets({ ...production, ...secrets })).not.toThrow()
  })

  it.each([
    [
      'ATTACHMENT_SIGNING_SECRET',
      ` ${secrets.JWT_REFRESH_SECRET} `,
      '生产环境 ATTACHMENT_SIGNING_SECRET 与 JWT_REFRESH_SECRET 必须使用不同的密钥',
    ],
    ['JWT_ACCESS_SECRET', '   ', '生产环境必须设置 JWT_ACCESS_SECRET'],
    ['JWT_REFRESH_SECRET', ` ${'x'.repeat(31)} `, '生产环境 JWT_REFRESH_SECRET 至少需要 32 字节'],
    [
      'JWT_ATTACHMENT_SECRET',
      secrets.JWT_ACCESS_SECRET,
      '生产环境 JWT_ACCESS_SECRET 与 JWT_ATTACHMENT_SECRET 必须使用不同的密钥',
    ],
  ])('rejects invalid production configuration for %s', (name, value, message) => {
    expect(() =>
      validateProductionSigningSecrets({ NODE_ENV: 'production', ...secrets, [name]: value }),
    ).toThrow(new Error(message))
  })
})
