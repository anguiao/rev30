import type { Db } from '.'

type DeleteResult = Awaited<ReturnType<Db['delete']>>

export function getDeletedRowCount(result: DeleteResult): number {
  const count = 'count' in result ? result.count : result.affectedRows

  if (count === undefined) {
    throw new Error('Missing affected row count for DELETE')
  }

  return count
}
