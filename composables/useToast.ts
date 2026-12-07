// Toast-style alerts: fade in when shown, auto-dismiss after a few seconds
// (the fade-out plays via the <Transition name="toast"> wrapper in the page).
// Success notices last 4s, errors 6s — long enough to read, never stuck.
export function useToast() {
  const notice = ref('')
  const error = ref('')
  let noticeTimer: any = null
  let errorTimer: any = null
  function flashNotice(msg: string, ms = 4000) {
    notice.value = msg
    clearTimeout(noticeTimer)
    noticeTimer = setTimeout(() => { notice.value = '' }, ms)
  }
  function flashError(msg: string, ms = 6000) {
    error.value = msg
    clearTimeout(errorTimer)
    errorTimer = setTimeout(() => { error.value = '' }, ms)
  }
  return { notice, error, flashNotice, flashError }
}
