// Guard for /admin/* pages: bounce to /login when there is no admin session.
// On the server (first load / refresh / nav that re-renders), $fetch does NOT
// forward the browser's cookies by itself — pass the request cookie header
// explicitly, or every SSR hit on /admin would look logged-out and bounce.
export default defineNuxtRouteMiddleware(async () => {
  const headers = import.meta.server ? useRequestHeaders(['cookie']) : undefined
  try {
    await $fetch('/api/admin/me', { headers })
  } catch {
    return navigateTo('/login')
  }
})
