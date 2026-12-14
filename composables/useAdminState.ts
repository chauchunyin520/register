// Shared "is staff logged in" state for the header nav and the login page.
// null = not checked yet, true/false = session state.
export function useAdminState() {
  const isAdmin = useState<boolean | null>('is-admin', () => null)

  async function refreshAdmin() {
    try {
      await $fetch('/api/admin/me')
      isAdmin.value = true
    } catch (e: any) {
      // Only a 401 proves logged-out. On any other failure (500,
      // network) keep the previous/unknown state instead of claiming
      // 「工作人員登入」 in the header and hiding the real fault.
      const status = e?.response?.status ?? e?.data?.statusCode ?? e?.statusCode
      if (status === 401) isAdmin.value = false
    }
    return isAdmin.value
  }

  return { isAdmin, refreshAdmin }
}
