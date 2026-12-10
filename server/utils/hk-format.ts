// Compact Hong Kong time for CSV exports: 'YYYY-MM-DD HH:mm'.
// Mirrors shared/dates.ts parseStored: naive 'YYYY-MM-DD HH:MM:SS'
// (SQLite datetime('now')) is UTC with no timezone marker, so parse it
// as UTC explicitly; ISO-Z strings parse as UTC already. Invalid values
// pass through unchanged so the raw value is never lost.
export function fmtHKTShort(value: string | null | undefined): string {
  if (!value) return ''
  const s = String(value)
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(s) ? s.replace(' ', 'T') + 'Z' : s
  const d = new Date(iso)
  if (isNaN(d.getTime())) return s
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Hong_Kong',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false, hourCycle: 'h23'
  }).formatToParts(d)
  const get = (t: string) => parts.find((p) => p.type === t)?.value || ''
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`
}
