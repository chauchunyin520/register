// Escape free text for insertion into email HTML. Nothing in the
// codebase escapes today, so callers must escape every free-text field
// they interpolate (staff names, event titles, locations,
// descriptions) — never escape a value twice. Subjects are plain text,
// not HTML, so they are left unescaped.
export function escapeHtml(value: string | null | undefined): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}
