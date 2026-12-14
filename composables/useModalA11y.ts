// Shared accessibility behaviour for confirm modals: Escape to close
// (unless an operation is in flight), initial focus on the safe
// 「取消」 button, Tab trapped inside the card, and focus returned to
// the trigger on close. Same approach as the registration modal in
// pages/events/[id].vue, factored out because there are seven of these.
//
// Mark the cancel (safe-default) button with data-modal-cancel; if a
// modal phase has none (e.g. a result phase with only 「關閉」), the
// first focusable element gets focus instead.
export function useModalA11y(opts: {
  isOpen: () => boolean
  close: () => void
  canClose?: () => boolean
}) {
  const cardRef = ref<HTMLElement | null>(null)
  let triggerEl: HTMLElement | null = null

  function focusables(): HTMLElement[] {
    const card = cardRef.value
    if (!card) return []
    return [...card.querySelectorAll<HTMLElement>(
      'button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])'
    )].filter(el => !(el as HTMLButtonElement).disabled && el.offsetParent !== null)
  }

  // Focus the safe default. Also used after a phase change inside an
  // open modal (e.g. reminder sending -> result), where the previously
  // focused button has been removed from the DOM.
  function focusInitial() {
    if (!import.meta.client) return
    const card = cardRef.value
    if (!card) return
    const cancel = card.querySelector<HTMLElement>('[data-modal-cancel]')
    const target = (cancel && !(cancel as HTMLButtonElement).disabled) ? cancel : focusables()[0]
    target?.focus()
  }

  function onKeydown(e: KeyboardEvent) {
    if (!opts.isOpen()) return
    if (e.key === 'Escape') {
      // Never let Escape interrupt an in-flight operation.
      if (opts.canClose && !opts.canClose()) return
      opts.close()
      return
    }
    if (e.key !== 'Tab') return
    const card = cardRef.value
    if (!card) return
    const els = focusables()
    if (!els.length) return
    const first = els[0]
    const last = els[els.length - 1]
    const active = document.activeElement as HTMLElement | null
    // Focus on body or anywhere outside the card (e.g. the focused
    // button was removed by a phase change): pull it back inside.
    if (!active || !card.contains(active)) {
      e.preventDefault()
      ;(e.shiftKey ? last : first).focus()
    } else if (e.shiftKey && active === first) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && active === last) {
      e.preventDefault()
      first.focus()
    }
  }

  watch(opts.isOpen, (open) => {
    if (!import.meta.client) return
    if (open) {
      triggerEl = document.activeElement as HTMLElement | null
      nextTick(focusInitial)
    } else {
      if (triggerEl && document.contains(triggerEl)) triggerEl.focus()
      triggerEl = null
    }
  })

  onMounted(() => window.addEventListener('keydown', onKeydown))
  onUnmounted(() => window.removeEventListener('keydown', onKeydown))

  return { cardRef, focusInitial }
}
