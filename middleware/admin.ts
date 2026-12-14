// Guard for /admin/* pages: bounce to /login when there is no admin session.
// On the server (first load / refresh / nav that re-renders), $fetch does NOT
// forward the browser's cookies by itself — pass the request cookie header
// explicitly, or every SSR hit on /admin would look logged-out and bounce.
export default defineNuxtRouteMiddleware(async (to) => {
  const headers = import.meta.server ? useRequestHeaders(['cookie']) : undefined
  try {
    await $fetch('/api/admin/me', { headers })
  } catch (e: any) {
    const status = e?.response?.status ?? e?.data?.statusCode ?? e?.statusCode
    // Only a 401 proves there is no session. Any other failure (500,
    // network) must not masquerade as logged-out: let the page render
    // and show its own load-failure state instead of bouncing staff
    // to login and hiding the real fault.
    if (status !== 401) return
    // Remember where the staff member was going, so login sends them
    // back there (e.g. the door kiosk) instead of always to /admin.
    return navigateTo({ path: '/login', query: { redirect: to.fullPath } })
  }
})
