// Theme: 'auto' follows the OS, or an explicit 'dark' / 'light' choice.
// The <html data-theme> attribute is set before first paint by an inline
// script in nuxt.config head, and kept in sync here. localStorage: 'theme'.
export function useTheme() {
  const mode = useState<'auto' | 'dark' | 'light'>('theme-mode', () => 'auto')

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
