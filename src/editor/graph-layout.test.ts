import { assert, test } from 'orca/testing'
import { layoutGraph } from './graph-layout'

test('every line runs unbroken from a commit to each of its parents', () => {
  const commits = [
    { hash: 'a', parents: ['b', 'd'] },
    { hash: 'x', parents: ['c'] },
    { hash: 'b', parents: ['c'] },
    { hash: 'd', parents: ['e'] },
    { hash: 'c', parents: ['e'] },
    { hash: 'e', parents: [] }
  ]
  const { rows } = layoutGraph(commits)
  const row = new Map(commits.map((commit, index) => [commit.hash, index]))
  commits.forEach((commit, start) => {
    for (const parent of commit.parents) {
      let reached = new Set([rows[start].lane])
      for (let index = start; index < row.get(parent)!; index++) {
        reached = new Set(rows[index].segments.filter((segment) => reached.has(segment.from)).map((segment) => segment.to))
      }
      assert.ok(reached.has(rows[row.get(parent)!].lane), `${commit.hash} -> ${parent}`)
    }
  })
  assert.equal(rows[5].segments.length, 0)
})
