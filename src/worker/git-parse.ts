// Parsers for the NUL-separated git output the graph reads.

export type RefKind = 'head' | 'remote' | 'tag'
export type GitRef = { kind: RefKind; name: string; hash: string; annotated: boolean; upstream: string | null; track: string | null }
export type Commit = { hash: string; parents: string[]; author: string; email: string; date: number; subject: string }
export type Stash = { selector: string; hash: string; base: string; author: string; email: string; date: number; subject: string }
export type FileChange = { status: string; path: string; oldPath: string | null; additions: number | null; deletions: number | null }

export const LOG_FORMAT = '%H%x00%P%x00%an%x00%ae%x00%at%x00%s'
export const STASH_FORMAT = '%gd%x00%H%x00%P%x00%an%x00%ae%x00%at%x00%s'
export const REF_FORMAT =
  '%(refname)%00%(objectname)%00%(*objectname)%00%(symref)%00%(upstream:short)%00%(upstream:track,nobracket)'

/** `git log -z` separates records with the same NUL as the fields, so records are counted off. */
function records(output: string, width: number): string[][] {
  const fields = output.split('\0')
  const rows: string[][] = []
  for (let index = 0; index + width <= fields.length; index += width) {
    rows.push(fields.slice(index, index + width))
  }
  return rows
}

const words = (text: string): string[] => text.split(' ').filter(Boolean)

export function parseLog(output: string): Commit[] {
  return records(output, 6).map(([hash, parents, author, email, date, subject]) => ({
    hash, parents: words(parents), author, email, date: Number(date) * 1000, subject
  }))
}

export function parseStashes(output: string): Stash[] {
  return records(output, 7).map(([selector, hash, parents, author, email, date, subject]) => ({
    selector, hash, base: words(parents)[0] ?? '', author, email, date: Number(date) * 1000, subject
  }))
}

const REF_PREFIXES: [string, RefKind][] = [['refs/heads/', 'head'], ['refs/remotes/', 'remote'], ['refs/tags/', 'tag']]

export function parseRefs(output: string): GitRef[] {
  return output.split(/\r?\n/).flatMap((line) => {
    const [refname, object, peeled, symref, upstream, track] = line.split('\0')
    const prefix = REF_PREFIXES.find(([start]) => refname.startsWith(start))
    // A symbolic ref such as origin/HEAD only repeats another branch.
    if (!prefix || symref) {
      return []
    }
    return [{
      kind: prefix[1], name: refname.slice(prefix[0].length), hash: peeled || object,
      annotated: Boolean(peeled), upstream: upstream || null, track: track || null
    }]
  })
}

/** Joins `--name-status -z` with `--numstat -z`; both list the same files in the same order. */
export function parseChanges(nameStatus: string, numstat: string): FileChange[] {
  const counts = new Map<string, [number | null, number | null]>()
  const stats = numstat.split('\0')
  for (let index = 0; index < stats.length; index++) {
    const match = /^(-|\d+)\t(-|\d+)\t([\s\S]*)$/.exec(stats[index])
    if (!match) {
      continue
    }
    // A rename leaves the path empty and puts the old and new paths in the next two fields.
    const path = match[3] || stats[(index += 2)]
    const count = (text: string): number | null => (text === '-' ? null : Number(text))
    counts.set(path, [count(match[1]), count(match[2])])
  }
  const fields = nameStatus.split('\0')
  const changes: FileChange[] = []
  for (let index = 0; index + 1 < fields.length; ) {
    const status = fields[index++][0]
    const oldPath = status === 'R' || status === 'C' ? fields[index++] : null
    const path = fields[index++]
    const [additions, deletions] = counts.get(path) ?? [null, null]
    changes.push({ status, path, oldPath, additions, deletions })
  }
  return changes
}
