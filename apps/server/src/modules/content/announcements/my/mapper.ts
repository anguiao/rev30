import type { AnnouncementMyDetail, AnnouncementMyListItem } from '@rev30/contracts'
import { toIsoDateTime } from '@rev30/utils'
import { announcements } from '../../../../db/schema'

export type AnnouncementRow = typeof announcements.$inferSelect
type MyAnnouncementListRow = Pick<AnnouncementRow, keyof AnnouncementMyListItem>

export function toMyAnnouncementListItem(row: MyAnnouncementListRow): AnnouncementMyListItem {
  if (!row.publishedAt) {
    throw new Error('Expected published announcement')
  }

  return {
    id: row.id,
    type: row.type as AnnouncementMyListItem['type'],
    title: row.title,
    summary: row.summary,
    pinned: row.pinned,
    publishedAt: toIsoDateTime(row.publishedAt),
  }
}

export function toMyAnnouncementDetail(row: AnnouncementRow): AnnouncementMyDetail {
  return {
    ...toMyAnnouncementListItem(row),
    contentHtml: row.contentHtml,
  }
}
