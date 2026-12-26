// The lower pane: a commit or a comparison, its files, and the selected file's diff.
import '../protocol'
import type { Changes, CommitInfo, Range, RepoRef } from '../protocol'
import type { FileChange } from '../worker/git-parse'
import { copyText, h } from './dom'
import type { Row } from './model'
import { showMenu } from './overlays'
import { emojify, formatDate, richText, type IssueLink } from './text'

export type Target =
  | { kind: 'commit'; row: Row }
  | { kind: 'uncommitted'; head: string | null }
  | { kind: 'compare'; from: string; to: string | null }

export type DetailsContext = {
  repo: () => RepoRef
  dateFormat: () => string
  issueLink: () => IssueLink | undefined
  report: (error: unknown) => void
  close: () => void
}

type Review = { at: number; files: string[] }

const REVIEW_KEY = 'reviews'
const REVIEW_DAYS = 90
const MAX_DIFF_LINES = 4000

const short = (hash: string | null): string => (hash === null ? 'working tree' : hash.slice(0, 8))

async function loadReviews(): Promise<Record<string, Review>> {
  const saved = ((await orca.storage.get(REVIEW_KEY)) ?? {}) as Record<string, Review>
  const oldest = Date.now() - REVIEW_DAYS * 864e5
  return Object.fromEntries(Object.entries(saved).filter(([, review]) => review.at >= oldest))
}

function diffView(patch: string): HTMLElement {
  if (!patch.trim()) {
    return h('p', { class: 'empty' }, 'No textual changes (binary, mode or rename only).')
  }
  const lines = patch.replace(/\n$/, '').split('\n')
  let oldLine = 0
  let newLine = 0
  let inHunk = false
  const rows: HTMLElement[] = []
  for (const line of lines.slice(0, MAX_DIFF_LINES)) {
    const hunk = /^@@+ -(\d+)(?:,\d+)?.* \+(\d+)(?:,\d+)? @@/.exec(line)
    if (hunk) {
      oldLine = Number(hunk[1])
      newLine = Number(hunk[2])
      inHunk = true
      rows.push(h('div', { class: 'hunk' }, h('i'), h('i'), line))
    } else if (inHunk && !line.startsWith('diff ')) {
      const added = line.startsWith('+')
      const removed = line.startsWith('-')
      rows.push(h('div', { class: added ? 'plus' : removed ? 'minus' : null },
        h('i', {}, added || line.startsWith('\\') ? '' : String(oldLine++)),
        h('i', {}, removed || line.startsWith('\\') ? '' : String(newLine++)),
        line || ' '))
    } else {
      inHunk = false
    }
  }
  if (lines.length > MAX_DIFF_LINES) {
    rows.push(h('div', { class: 'hunk' }, h('i'), h('i'), `… ${lines.length - MAX_DIFF_LINES} more lines`))
  }
  return rows.length ? h('div', { class: 'diff' }, ...rows) : h('pre', { class: 'info mono' }, patch)
}

export function createDetails(pane: HTMLElement, context: DetailsContext) {
  let generation = 0

  async function show(target: Target): Promise<void> {
    const mine = ++generation
    const repo = context.repo()
    const info = h('section', { class: 'info' }, h('p', { class: 'muted' }, 'Loading…'))
    const list = h('section')
    const diff = h('section', {}, h('p', { class: 'empty' }, 'Select a file to see its changes.'))
    pane.replaceChildren(info, list, diff)
    pane.hidden = false

    const range: Range = target.kind === 'compare'
      ? { from: target.from, to: target.to }
      : target.kind === 'uncommitted'
        ? { from: target.head, to: null }
        : { from: target.row.parents[0] ?? null, to: target.row.hash }
    const reviewKey = `${range.from ?? 'root'}..${range.to ?? 'worktree'}`
    const [commit, changes, reviews] = await Promise.all([
      target.kind === 'commit' ? orca.plugin.request('graph.commit', { ...repo, hash: target.row.hash }) : null,
      orca.plugin.request('graph.changes', { ...repo, ...range }, { timeoutMs: 60_000 }),
      loadReviews().catch(() => ({}) as Record<string, Review>)
    ])
    if (mine !== generation) {
      return
    }
    info.replaceChildren(...summary(target, commit))
    if (target.kind === 'commit') {
      void showContains(target.row.hash, info, mine)
    }
    showFiles(list, diff, repo, range, changes, reviews, reviewKey, mine)
  }

  function summary(target: Target, commit: CommitInfo | null): Node[] {
    const close = h('button', { class: 'outline', title: 'Close (Escape)', onclick: context.close }, 'Close')
    if (target.kind === 'uncommitted') {
      return [h('p', {}, h('strong', {}, 'Uncommitted changes')), h('p', { class: 'muted' }, 'Working tree compared with HEAD.'), close]
    }
    if (target.kind === 'compare') {
      return [h('p', {}, h('strong', {}, 'Comparison')), h('p', { class: 'mono' }, `${short(target.from)} → ${short(target.to)}`), close]
    }
    const { row } = target
    const date = (time: number): string => formatDate(time, context.dateFormat() === 'relative' ? 'datetime' : context.dateFormat())
    const line = (label: string, ...value: (Node | string)[]): HTMLElement => h('p', {}, h('span', { class: 'muted' }, `${label}: `), ...value)
    return [
      line('Commit', h('span', { class: 'mono' }, row.hash)),
      line('Parents', h('span', { class: 'mono' }, row.parents.map(short).join(', ') || 'none')),
      line('Author', `${commit!.author} <${commit!.authorEmail}>, ${date(commit!.authorDate)}`),
      line('Committer', `${commit!.committer} <${commit!.committerEmail}>, ${date(commit!.committerDate)}`),
      ...(commit!.signature ? [line('Signature (%G? signer)', commit!.signature)] : []),
      h('p', { class: 'muted contains' }),
      h('pre', {}, ...richText(commit!.body, context.issueLink())),
      close
    ]
  }

  async function showContains(hash: string, info: HTMLElement, mine: number): Promise<void> {
    const result = await orca.plugin.request('graph.contains', { ...context.repo(), hash }).catch(() => null)
    const target = info.querySelector('.contains')
    if (result && target && mine === generation) {
      target.textContent = `${result.inHead ? 'In HEAD' : 'Not in HEAD'}${result.refs.length ? ` · In: ${emojify(result.refs.join(', '))}` : ''}`
    }
  }

  function showFiles(
    list: HTMLElement, diff: HTMLElement, repo: RepoRef, range: Range, changes: Changes,
    reviews: Record<string, Review>, reviewKey: string, mine: number
  ): void {
    const review = reviews[reviewKey]
    const unreviewed = new Set(review?.files)
    const save = (): void => {
      void orca.storage.set(REVIEW_KEY, reviews).catch(context.report)
    }
    let reviewing = Boolean(review)
    const buttons = new Map<string, HTMLElement>()

    const mark = (path: string, isUnreviewed: boolean): void => {
      isUnreviewed ? unreviewed.add(path) : unreviewed.delete(path)
      buttons.get(path)?.classList.toggle('unreviewed', isUnreviewed)
      reviews[reviewKey] = { at: Date.now(), files: [...unreviewed] }
      save()
    }

    async function open(file: FileChange): Promise<void> {
      buttons.forEach((button, path) => button.classList.toggle('active', path === file.path))
      diff.replaceChildren(h('p', { class: 'empty' }, 'Loading…'))
      const patch = await orca.plugin.request('graph.diff', {
        ...repo, ...range, path: file.path, oldPath: file.oldPath, untracked: file.status === 'U'
      }, { timeoutMs: 60_000 })
      if (mine !== generation) {
        return
      }
      const openFile = (): void => void orca.plugin.request('graph.openFile', { ...repo, path: file.path }).catch(context.report)
      diff.replaceChildren(
        h('div', { class: 'bar' },
          h('span', { class: 'grow mono' }, file.oldPath ? `${file.oldPath} → ${file.path}` : file.path),
          h('button', { onclick: openFile }, 'Open file'),
          h('button', { onclick: () => copyText(file.path) }, 'Copy path')),
        diffView(patch))
      if (reviewing && unreviewed.has(file.path)) {
        mark(file.path, false)
      }
    }

    const folders = new Map<string, FileChange[]>()
    for (const file of changes.files) {
      const folder = file.path.slice(0, file.path.lastIndexOf('/') + 1)
      folders.set(folder, [...(folders.get(folder) ?? []), file])
    }
    const entries = [...folders].sort(([a], [b]) => a.localeCompare(b)).flatMap(([folder, files]) => [
      ...(folder ? [h('div', { class: 'folder' }, folder)] : []),
      ...files.map((file) => {
        const button = h('button', {
          class: unreviewed.has(file.path) ? 'file unreviewed' : 'file',
          title: file.path,
          onclick: () => void open(file).catch(context.report),
          oncontextmenu: (event: MouseEvent) => showMenu(event, [
            { label: 'Copy path', run: () => copyText(file.path) },
            { label: 'Open file', run: () => void orca.plugin.request('graph.openFile', { ...repo, path: file.path }).catch(context.report) },
            ...(range.to && file.status !== 'D'
              ? [{ label: 'Copy content at this commit', run: () => void fetchContent(repo, range.to!, file.path) }]
              : []),
            reviewing ? { label: unreviewed.has(file.path) ? 'Mark as reviewed' : 'Mark as not reviewed', run: () => mark(file.path, !unreviewed.has(file.path)) } : null
          ])
        },
          h('span', { class: `status ${file.status}` }, file.status),
          h('span', { class: 'name grow' }, file.path.slice(folder.length)),
          file.additions === null ? null : h('span', { class: 'add' }, `+${file.additions}`),
          file.deletions === null ? null : h('span', { class: 'del' }, `-${file.deletions}`))
        buttons.set(file.path, button)
        return button
      })
    ])
    const toggle = h('button', {
      class: 'outline', 'aria-pressed': String(reviewing),
      onclick: () => {
        reviewing = !reviewing
        toggle.setAttribute('aria-pressed', String(reviewing))
        unreviewed.clear()
        if (reviewing) {
          changes.files.forEach((file) => unreviewed.add(file.path))
          reviews[reviewKey] = { at: Date.now(), files: [...unreviewed] }
        } else {
          delete reviews[reviewKey]
        }
        buttons.forEach((button, path) => button.classList.toggle('unreviewed', unreviewed.has(path)))
        save()
      }
    }, 'Review')
    list.replaceChildren(
      h('div', { class: 'bar' },
        h('span', { class: 'grow muted' }, `${changes.files.length} file(s)${changes.truncated ? ' (truncated)' : ''}`),
        toggle),
      ...entries)
  }

  async function fetchContent(repo: RepoRef, hash: string, path: string): Promise<void> {
    try {
      const text = await orca.plugin.request('graph.file', { ...repo, hash, path })
      // Copying needs a click, and the request spent the first one.
      showMenu(new MouseEvent('contextmenu', { clientX: innerWidth / 2, clientY: innerHeight / 2 }),
        [{ label: `Copy ${path.split('/').pop()} now`, run: () => copyText(text) }])
    } catch (error) {
      context.report(error)
    }
  }

  return {
    show: (target: Target): void => void show(target).catch(context.report),
    hide(): void {
      generation++
      pane.hidden = true
      pane.replaceChildren()
    }
  }
}
