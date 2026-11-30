import type { IconifyJSON } from '@iconify/types'
import { getIcons } from '@iconify/utils'

export type BuiltinIconRead = { prefix: string } & (
  | { names: string[] }
  | { afterId: string | undefined; limit: number }
)

export type BuiltinIconSelection = {
  setName: string
  subsets: Map<string, IconifyJSON>
}

export type BuiltinIconReply = { selection: BuiltinIconSelection } | { error: unknown }

function pageNames(iconSet: IconifyJSON, afterId: string | undefined, limit: number) {
  const names: string[] = []
  for (const name of Object.keys(iconSet.icons).sort()) {
    if (afterId && `${iconSet.prefix}:${name}` <= afterId) continue
    names.push(name)
    if (names.length === limit) break
  }
  return names
}

export function selectBuiltinIcons(
  iconSet: IconifyJSON,
  request: BuiltinIconRead,
): BuiltinIconSelection {
  const names =
    'names' in request ? request.names : pageNames(iconSet, request.afterId, request.limit)
  const subsets = new Map<string, IconifyJSON>()
  for (const name of names) {
    // With not_found enabled, Iconify also returns a subset for a missing name.
    const subset = getIcons(iconSet, [name], true)!
    if (iconSet.lastModified !== undefined) subset.lastModified = iconSet.lastModified
    subsets.set(name, subset)
  }
  return { setName: iconSet.info?.name ?? iconSet.prefix, subsets }
}
