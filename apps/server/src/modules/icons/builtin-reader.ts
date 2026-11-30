import { Worker } from 'node:worker_threads'
import type { BuiltinIconRead, BuiltinIconReply, BuiltinIconSelection } from './builtin-collection'
import { BuiltinIconReaderBusyError } from './errors'

declare const __PACKAGED_BUILTIN_ICON_WORKER__: string
const workerFile =
  typeof __PACKAGED_BUILTIN_ICON_WORKER__ === 'string'
    ? __PACKAGED_BUILTIN_ICON_WORKER__
    : './builtin-worker.ts'

type PendingRead = {
  request: BuiltinIconRead
  resolve: (selection: BuiltinIconSelection) => void
  reject: (error: unknown) => void
}

const maxPendingReads = 128
let active: { worker: Worker; queue: PendingRead[] } | undefined

function getBuiltinIconWorker() {
  if (active) return active

  const worker = new Worker(new URL(workerFile, import.meta.url))
  const queue: PendingRead[] = []
  worker.on('message', (reply: BuiltinIconReply) => {
    const completed = queue.shift()!
    if ('error' in reply) completed.reject(reply.error)
    else completed.resolve(reply.selection)

    const next = queue[0]
    if (next) {
      worker.postMessage(next.request)
    } else {
      worker.postMessage('release')
      worker.unref()
    }
  })

  function discardWorker(error: Error) {
    if (active?.worker === worker) active = undefined
    for (const read of queue.splice(0)) read.reject(error)
  }
  worker.once('error', discardWorker)
  worker.once('exit', (code) => discardWorker(new Error(`Builtin icon worker exited (${code})`)))
  worker.unref()
  active = { worker, queue }
  return active
}

export function startBuiltinIconWorker() {
  getBuiltinIconWorker()
}

export async function stopBuiltinIconWorker() {
  await active?.worker.terminate()
}

export async function readBuiltinIconData(request: BuiltinIconRead): Promise<BuiltinIconSelection> {
  const { worker, queue } = getBuiltinIconWorker()
  if (queue.length >= maxPendingReads) throw new BuiltinIconReaderBusyError()
  return new Promise((resolve, reject) => {
    queue.push({ request, resolve, reject })
    if (queue.length === 1) {
      worker.ref()
      worker.postMessage(request)
    }
  })
}
