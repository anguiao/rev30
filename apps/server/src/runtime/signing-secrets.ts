const signingSecretNames = [
  'ATTACHMENT_SIGNING_SECRET',
  'JWT_ACCESS_SECRET',
  'JWT_REFRESH_SECRET',
  'JWT_ATTACHMENT_SECRET',
] as const

type SigningSecretName = (typeof signingSecretNames)[number]

export function readProductionSigningSecret(env: NodeJS.ProcessEnv, name: SigningSecretName) {
  const value = env[name]?.trim()
  if (!value) throw new Error(`生产环境必须设置 ${name}`)
  if (Buffer.byteLength(value) < 32) throw new Error(`生产环境 ${name} 至少需要 32 字节`)

  const duplicate = signingSecretNames.find(
    (other) => other !== name && env[other]?.trim() === value,
  )
  if (duplicate) throw new Error(`生产环境 ${name} 与 ${duplicate} 必须使用不同的密钥`)

  return value
}

export function validateProductionSigningSecrets(env = process.env) {
  if (env.NODE_ENV !== 'production') return
  for (const name of signingSecretNames) readProductionSigningSecret(env, name)
}
