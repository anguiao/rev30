import { describe, expect, it } from 'vitest'
import { getDeletedRowCount } from '../../src/db/utils'

describe('getDeletedRowCount', () => {
  it.each([3, 0])('reads a Postgres.js command count of %i with no returned rows', (count) => {
    const result = Object.assign([], {
      count,
      command: 'DELETE',
      columns: [],
      statement: { name: '', string: 'delete from ops_login_logs', types: [], columns: [] },
      state: { status: 'idle', pid: 1, secret: 0 },
    })

    expect(getDeletedRowCount(result)).toBe(count)
  })

  it('rejects a PGlite result without an affected row count', () => {
    expect(() => getDeletedRowCount({ rows: [], fields: [] })).toThrow(
      'Missing affected row count for DELETE',
    )
  })
})
