import { parentPort } from 'node:worker_threads'
import { lookupCollection } from '@iconify/json'
import type { IconifyJSON } from '@iconify/types'
import {
  selectBuiltinIcons,
  type BuiltinIconRead,
  type BuiltinIconReply,
} from './builtin-collection.ts'

const port = parentPort!
let collection: IconifyJSON | undefined

// The parent dispatches one read at a time and releases the collection when its queue drains.
port.on('message', async (request: BuiltinIconRead | 'release') => {
  if (request === 'release') {
    collection = undefined
    return
  }

  try {
    if (collection?.prefix !== request.prefix) {
      collection = undefined
      collection = await lookupCollection(request.prefix)
    }
    port.postMessage({
      selection: selectBuiltinIcons(collection, request),
    } satisfies BuiltinIconReply)
  } catch (error) {
    port.postMessage({ error } satisfies BuiltinIconReply)
  }
})
