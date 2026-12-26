type Child = Node | string | null | false | undefined
type Props = Record<string, unknown>

/** Text always goes in as text nodes, so nothing from a repository is parsed as HTML. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag)
  for (const [name, value] of Object.entries(props)) {
    if (name.startsWith('on')) {
      element.addEventListener(name.slice(2), value as EventListener)
    } else if (value === true) {
      element.setAttribute(name, '')
    } else if (value !== false && value !== null && value !== undefined) {
      element.setAttribute(name, String(value))
    }
  }
  element.append(...children.filter((child): child is Node | string => Boolean(child)))
  return element
}

export function svg(tag: string, props: Props, ...children: Node[]): SVGElement {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag)
  for (const [name, value] of Object.entries(props)) {
    element.setAttribute(name, String(value))
  }
  element.append(...children)
  return element
}

/** The frame has no clipboard permission; execCommand works inside a click. */
export function copyText(text: string): void {
  const area = h('textarea', { style: 'position:fixed;opacity:0' })
  const focused = document.activeElement
  area.value = text
  document.body.append(area)
  area.select()
  document.execCommand('copy')
  area.remove()
  if (focused instanceof HTMLElement) {
    focused.focus({ preventScroll: true })
  }
}

export function drag(event: PointerEvent, onMove: (dx: number, dy: number) => void, onEnd: () => void): void {
  event.preventDefault()
  const grip = event.currentTarget as HTMLElement
  grip.setPointerCapture(event.pointerId)
  const move = (next: PointerEvent): void => onMove(next.clientX - event.clientX, next.clientY - event.clientY)
  grip.addEventListener('pointermove', move)
  grip.addEventListener('lostpointercapture', () => {
    grip.removeEventListener('pointermove', move)
    onEnd()
  }, { once: true })
}
