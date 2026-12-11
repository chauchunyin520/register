import { sendMail, fmtHKT} from './mail'
import { qrToPngDataUrl} from './qr-png'
import { googleCalendarUrl} from '../../shared/calendar'
import { escapeHtml } from './escape-html'
// NOTE: no `qrcode` import here — that package cannot run in the Workers
// runtime (its PNG path needs a DOM canvas; its pngjs dependency crashes
// module evaluation). The QR PNG is rendered with the workerd-safe helper
// in server/utils/qr-png.ts instead.

// Sends the same email a participant got when they registered:
// - confirmed / checked_in: confirmation with inline QR + checkin-qr.png
// attachment, Google Calendar link and self-service cancel link
// - waitlisted: waitlist confirmation, no QR
// The subjects and bodies are the same as in server/api/events/[id]/register.post.ts —
// keep them in sync when either changes.
// Returns false when Resend is not configured or the send fails.
export async function sendRegistrationEmail(opts: {
ev: any
reg: any
qrToken: string
origin: string
}): Promise<boolean> {
const { ev, reg, qrToken, origin} = opts
const status = String(reg.status)
const email = String(reg.email)
const staffName = String(reg.staff_name || '')
const groupName = String(reg.group_name || '')
const unitCode = String(reg.unit_code || '')
const grade = String(reg.grade || '')
try {
let base64 = ''
let qrDataUrl = ''
if (status === 'confirmed' || status === 'checked_in') {
try {
qrDataUrl = await qrToPngDataUrl(qrToken, 260)
base64 = qrDataUrl.split(',')[1] || ''
} catch { /* attachment unavailable; email still sends */}
}
const qrImg = qrDataUrl? `<p><img src="${qrDataUrl}" alt="簽到 QR code" width="260" height="260" /></p>`: ''
const calUrl = googleCalendarUrl({ title: ev.title, startsAt: ev.starts_at, location: ev.location, description: ev.description || ''})
// Free text must be escaped before going into the HTML body.
const escName = escapeHtml(staffName)
const escTitle = escapeHtml(ev.title)
const escLocation = escapeHtml(ev.location || '')
const calPara = calUrl ? `<p>📅 <a href="${calUrl}">加入 Google 行事曆</a></p>` : ''
// Self-service cancel link. Built from the request origin so it works
// on any deployment.
const cancelUrl = `${origin}/cancel?id=${reg.id}&token=${encodeURIComponent(qrToken)}&event=${encodeURIComponent(String(ev.title || ''))}&eventId=${encodeURIComponent(String(ev.id || ''))}`
const subject = status === 'waitlisted'
? `【已加入候補】${ev.title}`
: `【報名成功】${ev.title} — 請保存 QR code 簽到`
const bodyHtml = status === 'waitlisted'
? `<p>${escName}，你好！</p><p>「${escTitle}」名額已滿，你已加入候補名單。有空位嗰陣會按次序自動補上，並再用電郵通知你。</p><p>📍 ${escLocation}<br/>🕐 ${fmtHKT(ev.starts_at)}</p><p>如需退出候補名單，請按呢度：<a href="${cancelUrl}">取消報名</a>。</p>`
: `<p>${escName}，你好！</p><p>你已成功報名「${escTitle}」。</p><p>📍 ${escLocation}<br/>🕐 ${fmtHKT(ev.starts_at)}</p><p>活動當日請出示以下 QR code 簽到，呢個 QR code 就係你嘅入場憑證，請妥善保存。</p>${qrImg}${calPara}<p>姓名：${escName}<br/>組別：${groupName} · 單位：${unitCode} · 職系：${grade}</p><p>如需取消報名，請按呢度：<a href="${cancelUrl}">取消報名</a>。取消之後 QR code 會即時失效。</p>`
return await sendMail({
to: email, subject, html: bodyHtml,
attachments: (status === 'confirmed' || status === 'checked_in') && base64
? [{ filename: 'checkin-qr.png', content: base64}]: undefined
})
} catch {
return false
}
}
