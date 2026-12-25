import type { DragTarget } from './order.ts'

type Slot = { top: number; height: number }
type Row = { row: HTMLElement; block: HTMLElement; item: DragTarget }

export function preview(slots: Slot[], origin: number, center: number) {
  const height = slots[origin].height
  const index = slots.filter((slot, at) => at !== origin && center > slot.top + slot.height / 2).length
  const shifts = slots.map((_, at) => at > origin && at <= index ? -height : at < origin && at >= index ? height : 0)
  const top = slots[index].top + (index > origin ? slots[index].height - height : 0)
  return { index, shifts, top }
}

function translate(element: HTMLElement, delta: number) {
  element.style.transform = delta ? 'translate3d(0,' + delta + 'px,0)' : ''
}

export function pointerSort(scroller: HTMLElement,
  settled: (from: DragTarget, to: DragTarget | null, below: boolean) => void) {
  const rows = new WeakMap<Element, Row>()
  type Active = {
    peers: Row[]; slots: Slot[]; origin: number; slot: HTMLElement
    unit: Row; startScroll: number; parent: HTMLElement
  }
  type Gesture = {
    source: Row; id: number; x0: number; y0: number; x: number; y: number
    allow: boolean; active?: Active; settling?: boolean
  }
  let gesture: Gesture | undefined
  let frame = 0
  let settleTimer = 0
  let ignoreClicksUntil = 0
  const events = new AbortController()
  const options = { signal: events.signal }

  function register(row: HTMLElement, block: HTMLElement, item: DragTarget) {
    const source = { row, block, item }
    rows.set(block, source)
    row.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || !event.isPrimary || gesture || (event.target as Element)?.closest('.fold')) return
      gesture = { source, id: event.pointerId, x0: event.clientX, y0: event.clientY,
        x: event.clientX, y: event.clientY, allow: false }
    })
    row.addEventListener('lostpointercapture', (event) => {
      if (gesture?.id === event.pointerId && !gesture.settling) finish(false)
    })
  }

  function start(current: Gesture) {
    const parent = current.source.block.parentElement
    if (!parent || !parent.isConnected || current.source.block.hidden) return false
    const peers = Array.from(parent.children).flatMap((child) => {
      const entry = rows.get(child)
      return entry?.item.group === current.source.item.group && entry && !entry.block.hidden ? [entry] : []
    })
    const origin = peers.indexOf(current.source)
    if (origin < 0 || peers.length < 2) return false
    const unit = peers[origin]
    try { current.source.row.setPointerCapture(current.id) } catch { return false }
    const parentTop = parent.getBoundingClientRect().top - (parent === scroller ? scroller.scrollTop : 0)
    const slots = peers.map(({ block }) => {
      const bounds = block.getBoundingClientRect()
      return { top: bounds.top - parentTop, height: bounds.height }
    })
    const slot = document.createElement('li')
    slot.className = 'drag-slot'
    slot.setAttribute('aria-hidden', 'true')
    slot.style.top = slots[origin].top + 'px'
    slot.style.height = slots[origin].height + 'px'
    parent.append(slot)
    current.active = { peers, slots, slot, unit, origin, parent, startScroll: scroller.scrollTop }
    for (const { block } of peers) block.classList.add('drag-peer')
    unit.block.classList.add('dragging')
    scroller.classList.add('sorting')
    return true
  }

  function valid(current: Gesture, active: Active) {
    const view = scroller.getBoundingClientRect()
    if (current.x < view.left || current.x > view.right || current.y < view.top || current.y > view.bottom) return false
    if (!current.source.item.group) return true
    const parent = active.parent.getBoundingClientRect()
    return current.y >= parent.top && current.y <= parent.bottom
  }

  function position(current: Gesture, active: Active) {
    const offset = current.y - current.y0 + scroller.scrollTop - active.startScroll
    const slot = active.slots[active.origin]
    const plan = preview(active.slots, active.origin, slot.top + slot.height / 2 + offset)
    return { offset, plan }
  }

  function update() {
    frame = 0
    const current = gesture
    const active = current?.active
    if (!current || !active || current.settling) return
    current.allow = valid(current, active)
    const view = scroller.getBoundingClientRect()
    if (current.x >= view.left && current.x <= view.right && current.y >= view.top && current.y <= view.bottom) {
      const threshold = Math.min(40, view.height / 3)
      const top = Math.max(0, threshold - (current.y - view.top))
      const bottom = Math.max(0, threshold - (view.bottom - current.y))
      if (top || bottom) scroller.scrollTop += Math.sign(bottom - top) * Math.ceil(Math.abs(bottom - top) * 0.38)
    }
    current.allow = valid(current, active)
    const { offset, plan } = position(current, active)
    translate(active.unit.block, offset)
    active.unit.block.classList.toggle('drop-denied', !current.allow)
    for (let i = 0; i < active.peers.length; i++) {
      if (i !== active.origin) translate(active.peers[i].block, current.allow ? plan.shifts[i] : 0)
    }
    active.slot.style.top = (current.allow ? plan.top : active.slots[active.origin].top) + 'px'
    const nearEdge = current.x >= view.left && current.x <= view.right &&
      (current.y >= view.top && current.y < view.top + Math.min(40, view.height / 3) && scroller.scrollTop > 0 ||
        current.y <= view.bottom && current.y > view.bottom - Math.min(40, view.height / 3) &&
        scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 1)
    if (nearEdge) frame = requestAnimationFrame(update)
  }

  function finish(commit: boolean) {
    const current = gesture
    if (!current || current.settling) return
    const active = current.active
    if (!active) { gesture = undefined; return }
    current.settling = true
    cancelAnimationFrame(frame)
    frame = 0
    if (current.source.row.hasPointerCapture(current.id)) current.source.row.releasePointerCapture(current.id)
    ignoreClicksUntil = performance.now() + 300
    const { plan } = position(current, active)
    const accept = commit && valid(current, active)
    const dest = accept && plan.index !== active.origin ? active.peers[plan.index].item : null
    const initial = active.slots[active.origin].top
    active.unit.block.classList.add('settling')
    active.unit.block.classList.remove('drop-denied')
    translate(active.unit.block, dest ? plan.top - initial : 0)
    for (let i = 0; i < active.peers.length; i++) {
      if (i !== active.origin) translate(active.peers[i].block, dest ? plan.shifts[i] : 0)
    }
    active.slot.style.top = (dest ? plan.top : initial) + 'px'
    settleTimer = window.setTimeout(() => {
      clean()
      settled(current.source.item, dest, plan.index > active.origin)
    }, 165)
  }

  function clean() {
    cancelAnimationFrame(frame)
    clearTimeout(settleTimer)
    frame = 0
    const current = gesture
    gesture = undefined
    if (current?.source.row.hasPointerCapture(current.id)) current.source.row.releasePointerCapture(current.id)
    if (!current?.active) return
    scroller.classList.remove('sorting')
    current.active.slot.remove()
    for (const { block } of current.active.peers) {
      block.classList.remove('drag-peer', 'dragging', 'settling', 'drop-denied')
      block.style.transform = ''
    }
  }

  window.addEventListener('pointermove', (event) => {
    const current = gesture
    if (!current || current.id !== event.pointerId || current.settling) return
    current.x = event.clientX
    current.y = event.clientY
    if (!current.active) {
      if (Math.hypot(current.x - current.x0, current.y - current.y0) < 4) return
      if (!start(current)) { gesture = undefined; return }
    }
    event.preventDefault()
    if (!frame) frame = requestAnimationFrame(update)
  }, { ...options, passive: false })
  window.addEventListener('pointerup', (event) => {
    if (gesture?.id !== event.pointerId) return
    gesture.x = event.clientX
    gesture.y = event.clientY
    finish(true)
  }, options)
  window.addEventListener('pointercancel', (event) => {
    if (gesture?.id === event.pointerId) finish(false)
  }, options)
  window.addEventListener('blur', () => finish(false), options)
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && gesture) { event.preventDefault(); finish(false) }
  }, options)
  for (const type of ['click', 'dblclick'] as const) {
    scroller.addEventListener(type, (event) => {
      if (gesture?.active || performance.now() < ignoreClicksUntil) {
        event.preventDefault(); event.stopImmediatePropagation()
      }
    }, { ...options, capture: true })
  }
  return { register, active: () => Boolean(gesture?.active),
    dispose() { events.abort(); clean() } }
}

