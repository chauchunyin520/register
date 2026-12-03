export default defineNuxtConfig({
  compatibilityDate: '2026-12-01',
  css: ['~/assets/css/main.css'],
  app: {
    pageTransition: { name: 'page', mode: 'out-in' },
    head: {
      title: '活動報名',
      script: [{ innerHTML: "try{var t=localStorage.getItem('theme');if(t==='dark'||t==='light')document.documentElement.setAttribute('data-theme',t)}catch(e){}", tagPosition: 'head' }],
      meta: [{ name: 'viewport', content: 'width=device-width, initial-scale=1' }]
    }
  },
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
