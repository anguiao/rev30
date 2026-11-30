import type { Announcement, AnnouncementListItem, AnnouncementReadStats } from '@rev30/contracts'
import { toIsoDateTime } from '@rev30/utils'
import { announcements } from '../../../db/schema'

export type AnnouncementRow = typeof announcements.$inferSelect
type AnnouncementSummary = Omit<AnnouncementListItem, 'readStats'>
type AnnouncementSummaryRow = Pick<AnnouncementRow, keyof AnnouncementSummary>

export type AnnouncementListEntry = {
  announcement: AnnouncementSummaryRow
  readStats: AnnouncementReadStats | null
}

function toAnnouncementSummary(row: AnnouncementSummaryRow): AnnouncementSummary {
  return {
    id: row.id,
    type: row.type as Announcement['type'],
    title: row.title,
    summary: row.summary,
    visibility: row.visibility as Announcement['visibility'],
    status: row.status as Announcement['status'],
    pinned: row.pinned,
    publishedAt: row.publishedAt ? toIsoDateTime(row.publishedAt) : null,
    createdAt: toIsoDateTime(row.createdAt),
    updatedAt: toIsoDateTime(row.updatedAt),
  }
}

export function toAnnouncement(
  row: AnnouncementRow,
  targets: Announcement['targets'] = [],
): Announcement {
  return {
    ...toAnnouncementSummary(row),
    contentJson: row.contentJson as Announcement['contentJson'],
    contentText: row.contentText,
    contentHtml: row.contentHtml,
    targets,
  }
}

export function toAnnouncementListItem(entry: AnnouncementListEntry): AnnouncementListItem {
  return {
    ...toAnnouncementSummary(entry.announcement),
    readStats: entry.readStats,
  }
}
