import { getDB, requireAdmin, signToken } from '../../../../utils/cloudflare'
import { logAdmin } from '../../../../utils/audit'
import { sendRegistrationEmail } from '../../../../utils/registration-mail'
import { hkDay } from '../../../../utils/hk-date'

// POST /api/admin/registrations/:id/resend  (admin only)
// Re-sends the registration email the participant should have received:
// confirmed / checked_in get the confirmation with QR, waitlisted get the
// waitlist email. Cancelled registrations cannot be re-sent — they have
// no valid QR and should re-register instead.
export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const id = getRouterParam(event, 'id')
  const db = getDB(event)
  const reg = await db.prepare('SELECT * FROM registrations WHERE id = ?').bind(id).first()
  if (!reg) throw createError({ statusCode: 404, statusMessage: '找不到報名紀錄' })
  if (reg.status === 'cancelled') {
    throw createError({ statusCode: 400, statusMessage: '已取消的報名唔可以補發電郵，請叫參加者重新報名' })
  }
  const ev = await db.prepare('SELECT * FROM events WHERE id = ?').bind(reg.event_id).first()
  if (!ev) throw createError({ statusCode: 404, statusMessage: '找不到活動' })
  // Do not re-send a confirmation for an event that can no longer take
  // check-ins — the QR in the email would be refused at the door.
  if ((ev as any).status === 'cancelled' || (ev as any).archived || (ev as any).draft) {
    throw createError({ statusCode: 400, statusMessage: '此活動已取消、已歸檔或係草稿，唔可以補發電郵' })
  }
  // The event day has passed: the check-in time window would refuse the
  // QR, so re-sending a confirmation would promise a check-in that can
  // no longer happen. An invalid starts_at fails open, same as the
  // check-in window.
  const startMs = (ev as any).starts_at ? new Date((ev as any).starts_at).getTime() : NaN
  if (!isNaN(startMs) && hkDay(startMs) < hkDay(Date.now())) {
    throw createError({ statusCode: 400, statusMessage: '此活動已經結束，唔可以補發電郵' })
  }

  const config = useRuntimeConfig(event)
  if (!(config as any).resendApiKey || !(config as any).mailFrom) {
    throw createError({ statusCode: 400, statusMessage: '電郵未設定（Resend），請先設定 NUXT_RESEND_API_KEY 同 NUXT_MAIL_FROM' })
  }
  const qrToken = await signToken(String(reg.id), config.checkinSecret)
  const sent = await sendRegistrationEmail({
    ev, reg, qrToken, origin: getRequestURL(event).origin
  })
  if (!sent) {
    throw createError({ statusCode: 400, statusMessage: '寄送失敗，請檢查 Resend 設定' })
  }
  await logAdmin(db, 'registration_resend', 'registration', String(reg.id),
    `「${(ev as any)?.title || ''}」補發確認電郵俾 ${reg.staff_name || reg.email}`)
  return { sent: true, email: reg.email }
})
