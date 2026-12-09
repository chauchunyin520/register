// Email sending via Resend (https://resend.com).
// Requires env vars NUXT_RESEND_API_KEY and NUXT_MAIL_FROM (set in the
// Cloudflare Pages project settings). If either is missing, sendMail is a
// no-op so registration never fails because email is not configured.
export async function sendMail(opts: {
  to: string
  subject: string
  html: string
  attachments?: { filename: string; content: string }[]
}): Promise<boolean> {
  const config = useRuntimeConfig()
  const apiKey = (config as any).resendApiKey
  const from = (config as any).mailFrom
  if (!apiKey || !from) return false
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: opts.to, subject: opts.subject, html: opts.html, attachments: opts.attachments }),
      // Never hang forever on a slow provider: 10s is plenty for Resend,
      // and a timeout counts as a failed send (callers record it).
      signal: AbortSignal.timeout(10000)
    })
    return res.ok
  } catch {
    return false
  }
}

export function fmtHKT(iso: string) {
  const d = new Date(iso)
  return isNaN(d.getTime()) ? iso : d.toLocaleString('zh-HK', {
    timeZone: 'Asia/Hong_Kong', year: 'numeric', month: 'long', day: 'numeric',
    weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false
  })
}
