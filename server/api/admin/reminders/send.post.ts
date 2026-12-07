import { getDB, requireAdmin} from '../../../utils/cloudflare'
import { sendMail, fmtHKT} from '../../../utils/mail'
import { logAdmin } from '../../../utils/audit'

// POST /api/admin/reminders/send (admin only)
// Sends a day-before reminder to confirmed registrations of events that
// start within the next 24 hours and have not been reminded yet.
// Designed to be called once a day (e.g. every morning); each registration
// is reminded at most once (reminded_at is stamped after sending).
export default defineEventHandler(async (event) => {
await requireAdmin(event)
const db = getDB(event)
const config = useRuntimeConfig(event)
const mailConfigured = Boolean((config as any).resendApiKey && (config as any).mailFrom)
const now = Date.now()
const in24h = now + 24 * 60 * 60 * 1000

const { results} = await db.prepare(
`SELECT * FROM events WHERE status = 'open' AND starts_at IS NOT NULL`
).all()
const upcoming = (results as any[]).filter((ev) => {
const t = new Date(ev.starts_at).getTime()
return!isNaN(t) && t > now && t <= in24h
})

let sent = 0
const details: { event: string; sent: number}[] = []
for (const ev of upcoming) {
const { results: regs} = await db.prepare(
`SELECT * FROM registrations
WHERE event_id =? AND status = 'confirmed' AND reminded_at IS NULL`
).bind(ev.id).all()
let n = 0
for (const r of regs as any[]) {
const ok = await sendMail({
to: String(r.email),
subject: `${ev.title} — 聽日 ${fmtHKT(ev.starts_at)}`,
html: `<p>${r.staff_name || ''}，你好！</p><p>提提你，聽日就係「${ev.title}」喇。</p><p>📍 ${ev.location || ''}<br/>🕐 ${fmtHKT(ev.starts_at)}</p><p>記得帶埋你嘅 QR code 嚟簽到，唔見咗可以喺報名頁用返同一個電郵重新報名攞返。</p>`
})
if (ok) {
await db.prepare(`UPDATE registrations SET reminded_at = datetime('now') WHERE id =?`).bind(r.id).run()
n++
}
}
sent += n
details.push({ event: ev.title, sent: n})
}
await logAdmin(db, 'reminders_send', 'reminder', '', `檢查 ${upcoming.length} 個活動，寄出 ${sent} 封提醒`)
return { checkedEvents: upcoming.length, sent, details, mailConfigured}
})
