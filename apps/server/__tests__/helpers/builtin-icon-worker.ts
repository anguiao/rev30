import {
  selectBuiltinIcons,
  type BuiltinIconRead,
} from '../../src/modules/icons/builtin-collection'

// Use the test's current Iconify fixture in place of the native thread.
export async function readBuiltinIconData(request: BuiltinIconRead) {
  const { lookupCollection } = await import('@iconify/json')
  return selectBuiltinIcons(await lookupCollection(request.prefix), request)
}
