// Hong Kong calendar date (yyyy-MM-dd) of a timestamp, for day-based
// rules such as the check-in window and the promotion gate. Kept in one
// place so every rule compares dates the same way.
export function hkDay(ms: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Hong_Kong', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(new Date(ms))
}
