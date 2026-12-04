import { z } from 'zod'
import { nonBlankString, paginationQuerySchema, uuidString } from './common'
import { optionalQueryValue, optionalTrimmedQueryString } from './query'

export const ATTACHMENT_READ_POLICY_SIGNED = 'signed'
export const ATTACHMENT_READ_POLICY_AUTHENTICATED = 'authenticated'
export const ATTACHMENT_CLEANUP_POLICY_MANUAL = 'manual'
export const ATTACHMENT_CLEANUP_POLICY_UNREFERENCED = 'unreferenced'

export const attachmentReadPolicySchema = z.enum(
  [ATTACHMENT_READ_POLICY_SIGNED, ATTACHMENT_READ_POLICY_AUTHENTICATED],
  '访问方式无效',
)
export const attachmentCleanupPolicySchema = z.enum(
  [ATTACHMENT_CLEANUP_POLICY_MANUAL, ATTACHMENT_CLEANUP_POLICY_UNREFERENCED],
  '清理策略无效',
)

export const attachmentUsageSchema = nonBlankString('上传用途无效')

export const ATTACHMENT_DISPOSITION_INLINE = 'inline'
export const ATTACHMENT_DISPOSITION_ATTACHMENT = 'attachment'

export const attachmentDispositionSchema = z.enum(
  [ATTACHMENT_DISPOSITION_INLINE, ATTACHMENT_DISPOSITION_ATTACHMENT],
  '读取方式无效',
)

const attachmentIdSchema = uuidString('附件 ID 无效')

export const attachmentSchema = z.object({
  id: attachmentIdSchema,
  originalName: nonBlankString(),
  mimeType: nonBlankString(),
  extension: nonBlankString(),
  size: z.number().int().min(0),
  usage: attachmentUsageSchema,
  readPolicy: attachmentReadPolicySchema,
  createdAt: z.iso.datetime(),
})

const optionalUsageQuerySchema = optionalQueryValue(attachmentUsageSchema)
const optionalKeywordSchema = optionalTrimmedQueryString()

export const attachmentCreatedBySchema = z.object({
  id: uuidString('上传人 ID 无效'),
  username: nonBlankString(),
  nickname: nonBlankString(),
})

export const attachmentListQuerySchema = paginationQuerySchema.extend({
  usage: optionalUsageQuerySchema,
  keyword: optionalKeywordSchema,
})

// Lists active raster images readable by all authenticated users.
export const attachmentImageListQuerySchema = attachmentListQuerySchema

export const attachmentImageListResponseSchema = z.object({
  list: z.array(attachmentSchema),
  total: z.number().int().min(0),
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1),
})

export const attachmentReferenceSchema = z.discriminatedUnion('sourceType', [
  z.object({ sourceType: z.literal('announcement') }),
  z.object({
    sourceType: z.literal('user'),
    sourceId: uuidString('引用来源 ID 无效'),
    label: nonBlankString(),
  }),
])

export const attachmentListItemSchema = attachmentSchema.extend({
  createdBy: attachmentCreatedBySchema,
  references: z.array(attachmentReferenceSchema),
})

export const attachmentListResponseSchema = z.object({
  list: z.array(attachmentListItemSchema),
  total: z.number().int().min(0),
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1),
})

export const attachmentTransferRequestSchema = z.object({
  url: nonBlankString(),
  method: z.enum(['GET', 'PUT']),
  headers: z.record(z.string(), z.string()),
  expiresAt: z.iso.datetime(),
})

export const attachmentUploadSessionCreateInputSchema = z
  .object({
    originalName: nonBlankString().max(255, '文件名不能超过 255 个字符'),
    usage: attachmentUsageSchema,
    readPolicy: attachmentReadPolicySchema.default(ATTACHMENT_READ_POLICY_SIGNED),
    cleanupPolicy: attachmentCleanupPolicySchema.default(ATTACHMENT_CLEANUP_POLICY_MANUAL),
    size: z.number().int().min(0),
    contentType: nonBlankString().optional(),
  })
  .strict()

export const attachmentUploadSessionSchema = z.object({
  uploadId: uuidString('上传会话 ID 无效'),
  request: attachmentTransferRequestSchema.extend({
    method: z.literal('PUT'),
  }),
})

export const attachmentUploadSessionCompleteInputSchema = z.object({}).strict().default({})

export const attachmentContentUrlInputSchema = z
  .object({
    disposition: attachmentDispositionSchema.default(ATTACHMENT_DISPOSITION_ATTACHMENT),
  })
  .strict()
  .default({
    disposition: ATTACHMENT_DISPOSITION_ATTACHMENT,
  })

export const attachmentContentUrlSchema = z.object({
  request: attachmentTransferRequestSchema.extend({
    method: z.literal('GET'),
  }),
})

export type AttachmentUsage = z.infer<typeof attachmentUsageSchema>
export type AttachmentReadPolicy = z.infer<typeof attachmentReadPolicySchema>
export type AttachmentCleanupPolicy = z.infer<typeof attachmentCleanupPolicySchema>
export type AttachmentDisposition = z.infer<typeof attachmentDispositionSchema>
export type Attachment = z.infer<typeof attachmentSchema>
export type AttachmentCreatedBy = z.infer<typeof attachmentCreatedBySchema>
export type AttachmentListQuery = z.infer<typeof attachmentListQuerySchema>
export type AttachmentImageListQuery = z.infer<typeof attachmentImageListQuerySchema>
export type AttachmentImageListResponse = z.infer<typeof attachmentImageListResponseSchema>
export type AttachmentListItem = z.infer<typeof attachmentListItemSchema>
export type AttachmentListResponse = z.infer<typeof attachmentListResponseSchema>
export type AttachmentReference = z.infer<typeof attachmentReferenceSchema>
export type AttachmentTransferRequest = z.infer<typeof attachmentTransferRequestSchema>
export type AttachmentUploadSessionCreateInput = z.infer<
  typeof attachmentUploadSessionCreateInputSchema
>
export type AttachmentUploadSession = z.infer<typeof attachmentUploadSessionSchema>
export type AttachmentUploadSessionCompleteInput = z.infer<
  typeof attachmentUploadSessionCompleteInputSchema
>
export type AttachmentContentUrlInput = z.infer<typeof attachmentContentUrlInputSchema>
export type AttachmentContentUrl = z.infer<typeof attachmentContentUrlSchema>
