import { readProductionSigningSecret } from '../../runtime/signing-secrets'

const defaultStorageDir = '.attachments/dev'
const developmentSigningSecret = 'rev30-development-attachment-signing-secret'

export type AttachmentConfig = {
  signingSecret: string
  storageDir: string
}

export function readAttachmentConfig(env = process.env): AttachmentConfig {
  return {
    signingSecret:
      env.NODE_ENV === 'production'
        ? readProductionSigningSecret(env, 'ATTACHMENT_SIGNING_SECRET')
        : env.ATTACHMENT_SIGNING_SECRET?.trim() || developmentSigningSecret,
    storageDir: env.ATTACHMENT_STORAGE_DIR ?? defaultStorageDir,
  }
}
