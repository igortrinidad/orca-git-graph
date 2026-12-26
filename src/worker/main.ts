import { stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type { Range, RepoRef, RepoState } from '../protocol'
import { buildAction, InvalidAction } from './git-actions'
import { git, GitError, type GitRunOptions, type GitTarget } from './git-runner'
import { LOG_FORMAT, parseChanges, REF_FORMAT, STASH_FORMAT, type FileChange } from './git-parse'
import { findRepos, openGraphTab, resolveRepo, workspacePath } from './workspaces'

const READ: GitRunOptions = { readOnly: true }
const MAX_REFS = 4000
const MAX_FILES = 3000
// Answers are capped at 1 MiB; text past this is cut with a note.
const MAX_TEXT = 700_000
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
const HASH = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/

function checkHash(hash: string): string {
  if (!HASH.test(hash)) {
    throw new InvalidAction('That is not a commit hash')
  }
  return hash
}

const clip = (text: string): string => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n… cut: too large to show here` : text)

function rangeArgs({ from, to }: Range): string[] {
  return [from === null ? EMPTY_TREE : checkHash(from), ...(to === null ? [] : [checkHash(to)])]
}

async function untrackedFiles(target: GitTarget): Promise<FileChange[]> {
  const output = await git(target, ['ls-files', '--others', '--exclude-standard', '-z'], READ)
  return output.split('\0').filter(Boolean).map((path) => ({ status: 'U', path, oldPath: null, additions: null, deletions: null }))
}

const OPERATIONS: [string, NonNullable<RepoState['operation']>][] = [
  ['rebase-merge', 'rebase'], ['rebase-apply', 'rebase'], ['MERGE_HEAD', 'merge'],
  ['CHERRY_PICK_HEAD', 'cherry-pick'], ['REVERT_HEAD', 'revert']
]

async function operationInProgress(target: GitTarget): Promise<RepoState['operation']> {
  const gitDir = (await git(target, ['rev-parse', '--absolute-git-dir'], READ)).trim()
  const base = target.distro ? `\\\\wsl.localhost\\${target.distro}${gitDir.replace(/\//g, '\\')}` : gitDir
  for (const [name, operation] of OPERATIONS) {
    if (await stat(join(base, name)).then(() => true, () => false)) {
      return operation
    }
  }
  return null
}

async function readState(target: GitTarget): Promise<RepoState> {
  const [refs, stashes, head, branch, status, remotes, operation] = await Promise.all([
    git(target, ['for-each-ref', '--sort=-creatordate', `--count=${MAX_REFS}`, `--format=${REF_FORMAT}`, 'refs/heads', 'refs/remotes', 'refs/tags'], READ),
    git(target, ['stash', 'list', '-z', `--format=${STASH_FORMAT}`], READ),
    git(target, ['rev-parse', '--verify', '-q', 'HEAD'], READ).catch(() => ''),
    git(target, ['symbolic-ref', '--short', '-q', 'HEAD'], READ).catch(() => ''),
    git(target, ['status', '--porcelain', '-z', '--no-renames'], READ),
    git(target, ['remote', '-v'], READ),
    operationInProgress(target)
  ])
  const fetchRemotes = remotes.split(/\r?\n/).flatMap((line) => {
    const match = /^(\S+)\t(.*) \(fetch\)/.exec(line)
    return match ? [{ name: match[1], url: match[2] }] : []
  })
  const fingerprint = createHash('sha1').update(JSON.stringify([refs, stashes, head, branch, status, remotes, operation])).digest('hex')
  return {
    refs, stashes, head: head.trim() || null, branch: branch.trim() || null,
    changes: status.split('\0').filter(Boolean).length, remotes: fetchRemotes, operation, fingerprint
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  const repo = async (ref: RepoRef) => resolveRepo(await workspacePath(orca, ref.workspaceId), ref.repo)
  const targetOf = async (ref: RepoRef): Promise<GitTarget> => (await repo(ref)).target
  // One action at a time per plugin: two git commands would fight over the index lock.
  let running: Promise<unknown> = Promise.resolve()

  orca.panels.handle('graph.open', ({ workspaceId }) => openGraphTab(orca, workspaceId))

  orca.panels.handle('graph.repos', async ({ workspaceId }) => {
    const root = await workspacePath(orca, workspaceId)
    return { name: root.split(/[\\/]/).filter(Boolean).pop() ?? root, repos: await findRepos(root) }
  })

  orca.panels.handle('graph.state', async (ref) => readState(await targetOf(ref)))
  orca.panels.handle('graph.fingerprint', async (ref) => (await readState(await targetOf(ref))).fingerprint)

  orca.panels.handle('graph.log', async (input) => {
    const target = await targetOf(input)
    const branches = input.branches?.map((name) => {
      if (!/^refs\/(?:heads|remotes|tags)\//.test(name)) {
        throw new InvalidAction('That is not a branch')
      }
      return name
    })
    const hasHead = await git(target, ['rev-parse', '--verify', '-q', 'HEAD'], READ).then(() => true, () => false)
    const sources = branches ?? ['--branches', ...(input.remotes ? ['--remotes'] : []), ...(input.tags ? ['--tags'] : []), ...(hasHead ? ['HEAD'] : [])]
    const order = { date: '--date-order', topo: '--topo-order', 'author-date': '--author-date-order' }[input.order] ?? '--date-order'
    const count = (value: number, most: number): number => Math.min(Math.max(Math.trunc(value) || 0, 0), most)
    return git(target, [
      'log', '-z', order, `--skip=${count(input.skip, 1e7)}`, `--max-count=${count(input.limit, 1000)}`,
      ...(input.firstParent ? ['--first-parent'] : []), `--format=${LOG_FORMAT}`, ...sources, '--'
    ], READ)
  })

  orca.panels.handle('graph.commit', async (input) => {
    const format = '%an%x00%ae%x00%at%x00%cn%x00%ce%x00%ct%x00%B'
    const output = await git(await targetOf(input), ['show', '-s', `--format=${format}`, checkHash(input.hash)], READ)
    const [author, authorEmail, authorDate, committer, committerEmail, committerDate, body] = output.split('\0')
    const showSignature = (await orca.settings.get('showSignature')) === true
    const signature = showSignature
      ? (await git(await targetOf(input), ['show', '-s', '--format=%G? %GS', input.hash], READ)).trim()
      : ''
    return {
      author, authorEmail, authorDate: Number(authorDate) * 1000, committer, committerEmail,
      committerDate: Number(committerDate) * 1000, body: clip(body.trim()), signature: signature === 'N' ? '' : signature
    }
  })

  orca.panels.handle('graph.tag', async (input) =>
    clip(await git(await targetOf(input), ['for-each-ref', '--format=%(taggername) %(taggeremail)%0a%(taggerdate:iso)%0a%0a%(contents)', `refs/tags/${input.tag}`], READ))
  )

  orca.panels.handle('graph.contains', async (input) => {
    const target = await targetOf(input)
    const hash = checkHash(input.hash)
    const [refs, inHead] = await Promise.all([
      git(target, ['for-each-ref', '--count=40', '--format=%(refname:short)', '--contains', hash, 'refs/heads', 'refs/remotes', 'refs/tags'], READ),
      git(target, ['merge-base', '--is-ancestor', hash, 'HEAD'], READ).then(() => true, () => false)
    ])
    return { inHead, refs: refs.split(/\r?\n/).filter(Boolean) }
  })

  orca.panels.handle('graph.changes', async (input) => {
    const target = await targetOf(input)
    const range = rangeArgs(input)
    const [names, stats, untracked] = await Promise.all([
      git(target, ['diff', '--name-status', '-z', '-M', ...range, '--'], READ),
      git(target, ['diff', '--numstat', '-z', '-M', ...range, '--'], READ),
      input.to === null ? untrackedFiles(target) : []
    ])
    const files = [...parseChanges(names, stats), ...untracked]
    return { files: files.slice(0, MAX_FILES), truncated: files.length > MAX_FILES }
  })

  orca.panels.handle('graph.diff', async (input) => {
    const target = await targetOf(input)
    if (input.untracked) {
      const known = await untrackedFiles(target)
      if (!known.some((file) => file.path === input.path)) {
        throw new GitError('That file is no longer untracked. Refresh the graph.')
      }
      return clip(await git(target, ['diff', '--no-index', '--', '/dev/null', input.path], { ...READ, okCodes: [1] }))
    }
    const paths = [input.oldPath, input.path].filter((path): path is string => Boolean(path)).map((path) => `:(literal)${path}`)
    return clip(await git(target, ['diff', '-M', '--no-ext-diff', ...rangeArgs(input), '--', ...paths], READ))
  })

  orca.panels.handle('graph.file', async (input) =>
    clip(await git(await targetOf(input), ['show', '--no-ext-diff', `${checkHash(input.hash)}:${input.path}`], READ))
  )

  orca.panels.handle('graph.openFile', async (input) => {
    const { prefix } = await repo(input)
    // The tab is opened by its path inside the workspace, which may be a folder of the repository.
    const inWorkspace = input.repo ? `${input.repo}/${input.path}` : input.path.startsWith(prefix) ? input.path.slice(prefix.length) : null
    if (inWorkspace === null) {
      throw new GitError('That file is outside this workspace.')
    }
    const root = await workspacePath(orca, input.workspaceId)
    if (!(await stat(join(root, inWorkspace)).then((info) => info.isFile(), () => false))) {
      throw new GitError('That file no longer exists in the working tree.')
    }
    await orca.host.call('editor.open', { workspaceId: input.workspaceId, path: inWorkspace })
    return null
  })

  orca.panels.handle('graph.run', (input) => {
    const commands = buildAction(input.action)
    const result = running.then(async () => {
      const target = await targetOf(input)
      if (input.action.name.startsWith('stash') && input.action.name !== 'stashPush') {
        // stash@{n} moves whenever another stash is added or dropped.
        const current = await git(target, ['rev-parse', '--verify', '-q', String(input.action.params.selector)], READ).catch(() => '')
        if (current.trim() !== input.stashHash) {
          throw new GitError('The stash list changed. Refresh the graph and try again.')
        }
      }
      // Rebasing from a commit outside the branch would move the branch onto another history.
      if (input.action.name === 'dropCommit') {
        await git(target, ['merge-base', '--is-ancestor', String(input.action.params.hash), 'HEAD'], READ).catch(() => {
          throw new GitError('That commit is not on the current branch. Refresh the graph.')
        })
      }
      for (const args of commands) {
        await git(target, args, { timeoutMs: 115_000 })
      }
      return null
    })
    running = result.catch(() => undefined)
    return result
  })
}
