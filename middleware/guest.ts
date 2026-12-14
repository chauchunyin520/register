// Guard for /login: already logged in? Go straight to the destination
// instead of rendering the login form and redirecting after mount
// (that made the form flash for logged-in staff).
// Same cookie-forwarding pattern as middleware/admin.ts, so the SSR
// check sees the session cookie.
export default defineNuxtRouteMiddleware(async (to) => {
  const headers = import.meta.server ? useRequestHeaders(['cookie']) : undefined
  try {
    await $fetch('/api/admin/me', { headers })
    const r = to.query.redirect
    const dest = typeof r === 'string' && r.startsWith('/') && !r.startsWith('//') ? r : '/admin'
    return navigateTo(dest)
  } catch {
    // 401 = not logged in; any other error (500, network) also shows
    // the form — it must not claim a session state it could not check,
    // and trying to log in will surface the real error if there is one.
  }
})
