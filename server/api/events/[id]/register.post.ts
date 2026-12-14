import { getDB, getKV, invalidateEventsListCache, signToken } from '../../../utils/cloudflare'
import { logAdmin } from '../../../utils/audit'
import { sendMail, fmtHKT } from '../../../utils/mail'
import { qrToPngDataUrl } from '../../../utils/qr-png'
import { GROUPS, UNIT_CODES, GRADES } from '../../../../shared/registration-options'
import { googleCalendarUrl } from '../../../../shared/calendar'
import { escapeHtml } from '../../../utils/escape-html'
// NOTE: no `qrcode` import here (top-level or lazy). That package cannot
// run in the Workers runtime — its PNG path needs a DOM canvas and its
// pngjs dependency crashes module evaluation — so the email went out
// without the QR attachment. The QR PNG is rendered with the workerd-safe
// helper in server/utils/qr-png.ts instead.

// POST /api/events/:id/register  body: { email }
// Free event, email is the only required field.
// Capacity is enforced inside D1 with a conditional INSERT, never by counting in KV:
//   1) INSERT as 'confirmed' only WHERE confirmed count < capacity
//   2) if that inserted 0 rows, INSERT as 'waitlisted'
// Duplicate email for the same event returns only { duplicate: true }
// (UNIQUE constraint). It deliberately does NOT return the status, the
// QR token or the stored profile: anyone who knows the email could
// otherwise learn whether that person registered, and as confirmed or
// waitlisted — or worse, take over the registration and cancel it.
export default defineEventHandler(async (event) => {
  const eventId = getRouterParam(event, 'id')!
  const body = await readBody(event)
  const email = String(body?.email || '').trim().toLowerCase()

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw createError({ statusCode: 400, statusMessage: '請輸入有效的電郵地址' })
  }
  if (email.length > 254) throw createError({ statusCode: 400, statusMessage: '電郵地址唔可以超過 254 字' })

  // Staff profile fields: name is free text; the other three must be one of
  // the configured dropdown options (shared/registration-options.ts).
  const staffName = String(body?.staffName || '').trim()
  const groupName = String(body?.groupName || '')
  const unitCode = String(body?.unitCode || '')
  const grade = String(body?.grade || '')
  if (!staffName) throw createError({ statusCode: 400, statusMessage: '請填同工姓名' })
  if (staffName.length > 100) throw createError({ statusCode: 400, statusMessage: '同工姓名唔可以超過 100 字' })
  if (!(GROUPS as readonly string[]).includes(groupName)) {
    throw createError({ statusCode: 400, statusMessage: '請選擇組別' })
  }
  if (!(UNIT_CODES as readonly string[]).includes(unitCode)) {
    throw createError({ statusCode: 400, statusMessage: '請選擇單位代碼' })
  }
  if (!(GRADES as readonly string[]).includes(grade)) {
    throw createError({ statusCode: 400, statusMessage: '請選擇職系' })
  }

  const db = getDB(event)
  const ev = await db.prepare('SELECT * FROM events WHERE id = ?').bind(eventId).first()
  if (!ev) throw createError({ statusCode: 404, statusMessage: '找不到活動' })
  if ((ev as any).draft) throw createError({ statusCode: 400, statusMessage: '此活動係草稿，未開放報名' })
  // An archived event takes no new registrations — same guard as check-in.
  // Archive does not change the event status, so status alone cannot tell.
  if ((ev as any).archived) throw createError({ statusCode: 400, statusMessage: '此活動已歸檔，唔可以報名' })
  if (ev.status !== 'open') throw createError({ statusCode: 400, statusMessage: '此活動已停止報名' })
  // An event that has already started never accepts registrations, whatever
  // closes_at says: old events duplicated before the close-time validation
  // can carry a closes_at after their start, and without this check they
  // stayed registrable after the event had already happened.
  if (ev.starts_at && new Date(ev.starts_at) <= new Date()) {
    throw createError({ statusCode: 400, statusMessage: '活動已經開始，唔可以再報名' })
  }
  // Registration closes at closes_at if set, otherwise at the event start.
  const effectiveClose = ev.closes_at || ev.starts_at
  if (effectiveClose && new Date(effectiveClose) <= new Date()) {
    throw createError({ statusCode: 400, statusMessage: ev.closes_at ? '報名已截止' : '活動已經開始，唔可以再報名' })
  }

  const existing = await db.prepare(
    'SELECT * FROM registrations WHERE event_id = ? AND email = ?'
  ).bind(eventId, email).first()
  if (existing && existing.status !== 'cancelled') {
    // Already registered: say so, but hand back nothing that could
    // identify the owner, reveal their status, or act as their
    // check-in proof.
    return { duplicate: true }
  }
  // A cancelled registration still occupies the UNIQUE (event_id, email) slot,
  // so remove it first — otherwise re-registering with the same email fails.
  // The DELETE is conditional on the row still being cancelled: an admin
  // restoring it to confirmed between the read above and here must not
  // have a live registration deleted under them. If nothing was deleted,
  // whoever currently holds the slot decides — a non-cancelled row means
  // this is a duplicate registration, answered the same way as above.
  if (existing?.status === 'cancelled') {
    const del = await db.prepare(
      `DELETE FROM registrations WHERE id = ? AND status = 'cancelled'`
    ).bind(existing.id).run()
    if (!del.meta?.changes) {
      const current = await db.prepare(
        'SELECT * FROM registrations WHERE event_id = ? AND email = ?'
      ).bind(eventId, email).first()
      if (current && current.status !== 'cancelled') {
        return { duplicate: true }
      }
      // The row is simply gone (a concurrent re-registration removed
      // it first): fall through and insert; the UNIQUE catch below
      // still guards the collision if that request inserts first.
    }
  }

  const id = crypto.randomUUID()

  // Two simultaneous submits for the same email can both pass the duplicate
  // check above, then collide on UNIQUE (event_id, email). Catch that race
  // and return the original registration instead of a 500.
  let status = 'confirmed'
  try {
    // Capacity is read live from the events table inside the INSERT,
    // not from the ev row read earlier: an admin shrinking capacity
    // while this registration is in flight must take effect at once,
    // or the stale snapshot would confirm past the new limit.
    const confirmed = await db.prepare(`
      INSERT INTO registrations (id, event_id, email, staff_name, group_name, unit_code, grade, status)
      SELECT ?, ?, ?, ?, ?, ?, ?, 'confirmed'
      WHERE (SELECT COUNT(*) FROM registrations
             WHERE event_id = ? AND status IN ('confirmed','checked_in'))
            < (SELECT capacity FROM events WHERE id = ?)
    `).bind(id, eventId, email, staffName, groupName, unitCode, grade, eventId, eventId).run()

    if (!confirmed.meta?.changes) {
      await db.prepare(
        `INSERT INTO registrations (id, event_id, email, staff_name, group_name, unit_code, grade, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'waitlisted')`
      ).bind(id, eventId, email, staffName, groupName, unitCode, grade).run()
      status = 'waitlisted'
    }
  } catch (e: any) {
    const msg = String(e?.message || e || '')
    if (/UNIQUE|unique constraint/i.test(msg)) {
      const raced = await db.prepare(
        'SELECT * FROM registrations WHERE event_id = ? AND email = ?'
      ).bind(eventId, email).first()
      if (raced && raced.status !== 'cancelled') {
        return { duplicate: true }
      }
    }
    throw e
  }

  const config = useRuntimeConfig(event)
  const qrToken = await signToken(id, config.checkinSecret)

  // A registration changes the seats left, so drop the cached event list —
  // otherwise GET /api/events would keep showing the old seatsLeft for up to 60s.
  await invalidateEventsListCache(getKV(event))

  // Confirmation email (best-effort, never blocks the registration reply):
  // the QR code is attached as a PNG so the participant does not have to
  // screenshot the success page. Skipped silently when Resend is not set up.
  let emailed = false
  try {
    // QR PNG rendered with the workerd-safe helper (see server/utils/qr-png.ts).
    // If it fails, the email still sends without the attachment — the
    // success page shows the QR anyway.
    let base64 = ''
    let qrDataUrl = ''
    try {
      qrDataUrl = await qrToPngDataUrl(qrToken, 260)
      base64 = qrDataUrl.split(',')[1] || ''
    } catch { /* attachment unavailable */ }
    const qrImg = qrDataUrl ? `<p><img src="${qrDataUrl}" alt="簽到 QR code" width="260" height="260" /></p>` : ''
    const calUrl = googleCalendarUrl({ title: ev.title, startsAt: ev.starts_at, location: ev.location, description: ev.description || '' })
    // Free text must be escaped before going into the HTML body —
    // staffName is participant input, title / location are admin input.
    const escName = escapeHtml(staffName)
    const escTitle = escapeHtml(ev.title)
    const escLocation = escapeHtml(ev.location || '')
    const calPara = calUrl ? `<p>📅 <a href="${calUrl}">加入 Google 行事曆</a></p>` : ''
    // Self-service cancel link for the confirmation / waitlist email.
    // Built from the request origin so it works on any deployment.
    const cancelUrl = `${getRequestURL(event).origin}/cancel?id=${id}&token=${encodeURIComponent(qrToken)}&event=${encodeURIComponent(String(ev.title || ''))}&eventId=${encodeURIComponent(eventId)}`
    const subject = status === 'confirmed'
      ? `【報名成功】${ev.title} — 請保存 QR code 簽到`
      : `【已加入候補】${ev.title}`
    const bodyHtml = status === 'confirmed'
      ? `<p>${escName}，你好！</p><p>你已成功報名「${escTitle}」。</p><p>📍 ${escLocation}<br/>🕐 ${fmtHKT(ev.starts_at)}</p><p>活動當日請出示以下 QR code 簽到，呢個 QR code 就係你嘅入場憑證，請妥善保存。</p>${qrImg}${calPara}<p>姓名：${escName}<br/>組別：${groupName} · 單位：${unitCode} · 職系：${grade}</p><p>如需取消報名，請按呢度：<a href="${cancelUrl}">取消報名</a>。取消之後 QR code 會即時失效。</p>`
      : `<p>${escName}，你好！</p><p>「${escTitle}」名額已滿，你已加入候補名單。有空位嗰陣會按次序自動補上，並再用電郵通知你。</p><p>📍 ${escLocation}<br/>🕐 ${fmtHKT(ev.starts_at)}</p><p>如需退出候補名單，請按呢度：<a href="${cancelUrl}">取消報名</a>。</p>`
    await sendMail({
      to: email, subject, html: bodyHtml,
      attachments: status === 'confirmed' && base64
        ? [{ filename: 'checkin-qr.png', content: base64 }] : undefined
    }).then((ok) => { emailed = ok })
  } catch { /* email failure must never fail the registration */ }
  if (!emailed && (config as any).resendApiKey && (config as any).mailFrom) {
    // Record the failure in the audit log so the admin can see it and
    // re-send from the registrations page — a silent failure otherwise
    // leaves the participant with no QR email and nobody knowing.
    await logAdmin(db, 'email_failed', 'registration', id, `「${ev.title}」確認電郵寄送失敗（${email}）`)
  }

  return { id, event_id: eventId, email, status, qrToken, staff_name: staffName, group_name: groupName, unit_code: unitCode, grade }
})
