<script setup lang="ts">
import QRCode from 'qrcode'

const route = useRoute()
const email = ref('')
const result = ref<any>(null)
const error = ref('')
const qrDataUrl = ref('')

async function register() {
  error.value = ''
  try {
    result.value = await $fetch(`/api/events/${route.params.id}/register`, {
      method: 'POST', body: { email: email.value }
    })
    // QR code is generated in the browser from the signed token only — no email inside.
    qrDataUrl.value = await QRCode.toDataURL(result.value.qrToken, { width: 240 })
  } catch (e: any) {
    error.value = e?.data?.statusMessage || '報名失敗，請再試一次'
  }
}
</script>

<template>
  <main style="max-width:720px;margin:2rem auto;padding:0 1rem;font-family:system-ui">
    <NuxtLink to="/">← 返回活動列表</NuxtLink>
    <h1>報名</h1>

    <form v-if="!result" @submit.prevent="register">
      <label>
        電郵地址
        <input v-model="email" type="email" required placeholder="you@example.com"
               style="display:block;width:100%;padding:.5rem;margin:.5rem 0" />
      </label>
      <button type="submit" style="padding:.5rem 1.5rem">提交報名（免費）</button>
      <p v-if="error" style="color:#c00">{{ error }}</p>
    </form>

    <section v-else>
      <p v-if="result.status === 'confirmed'">✅ 報名成功！請保存以下 QR code，活動當日出示簽到。</p>
      <p v-else-if="result.status === 'waitlisted'">⏳ 名額已滿，你已加入候補名單。有空位時會自動按報名次序補上（確認電郵功能未接通，暫時不會另行通知）。</p>
      <p v-if="result.duplicate">（你之前已用此電郵報名，以下係你原本的 QR code。）</p>
      <img v-if="qrDataUrl && result.status === 'confirmed'" :src="qrDataUrl" alt="簽到 QR code" />
      <p style="word-break:break-all;font-size:.8rem;color:#666">{{ result.qrToken }}</p>
    </section>
  </main>
</template>
