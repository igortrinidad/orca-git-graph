// What the launcher panel and the graph ask of the worker.
import type { FileChange } from './worker/git-parse'
import type { GitAction } from './worker/git-actions'

/** `repo` is the repository's folder inside the workspace, '' for the workspace itself. */
export type RepoRef = { workspaceId: string; repo: string }
export type LogQuery = {
  skip: number
  limit: number
  /** Full ref names; null shows every branch. */
  branches: string[] | null
  remotes: boolean
  tags: boolean
  order: 'date' | 'topo' | 'author-date'
  firstParent: boolean
}
export type Remote = { name: string; url: string }
export type RepoState = {
  /** Raw git output, parsed in the frame: answers may hold only 10,000 objects. */
  refs: string
  stashes: string
  head: string | null
  branch: string | null
  changes: number
  remotes: Remote[]
  operation: 'merge' | 'rebase' | 'cherry-pick' | 'revert' | null
  fingerprint: string
}
/** `to` null compares with the working tree. */
export type Range = { from: string | null; to: string | null }
export type CommitInfo = {
  body: string; author: string; authorEmail: string; authorDate: number
  committer: string; committerEmail: string; committerDate: number; signature: string
}
export type Changes = { files: FileChange[]; truncated: boolean }

export {}
declare module 'orca' {
  interface PluginRequests {
    'graph.open': { input: { workspaceId?: string }; output: { workspace: string } }
    'graph.repos': { input: { workspaceId: string }; output: { name: string; repos: string[] } }
    'graph.state': { input: RepoRef; output: RepoState }
    'graph.fingerprint': { input: RepoRef; output: string }
    'graph.log': { input: RepoRef & LogQuery; output: string }
    'graph.commit': { input: RepoRef & { hash: string }; output: CommitInfo }
    'graph.tag': { input: RepoRef & { tag: string }; output: string }
    'graph.contains': { input: RepoRef & { hash: string }; output: { inHead: boolean; refs: string[] } }
    'graph.changes': { input: RepoRef & Range; output: Changes }
    'graph.diff': { input: RepoRef & Range & { path: string; oldPath: string | null; untracked: boolean }; output: string }
    'graph.file': { input: RepoRef & { hash: string; path: string }; output: string }
    'graph.openFile': { input: RepoRef & { path: string }; output: null }
    'graph.run': { input: RepoRef & { action: GitAction; stashHash?: string }; output: null }
  }
}
