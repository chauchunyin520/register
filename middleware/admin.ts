// Guard for /admin/* pages: bounce to /login when there is no admin session.
export default defineNuxtRouteMiddleware(async () => {
  try {
    await $fetch('/api/admin/me')
  } catch {
    return navigateTo('/login')
  }
})
