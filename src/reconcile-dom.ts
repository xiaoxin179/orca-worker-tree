// The rows already in a longest increasing subsequence can stay where they are.
export function stablePositions(positions: number[]) {
  const tails: number[] = []
  const previous: number[] = []
  for (const [index, value] of positions.entries()) {
    if (value < 0) continue
    let low = 0
    let high = tails.length
    while (low < high) {
      const mid = (low + high) >>> 1
      if (positions[tails[mid]] < value) low = mid + 1
      else high = mid
    }
    previous[index] = tails[low - 1] ?? -1
    tails[low] = index
  }
  const stable = new Set<number>()
  for (let i = tails.at(-1) ?? -1; i >= 0; i = previous[i]) stable.add(i)
  return stable
}

export function placeChildren(parent: HTMLElement, desired: readonly HTMLElement[], end: HTMLElement | null = null) {
  const movable = parent as HTMLElement & { moveBefore?: (node: Element, before: Element | null) => void }
  const positions = new Map(Array.from(parent.children, (node, index) => [node, index]))
  const stable = stablePositions(desired.map((node) => positions.get(node) ?? -1))
  let anchor = end
  for (let index = desired.length - 1; index >= 0; index--) {
    const node = desired[index]
    if (!stable.has(index) && (node.parentElement !== parent || node.nextElementSibling !== anchor)) {
      if (positions.has(node) && parent.isConnected && typeof movable.moveBefore === 'function') movable.moveBefore(node, anchor)
      else parent.insertBefore(node, anchor)
    }
    anchor = node
  }
}

export function setText(element: HTMLElement, value: string) {
  if (element.textContent === value) return
  const text = element.firstChild
  if (text instanceof Text && text === element.lastChild) text.data = value
  else element.textContent = value
}

export function setAttribute(element: HTMLElement, name: string, value: string) {
  if (element.getAttribute(name) !== value) element.setAttribute(name, value)
}

export function setHidden(element: HTMLElement, value: boolean) {
  if (element.hidden !== value) element.hidden = value
}

export function setClass(element: HTMLElement, name: string, value: boolean) {
  if (element.classList.contains(name) !== value) element.classList.toggle(name, value)
}
