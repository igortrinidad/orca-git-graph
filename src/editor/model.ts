// The graph's data: one repository's refs, stashes and loaded commits, as rows.
import '../protocol'
import type { LogQuery, RepoRef, RepoState } from '../protocol'
import { parseLog, parseRefs, parseStashes, type Commit, type GitRef, type Stash } from '../worker/git-parse'
import { layoutGraph, type Layout } from './graph-layout'

export const UNCOMMITTED = '*'
export type Row = Commit & { stash?: Stash; refs: GitRef[] }
export type Settings = {
  pageSize: number; order: LogQuery['order']; dateFormat: string; graphStyle: string
  firstParent: boolean; muteMerges: boolean; muteNonAncestors: boolean; fetchPrune: boolean
}
export type Filter = { branches: string[] | null; remotes: boolean; tags: boolean; stashes: boolean }
export const DEFAULT_FILTER: Filter = { branches: null, remotes: true, tags: true, stashes: true }

const PAGE_LIMIT = 1000

export class GraphModel {
  state: RepoState | null = null
  refs: GitRef[] = []
  rows: Row[] = []
  index = new Map<string, number>()
  layout: Layout = { rows: [], lanes: 0 }
  inHead = new Set<string>()
  hasMore = false
  filter: Filter = DEFAULT_FILTER
  private commits: Commit[] = []
  private stashes: Stash[] = []
  private generation = 0

  constructor(readonly repo: RepoRef, readonly settings: Settings) {}

  private page(skip: number, limit: number): Promise<Commit[]> {
    const { order, firstParent } = this.settings
    const { branches, remotes, tags } = this.filter
    return orca.plugin.request('graph.log', { ...this.repo, skip, limit, branches, remotes, tags, order, firstParent }).then(parseLog)
  }

  /** False when a newer load replaced this one. */
  async refresh(): Promise<boolean> {
    const generation = ++this.generation
    const state = await orca.plugin.request('graph.state', this.repo, { timeoutMs: 60_000 })
    const refs = parseRefs(state.refs)
    // A picked branch may be gone; git log would fail on it.
    const known = new Set(refs.map(fullName))
    const kept = this.filter.branches?.filter((name) => known.has(name)) ?? null
    this.filter = { ...this.filter, branches: kept?.length ? kept : null }
    const wanted = Math.max(this.commits.length, this.settings.pageSize)
    const commits: Commit[] = []
    let hasMore = true
    while (hasMore && commits.length < wanted) {
      const limit = Math.min(wanted - commits.length, PAGE_LIMIT)
      const page = await this.page(commits.length, limit)
      commits.push(...page)
      hasMore = page.length === limit
    }
    if (generation !== this.generation) {
      return false
    }
    Object.assign(this, { state, refs, commits, hasMore, stashes: parseStashes(state.stashes) })
    this.build()
    return true
  }

  async loadMore(): Promise<boolean> {
    const generation = this.generation
    const page = await this.page(this.commits.length, this.settings.pageSize)
    if (generation !== this.generation) {
      return false
    }
    const seen = new Set(this.commits.map((commit) => commit.hash))
    this.commits.push(...page.filter((commit) => !seen.has(commit.hash)))
    this.hasMore = page.length === this.settings.pageSize
    this.build()
    return true
  }

  private build(): void {
    const byHash = new Map<string, GitRef[]>()
    for (const ref of this.refs) {
      if ((ref.kind === 'remote' && !this.filter.remotes) || (ref.kind === 'tag' && !this.filter.tags)) {
        continue
      }
      byHash.set(ref.hash, [...(byHash.get(ref.hash) ?? []), ref])
    }
    const loaded = new Set(this.commits.map((commit) => commit.hash))
    const rows: Row[] = this.commits.map((commit) => ({
      ...commit,
      parents: this.settings.firstParent ? commit.parents.slice(0, 1) : commit.parents,
      refs: byHash.get(commit.hash) ?? []
    }))
    if (this.filter.stashes) {
      for (const stash of this.stashes.filter((entry) => loaded.has(entry.base))) {
        const at = rows.findIndex((row) => row.hash === stash.base || row.date <= stash.date)
        rows.splice(at, 0, { ...stash, parents: [stash.base], refs: [], stash })
      }
    }
    const { head, changes } = this.state!
    if (changes > 0) {
      rows.unshift({
        hash: UNCOMMITTED, parents: head && loaded.has(head) ? [head] : [], author: '', email: '', date: Date.now(),
        subject: `Uncommitted Changes (${changes})`, refs: []
      })
    }
    this.rows = rows
    this.index = new Map(rows.map((row, index) => [row.hash, index]))
    this.layout = layoutGraph(rows)
    this.inHead = new Set(head ? [head] : [])
    // Parents always come after their children, so one pass reaches every loaded ancestor.
    for (const row of rows) {
      if (this.inHead.has(row.hash)) {
        row.parents.forEach((parent) => this.inHead.add(parent))
      }
    }
  }
}

export function fullName(ref: GitRef): string {
  return `refs/${{ head: 'heads', remote: 'remotes', tag: 'tags' }[ref.kind]}/${ref.name}`
}

/** `origin/feat/x` as its remote and branch; remote names may hold slashes themselves. */
export function splitRemote(name: string, state: RepoState): { remote: string; branch: string } {
  const remote = state.remotes.map((entry) => entry.name).filter((entry) => name.startsWith(`${entry}/`))
    .sort((a, b) => b.length - a.length)[0] ?? name.split('/')[0]
  return { remote, branch: name.slice(remote.length + 1) }
}
