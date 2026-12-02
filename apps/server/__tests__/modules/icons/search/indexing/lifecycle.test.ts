import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest'
import {
  customIconSetIcons,
  customIconSets,
  iconSearchDocuments,
  iconSearchDocumentsStaging,
  iconSearchIndexState,
} from '../../../../../src/db/schema'
import {
  prepareIconSearchIndex,
  startIconSearchIndexPreparation,
} from '../../../../../src/modules/icons/search/indexing/lifecycle'
import * as artifacts from '../../../../../src/modules/icons/search/artifacts/reader'
import {
  IconSearchPreparingError,
  IconSearchUnavailableError,
} from '../../../../../src/modules/icons/errors'
import {
  deleteCustomIconSearchDocument,
  syncCustomIconSearchDocument,
} from '../../../../../src/modules/icons/search/indexing/sync'
import {
  assertIconSearchAvailable,
  lockIconSearchWrites,
  setIconSearchStatus,
} from '../../../../../src/modules/icons/search/indexing/state'
import {
  builtinSearchFacts,
  replaceIconSearchDocuments,
  testIconSearchState,
} from '../../../../fixtures/icon-search'
import { deriveCustomIconSearchFacts } from '../../../../../src/modules/icons/search/facts'
import { eq } from 'drizzle-orm'
import { dbTest } from '../../../../fixtures/database'
import { migratePGlite } from '../../../../../src/db/migrate'
import { relations } from '../../../../../src/db/relations'
import { ICON_PACKAGE_VERSION } from '../../../../../src/modules/icons/builtin'

const document = builtinSearchFacts('lucide', 'camera', { collection: 'Lucide' })
const updatedDocument = builtinSearchFacts('tabler', 'camera', { collection: 'Tabler' })
const state = { ...testIconSearchState, indexVersion: 'same', iconPackageVersion: 'icons-v1' }

afterEach(() => {
  setIconSearchStatus('ready')
  vi.restoreAllMocks()
})

describe('icon search lifecycle', () => {
  dbTest('records a missing manifest as an asynchronous unavailable state', async ({ db }) => {
    const logger = { error: vi.fn() }
    vi.spyOn(artifacts, 'readIconSearchManifest').mockRejectedValueOnce(
      new Error('missing manifest'),
    )
    const preparation = startIconSearchIndexPreparation(db, logger)
    expect(assertIconSearchAvailable).toThrow(IconSearchPreparingError)
    await preparation
    expect(assertIconSearchAvailable).toThrow(IconSearchUnavailableError)
    expect(logger.error).toHaveBeenCalledOnce()
  })

  dbTest(
    'keeps a compatible index available while loading artifacts and after a load failure',
    async ({ db }) => {
      await replaceIconSearchDocuments(db, [document], state)
      await expect(
        prepareIconSearchIndex(db, {
          installedIconPackageVersion: state.iconPackageVersion,
          loadArtifacts: async () => {
            expect(assertIconSearchAvailable).not.toThrow()
            throw new Error('missing manifest')
          },
        }),
      ).rejects.toThrow('missing manifest')
      expect(assertIconSearchAvailable).not.toThrow()
    },
  )

  dbTest(
    'keeps incompatible committed documents unavailable after a failed update',
    async ({ db }) => {
      const previous = { ...state, indexRulesVersion: 'previous-rules' }
      await replaceIconSearchDocuments(db, [document], previous)
      await expect(
        prepareIconSearchIndex(db, {
          installedIconPackageVersion: state.iconPackageVersion,
          loadArtifacts: async () => {
            expect(assertIconSearchAvailable).toThrow(IconSearchPreparingError)
            return { manifest: previous, documents: [document] }
          },
        }),
      ).rejects.toThrow('incompatible index rules')
      expect(assertIconSearchAvailable).toThrow(IconSearchUnavailableError)
      expect(await db.select().from(iconSearchIndexState)).toEqual([
        expect.objectContaining({ indexRulesVersion: previous.indexRulesVersion }),
      ])
    },
  )

  dbTest('rejects artifacts built for a different installed icon package', async ({ db }) => {
    const logger = { error: vi.fn() }
    vi.spyOn(artifacts, 'readIconSearchManifest').mockResolvedValueOnce({
      formatVersion: 6,
      contentFingerprint: '0'.repeat(64),
      iconPackageVersion: 'icons-v1',
      indexRulesVersion: state.indexRulesVersion,
      officialChecksums: Array<string>(4).fill('0'.repeat(64)),
      indexVersion: 'same',
      counts: {
        definitions: 1,
        aliases: 0,
        documents: 1,
        chineseDocuments: 0,
      },
      files: [],
    })
    await startIconSearchIndexPreparation(db, logger)
    expect(assertIconSearchAvailable).toThrow(IconSearchUnavailableError)
    expect(logger.error).toHaveBeenCalledWith(
      { err: new Error('Icon search artifacts do not match the installed icon package') },
      'icon search index preparation failed',
    )
  })

  dbTest('backfills current custom business rows on the first committed index', async ({ db }) => {
    const [set] = await db
      .insert(customIconSets)
      .values({ prefix: 'acme', name: 'Acme', description: null })
      .returning()
    await db.insert(customIconSetIcons).values({
      setId: set!.id,
      name: 'logo',
      body: '<path/>',
      width: 24,
      height: 24,
      palette: false,
    })
    await prepareIconSearchIndex(db, {
      installedIconPackageVersion: state.iconPackageVersion,
      loadArtifacts: async () => ({ manifest: state, documents: [document] }),
    })
    expect((await db.select().from(iconSearchDocuments)).map((row) => row.id).sort()).toEqual([
      'acme:logo',
      'lucide:camera',
    ])
  })

  dbTest('reuses the same committed version without reading document artifacts', async ({ db }) => {
    await replaceIconSearchDocuments(db, [document], state)
    const readDocuments = vi.fn(async function* () {
      yield document
    })
    await expect(
      prepareIconSearchIndex(db, {
        installedIconPackageVersion: state.iconPackageVersion,
        loadArtifacts: async () => ({
          manifest: state,
          documents: { [Symbol.asyncIterator]: readDocuments },
        }),
      }),
    ).resolves.toBe('reused')
    expect(readDocuments).not.toHaveBeenCalled()
  })

  dbTest('updates builtins for data-only changes and rolls back failed imports', async ({ db }) => {
    await replaceIconSearchDocuments(
      db,
      [
        document,
        deriveCustomIconSearchFacts({
          prefix: 'acme',
          name: 'logo',
          collection: 'Acme',
          palette: false,
          customIconId: '019938cd-c937-7000-8000-000000000001',
          keywords: [],
        }),
      ],
      state,
    )
    await prepareIconSearchIndex(db, {
      installedIconPackageVersion: state.iconPackageVersion,
      loadArtifacts: async () => ({
        manifest: { ...state, indexVersion: 'data-v2-index' },
        documents: [updatedDocument],
      }),
    })
    expect((await db.select().from(iconSearchDocuments)).map((row) => row.id).sort()).toEqual([
      'acme:logo',
      'tabler:camera',
    ])

    await expect(
      prepareIconSearchIndex(db, {
        installedIconPackageVersion: state.iconPackageVersion,
        loadArtifacts: async () => ({
          manifest: { ...state, indexVersion: 'broken' },
          documents: (function* () {
            yield document
            throw new Error('broken artifact')
          })(),
        }),
      }),
    ).rejects.toThrow('broken artifact')
    expect((await db.select().from(iconSearchDocuments)).map((row) => row.id).sort()).toEqual([
      'acme:logo',
      'tabler:camera',
    ])
  })

  dbTest(
    'discards staged batches when the document stream fails before publication',
    async ({ db }) => {
      await replaceIconSearchDocuments(db, [document], state)
      await expect(
        prepareIconSearchIndex(db, {
          installedIconPackageVersion: state.iconPackageVersion,
          loadArtifacts: async () => ({
            manifest: { ...state, indexVersion: 'stream-failure' },
            documents: (async function* () {
              for (let index = 0; index < 1_001; index++) {
                yield builtinSearchFacts('bulk', `icon-${index}`)
              }
              throw new Error('artifact checksum mismatch')
            })(),
          }),
        }),
      ).rejects.toThrow('artifact checksum mismatch')
      expect(await db.select().from(iconSearchDocuments)).toEqual([
        expect.objectContaining({ id: document.id }),
      ])
      expect(await db.select().from(iconSearchDocumentsStaging)).toEqual([])
      expect(await db.select().from(iconSearchIndexState)).toEqual([
        expect.objectContaining({ indexVersion: state.indexVersion }),
      ])
    },
  )

  dbTest('re-derives custom documents when search rules change', async ({ db }) => {
    const [set] = await db
      .insert(customIconSets)
      .values({ prefix: 'acme', name: 'Current Set', description: null })
      .returning()
    const [icon] = await db
      .insert(customIconSetIcons)
      .values({
        setId: set!.id,
        name: 'current-name',
        body: '<path/>',
        width: 24,
        height: 24,
        palette: false,
      })
      .returning()
    await replaceIconSearchDocuments(
      db,
      [
        document,
        deriveCustomIconSearchFacts({
          prefix: 'acme',
          name: 'stale',
          collection: 'Acme',
          palette: false,
          customIconId: icon!.id,
          keywords: [],
        }),
      ],
      { ...state, indexRulesVersion: 'old' },
    )
    await prepareIconSearchIndex(db, {
      installedIconPackageVersion: state.iconPackageVersion,
      loadArtifacts: async () => ({
        manifest: { ...state, indexVersion: 'rules-v2' },
        documents: [document],
      }),
    })
    expect((await db.select().from(iconSearchDocuments)).map((row) => row.id).sort()).toEqual([
      'acme:current-name',
      'lucide:camera',
    ])
  })

  dbTest('reads and stages custom icons in batches before publishing them', async ({ db }) => {
    await replaceIconSearchDocuments(db, [], { ...state, indexRulesVersion: 'old' })
    const [set] = await db
      .insert(customIconSets)
      .values({ prefix: 'acme', name: 'Acme' })
      .returning()
    const icons = await db
      .insert(customIconSetIcons)
      .values(
        Array.from({ length: 1_001 }, (_, index) => ({
          setId: set!.id,
          name: `icon-${index}`,
          body: '<path/>',
          width: 24,
          height: 24,
        })),
      )
      .returning({ id: customIconSetIcons.id })
    const ids = icons.map((icon) => icon.id).sort()
    const prepare = vi.spyOn(db._.session, 'prepareQuery')

    await prepareIconSearchIndex(db, {
      installedIconPackageVersion: state.iconPackageVersion,
      loadArtifacts: async () => ({ manifest: state, documents: [] }),
    })

    const queries = prepare.mock.calls.map(([query]) => query)
    const reads = queries.filter((query) => query.sql.includes('from "custom_icon_set_icons"'))
    expect(reads.map((query) => query.params)).toEqual([[1_000], [ids[999], 1_000]])
    const inserts = queries.filter((query) => query.sql.includes('jsonb_to_recordset'))
    const batchSizes = inserts.map(
      (query) => (JSON.parse(String(query.params[0])) as unknown[]).length,
    )
    expect(batchSizes).toEqual([1_000, 1])

    const published = await db
      .select({ id: iconSearchDocuments.customIconId })
      .from(iconSearchDocuments)
      .orderBy(iconSearchDocuments.customIconId)
    expect(published.map((icon) => icon.id)).toEqual(ids)
  })

  dbTest(
    'includes custom edits made while artifact staging is paused between batches',
    async ({ db }) => {
      const [set] = await db
        .insert(customIconSets)
        .values({ prefix: 'acme', name: 'Acme', description: null })
        .returning()
      const [editedIcon, deletedIcon] = await db
        .insert(customIconSetIcons)
        .values([
          {
            setId: set!.id,
            name: 'old-name',
            body: '<path/>',
            width: 24,
            height: 24,
            palette: false,
          },
          {
            setId: set!.id,
            name: 'remove-me',
            body: '<path/>',
            width: 24,
            height: 24,
            palette: false,
          },
        ])
        .returning()
      await replaceIconSearchDocuments(db, [], { ...state, indexRulesVersion: 'old' })

      const documents = Array.from({ length: 1_001 }, (_, index) =>
        builtinSearchFacts('bulk', `icon-${index}`),
      )
      let markStaged!: () => void
      const staged = new Promise<void>((resolve) => {
        markStaged = resolve
      })
      let resumeImport!: () => void
      const resume = new Promise<void>((resolve) => {
        resumeImport = resolve
      })
      let rebuildFinished = false
      const rebuild = prepareIconSearchIndex(db, {
        installedIconPackageVersion: state.iconPackageVersion,
        loadArtifacts: async () => ({
          manifest: { ...state, indexVersion: 'rebuilt' },
          documents: (async function* () {
            for (const item of documents.slice(0, 1_000)) yield item
            markStaged()
            await resume
            yield documents[1_000]!
          })(),
        }),
      }).then((result) => {
        rebuildFinished = true
        return result
      })

      // The barrier observes staging progress on this connection, not PostgreSQL isolation.
      await staged
      try {
        expect(await db.select().from(iconSearchDocumentsStaging)).toHaveLength(1_000)
        await db.execute('SELECT 1')
        expect(rebuildFinished).toBe(false)
        await db.transaction(async (tx) => {
          await lockIconSearchWrites(tx)
          await tx
            .update(customIconSetIcons)
            .set({ name: 'new-name', keywords: ['fresh'] })
            .where(eq(customIconSetIcons.id, editedIcon!.id))
          await syncCustomIconSearchDocument(tx, {
            prefix: 'acme',
            name: 'new-name',
            collection: 'Acme',
            palette: false,
            customIconId: editedIcon!.id,
            keywords: ['fresh'],
          })
          await tx
            .update(customIconSetIcons)
            .set({ deletedAt: new Date() })
            .where(eq(customIconSetIcons.id, deletedIcon!.id))
          await deleteCustomIconSearchDocument(tx, deletedIcon!.id)
        })
        expect(rebuildFinished).toBe(false)
      } finally {
        resumeImport()
        await rebuild
      }
      await expect(rebuild).resolves.toBe('updated')

      const customRows = await db
        .select()
        .from(iconSearchDocuments)
        .where(eq(iconSearchDocuments.source, 'custom'))
      expect(customRows).toEqual([
        expect.objectContaining({ id: 'acme:new-name', customIconId: editedIcon!.id }),
      ])
    },
  )

  dbTest('rolls back documents and state when the SQL switch fails', async ({ db }) => {
    await replaceIconSearchDocuments(
      db,
      [
        document,
        deriveCustomIconSearchFacts({
          prefix: 'acme',
          name: 'collision',
          collection: 'Acme',
          palette: false,
          customIconId: '019938cd-c937-7000-8000-000000000003',
          keywords: [],
        }),
      ],
      state,
    )
    await db.execute(`
      CREATE FUNCTION fail_icon_search_state_switch() RETURNS trigger AS $$
      BEGIN
        IF NEW.index_version = 'broken-switch' THEN
          RAISE EXCEPTION 'forced switch failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `)
    await db.execute(`
      CREATE TRIGGER fail_icon_search_state_switch
      BEFORE INSERT ON icon_search_index_state
      FOR EACH ROW EXECUTE FUNCTION fail_icon_search_state_switch()
    `)

    await expect(
      prepareIconSearchIndex(db, {
        installedIconPackageVersion: state.iconPackageVersion,
        loadArtifacts: async () => ({
          manifest: { ...state, indexVersion: 'broken-switch' },
          documents: [updatedDocument],
        }),
      }),
    ).rejects.toThrow()
    expect((await db.select().from(iconSearchDocuments)).map((row) => row.id).sort()).toEqual([
      'acme:collision',
      'lucide:camera',
    ])
    expect(await db.select().from(iconSearchIndexState)).toEqual([
      expect.objectContaining({ indexVersion: 'same', documentCount: 2 }),
    ])
  })

  dbTest(
    'keeps canonical constraints and indexes after repeated table switches',
    async ({ db }) => {
      await prepareIconSearchIndex(db, {
        installedIconPackageVersion: state.iconPackageVersion,
        loadArtifacts: async () => ({ manifest: state, documents: [document] }),
      })
      await prepareIconSearchIndex(db, {
        installedIconPackageVersion: state.iconPackageVersion,
        loadArtifacts: async () => ({
          manifest: { ...state, indexVersion: 'second' },
          documents: [document],
        }),
      })
      const indexes = await db.execute<{ indexname: string }>(`
      SELECT indexname FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'icon_search_documents'
      ORDER BY indexname
    `)
      const indexRows = Array.isArray(indexes) ? indexes : indexes.rows
      expect(indexRows.map((row) => row.indexname)).toEqual([
        'icon_search_documents_custom_icon_id_unique',
        'icon_search_documents_exact_keys_gin',
        'icon_search_documents_name_idx',
        'icon_search_documents_pkey',
        'icon_search_documents_primary_tokens_gin',
        'icon_search_documents_related_tokens_gin',
        'icon_search_documents_search_vector_gin',
        'icon_search_documents_source_prefix_id_idx',
        'icon_search_documents_tokens_gin',
      ])
    },
  )

  test('preserves the import error when staging cleanup also fails', async () => {
    const client = await PGlite.create()
    try {
      await migratePGlite(client)
      const database = drizzle({ client, relations })
      await replaceIconSearchDocuments(database, [document], state)
      const importError = new Error('artifact checksum mismatch')
      const onCleanupError = vi.fn()

      await expect(
        prepareIconSearchIndex(database, {
          installedIconPackageVersion: state.iconPackageVersion,
          loadArtifacts: async () => ({
            manifest: { ...state, indexVersion: 'import-and-cleanup-failed' },
            documents: (async function* () {
              await database.execute(`
                CREATE FUNCTION fail_staging_cleanup() RETURNS trigger AS $$
                BEGIN
                  RAISE EXCEPTION 'forced cleanup failure';
                END;
                $$ LANGUAGE plpgsql
              `)
              await database.execute(`
                CREATE TRIGGER fail_staging_cleanup
                BEFORE DELETE ON icon_search_documents_staging
                FOR EACH STATEMENT EXECUTE FUNCTION fail_staging_cleanup()
              `)
              yield document
              throw importError
            })(),
          }),
          onCleanupError,
        }),
      ).rejects.toBe(importError)

      expect(onCleanupError).toHaveBeenCalledExactlyOnceWith(expect.any(Error))
      expect(assertIconSearchAvailable).not.toThrow()
      expect(await database.select().from(iconSearchDocuments)).toEqual([
        expect.objectContaining({ id: document.id }),
      ])
      expect(await database.select().from(iconSearchIndexState)).toEqual([
        expect.objectContaining({ indexVersion: state.indexVersion }),
      ])
    } finally {
      await client.close()
    }
  })

  test('keeps the committed index ready when old-table cleanup fails', async () => {
    const client = await PGlite.create()
    onTestFinished(() => client.close())
    await migratePGlite(client)
    const database = drizzle({ client, relations })
    await replaceIconSearchDocuments(database, [document], state)
    await database.execute(`
      CREATE FUNCTION fail_old_icon_cleanup() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'forced cleanup failure';
      END;
      $$ LANGUAGE plpgsql
    `)
    await database.execute(`
      CREATE TRIGGER fail_old_icon_cleanup
      BEFORE DELETE ON icon_search_documents
      FOR EACH STATEMENT EXECUTE FUNCTION fail_old_icon_cleanup()
    `)
    const onCleanupError = vi.fn()
    await expect(
      prepareIconSearchIndex(database, {
        installedIconPackageVersion: state.iconPackageVersion,
        loadArtifacts: async () => ({
          manifest: { ...state, indexVersion: 'cleanup-failed' },
          documents: [updatedDocument],
        }),
        onCleanupError,
      }),
    ).resolves.toBe('updated')
    expect(assertIconSearchAvailable).not.toThrow()
    expect(await database.select().from(iconSearchIndexState)).toEqual([
      expect.objectContaining({ indexVersion: 'cleanup-failed' }),
    ])
    expect(onCleanupError).toHaveBeenCalledWith(expect.any(Error))
  })

  test('logs an old-table cleanup failure from background preparation', async () => {
    const client = await PGlite.create()
    onTestFinished(() => client.close())
    await migratePGlite(client)
    const database = drizzle({ client, relations })
    await replaceIconSearchDocuments(database, [document], state)
    await database.execute(`
      CREATE FUNCTION fail_background_icon_cleanup() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'forced background cleanup failure';
      END;
      $$ LANGUAGE plpgsql
    `)
    await database.execute(`
      CREATE TRIGGER fail_background_icon_cleanup
      BEFORE DELETE ON icon_search_documents
      FOR EACH STATEMENT EXECUTE FUNCTION fail_background_icon_cleanup()
    `)
    const logger = { error: vi.fn() }
    const manifest = {
      formatVersion: 6 as const,
      contentFingerprint: '0'.repeat(64),
      iconPackageVersion: ICON_PACKAGE_VERSION,
      indexRulesVersion: state.indexRulesVersion,
      officialChecksums: Array<string>(4).fill('0'.repeat(64)),
      indexVersion: 'background-cleanup-failed',
      counts: {
        definitions: 1,
        aliases: 0,
        documents: 1,
        chineseDocuments: 0,
      },
      files: [],
    }
    vi.spyOn(artifacts, 'readIconSearchManifest').mockResolvedValueOnce(manifest)
    vi.spyOn(artifacts, 'iterateIconSearchArtifacts').mockImplementationOnce(async function* () {
      yield document
    })
    await startIconSearchIndexPreparation(database, logger)

    expect(assertIconSearchAvailable).not.toThrow()
    expect(logger.error).toHaveBeenCalledWith(
      {
        err: expect.objectContaining({
          message: expect.stringContaining('icon_search_documents_staging'),
        }),
      },
      'icon search index cleanup failed',
    )
  })
})
