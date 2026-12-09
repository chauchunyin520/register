import { getDB, requireAdmin} from '../../../utils/cloudflare'
import { sendMail, fmtHKT} from '../../../utils/mail'
import { logAdmin} from '../../../utils/audit'

// POST /api/admin/reminders/send (admin only)
// Sends a day-before reminder to confirmed registrations of events that
// start within the next 24 hours and have not been reminded yet.
// Designed to be called once a day (e.g. every morning); each registration
// is reminded at most once: the reminder row is claimed atomically before
// sending, so two overlapping runs cannot send the same reminder twice,
// and a failed send releases the claim so a later run can retry.
export default defineEventHandler(async (event) => {
await requireAdmin(event)
const db = getDB(event)
const config = useRuntimeConfig(event)
const mailConfigured = Boolean((config as any).resendApiKey && (config as any).mailFrom)
const now = Date.now()
const in24h = now + 24 * 60 * 60 * 1000

const { results} = await db.prepare(
`SELECT * FROM events WHERE status IN ('open','closed') AND starts_at IS NOT NULL`
).all()
// Archived and draft events never send reminders — same rule as
// promotion and resend. Filtered in JS (not SQL) so this keeps working
// if the columns are missing: ev.archived is then undefined.
const upcoming = (results as any[]).filter((ev) => {
if ((ev as any).archived || (ev as any).draft) return false
const t = new Date(ev.starts_at).getTime()
return!isNaN(t) && t > now && t <= in24h
})

let sent = 0
let failed = 0
const details: { event: string; sent: number}[] = []
for (const ev of upcoming) {
const { results: regs} = await db.prepare(
`SELECT * FROM registrations
WHERE event_id =? AND status = 'confirmed' AND reminded_at IS NULL`
).bind(ev.id).all()
let n = 0
// Send in small concurrent batches (5 at a time) instead of one by one.
const list = regs as any[]
for (let i = 0; i < list.length; i += 5) {
const chunk = list.slice(i, i + 5)
const outcomes = await Promise.allSettled(chunk.map(async (r) => {
// Claim the row first (atomic): only the run that flips reminded_at
// from NULL owns this reminder.
const claimed = await db.prepare(
`UPDATE registrations SET reminded_at =? WHERE id =? AND reminded_at IS NULL`
).bind(new Date().toISOString(), r.id).run()
if (!claimed.meta?.changes) return 'skipped'
const ok = await sendMail({
to: String(r.email),
subject: `${ev.title}`,
html: `<p>${r.staff_name || ''}，你好！</p><p>提提你，「${ev.title}」將於 ${fmtHKT(ev.starts_at)} 舉行。</p><p>📍 ${ev.location || ''}<br/>🕐 ${fmtHKT(ev.starts_at)}</p><p>記得帶埋你嘅 QR code 嚟簽到，唔見咗請聯絡工作人員。</p>`
})
if (!ok) {
// Release the claim so a later run can retry.
await db.prepare(`UPDATE registrations SET reminded_at = NULL WHERE id =?`).bind(r.id).run()
return 'failed'
}
return 'sent'
}))
for (const o of outcomes) {
if (o.status === 'fulfilled' && o.value === 'sent') { sent++; n++}
else if (o.status === 'fulfilled' && o.value === 'failed') failed++
}
}
details.push({ event: ev.title, sent: n})
}
await logAdmin(db, 'reminders_send', 'reminder', '', `檢查 ${upcoming.length} 個活動，寄出 ${sent} 封提醒${failed? `，${failed} 封失敗`: ''}`)
return { checkedEvents: upcoming.length, sent, failed, details, mailConfigured}
})
