// Turns an action the graph asks for into git commands. Nothing from the frame reaches git unchecked.

export type ActionParams = Record<string, string | boolean | undefined>
export type GitAction = { name: string; params: ActionParams }

export class InvalidAction extends Error {
  readonly code = 'invalid_params'
}

const HASH = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
// git check-ref-format's rules, plus no leading dash so a name is never read as an option.
const BAD_REF = /^[-/.]|[\x00-\x20\x7f~^:?*[\\]|\.\.|@\{|\/\/|\/\.|\.lock(?:\/|$)|[/.]$|^@$/

export function buildAction({ name, params }: GitAction): string[][] {
  const text = (key: string): string => {
    const value = params[key]
    return typeof value === 'string' ? value : ''
  }
  const flag = (key: string, option: string): string[] => (params[key] === true ? [option] : [])
  const ref = (key: string): string => {
    const value = text(key)
    if (!value || BAD_REF.test(value)) {
      throw new InvalidAction(`"${value}" is not a valid ${key} name`)
    }
    return value
  }
  const hash = (key = 'hash'): string => {
    if (!HASH.test(text(key))) {
      throw new InvalidAction(`${key} is not a commit hash`)
    }
    return text(key)
  }
  const url = (): string => {
    const value = text('url').trim()
    // `ext::` and friends run commands, so only ordinary addresses are taken.
    if (!value || value.startsWith('-') || value.includes('::')) {
      throw new InvalidAction('That remote address is not supported')
    }
    return value
  }
  const mainline = (): string[] => {
    const value = text('mainline')
    if (value && !/^[1-9]\d?$/.test(value)) {
      throw new InvalidAction('mainline must be a parent number')
    }
    return value ? ['-m', value] : []
  }
  const stash = (): string => {
    if (!/^stash@\{\d+\}$/.test(text('selector'))) {
      throw new InvalidAction('That is not a stash')
    }
    return text('selector')
  }
  /** A branch or tag by its full name, or a commit, so a tag never shadows a branch. */
  const target = (): string => {
    const value = text('target')
    if (HASH.test(value)) {
      return value
    }
    if (!/^refs\/(?:heads|remotes|tags)\//.test(value) || BAD_REF.test(value)) {
      throw new InvalidAction('That is not a branch, tag or commit')
    }
    return value
  }
  const mergeFlags = (): string[] => [
    ...(params.squash === true ? ['--squash'] : flag('noFf', '--no-ff')),
    ...flag('noCommit', '--no-commit')
  ]

  switch (name) {
    case 'checkoutBranch':
      return [['checkout', ref('branch'), '--']]
    case 'checkoutRemote':
      return [['checkout', '-b', ref('branch'), '--track', `refs/remotes/${ref('remoteBranch')}`]]
    case 'checkoutCommit':
      return [['checkout', '--detach', hash()]]
    case 'createBranch':
      return [params.checkout === true
        ? ['checkout', params.force === true ? '-B' : '-b', ref('branch'), hash()]
        : ['branch', '--no-track', ...flag('force', '-f'), ref('branch'), hash()]]
    case 'renameBranch':
      return [['branch', '-m', ref('branch'), ref('newName')]]
    case 'deleteBranch':
      return [['branch', params.force === true ? '-D' : '-d', '--', ref('branch')]]
    case 'deleteRemoteBranch':
      return [['push', ref('remote'), '--delete', `refs/heads/${ref('branch')}`]]
    case 'merge':
      return [['merge', '--no-edit', ...mergeFlags(), target()]]
    case 'rebase':
      return [['rebase', ...flag('autostash', '--autostash'), target()]]
    case 'reset': {
      const mode = text('mode')
      if (!['soft', 'mixed', 'hard'].includes(mode)) {
        throw new InvalidAction('Unknown reset mode')
      }
      return [['reset', `--${mode}`, hash()]]
    }
    case 'push': {
      const branch = ref('branch')
      return [['push', ...flag('setUpstream', '--set-upstream'), ...flag('force', '--force-with-lease'),
        ref('remote'), `refs/heads/${branch}:refs/heads/${branch}`]]
    }
    case 'pull':
      return [['pull', '--no-rebase', '--no-edit', ...mergeFlags(), ref('remote'), `refs/heads/${ref('branch')}`]]
    case 'fetch':
      return [['fetch', ...(text('remote') ? [ref('remote')] : ['--all']), ...flag('prune', '--prune'), ...flag('pruneTags', '--prune-tags')]]
    case 'fetchInto':
      return [['fetch', ref('remote'), `${params.force === true ? '+' : ''}refs/heads/${ref('remoteBranch')}:refs/heads/${ref('branch')}`]]
    case 'addTag': {
      const tag = ref('tag')
      const create = params.annotated === true
        ? ['tag', '-a', '-m', text('message') || tag, tag, hash()]
        : ['tag', '--no-sign', tag, hash()]
      return [create, ...(text('remote') ? [['push', ref('remote'), `refs/tags/${tag}`]] : [])]
    }
    case 'deleteTag':
      return [
        ...(text('remote') ? [['push', ref('remote'), '--delete', `refs/tags/${ref('tag')}`]] : []),
        ['tag', '-d', '--', ref('tag')]
      ]
    case 'pushTag':
      return [['push', ref('remote'), `refs/tags/${ref('tag')}`]]
    case 'cherryPick':
      return [['cherry-pick', ...mainline(), ...flag('recordOrigin', '-x'), ...flag('noCommit', '--no-commit'), hash()]]
    case 'revert':
      return [['revert', '--no-edit', ...mainline(), hash()]]
    case 'dropCommit':
      return [['rebase', '--rebase-merges', '--onto', `${hash()}^`, hash()]]
    case 'clean':
      return [['clean', '-f', ...flag('directories', '-d')]]
    case 'stashPush':
      return [['stash', 'push', ...flag('untracked', '--include-untracked'), ...(text('message') ? ['-m', text('message')] : [])]]
    case 'stashApply':
      return [['stash', 'apply', ...flag('index', '--index'), stash()]]
    case 'stashPop':
      return [['stash', 'pop', ...flag('index', '--index'), stash()]]
    case 'stashDrop':
      return [['stash', 'drop', stash()]]
    case 'stashBranch':
      return [['stash', 'branch', ref('branch'), stash()]]
    case 'addRemote':
      return [['remote', 'add', ref('remote'), url()], ...(params.fetch === true ? [['fetch', ref('remote')]] : [])]
    case 'editRemote':
      return [
        ['remote', 'set-url', ref('remote'), url()],
        ...(text('newName') && text('newName') !== text('remote') ? [['remote', 'rename', ref('remote'), ref('newName')]] : [])
      ]
    case 'removeRemote':
      return [['remote', 'remove', ref('remote')]]
    case 'pruneRemote':
      return [['remote', 'prune', ref('remote')]]
    case 'continue':
    case 'abort': {
      const operation = text('operation')
      if (!['merge', 'rebase', 'cherry-pick', 'revert'].includes(operation)) {
        throw new InvalidAction('No operation in progress')
      }
      return [[operation, `--${name}`]]
    }
    default:
      throw new InvalidAction(`Unknown action ${name}`)
  }
}
