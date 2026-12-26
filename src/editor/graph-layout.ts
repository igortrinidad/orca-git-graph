// Assigns each commit a lane, and the line segments between each row and the next.

export type LayoutInput = { hash: string; parents: string[] }
export type Segment = { from: number; to: number; color: number }
export type LayoutRow = { lane: number; color: number; segments: Segment[] }
export type Layout = { rows: LayoutRow[]; lanes: number }

type Lane = { hash: string; color: number } | null

function freeLane(lanes: Lane[]): number {
  const index = lanes.indexOf(null)
  return index < 0 ? lanes.length : index
}

export function layoutGraph(commits: readonly LayoutInput[]): Layout {
  // Each hash waits in at most one lane, so two children of a commit join on its line.
  let lanes: Lane[] = []
  let nextColor = 0
  let width = 0
  const rows = commits.map(({ hash, parents }): LayoutRow => {
    let lane = lanes.findIndex((entry) => entry?.hash === hash)
    if (lane < 0) {
      lane = freeLane(lanes)
      lanes[lane] = { hash, color: nextColor++ }
    }
    const { color } = lanes[lane]!
    const next = [...lanes]
    next[lane] = null
    const segments: Segment[] = []
    let moved = -1
    parents.forEach((parent, index) => {
      const waiting = next.findIndex((entry) => entry?.hash === parent)
      if (index === 0 && (waiting < 0 || lane < waiting)) {
        next[lane] = { hash: parent, color }
        if (waiting >= 0) {
          next[waiting] = null
          moved = waiting
        }
        segments.push({ from: lane, to: lane, color })
      } else if (waiting >= 0) {
        segments.push({ from: lane, to: waiting, color: index === 0 ? color : next[waiting]!.color })
      } else {
        const slot = freeLane(next)
        next[slot] = { hash: parent, color: nextColor++ }
        segments.push({ from: lane, to: slot, color: next[slot]!.color })
      }
    })
    lanes.forEach((entry, index) => {
      if (entry && index !== lane) {
        segments.push({ from: index, to: index === moved ? lane : index, color: entry.color })
      }
    })
    width = Math.max(width, lanes.length, next.length)
    while (next.length > 0 && next[next.length - 1] === null) {
      next.pop()
    }
    lanes = next
    return { lane, color, segments }
  })
  return { rows, lanes: width }
}
