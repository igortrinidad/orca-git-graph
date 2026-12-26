// Runs git for a workspace on this machine, going through wsl.exe for paths inside WSL.
import { execFile } from 'node:child_process'
import process from 'node:process'

export type GitTarget = { cwd: string; distro: string | null }

export type GitRunOptions = {
  /** Reads never take optional locks, so they cannot disturb a git command running elsewhere. */
  readOnly?: boolean
  timeoutMs?: number
  /** Exit codes besides 0 that still carry an answer, such as 1 from `git diff --no-index`. */
  okCodes?: number[]
}

export class GitError extends Error {
  readonly code = 'action_failed'
}

const WSL_PATH = /^[\\/]{2}(?:wsl\.localhost|wsl\$)[\\/]([^\\/]+)(.*)$/i
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024

export function gitTarget(path: string): GitTarget {
  const wsl = WSL_PATH.exec(path)
  return wsl
    ? { cwd: wsl[2].replace(/\\/g, '/') || '/', distro: wsl[1] }
    : { cwd: path, distro: null }
}

export function git(target: GitTarget, args: string[], options: GitRunOptions = {}): Promise<string> {
  const { readOnly = false, timeoutMs = 60_000, okCodes = [] } = options
  const gitArgs = [
    ...(readOnly ? ['--no-optional-locks'] : []),
    '-c', 'core.quotepath=false',
    '-c', 'color.ui=false',
    '-c', 'log.showSignature=false',
    ...args
  ]
  const [file, fileArgs] = target.distro
    ? ['wsl.exe', ['-d', target.distro, '--cd', target.cwd, '--exec', 'git', ...gitArgs]]
    : ['git', gitArgs]
  return new Promise((resolve, reject) => {
    execFile(
      file,
      fileArgs,
      {
        cwd: target.distro ? undefined : target.cwd,
        encoding: 'utf8',
        maxBuffer: MAX_OUTPUT_BYTES,
        timeout: timeoutMs,
        windowsHide: true,
        // An editor would wait forever: there is no terminal for it to open in.
        env: { ...process.env, GIT_EDITOR: 'true', GIT_TERMINAL_PROMPT: '0' }
      },
      (error, stdout, stderr) => {
        if (!error || okCodes.includes(Number(error.code))) {
          resolve(stdout)
          return
        }
        const detail = [stderr, stdout].map((text) => text.trim()).filter(Boolean).join('\n')
        reject(new GitError((detail || error.message).slice(0, 4000)))
      }
    )
  })
}
