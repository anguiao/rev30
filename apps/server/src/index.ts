import 'dotenv/config'
import { serve } from '@hono/node-server'
import { createApp } from './app'
import { createDb } from './db'
import { readAttachmentConfig } from './modules/attachments/config'
import { createAttachmentStorage } from './modules/attachments/storage'
import { startBuiltinIconWorker, stopBuiltinIconWorker } from './modules/icons/builtin-reader'
import { startIconSearchIndexPreparation } from './modules/icons/search/indexing/lifecycle'
import { initializeIconSearchDictionary } from './modules/icons/search/dictionary'
import { readScheduledJobRetentionConfig } from './modules/ops/scheduled-jobs/config'
import { startScheduledJobs } from './modules/ops/scheduled-jobs/startup'
import { logger } from './runtime/logger'
import { createOperationLogRuntime } from './runtime/operation-log'
import { closeServer, registerShutdownHandlers } from './runtime/shutdown'
import { validateProductionSigningSecrets } from './runtime/signing-secrets'
import { readTrustedProxyPolicy } from './runtime/trusted-proxy'

validateProductionSigningSecrets()
startBuiltinIconWorker()

const port = Number(process.env.PORT ?? 3000)
const { close: closeDb, db } = await createDb()

const trustedProxyPolicy = readTrustedProxyPolicy()
const attachmentStorage = createAttachmentStorage(readAttachmentConfig())
const scheduledJobRetention = readScheduledJobRetentionConfig()
const scheduledJobs = await startScheduledJobs({
  database: db,
  logger,
  storage: attachmentStorage,
  retention: scheduledJobRetention,
})
const operationLog = createOperationLogRuntime(db, logger)
await initializeIconSearchDictionary(logger)
const iconSearchPreparation = startIconSearchIndexPreparation(db, logger)

const app = createApp(db, {
  logger,
  operationLogReceiver: operationLog.receiver,
  scheduledJobService: scheduledJobs.service,
  trustedProxyPolicy,
})

const server = serve(
  {
    fetch: app.fetch,
    port,
  },
  (info) => {
    logger.info(
      {
        port: info.port,
        url: `http://localhost:${info.port}`,
      },
      'server listening',
    )
  },
)

registerShutdownHandlers(async () => {
  // In-flight HTTP requests can still be waiting for the icon worker.
  const serviceResults = await Promise.allSettled([closeServer(server), scheduledJobs.stop()])
  operationLog.stop()

  const backgroundResults = await Promise.allSettled([
    stopBuiltinIconWorker(),
    iconSearchPreparation,
  ])
  await closeDb()

  for (const result of [...serviceResults, ...backgroundResults]) {
    if (result.status === 'rejected') throw result.reason
  }
})
