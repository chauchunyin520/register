export default defineNuxtConfig({
  compatibilityDate: '2026-12-01',
  nitro: {
    preset: 'cloudflare-pages',
    prerender: { autoSubfolderIndex: false }
  },
  runtimeConfig: {
    // Server-only secrets: set in Cloudflare Pages > Settings > Environment variables
    // Locally: put them in .dev.vars (never commit that file)
    checkinSecret: '',
    adminToken: '',
    resendApiKey: '',
    mailFrom: '',
    public: {
      siteName: '活動報名'
    }
  }
})
