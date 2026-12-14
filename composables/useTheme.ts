// Theme: 'auto' follows the OS, or an explicit 'dark' / 'light' choice.
// The <html data-theme> attribute is set before first paint by an inline
// script in nuxt.config head, and kept in sync here. localStorage: 'theme'.
export function useTheme() {
  const mode = useState<'auto' | 'dark' | 'light'>('theme-mode', () => 'auto')
  // Read the saved choice during setup on the client, not on mount:
  // the toggle icon/label then render correctly first time instead of
  // flashing the 'auto' icon and correcting after mount. Hydration
  // note: SSR still renders 'auto', so the icon node can differ on
  // hydration when a non-auto choice is saved — Vue patches that one
  // small node (the page colours never flash: data-theme is set
  // pre-paint by the inline head script). That is a smaller glitch
  // than the guaranteed post-mount icon swap this replaces.
  if (import.meta.client) {
    const saved = localStorage.getItem('theme')
    if (saved === 'dark' || saved === 'light' || saved === 'auto') mode.value = saved
  }

  function apply() {
    if (!import.meta.client) return
    const el = document.documentElement
    if (mode.value === 'auto') el.removeAttribute('data-theme')
    else el.setAttribute('data-theme', mode.value)
  }

  function init() {
    if (!import.meta.client) return
    const saved = localStorage.getItem('theme')
    if (saved === 'dark' || saved === 'light' || saved === 'auto') mode.value = saved
    apply()
  }

  function cycle() {
    mode.value = mode.value === 'auto' ? 'dark' : mode.value === 'dark' ? 'light' : 'auto'
    if (import.meta.client) localStorage.setItem('theme', mode.value)
    apply()
  }

  return { mode, init, cycle }
}
