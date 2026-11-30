import type { IconifyJSON } from '@iconify/types'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getBuiltinIconSubset } from '../../../src/modules/icons/builtin'

const lucideIconSet: IconifyJSON = {
  prefix: 'lucide',
  icons: {
    moon: {
      body: '<path d="moon" />',
    },
    sun: {
      body: '<path d="sun" />',
    },
  },
  aliases: {
    day: {
      parent: 'sun',
    },
  },
  width: 24,
  height: 24,
}

const mocks = vi.hoisted(() => ({
  lookupCollection: vi.fn(),
  lookupCollections: vi.fn(),
}))

vi.mock('@iconify/json', () => ({
  lookupCollection: mocks.lookupCollection,
  lookupCollections: mocks.lookupCollections,
}))
vi.mock(
  '../../../src/modules/icons/builtin-reader',
  () => import('../../helpers/builtin-icon-worker'),
)

describe('builtin icons', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.lookupCollections.mockResolvedValue({
      lucide: {
        name: 'Lucide',
      },
      'cache-test': {
        name: 'Cache Test',
      },
    })
    mocks.lookupCollection.mockImplementation(async (prefix: string) =>
      prefix === 'lucide' ? lucideIconSet : null,
    )
  })

  it('returns requested Iconify JSON subsets with stable aliases', async () => {
    const body = await getBuiltinIconSubset('lucide', ['sun', 'moon'])

    expect(body).toMatchObject({
      prefix: 'lucide',
      width: 24,
      height: 24,
      aliases: {},
    })
    expect(Object.keys(body?.icons ?? {}).sort()).toEqual(['moon', 'sun'])
    expect(body?.icons.sun?.body).toContain('sun')
    expect(body?.icons.moon?.body).toContain('moon')
    expect(body?.not_found).toBeUndefined()
  })

  it('returns empty icons and not_found when every requested icon is missing', async () => {
    const body = await getBuiltinIconSubset('lucide', ['not-a-real-icon'])

    expect(body?.icons).toEqual({})
    expect(body?.aliases).toEqual({})
    expect(body?.not_found).toEqual(['not-a-real-icon'])
  })

  it('treats an empty icon name as not_found', async () => {
    const body = await getBuiltinIconSubset('lucide', [''])

    expect(body?.icons).toEqual({})
    expect(body?.not_found).toEqual([''])
  })

  it('keeps alias parents when caching single icon subsets', async () => {
    const body = await getBuiltinIconSubset('lucide', ['day'])

    expect(body?.icons.sun?.body).toContain('sun')
    expect(body?.aliases?.day).toEqual({ parent: 'sun' })
    expect(body?.not_found).toBeUndefined()
  })

  it('reuses cached single icon subsets without reloading the collection', async () => {
    const cacheTestIconSet: IconifyJSON = {
      prefix: 'cache-test',
      icons: {
        cached: {
          body: '<path d="cached" />',
        },
      },
    }

    mocks.lookupCollection.mockImplementation(async (prefix: string) =>
      prefix === 'cache-test' ? cacheTestIconSet : null,
    )

    const first = await getBuiltinIconSubset('cache-test', ['cached'])
    mocks.lookupCollection.mockClear()
    const second = await getBuiltinIconSubset('cache-test', ['cached'])

    expect(first?.icons.cached?.body).toContain('cached')
    expect(second?.icons.cached?.body).toContain('cached')
    expect(mocks.lookupCollection).not.toHaveBeenCalled()
  })

  it('returns null for missing collections', async () => {
    await expect(getBuiltinIconSubset('not-a-prefix', ['sun'])).resolves.toBeNull()
  })

  it('serves a cached icon while a different icon is waiting for the worker', async () => {
    const cached = await getBuiltinIconSubset('lucide', ['moon'])
    mocks.lookupCollection.mockClear()
    let finishRead!: (collection: IconifyJSON) => void
    mocks.lookupCollection.mockReturnValueOnce(
      new Promise<IconifyJSON>((resolve) => {
        finishRead = resolve
      }),
    )
    const pending = getBuiltinIconSubset('lucide', ['another-icon'])
    try {
      await vi.waitFor(() => expect(mocks.lookupCollection).toHaveBeenCalledOnce())
      expect(await getBuiltinIconSubset('lucide', ['moon'])).toEqual(cached)
    } finally {
      finishRead(lucideIconSet)
    }
    expect((await pending)?.not_found).toEqual(['another-icon'])
  })
})
