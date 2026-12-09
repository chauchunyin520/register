// Date display helpers. All server times are UTC ISO strings; display them
// in Hong Kong time. The previous bug was showing raw UTC strings (or
// toLocaleString without a timeZone), which read 8 hours off.
// fmtDateTime: full form for event times, e.g. 2026年12月3日星期三 16:05.
// fmtDateTimeShort: compact form for table cells, e.g. 3/12/2026 16:05.
// Note: SQLite datetime('now') values (registrations.created_at /
// checked_in_at) are stored as naive 'YYYY-MM-DD HH:MM:SS' in UTC with no
// timezone marker. new Date() reads those as local time, which displayed
// them 8 hours early in Hong Kong — parse naive values as UTC explicitly.
function parseStored(iso: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(iso)
  if (m) return new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`)
  return new Date(iso)
}

export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = parseStored(iso)
  return isNaN(d.getTime()) ? String(iso) : d.toLocaleString('zh-HK', {
    timeZone: 'Asia/Hong_Kong',
    year: 'numeric', month: 'long', day: 'numeric', weekday: 'short',
    hour: '2-digit', minute: '2-digit', hour12: false
  })
}

export function fmtDateTimeShort(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = parseStored(iso)
  return isNaN(d.getTime()) ? String(iso) : d.toLocaleString('zh-HK', {
    timeZone: 'Asia/Hong_Kong',
    year: 'numeric', month: 'numeric', day: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: false
  })
}
