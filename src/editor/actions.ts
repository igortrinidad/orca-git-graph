// Context menus for commits, refs, stashes and the working tree, and the dialogs they open.
import '../protocol'
import type { GitAction } from '../worker/git-actions'
import type { GitRef, Stash } from '../worker/git-parse'
import { copyText } from './dom'
import { fullName, splitRemote, type GraphModel, type Row } from './model'
import { showDialog, showMenu, type Field, type FormValues, type MenuItem } from './overlays'
import { openUrl } from './text'

export type ActionContext = {
  model: () => GraphModel
  run: (action: GitAction, stashHash?: string) => Promise<void>
  compare: (from: string, to: string | null) => void
}

type Ask = { title: string; text?: string; fields?: Field[]; submit?: string; danger?: boolean }

const short = (hash: string): string => hash.slice(0, 8)

/** The web page that opens a pull request for a branch pushed to `url`, when the host is known. */
export function pullRequestUrl(url: string, branch: string): string | null {
  const match = /^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/(?:[^@/]+@)?|[^@/]+@)([^/:]+)(?::\d+\/|[/:])(.+?)(?:\.git)?\/?$/.exec(url)
  if (!match) {
    return null
  }
  const [, host, path] = match
  const name = encodeURIComponent(branch)
  if (host === 'github.com') {
    return `https://${host}/${path}/compare/${name}?expand=1`
  }
  if (host.includes('gitlab')) {
    return `https://${host}/${path}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${name}`
  }
  if (host === 'bitbucket.org') {
    return `https://${host}/${path}/pull-requests/new?source=${name}`
  }
  return null
}

export function createActions(context: ActionContext) {
  /** Asks, then runs the action built from the answers. */
  async function ask(dialog: Ask, build: (values: FormValues) => GitAction, stashHash?: string): Promise<void> {
    const values = await showDialog(dialog)
    if (values) {
      await context.run(build(values), stashHash)
    }
  }

  const action = (name: string, params: GitAction['params'] = {}): GitAction => ({ name, params })
  const state = () => context.model().state!
  const current = (): string => state().branch ?? 'HEAD'
  const remoteNames = (): [string, string][] => state().remotes.map((remote) => [remote.name, remote.name])
  const defaultRemote = (): string | undefined =>
    state().remotes.find((remote) => remote.name === 'origin')?.name ?? state().remotes[0]?.name

  const mergeFields: Field[] = [
    { key: 'noFf', label: 'Create a merge commit even when fast-forward is possible', type: 'check', value: true },
    { key: 'squash', label: 'Squash commits', type: 'check' },
    { key: 'noCommit', label: 'Do not commit', type: 'check' }
  ]
  const merge = (target: string, label: string): void => void ask(
    { title: 'Merge', text: `Merge ${label} into ${current()}?`, fields: mergeFields, submit: 'Merge' },
    (values) => action('merge', { target, ...values }))
  const rebase = (target: string, label: string): void => void ask(
    { title: 'Rebase', text: `Rebase ${current()} onto ${label}?`, fields: [{ key: 'autostash', label: 'Stash local changes around it', type: 'check' }], submit: 'Rebase' },
    (values) => action('rebase', { target, ...values }))

  const createBranch = (hash: string): void => void ask(
    {
      title: 'Create branch', text: `At ${short(hash)}`, submit: 'Create', fields: [
        { key: 'branch', label: 'Name', type: 'text' },
        { key: 'checkout', label: 'Check it out', type: 'check', value: true },
        { key: 'force', label: 'Replace a branch of the same name', type: 'check' }
      ]
    },
    (values) => action('createBranch', { hash, ...values }))

  const addTag = (hash: string): void => void ask(
    {
      title: 'Add tag', text: `At ${short(hash)}`, submit: 'Add tag', fields: [
        { key: 'tag', label: 'Name', type: 'text' },
        { key: 'annotated', label: 'Annotated', type: 'check', value: true },
        { key: 'message', label: 'Message', type: 'text', optional: true },
        { key: 'remote', label: 'Push to', type: 'select', options: [['', 'Do not push'], ...remoteNames()], value: '' }
      ]
    },
    (values) => action('addTag', { hash, ...values }))

  /** Merge commits need to say which parent is the mainline. */
  const mainline = (row: Row): Field[] => row.parents.length < 2 ? [] : [{
    key: 'mainline', label: 'Mainline parent', type: 'select', value: '1',
    options: row.parents.map((parent, index): [string, string] => [String(index + 1), `${index + 1}: ${short(parent)}`])
  }]

  function commitItems(row: Row): MenuItem[] {
    const { hash } = row
    const head = state().head
    const subject = `${short(hash)} ${row.subject}`
    return [
      { label: 'Add tag…', run: () => addTag(hash) },
      { label: 'Create branch here…', run: () => createBranch(hash) },
      null,
      { label: 'Checkout commit…', run: () => void ask({ title: 'Checkout', text: `Checkout ${subject}? HEAD will be detached.`, submit: 'Checkout' }, () => action('checkoutCommit', { hash })) },
      {
        label: 'Cherry pick…', run: () => void ask({
          title: 'Cherry pick', text: subject, submit: 'Cherry pick', fields: [
            ...mainline(row),
            { key: 'recordOrigin', label: 'Record the origin commit (-x)', type: 'check' },
            { key: 'noCommit', label: 'Do not commit', type: 'check' }
          ]
        }, (values) => action('cherryPick', { hash, ...values }))
      },
      { label: 'Revert…', run: () => void ask({ title: 'Revert', text: subject, submit: 'Revert', fields: mainline(row) }, (values) => action('revert', { hash, ...values })) },
      row.parents.length === 1 && context.model().inHead.has(hash)
        ? { label: 'Drop commit…', danger: true, run: () => void ask({ title: 'Drop commit', text: `Remove ${subject} from ${current()}? History is rewritten.`, submit: 'Drop', danger: true }, () => action('dropCommit', { hash })) }
        : null,
      null,
      { label: 'Merge into current branch…', run: () => merge(hash, short(hash)) },
      { label: 'Rebase current branch onto this commit…', run: () => rebase(hash, short(hash)) },
      {
        label: 'Reset current branch to this commit…', danger: true, run: () => void ask({
          title: 'Reset', text: `Reset ${current()} to ${subject}?`, submit: 'Reset', danger: true,
          fields: [{ key: 'mode', label: 'Mode', type: 'select', value: 'mixed', options: [['soft', 'Soft: keep changes staged'], ['mixed', 'Mixed: keep changes unstaged'], ['hard', 'Hard: discard all changes']] }]
        }, (values) => action('reset', { hash, ...values }))
      },
      null,
      head && head !== hash ? { label: 'Compare with HEAD', run: () => context.compare(hash, head) } : null,
      { label: 'Compare with working tree', run: () => context.compare(hash, null) },
      null,
      { label: 'Copy commit hash', run: () => copyText(hash) },
      { label: 'Copy commit subject', run: () => copyText(row.subject) }
    ]
  }

  function branchItems(ref: GitRef): MenuItem[] {
    const { name } = ref
    const isCurrent = name === state().branch
    const remote = defaultRemote()
    const trackedRemote = ref.upstream ? splitRemote(ref.upstream, state()).remote : remote
    const url = state().remotes.find((entry) => entry.name === trackedRemote)?.url
    const prUrl = url ? pullRequestUrl(url, name) : null
    return [
      isCurrent ? null : { label: 'Checkout', run: () => void context.run(action('checkoutBranch', { branch: name })) },
      { label: 'Rename…', run: () => void ask({ title: 'Rename branch', submit: 'Rename', fields: [{ key: 'newName', label: 'New name', type: 'text', value: name }] }, (values) => action('renameBranch', { branch: name, ...values })) },
      isCurrent ? null : { label: 'Delete…', danger: true, run: () => void ask({ title: 'Delete branch', text: `Delete ${name}?`, submit: 'Delete', danger: true, fields: [{ key: 'force', label: 'Delete even when not fully merged', type: 'check' }] }, (values) => action('deleteBranch', { branch: name, ...values })) },
      null,
      isCurrent ? null : { label: 'Merge into current branch…', run: () => merge(fullName(ref), name) },
      isCurrent ? null : { label: 'Rebase current branch onto it…', run: () => rebase(fullName(ref), name) },
      remote ? {
        label: 'Push…', run: () => void ask({
          title: 'Push branch', text: name, submit: 'Push', fields: [
            { key: 'remote', label: 'Remote', type: 'select', options: remoteNames(), value: trackedRemote },
            { key: 'setUpstream', label: 'Set as upstream', type: 'check', value: !ref.upstream },
            { key: 'force', label: 'Force with lease', type: 'check' }
          ]
        }, (values) => action('push', { branch: name, ...values }))
      } : null,
      prUrl ? { label: 'Create pull request (push first)', run: () => openUrl(prUrl) } : null,
      null,
      { label: 'Copy branch name', run: () => copyText(name) }
    ]
  }

  function remoteItems(ref: GitRef): MenuItem[] {
    const { remote, branch } = splitRemote(ref.name, state())
    const local = context.model().refs.some((entry) => entry.kind === 'head' && entry.name === branch)
    return [
      {
        label: 'Checkout…', run: () => local
          ? void context.run(action('checkoutBranch', { branch }))
          : void ask({ title: 'Checkout remote branch', text: ref.name, submit: 'Checkout', fields: [{ key: 'branch', label: 'Local branch name', type: 'text', value: branch }] },
              (values) => action('checkoutRemote', { remoteBranch: ref.name, ...values }))
      },
      { label: 'Fetch into local branch…', run: () => void ask({ title: 'Fetch into branch', text: ref.name, submit: 'Fetch', fields: [{ key: 'branch', label: 'Local branch', type: 'text', value: branch }, { key: 'force', label: 'Force', type: 'check' }] }, (values) => action('fetchInto', { remote, remoteBranch: branch, ...values })) },
      { label: 'Pull into current branch…', run: () => void ask({ title: 'Pull', text: `Pull ${ref.name} into ${current()}?`, submit: 'Pull', fields: mergeFields.map((field) => ({ ...field, value: false }) as Field) }, (values) => action('pull', { remote, branch, ...values })) },
      { label: 'Merge into current branch…', run: () => merge(fullName(ref), ref.name) },
      { label: 'Delete remote branch…', danger: true, run: () => void ask({ title: 'Delete remote branch', text: `Delete ${branch} on ${remote}?`, submit: 'Delete', danger: true }, () => action('deleteRemoteBranch', { remote, branch })) },
      null,
      { label: 'Copy branch name', run: () => copyText(ref.name) }
    ]
  }

  function tagItems(ref: GitRef): MenuItem[] {
    const tag = ref.name
    const remote = defaultRemote()
    return [
      {
        label: 'View details', run: () => void (async () => {
          const model = context.model()
          const text = ref.annotated ? await orca.plugin.request('graph.tag', { ...model.repo, tag }) : `Lightweight tag at ${ref.hash}`
          await showDialog({ title: tag, text, submit: null })
        })().catch(() => undefined)
      },
      { label: 'Checkout…', run: () => void ask({ title: 'Checkout tag', text: `Checkout ${tag}? HEAD will be detached.`, submit: 'Checkout' }, () => action('checkoutCommit', { hash: ref.hash })) },
      remote ? { label: 'Push…', run: () => void ask({ title: 'Push tag', text: tag, submit: 'Push', fields: [{ key: 'remote', label: 'Remote', type: 'select', options: remoteNames(), value: remote }] }, (values) => action('pushTag', { tag, ...values })) } : null,
      { label: 'Delete…', danger: true, run: () => void ask({ title: 'Delete tag', text: `Delete ${tag}?`, submit: 'Delete', danger: true, fields: remote ? [{ key: 'remote', label: 'Also delete on', type: 'select', options: [['', 'Only here'], ...remoteNames()], value: '' }] : [] }, (values) => action('deleteTag', { tag, ...values })) },
      null,
      { label: 'Copy tag name', run: () => copyText(tag) }
    ]
  }

  function stashItems(stash: Stash): MenuItem[] {
    const selector = stash.selector
    const index: Field[] = [{ key: 'index', label: 'Restore the index too', type: 'check' }]
    return [
      { label: 'Apply…', run: () => void ask({ title: 'Apply stash', text: selector, submit: 'Apply', fields: index }, (values) => action('stashApply', { selector, ...values }), stash.hash) },
      { label: 'Pop…', run: () => void ask({ title: 'Pop stash', text: selector, submit: 'Pop', fields: index }, (values) => action('stashPop', { selector, ...values }), stash.hash) },
      { label: 'Create branch from stash…', run: () => void ask({ title: 'Branch from stash', text: selector, submit: 'Create', fields: [{ key: 'branch', label: 'Name', type: 'text' }] }, (values) => action('stashBranch', { selector, ...values }), stash.hash) },
      { label: 'Drop…', danger: true, run: () => void ask({ title: 'Drop stash', text: `Drop ${selector}? This cannot be undone.`, submit: 'Drop', danger: true }, () => action('stashDrop', { selector }), stash.hash) },
      null,
      { label: 'Copy stash name', run: () => copyText(selector) },
      { label: 'Copy stash hash', run: () => copyText(stash.hash) }
    ]
  }

  function uncommittedItems(): MenuItem[] {
    const head = state().head
    return [
      { label: 'Stash changes…', run: () => void ask({ title: 'Stash', submit: 'Stash', fields: [{ key: 'message', label: 'Message', type: 'text', optional: true }, { key: 'untracked', label: 'Include untracked files', type: 'check', value: true }] }, (values) => action('stashPush', values)) },
      null,
      head ? { label: 'Reset…', danger: true, run: () => void ask({ title: 'Reset uncommitted changes', submit: 'Reset', danger: true, fields: [{ key: 'mode', label: 'Mode', type: 'select', value: 'mixed', options: [['mixed', 'Mixed: unstage, keep files'], ['hard', 'Hard: discard all changes']] }] }, (values) => action('reset', { hash: head, ...values })) } : null,
      { label: 'Clean untracked files…', danger: true, run: () => void ask({ title: 'Clean', text: 'Delete untracked files? This cannot be undone.', submit: 'Delete', danger: true, fields: [{ key: 'directories', label: 'Include untracked folders', type: 'check' }] }, (values) => action('clean', values)) }
    ]
  }

  return {
    commit: (event: MouseEvent, row: Row): void => showMenu(event, row.stash ? stashItems(row.stash) : commitItems(row)),
    uncommitted: (event: MouseEvent): void => showMenu(event, uncommittedItems()),
    ref: (event: MouseEvent, ref: GitRef): void => showMenu(event,
      ref.kind === 'head' ? branchItems(ref) : ref.kind === 'remote' ? remoteItems(ref) : tagItems(ref)),
    createBranch,
    addTag,
    remotes(event: MouseEvent): void {
      const add = (): void => void ask({ title: 'Add remote', submit: 'Add', fields: [{ key: 'remote', label: 'Name', type: 'text' }, { key: 'url', label: 'URL', type: 'text' }, { key: 'fetch', label: 'Fetch now', type: 'check', value: true }] }, (values) => action('addRemote', values))
      showMenu(event, [
        { label: 'Add remote…', run: add },
        null,
        ...state().remotes.map((remote): MenuItem => ({
          label: `${remote.name}…`,
          run: () => showMenu(new MouseEvent('contextmenu', { clientX: event.clientX, clientY: event.clientY }), [
            { label: `Fetch ${remote.name}`, run: () => void context.run(action('fetch', { remote: remote.name })) },
            { label: 'Edit…', run: () => void ask({ title: 'Edit remote', submit: 'Save', fields: [{ key: 'newName', label: 'Name', type: 'text', value: remote.name }, { key: 'url', label: 'URL', type: 'text', value: remote.url }] }, (values) => action('editRemote', { remote: remote.name, ...values })) },
            { label: 'Prune', run: () => void context.run(action('pruneRemote', { remote: remote.name })) },
            { label: 'Remove…', danger: true, run: () => void ask({ title: 'Remove remote', text: `Remove ${remote.name}?`, submit: 'Remove', danger: true }, () => action('removeRemote', { remote: remote.name })) },
            { label: 'Copy URL', run: () => copyText(remote.url) }
          ])
        }))
      ])
    }
  }
}
