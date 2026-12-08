// Date display helpers. All server times are UTC ISO strings; display them
// in Hong Kong time. The previous bug was showing raw UTC strings (or
// toLocaleString without a timeZone), which read 8 hours off.
// fmtDateTime: full form for event times, e.g. 2026年12月3日星期三 16:05.
// fmtDateTimeShort: compact form for table cells, e.g. 3/12/2026 16:05.
export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  return isNaN(d.getTime()) ? String(iso) : d.toLocaleString('zh-HK', {
    timeZone: 'Asia/Hong_Kong',
    year: 'numeric', month: 'long', day: 'numeric', weekday: 'short',
    hour: '2-digit', minute: '2-digit', hour12: false
  })
}

export function fmtDateTimeShort(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  return isNaN(d.getTime()) ? String(iso) : d.toLocaleString('zh-HK', {
    timeZone: 'Asia/Hong_Kong',
    year: 'numeric', month: 'numeric', day: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: false
  })
}
