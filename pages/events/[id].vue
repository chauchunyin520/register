<script setup lang="ts">
import QRCode from 'qrcode'
import { GROUPS, UNIT_CODES, GRADES } from '../../shared/registration-options'
import { googleCalendarUrl } from '../../shared/calendar'

const route = useRoute()
const { data: allEvents } = await useFetch<any[]>('/api/events')
const ev = computed(() => allEvents.value?.find((e: any) => e.id === route.params.id))
const showForm = ref(false)
const calendarUrl = computed(() => ev.value
  ? googleCalendarUrl({ title: ev.value.title, startsAt: ev.value.starts_at, location: ev.value.location, description: ev.value.description || '' })
  : '')
const email = ref('')
const staffName = ref('')
const groupName = ref('')
const unitCode = ref('')
const grade = ref('')
const result = ref<any>(null)
const { error, flashError } = useToast()
const sending = ref(false)
const qrDataUrl = ref('')

async function register() {
  sending.value = true
  try {
    result.value = await $fetch(`/api/events/${route.params.id}/register`, {
      method: 'POST', body: { email: email.value, staffName: staffName.value, groupName: groupName.value, unitCode: unitCode.value, grade: grade.value }
    })
    // QR code is generated in the browser from the signed token only — no email inside.
    // A duplicate registration returns no token, so there is nothing to render.
    if (result.value.status === 'confirmed' && result.value.qrToken) {
      qrDataUrl.value = await QRCode.toDataURL(result.value.qrToken, { width: 260 })
    }
  } catch (e: any) {
    flashError(e?.data?.statusMessage || '報名失敗，請再試一次')
  } finally {
    sending.value = false
  }
}
</script>

<template>
  <main class="container">
    <NuxtLink to="/" class="back-link">← 返回活動列表</NuxtLink>

    <section v-if="!ev" class="panel wide">
      <h1>活動未開放報名</h1>
      <p class="meta">呢個活動暫時未開放報名，請稍後再嚟。</p>
      <NuxtLink to="/" class="btn secondary block">返回活動列表</NuxtLink>
    </section>
    <section v-else class="panel wide">
      <img v-if="ev?.poster_key" :src="`/api/events/${ev.id}/poster?k=${encodeURIComponent(ev.poster_key)}`" :alt="ev.title" class="poster-banner" />
      <h1>{{ ev?.title || '活動報名' }}</h1>
      <p v-if="ev" class="meta">🕐 {{ ev.starts_at }}<span v-if="ev.location"> · 📍 {{ ev.location }}</span></p>
      <p v-if="ev?.description" class="meta">{{ ev.description }}</p>
      <p class="meta">免費活動 · 填妥以下資料，報名成功會即時出簽到 QR code</p>

      <div v-if="!result && !showForm" style="display:flex;gap:.75rem;flex-wrap:wrap;margin-top:1.25rem">
        <button type="button" class="btn" style="flex:1;min-width:150px" @click="showForm = true">{{ ev && ev.seatsLeft === 0 ? '加入候補名單' : '立即報名' }}</button>
        <NuxtLink to="/" class="btn" style="flex:1;min-width:150px;text-align:center;background:var(--surface);color:var(--text);border:1px solid var(--border);text-decoration:none">退出</NuxtLink>
      </div>

      <form v-if="!result && showForm" class="form-grid" @submit.prevent="register">
        <label class="field">
          同工姓名
          <input v-model="staffName" type="text" required placeholder="請輸入姓名" autocomplete="name" />
        </label>
        <label class="field">
          電郵地址
          <input v-model="email" type="email" required placeholder="you@example.com" autocomplete="email" />
        </label>
        <label class="field">
          組別名稱
          <select v-model="groupName" required style="display:block;width:100%;margin-top:.4rem;padding:.7rem .9rem;font-size:1rem;border:1px solid var(--border);border-radius:10px;background:#fff">
            <option value="" disabled>請選擇組別</option>
            <option v-for="g in GROUPS" :key="g" :value="g">{{ g }}</option>
          </select>
        </label>
        <label class="field">
          單位代碼
          <select v-model="unitCode" required style="display:block;width:100%;margin-top:.4rem;padding:.7rem .9rem;font-size:1rem;border:1px solid var(--border);border-radius:10px;background:#fff">
            <option value="" disabled>請選擇單位代碼</option>
            <option v-for="u in UNIT_CODES" :key="u" :value="u">{{ u }}</option>
          </select>
        </label>
        <label class="field">
          職系
          <select v-model="grade" required style="display:block;width:100%;margin-top:.4rem;padding:.7rem .9rem;font-size:1rem;border:1px solid var(--border);border-radius:10px;background:#fff">
            <option value="" disabled>請選擇職系</option>
            <option v-for="g in GRADES" :key="g" :value="g">{{ g }}</option>
          </select>
        </label>
        <button type="submit" class="btn block" :disabled="sending">
          <span v-if="sending" class="spinner"></span>{{ sending ? '提交緊…' : '提交報名（免費）' }}
        </button>
        <Transition name="toast"><p v-if="error" class="alert err">{{ error }}</p></Transition>
        <p style="margin-top:.9rem"><a href="#" @click.prevent="showForm = false" style="color:var(--muted)">← 返回</a></p>
      </form>

      <template v-if="result">
        <p v-if="result.status === 'confirmed' && !result.duplicate" class="alert ok">
          ✅ 報名成功！請截圖保存以下 QR code，活動當日出示簽到。
        </p>
        <p v-if="result.status === 'confirmed' && result.duplicate" class="alert warn">
          你之前已用此電郵報名。請用第一次報名嗰陣收到嘅 QR code 簽到；搵唔到就聯絡工作人員。
        </p>
        <p v-if="result.status === 'confirmed' && calendarUrl">
          📅 <a :href="calendarUrl" target="_blank" rel="noopener">加入 Google 行事曆</a>
        </p>
        <p v-else-if="result.status === 'waitlisted' && !result.duplicate" class="alert warn">
          ⏳ 名額已滿，你已加入候補名單，有空位會按次序自動補上。
        </p>
        <p v-if="result.duplicate && result.status === 'waitlisted'" class="alert warn">你之前已用此電郵報名，已經喺候補名單。</p>

        <div v-if="qrDataUrl" class="qr-box">
          <img :src="qrDataUrl" alt="簽到 QR code" />
          <p class="token-text">{{ result.qrToken }}</p>
        </div>
        <NuxtLink to="/" class="btn secondary block">返回活動列表</NuxtLink>
      </template>
    </section>


  </main>
</template>
