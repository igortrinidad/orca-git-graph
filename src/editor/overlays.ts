// Context menus and form dialogs.
import { h } from './dom'

export type MenuItem = { label: string; run: () => void; danger?: boolean } | null
let openMenu: { element: HTMLElement; focused: Element | null } | null = null

export function closeMenu(): boolean {
  if (!openMenu) {
    return false
  }
  const { element, focused } = openMenu
  openMenu = null
  element.remove()
  if (focused instanceof HTMLElement) {
    focused.focus({ preventScroll: true })
  }
  return true
}

export function showPopup(x: number, y: number, ...content: Node[]): HTMLElement {
  closeMenu()
  const element = h('div', { class: 'menu', role: 'menu' }, ...content)
  openMenu = { element, focused: document.activeElement }
  document.body.append(element)
  const box = element.getBoundingClientRect()
  element.style.left = `${Math.max(4, Math.min(x, innerWidth - box.width - 4))}px`
  element.style.top = `${Math.max(4, Math.min(y, innerHeight - box.height - 4))}px`
  element.querySelector<HTMLElement>('button, input')?.focus()
  return element
}

/** A null item is a separator; leading, trailing and doubled ones are dropped. */
export function showMenu(event: MouseEvent, items: MenuItem[]): void {
  event.preventDefault()
  event.stopPropagation()
  const kept = items.filter((item, index) => item || (items[index - 1] && items.slice(index).some(Boolean)))
  showPopup(event.clientX, event.clientY, ...kept.map((item) =>
    item
      ? h('button', { role: 'menuitem', class: item.danger ? 'danger' : null, onclick: () => { closeMenu(); item.run() } }, item.label)
      : h('hr')
  ))
}

addEventListener('pointerdown', (event) => {
  if (openMenu && !openMenu.element.contains(event.target as Node)) {
    closeMenu()
  }
}, true)
addEventListener('blur', () => closeMenu())
addEventListener('keydown', (event) => {
  if (!openMenu || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) {
    return
  }
  event.preventDefault()
  event.stopPropagation()
  const items = [...openMenu.element.querySelectorAll<HTMLElement>('button, input')]
  const step = event.key === 'ArrowDown' ? 1 : -1
  items[(items.indexOf(document.activeElement as HTMLElement) + step + items.length) % items.length]?.focus()
}, true)

export type Field =
  | { key: string; label: string; type: 'text'; value?: string; optional?: boolean }
  | { key: string; label: string; type: 'check'; value?: boolean }
  | { key: string; label: string; type: 'select'; options: [string, string][]; value?: string }
export type FormValues = Record<string, string | boolean>

/** Resolves with the values, or null when cancelled. */
export function showDialog(options: { title: string; text?: string; fields?: Field[]; submit?: string | null; danger?: boolean }): Promise<FormValues | null> {
  const { title, text, fields = [], submit = 'OK', danger } = options
  return new Promise((resolve) => {
    const inputs = new Map<string, HTMLInputElement | HTMLSelectElement>()
    const rows = fields.map((field) => {
      if (field.type === 'select') {
        const select = h('select', {}, ...field.options.map(([value, label]) => h('option', { value, selected: value === field.value }, label)))
        inputs.set(field.key, select)
        return h('label', { class: 'field' }, field.label, select)
      }
      const input = h('input', field.type === 'check'
        ? { type: 'checkbox', checked: field.value }
        : { type: 'text', value: field.value ?? '', required: !field.optional, spellcheck: 'false' })
      inputs.set(field.key, input)
      return field.type === 'check' ? h('label', { class: 'check' }, input, field.label) : h('label', { class: 'field' }, field.label, input)
    })
    let values: FormValues | null = null
    const dialog = h('dialog', { 'aria-label': title })
    const form = h('form', {
      onsubmit: (event: Event) => {
        event.preventDefault()
        values = Object.fromEntries([...inputs].map(([key, input]) =>
          [key, input instanceof HTMLInputElement && input.type === 'checkbox' ? input.checked : input.value.trim()]))
        dialog.close()
      }
    },
      h('h2', {}, title), text ? h('p', {}, text) : null, ...rows,
      h('footer', {},
        h('button', { type: 'button', class: 'outline', onclick: () => dialog.close() }, submit === null ? 'Close' : 'Cancel'),
        submit === null ? null : h('button', { type: 'submit', class: danger ? 'outline danger' : 'primary' }, submit)))
    dialog.append(form)
    dialog.addEventListener('close', () => { dialog.remove(); resolve(values) })
    document.body.append(dialog)
    dialog.showModal()
    const first = inputs.values().next().value
    if (first instanceof HTMLInputElement && first.type === 'text') {
      first.select()
    }
  })
}
