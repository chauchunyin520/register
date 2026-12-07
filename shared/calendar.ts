// Google Calendar "add event" link (opens the pre-filled new-event page).
// Events have no duration field, so the event is assumed to last 1 hour.
export function googleCalendarUrl(opts: {
  title: string
  startsAt: string
  location?: string | null
  description?: string | null
}): string {
  const start = new Date(opts.startsAt)
  const end = new Date(start.getTime() + 60 * 60 * 1000)
  const fmt = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: opts.title,
    dates: `${fmt(start)}/${fmt(end)}`,
    location: opts.location || '',
    details: opts.description || ''
  })
  return `https://calendar.google.com/calendar/render?${params.toString()}`
}
