// Finds the workspace a graph tab belongs to, and the repositories inside it.
import { mkdir, readdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import type { OrcaWorkerApi } from 'orca/worker'
import { git, GitError, gitTarget, type GitTarget } from './git-runner'

const TAB_DIR = '.orca-git-graph'
const TAB_FILE = 'Git Graph.orca-git-graph'
const STORAGE_KEY = 'workspacePaths'
const MAX_REPO_DEPTH = 2

type Paths = Record<string, string>

async function savedPaths(orca: OrcaWorkerApi): Promise<Paths> {
  return ((await orca.storage.get(STORAGE_KEY)) ?? {}) as Paths
}

const isDirectory = (path: string): Promise<boolean> => stat(path).then((info) => info.isDirectory(), () => false)

/** A Linux path of a WSL workspace, as Windows reaches it. */
async function localPath(path: string): Promise<string | null> {
  if (process.platform !== 'win32' || !path.startsWith('/')) {
    return (await isDirectory(path)) ? path : null
  }
  const distros = await readWslDistros()
  for (const distro of distros) {
    const unc = `\\\\wsl.localhost\\${distro}${path.replace(/\//g, '\\')}`
    if (await isDirectory(unc)) {
      return unc
    }
  }
  return null
}

async function readWslDistros(): Promise<string[]> {
  const { execFile } = await import('node:child_process')
  return new Promise((resolve) => {
    execFile('wsl.exe', ['-l', '-q'], { encoding: 'utf16le', timeout: 5000, windowsHide: true }, (error, stdout) =>
      resolve(error ? [] : stdout.split(/\r?\n/).map((name) => name.trim()).filter((name) => name && !name.startsWith('docker-desktop')))
    )
  })
}

export async function openGraphTab(orca: OrcaWorkerApi, requestedId?: string): Promise<{ workspace: string }> {
  const context = requestedId ? null : await orca.host.call('workspace.readContext', {})
  const workspaceId = requestedId ?? context?.workspaceId
  if (!workspaceId) {
    throw new GitError('Open a workspace first.')
  }
  const { workspaces } = await orca.host.call('workspace.list', {})
  const row = workspaces.find((workspace) => workspace.id === workspaceId)
  if (row?.hostId?.startsWith('ssh:')) {
    throw new GitError('This workspace is on an SSH host. The plugin runs git on this computer only.')
  }
  // Workspaces of a runtime host such as WSL may be unlisted; their id is `<repo>::<path>`.
  const separator = workspaceId.indexOf('::')
  const rawPath = row?.path ?? (separator < 0 ? '' : workspaceId.slice(separator + 2))
  const path = rawPath ? await localPath(rawPath) : null
  if (!path) {
    throw new GitError('This workspace is not on this computer, so its repository cannot be read.')
  }
  await orca.storage.set(STORAGE_KEY, { ...(await savedPaths(orca)), [workspaceId]: path })
  // Orca only opens center tabs for files, so the tab needs one. The folder ignores itself in git.
  await mkdir(join(path, TAB_DIR), { recursive: true })
  await writeFile(join(path, TAB_DIR, '.gitignore'), '*\n')
  await writeFile(join(path, TAB_DIR, TAB_FILE), `${JSON.stringify({ workspaceId })}\n`)
  await orca.host.call('editor.open', { workspaceId, path: `${TAB_DIR}/${TAB_FILE}` })
  return { workspace: row?.name ?? path.split(/[\\/]/).pop() ?? path }
}

/** Only paths the launcher recorded: a tab file inside a cloned repository cannot name its own. */
export async function workspacePath(orca: OrcaWorkerApi, workspaceId: string): Promise<string> {
  const path = (await savedPaths(orca))[workspaceId]
  if (!path) {
    throw new GitError('Open this graph again from the Git Graph icon in the right sidebar.')
  }
  return path
}

export async function findRepos(root: string): Promise<string[]> {
  const found: string[] = []
  const inside = await git(gitTarget(root), ['rev-parse', '--is-inside-work-tree'], { readOnly: true }).catch(() => '')
  if (inside.trim() === 'true') {
    found.push('')
  }
  const walk = async (relative: string, depth: number): Promise<void> => {
    const entries = await readdir(join(root, relative), { withFileTypes: true }).catch(() => [])
    if (relative && entries.some((entry) => entry.name === '.git')) {
      found.push(relative)
    }
    if (depth >= MAX_REPO_DEPTH) {
      return
    }
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') {
        await walk(relative ? `${relative}/${entry.name}` : entry.name, depth + 1)
      }
    }
  }
  await walk('', 0)
  return found
}

/** The repository's top folder, and where the workspace sits inside it ('' or `folder/`). */
export async function resolveRepo(root: string, repo: string): Promise<{ target: GitTarget; prefix: string }> {
  if (repo && (/^[a-z]:|^[\\/]/i.test(repo) || repo.split(/[\\/]/).includes('..'))) {
    throw new GitError('That repository is outside the workspace.')
  }
  const base = gitTarget(repo ? join(root, repo) : root)
  const output = await git(base, ['rev-parse', '--show-toplevel', '--show-prefix'], { readOnly: true })
  const [top, prefix = ''] = output.split(/\r?\n/)
  return { target: { cwd: top, distro: base.distro }, prefix }
}
