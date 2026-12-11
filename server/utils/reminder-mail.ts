// Reminder email builder: one (registration, rule).
// Same building blocks as the confirmation email (server/utils/
// registration-mail.ts): inline QR + checkin-qr.png attachment, Google
// Calendar link, self-service cancel link. The subject names the rule so
// two reminders in one run are easy to tell apart.
// QR generation is best-effort: if it fails, the email still sends
// without the QR (the participant can use the confirmation email's QR).
import { qrToPngDataUrl } from './qr-png'
import { googleCalendarUrl } from '../../shared/calendar'
import { fmtHKT } from './mail'
import { escapeHtml } from './escape-html'

// Full-width square brackets for the subject prefix, built from char
// codes so the source never contains the literal bracket characters.
const LB = String.fromCharCode(0x3010)
const RB = String.fromCharCode(0x3011)

export async function buildReminderEmail(opts: {
  ev: any
  reg: any
  qrToken: string
  origin: string
  hours: number
}): Promise<{
  subject: string
  html: string
  attachments?: { filename: string; content: string }[]
}> {
  const { ev, reg, qrToken, origin, hours } = opts
  const staffName = String(reg.staff_name || '')
  const subject = LB + hours + ' 小時前提醒' + RB + ev.title
  let qrDataUrl = ''
  let base64 = ''
  try {
    qrDataUrl = await qrToPngDataUrl(qrToken, 260)
    base64 = qrDataUrl.split(',')[1] || ''
  } catch { /* no QR; email still sends */ }
  const qrImg = qrDataUrl ? `<p><img src="${qrDataUrl}" alt="簽到 QR code" width="260" height="260" /></p>` : ''
  const calUrl = googleCalendarUrl({ title: ev.title, startsAt: ev.starts_at, location: ev.location, description: ev.description || '' })
  // Free text must be escaped before going into the HTML body.
  const escName = escapeHtml(staffName)
  const escTitle = escapeHtml(ev.title)
  const escLocation = escapeHtml(ev.location || '')
  const calPara = calUrl ? `<p>📅 <a href="${calUrl}">加入 Google 行事曆</a></p>` : ''
  // Self-service cancel link. Built from the request origin so it works
  // on any deployment — same format as the confirmation email.
  const cancelUrl = `${origin}/cancel?id=${reg.id}&token=${encodeURIComponent(qrToken)}&event=${encodeURIComponent(String(ev.title || ''))}&eventId=${encodeURIComponent(String(ev.id || ''))}`
  const html = `<p>${escName}，你好！</p><p>提提你，「${escTitle}」將於 ${fmtHKT(ev.starts_at)} 舉行，仲有約 ${hours} 小時就開始。</p><p>📍 ${escLocation}<br/>🕐 ${fmtHKT(ev.starts_at)}</p><p>活動當日請出示以下 QR code 簽到，呢個 QR code 就係你嘅入場憑證，請妥善保存。</p>${qrImg}${calPara}<p>姓名：${escName}<br/>組別：${String(reg.group_name || '')} · 單位：${String(reg.unit_code || '')} · 職系：${String(reg.grade || '')}</p><p>如需取消報名，請按呢度：<a href="${cancelUrl}">取消報名</a>。取消之後 QR code 會即時失效。</p>`
  return {
    subject,
    html,
    attachments: base64 ? [{ filename: 'checkin-qr.png', content: base64 }] : undefined
  }
}
