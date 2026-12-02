// Shared "is staff logged in" state for the header nav and the login page.
// null = not checked yet, true/false = session state.
export function useAdminState() {
  const isAdmin = useState<boolean | null>('is-admin', () => null)

  async function refreshAdmin() {
    try {
      await $fetch('/api/admin/me')
      isAdmin.value = true
    } catch {
      isAdmin.value = false
    }
    return isAdmin.value
  }

  return { isAdmin, refreshAdmin }
}
