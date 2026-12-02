<script setup lang="ts">
import QRCode from 'qrcode'

const route = useRoute()
const { data: allEvents } = await useFetch<any[]>('/api/events')
const ev = computed(() => allEvents.value?.find((e: any) => e.id === route.params.id))
const email = ref('')
const result = ref<any>(null)
const error = ref('')
const sending = ref(false)
const qrDataUrl = ref('')

async function register() {
  error.value = ''
  sending.value = true
  try {
    result.value = await $fetch(`/api/events/${route.params.id}/register`, {
      method: 'POST', body: { email: email.value }
    })
    // QR code is generated in the browser from the signed token only — no email inside.
    if (result.value.status === 'confirmed') {
      qrDataUrl.value = await QRCode.toDataURL(result.value.qrToken, { width: 260 })
    }
  } catch (e: any) {
    error.value = e?.data?.statusMessage || '報名失敗，請再試一次'
  } finally {
    sending.value = false
  }
}
</script>

<template>
  <main class="container">
    <NuxtLink to="/" class="back-link">← 返回活動列表</NuxtLink>

    <section class="panel">
      <img v-if="ev?.poster_key" :src="`/api/events/${ev.id}/poster`" :alt="ev.title" class="poster-banner" />
      <h1>{{ ev?.title || '活動報名' }}</h1>
      <p v-if="ev" class="meta">🕐 {{ ev.starts_at }}<span v-if="ev.location"> · 📍 {{ ev.location }}</span></p>
      <p v-if="ev?.description" class="meta">{{ ev.description }}</p>
      <p class="meta">免費活動 · 只需填電郵，報名成功會即時出簽到 QR code</p>

      <form v-if="!result" @submit.prevent="register">
        <label class="field">
          電郵地址
          <input v-model="email" type="email" required placeholder="you@example.com" autocomplete="email" />
        </label>
        <button type="submit" class="btn block" :disabled="sending">
          {{ sending ? '提交緊…' : '提交報名（免費）' }}
        </button>
        <p v-if="error" class="alert err">{{ error }}</p>
      </form>

      <template v-else>
        <p v-if="result.status === 'confirmed'" class="alert ok">
          ✅ 報名成功！請截圖保存以下 QR code，活動當日出示簽到。
        </p>
        <p v-else-if="result.status === 'waitlisted'" class="alert warn">
          ⏳ 名額已滿，你已加入候補名單，有空位會按次序自動補上。
        </p>
        <p v-if="result.duplicate" class="alert warn">你之前已用此電郵報名，以下係你原本的 QR code。</p>

        <div v-if="qrDataUrl" class="qr-box">
          <img :src="qrDataUrl" alt="簽到 QR code" />
          <p class="token-text">{{ result.qrToken }}</p>
        </div>
        <NuxtLink to="/" class="btn secondary block">返回活動列表</NuxtLink>
      </template>
    </section>


  </main>
</template>
