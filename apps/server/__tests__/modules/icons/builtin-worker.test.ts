import { afterEach, expect, it } from 'vitest'
import { BuiltinIconReaderBusyError } from '../../../src/modules/icons/errors'
import {
  readBuiltinIconData,
  startBuiltinIconWorker,
  stopBuiltinIconWorker,
} from '../../../src/modules/icons/builtin-reader'

afterEach(stopBuiltinIconWorker)

it('completes queued icon and browse reads even when a collection read fails', async () => {
  startBuiltinIconWorker()
  const failed = expect(
    readBuiltinIconData({ prefix: 'missing-test-collection', names: ['sun'] }),
  ).rejects.toThrow()
  const icon = readBuiltinIconData({ prefix: 'lucide', names: ['sun'] })
  const page = readBuiltinIconData({ prefix: 'lucide', afterId: undefined, limit: 2 })
  await failed
  expect((await icon).subsets.get('sun')?.icons.sun?.body).toBeTruthy()
  const { subsets } = await page
  expect(subsets.size).toBe(2)
  for (const [name, subset] of subsets) expect(subset.icons[name]).toBeDefined()
})

it('bounds pending reads, settles them on shutdown, and can start a new reader', async () => {
  const request = { prefix: 'lucide', names: ['sun'] }
  const pending = Promise.allSettled(
    Array.from({ length: 128 }, () => readBuiltinIconData(request)),
  )
  await expect(readBuiltinIconData(request)).rejects.toBeInstanceOf(BuiltinIconReaderBusyError)
  await stopBuiltinIconWorker()
  expect((await pending).some((read) => read.status === 'rejected')).toBe(true)
  expect((await readBuiltinIconData(request)).subsets.has('sun')).toBe(true)
})
