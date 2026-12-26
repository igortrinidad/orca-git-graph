// The graph in the center pane: toolbar, commit table, keyboard and refresh.
import '../protocol'
import type { GitAction } from '../worker/git-actions'
import type { GitRef } from '../worker/git-parse'
import { createActions } from './actions'
import { createDetails } from './details'
import { drag, h, svg } from './dom'
import { DEFAULT_FILTER, fullName, GraphModel, UNCOMMITTED, type Filter, type Row, type Settings } from './model'
import { closeMenu, showDialog, showPopup } from './overlays'
import { emojify, formatDate, richText, type IssueLink } from './text'

const ROW_HEIGHT = 24
const LANE_WIDTH = 14
const OVERSCAN = 20
const POLL_MS = 4000
const RUN_TIMEOUT_MS = 120_000
const LANE_COLORS = ['#0085d9', '#d9008f', '#00d90a', '#d98500', '#a300d9', '#ff0000', '#00d9cc', '#e138e8', '#85d900', '#dc5b23', '#6f24d6', '#ffcc00']
const COLUMNS = ['graph', 'description', 'date', 'author', 'commit'] as const
type Column = (typeof COLUMNS)[number]
const COLUMN_LABELS: Record<Column, string> = { graph: 'Graph', description: 'Description', date: 'Date', author: 'Author', commit: 'Commit' }

type View = { repo: string; filter: Filter; widths: Partial<Record<Column, number>>; hidden: Column[]; detailsHeight: number; issue?: IssueLink }

const color = (index: number): string => LANE_COLORS[index % LANE_COLORS.length]
const laneX = (lane: number): number => 12 + lane * LANE_WIDTH

const root = document.getElementById('app')!
const toolbar = h('div', { class: 'toolbar' })
const banners = h('div')
const head = h('div', { class: 'head' })
const canvas = h('div', { class: 'canvas' })
const scroll = h('div', { class: 'scroll', tabindex: '0', role: 'listbox', 'aria-label': 'Commits' }, canvas)
const splitter = h('div', { class: 'splitter' })
const detailsPane = h('div', { class: 'details' })
detailsPane.hidden = true
splitter.hidden = true
const tip = h('div', { class: 'tip' })
tip.hidden = true
root.append(toolbar, banners, head, scroll, splitter, detailsPane)
document.body.append(tip)

let workspaceId = ''
let repos: string[] = []
let workspaceName = ''
let settings: Settings
let model: GraphModel
let view: View = { repo: '', filter: DEFAULT_FILTER, widths: {}, hidden: [], detailsHeight: 280 }
let selected: string | null = null
let compared: string | null = null
let matches: number[] = []
let query = ''
let actionError = ''
let busy = ''
let loadingMore = false

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))

function report(error: unknown): void {
  actionError = message(error)
  renderBanners()
}

const viewKey = (): string => `view:${workspaceId}`

function saveView(): void {
  void orca.storage.set(viewKey(), view).catch(report)
}

const details = createDetails(detailsPane, {
  repo: () => model.repo,
  dateFormat: () => settings.dateFormat,
  issueLink: () => view.issue,
  report,
  close: closeDetails
})

const actions = createActions({
  model: () => model,
  run,
  compare(from, to) {
    splitter.hidden = false
    details.show({ kind: 'compare', from, to })
  }
})

async function run(action: GitAction, stashHash?: string): Promise<void> {
  if (busy) {
    report(new Error('Another Git action is still running.'))
    return
  }
  busy = action.name
  actionError = ''
  renderBanners()
  try {
    await orca.plugin.request('graph.run', { ...model.repo, action, ...(stashHash ? { stashHash } : {}) }, { timeoutMs: RUN_TIMEOUT_MS })
  } catch (error) {
    actionError = message(error)
  } finally {
    busy = ''
    // A failed merge or rebase still changes the repository.
    await reload()
  }
}

async function reload(): Promise<void> {
  try {
    if (await model.refresh()) {
      renderAll()
    }
  } catch (error) {
    report(error)
  }
}

function renderBanners(): void {
  const operation = model?.state?.operation
  const content: Node[] = []
  if (busy) {
    content.push(h('div', { class: 'banner', role: 'status' }, `Running ${busy}…`))
  }
  if (actionError) {
    content.push(h('div', { class: 'banner error', role: 'alert' }, h('span', { class: 'grow' }, actionError),
      h('button', { class: 'outline', onclick: () => { actionError = ''; renderBanners() } }, 'Dismiss')))
  }
  if (operation) {
    content.push(h('div', { class: 'banner' }, h('span', { class: 'grow' }, `A ${operation} is in progress.`),
      h('button', { class: 'outline', onclick: () => void run({ name: 'continue', params: { operation } }) }, 'Continue'),
      h('button', { class: 'outline danger', onclick: () => void run({ name: 'abort', params: { operation } }) }, 'Abort')))
  }
  banners.replaceChildren(...content)
}

const visibleColumns = (): Column[] => COLUMNS.filter((column) => !view.hidden.includes(column))

function graphWidth(): number {
  return view.widths.graph ?? Math.min(Math.max(model.layout.lanes, 1) * LANE_WIDTH + 18, 260)
}

function applyColumns(): void {
  const width: Record<Column, string> = {
    graph: `${graphWidth()}px`,
    description: view.widths.description ? `${view.widths.description}px` : 'minmax(160px, 1fr)',
    date: `${view.widths.date ?? 140}px`,
    author: `${view.widths.author ?? 130}px`,
    commit: `${view.widths.commit ?? 80}px`
  }
  root.style.setProperty('--columns', visibleColumns().map((column) => width[column]).join(' '))
}

function renderHead(): void {
  head.replaceChildren(...visibleColumns().map((column) => {
    const cell = h('div', {}, COLUMN_LABELS[column])
    cell.append(h('span', {
      class: 'grip',
      onpointerdown: (event: PointerEvent) => {
        const start = cell.getBoundingClientRect().width
        drag(event, (dx) => {
          view.widths[column] = Math.max(40, Math.round(start + dx))
          applyColumns()
        }, () => {
          saveView()
          renderRows()
        })
      }
    }))
    return cell
  }))
  head.oncontextmenu = (event) => {
    event.preventDefault()
    showPopup(event.clientX, event.clientY, ...COLUMNS.filter((column) => column !== 'description').map((column) =>
      h('label', {}, h('input', {
        type: 'checkbox', checked: !view.hidden.includes(column),
        onchange: () => {
          view.hidden = view.hidden.includes(column) ? view.hidden.filter((entry) => entry !== column) : [...view.hidden, column]
          saveView()
          renderAll()
        }
      }), COLUMN_LABELS[column])))
  }
}

function graphSlice(first: number, last: number): SVGElement {
  const { rows, lanes } = model.layout
  const shapes: SVGElement[] = []
  const dots: SVGElement[] = []
  const middle = (index: number): number => index * ROW_HEIGHT + ROW_HEIGHT / 2
  for (let index = Math.max(first - 1, 0); index < last; index++) {
    const layout = rows[index]
    const y = middle(index)
    const next = y + ROW_HEIGHT
    for (const segment of layout.segments) {
      const from = laneX(segment.from)
      const to = laneX(segment.to)
      const path = from === to
        ? `M${from} ${y}V${next}`
        : settings.graphStyle === 'angular'
          ? `M${from} ${y}L${to} ${y + ROW_HEIGHT * 0.6}V${next}`
          : `M${from} ${y}C${from} ${y + ROW_HEIGHT * 0.6} ${to} ${next - ROW_HEIGHT * 0.6} ${to} ${next}`
      shapes.push(svg('path', { d: path, fill: 'none', stroke: color(segment.color), 'stroke-width': 2 }))
    }
    if (index >= first) {
      const row = model.rows[index]
      const isHead = row.hash === model.state!.head
      const hollow = isHead || row.hash === UNCOMMITTED
      const dot = svg('circle', {
        cx: laneX(layout.lane), cy: y, r: row.stash ? 3 : 4,
        fill: hollow ? 'var(--orca-background)' : color(layout.color),
        stroke: color(layout.color), 'stroke-width': 2
      })
      dot.addEventListener('pointerenter', (event) => void showTip(event as PointerEvent, row))
      dot.addEventListener('pointerleave', hideTip)
      dots.push(dot)
    }
  }
  return svg('svg', { class: 'graph', width: graphWidth(), height: model.rows.length * ROW_HEIGHT, 'data-lanes': lanes }, ...shapes, ...dots)
}

let tipRow = ''

function hideTip(): void {
  tipRow = ''
  tip.hidden = true
}

async function showTip(event: PointerEvent, row: Row): Promise<void> {
  if (row.hash === UNCOMMITTED) {
    return
  }
  tipRow = row.hash
  const { clientX, clientY } = event
  const result = await orca.plugin.request('graph.contains', { ...model.repo, hash: row.hash }).catch(() => null)
  if (!result || tipRow !== row.hash) {
    return
  }
  tip.replaceChildren(
    h('div', { class: 'mono' }, row.hash.slice(0, 8)),
    h('div', {}, result.inHead ? 'In HEAD' : 'Not in HEAD'),
    h('div', {}, result.refs.length ? `In: ${result.refs.join(', ')}` : 'In no branch or tag'))
  tip.style.left = `${Math.min(clientX + 12, innerWidth - 370)}px`
  tip.style.top = `${clientY + 12}px`
  tip.hidden = false
}

function refBadge(ref: GitRef, laneColor: string): HTMLElement {
  const isCurrent = ref.kind === 'head' && ref.name === model.state!.branch
  return h('span', {
    class: `ref ${ref.kind}${isCurrent ? ' current' : ''}`,
    style: `--lane:${laneColor}`,
    title: ref.track ? `${ref.upstream}: ${ref.track}` : ref.upstream ?? ref.name,
    oncontextmenu: (event: MouseEvent) => actions.ref(event, ref),
    ondblclick: (event: Event) => {
      event.stopPropagation()
      if (ref.kind === 'head' && !isCurrent) {
        void run({ name: 'checkoutBranch', params: { branch: ref.name } })
      }
    }
  }, emojify(ref.name))
}

function rowElement(row: Row, index: number): HTMLElement {
  const layout = model.layout.rows[index]
  const uncommitted = row.hash === UNCOMMITTED
  const muted = uncommitted
    || (settings.muteMerges && row.parents.length > 1)
    || (settings.muteNonAncestors && !row.stash && !model.inHead.has(row.hash))
  const classes = [
    'row',
    row.hash === selected && 'selected',
    row.hash === compared && 'compared',
    matches.includes(index) && 'match',
    muted && 'muted-row',
    row.hash === model.state!.head && 'head-row'
  ].filter(Boolean).join(' ')
  const cells: Record<Column, () => HTMLElement> = {
    graph: () => h('div'),
    description: () => h('div', { title: row.subject },
      row.stash ? h('span', { class: 'ref stash' }, row.stash.selector) : null,
      ...row.refs.map((ref) => refBadge(ref, color(layout.color))),
      h('span', { class: 'subject' }, ...richText(row.subject, view.issue))),
    date: () => h('div', {}, uncommitted ? '' : formatDate(row.date, settings.dateFormat)),
    author: () => h('div', { title: row.email }, row.author),
    commit: () => h('div', { class: 'mono' }, uncommitted ? '' : row.hash.slice(0, 8))
  }
  return h('div', {
    class: classes, role: 'option', 'aria-selected': String(row.hash === selected),
    style: `top:${index * ROW_HEIGHT}px`,
    onclick: (event: MouseEvent) => select(index, event.ctrlKey || event.metaKey),
    oncontextmenu: (event: MouseEvent) => (uncommitted ? actions.uncommitted(event) : actions.commit(event, row))
  }, ...visibleColumns().map((column) => cells[column]()))
}

/** Only the rows in view exist, so long histories stay quick. */
function renderRows(): void {
  if (!model?.state) {
    return
  }
  const total = model.rows.length
  const first = Math.max(Math.floor(scroll.scrollTop / ROW_HEIGHT) - OVERSCAN, 0)
  const last = Math.min(Math.ceil((scroll.scrollTop + scroll.clientHeight) / ROW_HEIGHT) + OVERSCAN, total)
  applyColumns()
  canvas.style.height = `${total * ROW_HEIGHT + (model.hasMore ? 34 : 0)}px`
  const content: Node[] = model.rows.slice(first, last).map((row, offset) => rowElement(row, first + offset))
  if (!view.hidden.includes('graph')) {
    content.push(graphSlice(first, last))
  }
  if (model.hasMore && last === total) {
    content.push(h('div', { class: 'more', style: `top:${total * ROW_HEIGHT}px` },
      h('button', { class: 'outline', onclick: () => void loadMore() }, 'Load more commits')))
  }
  canvas.replaceChildren(...(total ? content : [h('p', { class: 'empty' }, 'No commits yet.')]))
  hideTip()
}

async function loadMore(): Promise<void> {
  if (loadingMore || !model.hasMore) {
    return
  }
  loadingMore = true
  try {
    if (await model.loadMore()) {
      renderRows()
    }
  } catch (error) {
    report(error)
  } finally {
    loadingMore = false
  }
}

function renderAll(): void {
  renderBanners()
  renderHead()
  find(query, false)
  renderRows()
  renderBranchLabel()
}

function select(index: number, comparing: boolean): void {
  const row = model.rows[index]
  if (!row) {
    return
  }
  splitter.hidden = false
  if (comparing && selected && selected !== row.hash) {
    compared = row.hash
    const other = model.index.get(selected)!
    // The older commit is further down, and comparisons read old to new.
    const [newer, older] = index < other ? [row.hash, selected] : [selected, row.hash]
    const hash = (value: string): string | null => (value === UNCOMMITTED ? null : value)
    details.show({ kind: 'compare', from: older === UNCOMMITTED ? model.state!.head! : older, to: hash(newer) })
  } else if (selected === row.hash && !compared) {
    closeDetails()
    return
  } else {
    selected = row.hash
    compared = null
    details.show(row.hash === UNCOMMITTED ? { kind: 'uncommitted', head: model.state!.head } : { kind: 'commit', row })
  }
  renderRows()
  scroll.focus({ preventScroll: true })
}

function closeDetails(): void {
  selected = null
  compared = null
  details.hide()
  splitter.hidden = true
  renderRows()
}

function reveal(index: number): void {
  const top = index * ROW_HEIGHT
  if (top < scroll.scrollTop || top + ROW_HEIGHT > scroll.scrollTop + scroll.clientHeight) {
    scroll.scrollTop = top - scroll.clientHeight / 2
  }
}

// Find

let matchAt = 0
const findCount = h('span', { class: 'muted' })
const findInput = h('input', {
  type: 'search', placeholder: 'Find (Ctrl+F)', 'aria-label': 'Find commits',
  oninput: () => {
    find(findInput.value, true)
    renderRows()
  },
  onkeydown: (event: KeyboardEvent) => {
    if (event.key === 'Enter') {
      stepMatch(event.shiftKey ? -1 : 1)
    }
  }
})

function find(text: string, jump: boolean): void {
  query = text
  const wanted = text.trim().toLowerCase()
  matches = !wanted || !model ? [] : model.rows.flatMap((row, index) =>
    [row.subject, emojify(row.subject), row.author, row.email, row.hash, ...row.refs.map((ref) => ref.name)]
      .some((value) => value.toLowerCase().includes(wanted)) ? [index] : [])
  matchAt = jump ? 0 : Math.min(matchAt, Math.max(matches.length - 1, 0))
  findCount.textContent = wanted ? `${matches.length ? matchAt + 1 : 0}/${matches.length}` : ''
  if (jump && matches.length) {
    reveal(matches[0])
  }
}

function stepMatch(step: number): void {
  if (!matches.length) {
    return
  }
  matchAt = (matchAt + step + matches.length) % matches.length
  findCount.textContent = `${matchAt + 1}/${matches.length}`
  reveal(matches[matchAt])
  selected = null
  select(matches[matchAt], false)
}

// Toolbar

const branchButton = h('button', { class: 'outline', 'aria-haspopup': 'true', onclick: chooseBranches })

function renderBranchLabel(): void {
  const picked = model.filter.branches
  branchButton.textContent = !picked ? 'All branches'
    : picked.length === 1 ? picked[0].replace(/^refs\/(?:heads|remotes|tags)\//, '') : `${picked.length} branches`
}

async function applyFilter(filter: Filter): Promise<void> {
  model.filter = filter
  view.filter = filter
  saveView()
  await reload()
}

/** `release/*` picks every branch the glob matches. */
function globMatcher(pattern: string): (name: string) => boolean {
  if (!/[*?]/.test(pattern)) {
    return (name) => name.toLowerCase().includes(pattern.toLowerCase())
  }
  const source = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
  const expression = new RegExp(`^${source}$`, 'i')
  return (name) => expression.test(name)
}

function chooseBranches(): void {
  const branches = model.refs.filter((ref) => ref.kind === 'head' || (ref.kind === 'remote' && model.filter.remotes))
  const chosen = new Set(model.filter.branches)
  const labels = branches.map((ref) => {
    const input = h('input', {
      type: 'checkbox', checked: chosen.has(fullName(ref)),
      onchange: () => {
        input.checked ? chosen.add(fullName(ref)) : chosen.delete(fullName(ref))
      }
    })
    return { ref, input, label: h('label', {}, input, ref.name) }
  })
  const search = h('input', {
    type: 'search', placeholder: 'Filter or glob (release/*)', 'aria-label': 'Filter branches',
    oninput: () => {
      const matches = globMatcher(search.value)
      for (const entry of labels) {
        entry.label.hidden = Boolean(search.value) && !matches(entry.ref.name)
      }
    }
  })
  const apply = (names: string[]): void => {
    closeMenu()
    void applyFilter({ ...model.filter, branches: names.length ? names : null })
  }
  const box = branchButton.getBoundingClientRect()
  showPopup(box.left, box.bottom + 2, search,
    h('button', { onclick: () => apply([]) }, 'Show all'),
    h('button', { onclick: () => apply([...chosen]) }, 'Show checked'),
    h('button', { onclick: () => apply(labels.filter((entry) => !entry.label.hidden).map((entry) => fullName(entry.ref))) }, 'Show everything listed'),
    h('hr'),
    ...labels.map((entry) => entry.label))
}

async function editIssueLinks(): Promise<void> {
  const values = await showDialog({
    title: 'Issue linking', text: 'Turns matches in commit messages into links. $1 is the first group of the pattern.', submit: 'Save',
    fields: [
      { key: 'pattern', label: 'Pattern, such as #(\\d+)', type: 'text', value: view.issue?.pattern, optional: true },
      { key: 'url', label: 'URL, such as https://example.com/issues/$1', type: 'text', value: view.issue?.url, optional: true }
    ]
  })
  if (values) {
    view.issue = { pattern: String(values.pattern), url: String(values.url) }
    saveView()
    renderRows()
  }
}

function fetchAll(): void {
  void run({ name: 'fetch', params: { prune: settings.fetchPrune } })
}

function refresh(): void {
  actionError = ''
  void reload()
}

async function openRepo(repo: string): Promise<void> {
  view.repo = repo
  model = new GraphModel({ workspaceId, repo }, settings)
  model.filter = view.filter
  selected = null
  compared = null
  details.hide()
  splitter.hidden = true
  scroll.scrollTop = 0
  canvas.replaceChildren(h('p', { class: 'empty' }, 'Loading…'))
  await reload()
}

function renderToolbar(): void {
  const toggle = (label: string, key: 'remotes' | 'tags' | 'stashes'): HTMLElement =>
    h('label', {}, h('input', {
      type: 'checkbox', checked: view.filter[key],
      onchange: (event: Event) => void applyFilter({ ...model.filter, [key]: (event.target as HTMLInputElement).checked })
    }), label)
  const repoSelect = repos.length > 1
    ? h('select', {
        'aria-label': 'Repository',
        onchange: (event: Event) => {
          view.filter = { ...view.filter, branches: null }
          void openRepo((event.target as HTMLSelectElement).value).then(saveView)
        }
      }, ...repos.map((repo) => h('option', { value: repo, selected: repo === view.repo }, repo || workspaceName)))
    : null
  toolbar.replaceChildren(...[
    repoSelect, branchButton, toggle('Remotes', 'remotes'), toggle('Tags', 'tags'), toggle('Stashes', 'stashes'),
    h('span', { class: 'grow' }), findInput, findCount,
    h('button', { class: 'outline', onclick: fetchAll, title: 'Fetch from all remotes' }, 'Fetch'),
    h('button', { class: 'outline', onclick: (event: MouseEvent) => actions.remotes(event) }, 'Remotes'),
    h('button', { class: 'outline', onclick: () => void editIssueLinks() }, 'Issue links'),
    h('button', { class: 'outline', onclick: refresh, title: 'Refresh (Ctrl+R)' }, 'Refresh')
  ].filter((node): node is HTMLElement => node !== null))
}

// Keyboard

/** Steps along the branch: to the first parent, or to the child that continues this line. */
function relative(index: number, towardParent: boolean): number | null {
  const row = model.rows[index]
  if (towardParent) {
    return model.index.get(row.parents[0]) ?? null
  }
  const lane = model.layout.rows[index].lane
  const children = model.rows.flatMap((entry, at) => (entry.parents.includes(row.hash) && !entry.stash ? [at] : []))
  return children.find((at) => model.layout.rows[at].lane === lane) ?? children.at(-1) ?? null
}

addEventListener('keydown', (event) => {
  if (event.defaultPrevented || !model?.state || document.querySelector('dialog[open]')) {
    return
  }
  const command = event.ctrlKey || event.metaKey
  const key = event.key.toLowerCase()
  if (command && key === 'f') {
    event.preventDefault()
    findInput.focus()
    findInput.select()
  } else if (command && key === 'r') {
    event.preventDefault()
    refresh()
  } else if (command && key === 'h') {
    event.preventDefault()
    const at = model.state.head ? model.index.get(model.state.head) : undefined
    if (at !== undefined) {
      reveal(at)
      selected = null
      select(at, false)
    }
  } else if (command && key === 's') {
    event.preventDefault()
    const stashes = model.rows.flatMap((row, index) => (row.stash ? [index] : []))
    const from = selected ? model.index.get(selected)! : -1
    const next = event.shiftKey
      ? stashes.filter((index) => index < from).at(-1) ?? stashes.at(-1)
      : stashes.find((index) => index > from) ?? stashes[0]
    if (next !== undefined) {
      reveal(next)
      selected = null
      select(next, false)
    }
  } else if (event.key === 'Escape') {
    if (!closeMenu() && selected) {
      closeDetails()
    }
  } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && document.activeElement === scroll) {
    event.preventDefault()
    const down = event.key === 'ArrowDown'
    const from = selected ? model.index.get(selected) : undefined
    const next = from === undefined ? 0 : command ? relative(from, down) : from + (down ? 1 : -1)
    if (next !== null && model.rows[next]) {
      reveal(next)
      selected = null
      select(next, false)
    }
  }
})

let frame = 0
scroll.addEventListener('scroll', () => {
  frame ||= requestAnimationFrame(() => {
    frame = 0
    renderRows()
    if (scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - ROW_HEIGHT * 8) {
      void loadMore()
    }
  })
})
addEventListener('resize', () => renderRows())

splitter.addEventListener('pointerdown', (event) => {
  const start = detailsPane.getBoundingClientRect().height
  drag(event, (_, dy) => {
    view.detailsHeight = Math.round(Math.min(Math.max(start - dy, 100), innerHeight - 160))
    root.style.setProperty('--details-height', `${view.detailsHeight}px`)
  }, () => {
    saveView()
    renderRows()
  })
})

// Start

/** Redraws when something outside the graph changed the repository. */
async function poll(): Promise<void> {
  if (!busy && document.visibilityState === 'visible' && model?.state) {
    const current = model
    const fingerprint = await orca.plugin.request('graph.fingerprint', current.repo, { timeoutMs: 60_000 }).catch(() => null)
    if (fingerprint && current === model && fingerprint !== current.state!.fingerprint) {
      await reload()
    }
  }
  setTimeout(() => void poll(), POLL_MS)
}

async function readSettings(): Promise<Settings> {
  const saved = await orca.settings.get()
  return {
    pageSize: Number(saved.pageSize ?? 300),
    order: (saved.order ?? 'date') as Settings['order'],
    dateFormat: String(saved.dateFormat ?? 'datetime'),
    graphStyle: String(saved.graphStyle ?? 'rounded'),
    firstParent: saved.firstParent === true,
    muteMerges: saved.muteMerges !== false,
    muteNonAncestors: saved.muteNonAncestors === true,
    fetchPrune: saved.fetchPrune === true
  }
}

async function tabWorkspace(): Promise<string> {
  const { content } = await orca.document!.get()
  const text = content.kind === 'text' ? content.text : new TextDecoder().decode(content.bytes)
  const parsed = JSON.parse(text) as { workspaceId?: unknown }
  if (typeof parsed.workspaceId !== 'string') {
    throw new Error('This file is not a Git Graph tab. Open the graph from the right sidebar.')
  }
  return parsed.workspaceId
}

async function start(): Promise<void> {
  canvas.replaceChildren(h('p', { class: 'empty' }, 'Loading…'))
  workspaceId = await tabWorkspace()
  const [loaded, saved, found] = await Promise.all([
    readSettings(),
    orca.storage.get(`view:${workspaceId}`),
    orca.plugin.request('graph.repos', { workspaceId }, { timeoutMs: 60_000 })
  ])
  settings = loaded
  view = { ...view, ...(saved as Partial<View> | null) }
  repos = found.repos
  workspaceName = found.name
  if (!repos.length) {
    canvas.replaceChildren(h('p', { class: 'empty' }, 'This workspace has no Git repository.'))
    return
  }
  root.style.setProperty('--details-height', `${view.detailsHeight}px`)
  view.repo = repos.includes(view.repo) ? view.repo : repos[0]
  renderToolbar()
  await openRepo(view.repo)
  orca.settings.onDidChange(() => void (async () => {
    settings = await readSettings()
    await openRepo(view.repo)
  })().catch(report))
  setTimeout(() => void poll(), POLL_MS)
}

void start().catch((error) => {
  canvas.replaceChildren(h('p', { class: 'empty' }, message(error)))
})
