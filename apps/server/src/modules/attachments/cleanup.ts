import { ATTACHMENT_CLEANUP_POLICY_UNREFERENCED } from '@rev30/contracts'
import { subMilliseconds } from '@rev30/utils'
import { and, asc, eq, inArray, isNull, lte, or, sql, type SQL } from 'drizzle-orm'
import { unionAll } from 'drizzle-orm/pg-core'
import type { Logger } from 'pino'
import { z } from 'zod'
import type { Db, DbReader } from '../../db'
import { attachmentReferences, attachments, attachmentUploadSessions } from '../../db/schema'
import { AttachmentStorageListError } from './errors'
import { lockActiveAttachmentsByIds } from './references'
import {
  ATTACHMENT_UPLOAD_STORAGE_PREFIX,
  type AttachmentStorage,
  type AttachmentStorageEntry,
} from './storage'

const cleanupBatchSize = 200

type AttachmentCleanupOptions = {
  signal: AbortSignal
  logger: Logger
}

type AttachmentCleanupResult = {
  deletedCount: number
  failedCount: number
}

function unreferencedAttachmentCondition() {
  return sql`not exists (
    select 1
    from ${attachmentReferences}
    where ${attachmentReferences.attachmentId} = ${attachments.id}
  )`
}

function getUploadIdFromUploadStorageKey(storageKey: string) {
  const filename = storageKey.slice(storageKey.lastIndexOf('/') + 1)
  const extensionSeparator = filename.indexOf('.')

  return extensionSeparator === -1 ? filename : filename.slice(0, extensionSeparator)
}

async function deleteAttachmentStorageObject(
  storage: AttachmentStorage,
  storageKey: string,
  options: AttachmentCleanupOptions,
  logFields?: { attachmentId: string } | { uploadId: string },
) {
  const { signal, logger } = options
  signal.throwIfAborted()

  try {
    await storage.delete(storageKey)
  } catch (error) {
    signal.throwIfAborted()
    logger.error(
      { err: error, storageKey, ...logFields },
      'attachment cleanup storage deletion failed',
    )
    return false
  }

  signal.throwIfAborted()
  return true
}

async function findOrphanedUploadKeys(database: DbReader, storageProvider: string, keys: string[]) {
  const uploadIds = keys.map(getUploadIdFromUploadStorageKey)
  const sessionIds = uploadIds.filter((id) => z.regexes.guid.test(id))
  const protectedRows = await unionAll(
    database
      .select({
        storageKey: sql<string | null>`${attachments.storageKey}`.as('storage_key'),
        uploadId: sql<string | null>`null::uuid`.as('upload_id'),
      })
      .from(attachments)
      .where(
        and(
          eq(attachments.storageProvider, storageProvider),
          inArray(attachments.storageKey, keys),
          isNull(attachments.deletedAt),
        ),
      ),
    database
      .select({
        storageKey: sql<string | null>`${attachmentUploadSessions.storageKey}`.as('storage_key'),
        uploadId: sql<string | null>`${attachmentUploadSessions.id}`.as('upload_id'),
      })
      .from(attachmentUploadSessions)
      .where(
        or(
          inArray(attachmentUploadSessions.storageKey, keys),
          inArray(attachmentUploadSessions.id, sessionIds),
        ),
      ),
  )

  const protectedStorageKeys = new Set(
    protectedRows.flatMap((row) => (row.storageKey ? [row.storageKey] : [])),
  )
  const protectedUploadIds = new Set(
    protectedRows.flatMap((row) => (row.uploadId ? [row.uploadId] : [])),
  )
  return keys.filter(
    (key, index) => !protectedStorageKeys.has(key) && !protectedUploadIds.has(uploadIds[index]!),
  )
}

export async function cleanupOrphanedAttachmentUploads(
  database: Db,
  storage: AttachmentStorage,
  retentionMs: number,
  options: AttachmentCleanupOptions,
): Promise<AttachmentCleanupResult> {
  const { signal } = options
  const cutoff = subMilliseconds(new Date(), retentionMs)

  signal.throwIfAborted()
  let entries: AttachmentStorageEntry[]
  try {
    entries = await storage.list(ATTACHMENT_UPLOAD_STORAGE_PREFIX)
  } catch (error) {
    signal.throwIfAborted()
    throw new AttachmentStorageListError(error)
  }
  signal.throwIfAborted()
  const candidates = entries.filter((entry) => entry.modifiedAt.getTime() <= cutoff.getTime())
  const result: AttachmentCleanupResult = { deletedCount: 0, failedCount: 0 }

  for (let start = 0; start < candidates.length; start += cleanupBatchSize) {
    signal.throwIfAborted()
    const keys = candidates.slice(start, start + cleanupBatchSize).map((entry) => entry.key)
    const orphanedKeys = await findOrphanedUploadKeys(database, storage.provider, keys)
    signal.throwIfAborted()

    for (const key of orphanedKeys) {
      if (await deleteAttachmentStorageObject(storage, key, options)) {
        result.deletedCount += 1
      } else {
        result.failedCount += 1
      }
    }
  }

  return result
}

export async function cleanupExpiredAttachmentUploadSessions(
  database: Db,
  storage: AttachmentStorage,
  options: AttachmentCleanupOptions,
): Promise<AttachmentCleanupResult> {
  const { signal } = options
  const cutoff = new Date()
  const expiredSessionIds = database
    .select({ id: attachmentUploadSessions.id })
    .from(attachmentUploadSessions)
    .where(lte(attachmentUploadSessions.expiresAt, cutoff))
    .orderBy(asc(attachmentUploadSessions.expiresAt), asc(attachmentUploadSessions.id))
    .limit(cleanupBatchSize)
    .for('update')
  const result: AttachmentCleanupResult = { deletedCount: 0, failedCount: 0 }

  while (true) {
    signal.throwIfAborted()
    const expiredSessions = await database
      .delete(attachmentUploadSessions)
      .where(inArray(attachmentUploadSessions.id, expiredSessionIds))
      .returning({
        id: attachmentUploadSessions.id,
        storageProvider: attachmentUploadSessions.storageProvider,
        storageKey: attachmentUploadSessions.storageKey,
      })
    signal.throwIfAborted()

    result.deletedCount += expiredSessions.length
    for (const session of expiredSessions) {
      if (!session.storageKey || session.storageProvider !== storage.provider) {
        continue
      }

      if (
        !(await deleteAttachmentStorageObject(storage, session.storageKey, options, {
          uploadId: session.id,
        }))
      ) {
        result.failedCount += 1
      }
    }

    if (expiredSessions.length < cleanupBatchSize) {
      return result
    }
  }
}

export async function cleanupUnreferencedAttachments(
  database: Db,
  storage: AttachmentStorage,
  retentionMs: number,
  options: AttachmentCleanupOptions,
): Promise<AttachmentCleanupResult> {
  const { signal } = options
  const cutoff = subMilliseconds(new Date(), retentionMs)
  const eligible = and(
    isNull(attachments.deletedAt),
    eq(attachments.storageProvider, storage.provider),
    eq(attachments.cleanupPolicy, ATTACHMENT_CLEANUP_POLICY_UNREFERENCED),
    lte(attachments.updatedAt, cutoff),
    unreferencedAttachmentCondition(),
  )
  const result: AttachmentCleanupResult = { deletedCount: 0, failedCount: 0 }
  let afterLastCandidate: SQL | undefined

  while (true) {
    signal.throwIfAborted()
    const candidates = await database
      .select({
        id: attachments.id,
        // Keep the database timestamp's microseconds when resuming the scan.
        updatedAt: sql<string>`${attachments.updatedAt}::text`,
      })
      .from(attachments)
      .where(and(eligible, afterLastCandidate))
      .orderBy(asc(attachments.updatedAt), asc(attachments.id))
      .limit(cleanupBatchSize)
    signal.throwIfAborted()

    for (const candidate of candidates) {
      signal.throwIfAborted()
      const deleted = await database.transaction(async (tx) => {
        signal.throwIfAborted()
        const [locked] = await lockActiveAttachmentsByIds(tx, [candidate.id])
        signal.throwIfAborted()

        if (!locked) {
          return undefined
        }

        const [deleted] = await tx
          .update(attachments)
          .set({ deletedAt: new Date() })
          .where(and(eq(attachments.id, candidate.id), eligible))
          .returning()
        signal.throwIfAborted()

        return deleted
      })
      signal.throwIfAborted()

      if (!deleted) {
        continue
      }

      result.deletedCount += 1
      if (
        !(await deleteAttachmentStorageObject(storage, deleted.storageKey, options, {
          attachmentId: deleted.id,
        }))
      ) {
        result.failedCount += 1
      }
    }

    const lastCandidate = candidates[cleanupBatchSize - 1]
    if (!lastCandidate) {
      return result
    }

    afterLastCandidate = sql`(${attachments.updatedAt}, ${attachments.id}) >
      (${lastCandidate.updatedAt}::timestamptz, ${lastCandidate.id}::uuid)`
  }
}
