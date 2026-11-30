import { and, asc, eq, inArray, isNull } from 'drizzle-orm'
import type { DbExecutor, DbReader } from '../../db'
import { attachmentReferences, attachments } from '../../db/schema'
import { AttachmentReferenceTargetInvalidError } from './errors'

export type AttachmentReferenceSource = {
  sourceType: string
  sourceId: string
  sourceField: string
}

function sourceReferenceCondition(source: AttachmentReferenceSource) {
  return and(
    eq(attachmentReferences.sourceType, source.sourceType),
    eq(attachmentReferences.sourceId, source.sourceId),
    eq(attachmentReferences.sourceField, source.sourceField),
  )
}

export async function lockActiveAttachmentsByIds(executor: DbReader, attachmentIds: string[]) {
  if (attachmentIds.length === 0) {
    return []
  }

  const uniqueIds = [...new Set(attachmentIds)]
  return await executor
    .select()
    .from(attachments)
    .where(and(inArray(attachments.id, uniqueIds), isNull(attachments.deletedAt)))
    .orderBy(asc(attachments.id))
    .for('update')
}

export async function refreshAttachmentReferences(
  executor: DbExecutor,
  source: AttachmentReferenceSource,
  attachmentIds: string[],
) {
  const nextAttachmentIds = new Set(attachmentIds)
  const uniqueAttachmentIds = [...nextAttachmentIds]
  const existingReferences = await executor
    .select({ attachmentId: attachmentReferences.attachmentId })
    .from(attachmentReferences)
    .where(sourceReferenceCondition(source))
  const existingAttachmentIds = existingReferences.map((reference) => reference.attachmentId)
  const lockedAttachments = await lockActiveAttachmentsByIds(executor, [
    ...existingAttachmentIds,
    ...uniqueAttachmentIds,
  ])
  const lockedAttachmentIds = new Set(lockedAttachments.map((attachment) => attachment.id))

  if (uniqueAttachmentIds.some((attachmentId) => !lockedAttachmentIds.has(attachmentId))) {
    throw new AttachmentReferenceTargetInvalidError()
  }

  const removedAttachmentIds = existingAttachmentIds.filter((id) => !nextAttachmentIds.has(id))
  if (
    removedAttachmentIds.length === 0 &&
    existingAttachmentIds.length === nextAttachmentIds.size
  ) {
    return
  }

  await executor.delete(attachmentReferences).where(sourceReferenceCondition(source))

  if (removedAttachmentIds.length > 0) {
    await executor
      .update(attachments)
      .set({ updatedAt: new Date() })
      .where(and(inArray(attachments.id, removedAttachmentIds), isNull(attachments.deletedAt)))
  }

  if (uniqueAttachmentIds.length === 0) {
    return
  }

  await executor.insert(attachmentReferences).values(
    uniqueAttachmentIds.map((attachmentId) => ({
      attachmentId,
      sourceField: source.sourceField,
      sourceId: source.sourceId,
      sourceType: source.sourceType,
    })),
  )
}

export async function deleteAttachmentReferences(
  executor: DbExecutor,
  source: AttachmentReferenceSource,
) {
  await refreshAttachmentReferences(executor, source, [])
}
