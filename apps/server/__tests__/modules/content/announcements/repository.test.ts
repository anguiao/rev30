import { randomUUID } from 'node:crypto'
import {
  ANNOUNCEMENT_STATUS_DRAFT,
  ANNOUNCEMENT_TARGET_TYPE_ROLE,
  ANNOUNCEMENT_VISIBILITY_TARGETED,
  ROLE_STATUS_DISABLED,
} from '@rev30/contracts'
import { eq } from 'drizzle-orm'
import { describe, expect, vi } from 'vitest'
import { announcements, announcementTargets } from '../../../../src/db/schema'
import { AnnouncementInvalidTargetError } from '../../../../src/modules/content/announcements/errors'
import { createMyAnnouncementRepository } from '../../../../src/modules/content/announcements/my/repository'
import { createAnnouncementRepository } from '../../../../src/modules/content/announcements/repository'
import { toUser } from '../../../../src/modules/system/users/mapper'
import { dbTest } from '../../../fixtures/database'
import { createSystemRoleFixture, createSystemUserFixture } from '../../../helpers/system'

describe('announcement repository', () => {
  dbTest('omits body columns from both announcement list queries', async ({ db }) => {
    const reader = await createSystemUserFixture(db, { username: 'announcement-reader' })
    const query = { page: 1, pageSize: 20, keyword: 'meeting' }
    const prepare = vi.spyOn(db._.session, 'prepareQuery')

    await createAnnouncementRepository(db).list(query)
    await createMyAnnouncementRepository(db).list(toUser(reader), query)

    const listQueries = prepare.mock.calls
      .map(([preparedQuery]) => preparedQuery.sql)
      .filter((sql) => sql.includes(' order by '))
    expect(listQueries).toHaveLength(2)
    for (const sql of listQueries) {
      const [selectedColumns] = sql.split(' from ')
      expect(selectedColumns).not.toMatch(/\*|\bcontent_(json|text|html)\b/)
    }
  })

  dbTest('rolls back publishing writes when a target is invalid', async ({ db }) => {
    const id = randomUUID()
    await db.insert(announcements).values({
      id,
      type: 'notice',
      title: 'Draft',
      visibility: 'all',
      contentJson: { type: 'doc', content: [{ type: 'paragraph' }] },
      contentText: '',
      contentHtml: '<p></p>',
    })
    const role = await createSystemRoleFixture(db, {
      name: 'Disabled',
      code: 'disabled-publish-target',
      status: ROLE_STATUS_DISABLED,
    })
    await expect(
      createAnnouncementRepository(db).update(id, {
        publish: true,
        visibility: ANNOUNCEMENT_VISIBILITY_TARGETED,
        targets: [{ targetType: ANNOUNCEMENT_TARGET_TYPE_ROLE, targetId: role.id }],
      }),
    ).rejects.toThrow(AnnouncementInvalidTargetError)
    const [row] = await db.select().from(announcements).where(eq(announcements.id, id))
    expect(row).toMatchObject({
      status: ANNOUNCEMENT_STATUS_DRAFT,
      visibility: 'all',
      publishedAt: null,
    })
    expect(
      await db.select().from(announcementTargets).where(eq(announcementTargets.announcementId, id)),
    ).toEqual([])
  })
})
