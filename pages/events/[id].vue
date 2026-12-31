<script setup lang="ts">
import QRCode from 'qrcode'
import { GROUPS, UNIT_CODES, GRADES } from '../../shared/registration-options'
import { googleCalendarUrl } from '../../shared/calendar'
import { fmtDateTime } from '../../shared/dates'

const route = useRoute()
const { data: ev, error: evError } = await useFetch<any>(`/api/events/${route.params.id}`)
// A 404 means the event is not open for registration (the usual case).
// Any other failure is a real load error and must not look like "not open".
const loadFailed = computed(() => {
  if (!evError.value) return false
  const code = (evError.value as any)?.data?.statusCode ?? (evError.value as any)?.statusCode
  return code !== 404
})
const showModal = ref(false)
const nameInput = ref<HTMLInputElement | null>(null)
const modalCard = ref<HTMLElement | null>(null)
// The modal heading, so focus can move to it when the form is replaced
// by the duplicate message (whose submit button, which had focus, is
// removed with the form).
const modalTitle = ref<HTMLElement | null>(null)
// The element that opened the modal, so focus can go back to it on close.
let triggerEl: HTMLElement | null = null

function openModal() {
  triggerEl = document.activeElement as HTMLElement | null
  showModal.value = true
  document.body.style.overflow = 'hidden'
  nextTick(() => nameInput.value?.focus())
}
function closeModal(force = false) {
  // While a registration is being submitted the modal must stay open:
  // closing it mid-flight strands the response — a duplicate reply
  // would leave the page with no message and no button, and an error
  // would only render inside the unmounted form. register() itself
  // passes force=true when it closes the modal on success.
  if (sending.value && !force) return
  showModal.value = false
  document.body.style.overflow = ''
  // A duplicate message was already shown inside the modal; once the
  // modal is closed the page returns to its original state (the
  // registration button) instead of repeating the message below.
  if (result.value?.duplicate) result.value = null
  // Return focus to whatever opened the modal, if it is still on the page.
  if (triggerEl && document.contains(triggerEl)) triggerEl.focus()
  triggerEl = null
}
// From inside the registration modal, straight back to the event list.
function goToList() {
  if (sending.value) return
  closeModal()
  navigateTo('/')
}
function onKeydown(e: KeyboardEvent) {
  if (!showModal.value) return
  if (e.key === 'Escape') { closeModal(); return }
  // Focus trap: Tab cycles within the modal card instead of reaching
  // the page behind it.
  if (e.key === 'Tab') {
    const card = modalCard.value
    if (!card) return
    const focusables = [...card.querySelectorAll<HTMLElement>(
      'button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])'
    )].filter(el => !el.disabled && el.offsetParent !== null)
    if (!focusables.length) return
    const first = focusables[0]
    const last = focusables[focusables.length - 1]
    const active = document.activeElement as HTMLElement | null
    // Focus fell back to body (or anywhere outside the card): pull it
    // back inside instead of letting Tab walk the page behind.
    if (!active || !card.contains(active)) {
      e.preventDefault()
      ;(e.shiftKey ? last : first).focus()
    } else if (e.shiftKey && active === first) { e.preventDefault(); last.focus() }
    else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus() }
  }
}
onMounted(() => window.addEventListener('keydown', onKeydown))
onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown)
  document.body.style.overflow = ''
})
const calendarUrl = computed(() => ev.value
  ? googleCalendarUrl({ title: ev.value.title, startsAt: ev.value.starts_at, location: ev.value.location, description: ev.value.description || '' })
  : '')
// Seats taken, same as the homepage card, so the detail page shows the
// same status and progress bar instead of only the button label.
const pct = computed(() => {
  if (!ev.value?.capacity) return 0
  return Math.min(100, Math.round(((ev.value.capacity - ev.value.seatsLeft) / ev.value.capacity) * 100))
})
const email = ref('')
const staffName = ref('')
const groupName = ref('')
const unitCode = ref('')
const grade = ref('')
const result = ref<any>(null)
const { error, flashError } = useToast()
const sending = ref(false)
const qrDataUrl = ref('')
// QR image generation failed in the browser: the registration itself
// still succeeded, so the page says so and points at the email QR.
const qrFailed = ref(false)
// The raw QR token is hidden by default; it is only needed if the QR
// image itself cannot be scanned, so it sits behind a toggle.
const showToken = ref(false)

async function register() {
  if (sending.value) return
  sending.value = true
  try {
    result.value = await $fetch(`/api/events/${route.params.id}/register`, {
      method: 'POST', body: { email: email.value, staffName: staffName.value, groupName: groupName.value, unitCode: unitCode.value, grade: grade.value }
    })
    showToken.value = false
    qrFailed.value = false
    // QR code is generated in the browser from the signed token only — no email inside.
    // A duplicate registration returns no token, so there is nothing to render.
    // Generation gets its own try/catch: if it throws, the registration
    // has still succeeded — it must not fall into the failure path
    // below (which would hide the modal by condition, leave the body
    // scroll locked, and show no QR and no readable error).
    if (result.value.status === 'confirmed' && result.value.qrToken) {
      try {
        qrDataUrl.value = await QRCode.toDataURL(result.value.qrToken, { width: 260 })
      } catch {
        qrDataUrl.value = ''
        qrFailed.value = true
      }
    }
    // Non-duplicate success: close the modal; the result and QR show on
    // the page itself. A duplicate stays in the modal, so its message is
    // seen where the form was submitted instead of on the page behind.
    if (!result.value.duplicate) {
      closeModal(true)
      // A confirmed/waitlisted seat changes the seats bar — refetch the
      // event so it shows the new remaining seats. Guarded: if the
      // refetch fails (e.g. the event closed in the meantime), keep the
      // old data so the success message and QR stay visible.
      try {
        const fresh: any = await $fetch(`/api/events/${route.params.id}`)
        if (fresh) ev.value = fresh
      } catch { /* keep the pre-registration numbers */ }
    } else {
      // The form (and its aria-live node) unmounts on a duplicate reply,
      // and the submit button that had focus is removed with it — move
      // focus to the modal heading so screen-reader users hear the
      // result instead of silence with focus dropped to <body>.
      nextTick(() => modalTitle.value?.focus())
    }
  } catch (e: any) {
    flashError(e?.data?.statusMessage || '報名失敗，請再試一次')
  } finally {
    sending.value = false
  }
}

// Self-service cancellation: the QR token is the owner's proof, so no
// login is needed. Cancelling a confirmed seat frees it for the waitlist;
// cancelling a waitlisted entry just removes it from the queue.
const cancelling = ref(false)
const cancelBusy = ref(false)
const cancelled = ref(false)
async function cancelRegistration() {
  if (!result.value?.id || !result.value?.qrToken) return
  cancelBusy.value = true
  try {
    await $fetch(`/api/registrations/${result.value.id}/cancel`, {
      method: 'POST', body: { token: result.value.qrToken }
    })
    result.value.status = 'cancelled'
    cancelled.value = true
    cancelling.value = false
    qrDataUrl.value = ''
    qrFailed.value = false
    // The freed seat changes the seats bar and the register button label.
    // Guarded like register(): if the refetch fails — the event started
    // or closed in the meantime, or the network dropped — keep the old
    // data so the "already cancelled" confirmation and the re-register
    // button stay visible instead of flipping to 「活動未開放報名」.
    const snapshot = ev.value
    try {
      const fresh: any = await $fetch(`/api/events/${route.params.id}`)
      if (fresh) ev.value = fresh
    } catch { if (snapshot) ev.value = snapshot }
  } catch (e: any) {
    flashError(e?.data?.statusMessage || '取消失敗，請再試一次')
  } finally {
    cancelBusy.value = false
  }
}

// After cancelling, the same person can register again with the same
// email: clear the cancelled result and reopen the form with the
// previously entered details still filled in.
function reregister() {
  result.value = null
  cancelled.value = false
  cancelling.value = false
  qrFailed.value = false
  openModal()
}
</script>

<template>
  <main class="container">
    <NuxtLink to="/" class="btn secondary sm" style="margin-bottom:1rem">← 返回活動列表</NuxtLink>

    <section v-if="loadFailed" class="panel wide">
      <h1>載入失敗</h1>
      <p class="meta">活動資料載入失敗，請檢查網絡後再試。</p>
      <NuxtLink to="/" class="btn secondary block">返回活動列表</NuxtLink>
    </section>
    <section v-else-if="!ev" class="panel wide">
      <h1>活動未開放報名</h1>
      <p class="meta">呢個活動暫時未開放報名，請稍後再嚟。</p>
      <NuxtLink to="/" class="btn secondary block">返回活動列表</NuxtLink>
    </section>
    <section v-else class="panel wide">
      <div v-if="ev?.poster_key" class="poster-banner-wrap">
        <img :src="`/api/events/${ev.id}/poster?k=${encodeURIComponent(ev.poster_key)}`" alt="" class="poster-banner-bg" aria-hidden="true" />
        <img :src="`/api/events/${ev.id}/poster?k=${encodeURIComponent(ev.poster_key)}`" :alt="ev.title" class="poster-banner" />
      </div>
      <h1>{{ ev?.title || '活動報名' }}</h1>
      <div v-if="ev" class="chips">
        <span class="chip"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg> {{ fmtDateTime(ev.starts_at) }}</span>
        <span v-if="ev.location" class="chip"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-7-5.5-7-11a7 7 0 0 1 14 0c0 5.5-7 11-7 11z" /><circle cx="12" cy="10" r="2.5" /></svg> {{ ev.location }}</span>
        <span class="chip">免費活動</span>
      </div>
      <p v-if="ev?.description" class="meta">{{ ev.description }}</p>
      <p class="meta">{{ ev && ev.seatsLeft === 0 ? '填妥以下資料，成功加入候補名單，有空位會按次序自動補上' : '填妥以下資料，報名成功會即時出簽到 QR code' }}</p>
      <div v-if="ev" class="seats" :class="{ full: ev.seatsLeft === 0, low: ev.seatsLeft > 0 && ev.seatsLeft <= 10 }" style="margin-top:1rem;max-width:420px">
        <span v-if="ev.seatsLeft > 0">剩餘名額：{{ ev.seatsLeft }} / {{ ev.capacity }}</span>
        <span v-else>名額已滿，可加入候補</span>
        <div class="bar"><i :style="{ width: pct + '%' }" /></div>
      </div>

      <div v-if="!result && !showModal" style="margin-top:1.25rem">
        <button type="button" class="btn block" @click="openModal">{{ ev && ev.seatsLeft === 0 ? '加入候補名單' : '立即報名' }}</button>
      </div>

      <Teleport to="body">
        <Transition name="modal-scale">
          <div v-if="showModal && (!result || result.duplicate)" class="modal-overlay modal-transition" @click.self="closeModal">
          <div ref="modalCard" class="modal-card wide" role="dialog" aria-modal="true" :aria-label="result?.duplicate ? '已經報名' : '報名表格'">
            <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:1rem">
              <div>
                <h2 ref="modalTitle" tabindex="-1" style="margin:.1rem 0 .25rem;font-size:1.25rem">{{ result?.duplicate ? '已經報名' : (ev && ev.seatsLeft === 0 ? '加入候補名單' : '報名') }}</h2>
                <p class="meta" style="margin:0">{{ ev?.title }}</p>
              </div>
              <button type="button" class="modal-close" :disabled="sending" @click="closeModal" aria-label="關閉">×</button>
            </div>
            <form v-if="!result" class="form-grid" style="margin-top:1rem" @submit.prevent="register">
              <label class="field">
                同工姓名
                <input ref="nameInput" v-model="staffName" type="text" required placeholder="請輸入姓名" autocomplete="name" />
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
                <span v-if="sending" class="spinner"></span>{{ sending ? '提交緊…' : (ev && ev.seatsLeft === 0 ? '加入候補名單' : '提交報名（免費）') }}
              </button>
              <div aria-live="polite"><Transition name="toast"><p v-if="error" class="alert err" role="alert">{{ error }}</p></Transition></div>
            </form>
            <template v-else-if="result.duplicate">
              <!-- The duplicate reply carries no status (anyone who knows
                   an email must not learn whether it is confirmed or
                   waitlisted), so this wording covers both cases. -->
              <p class="alert warn" role="alert" style="margin-top:1rem">
                你之前已用此電郵報名。如果已確認名額，請用確認電郵入面嘅 QR code 簽到；搵唔到就聯絡工作人員。
              </p>
            </template>
            <div style="display:flex;gap:.75rem;margin-top:.75rem">
              <button type="button" class="btn secondary block" style="flex:1" :disabled="sending" @click="closeModal">{{ result?.duplicate ? '關閉' : '取消' }}</button>
              <button type="button" class="btn secondary block" style="flex:1" :disabled="sending" @click="goToList">返回活動列表</button>
            </div>
          </div>
          </div>
        </Transition>
      </Teleport>

      <template v-if="result">
        <p v-if="result.status === 'confirmed' && !result.duplicate" class="alert ok">
          {{ qrFailed ? '✅ 報名成功！' : '✅ 報名成功！請截圖保存以下 QR code，活動當日出示簽到。' }}
        </p>
        <p v-if="result.status === 'waitlisted' && !result.duplicate" class="alert warn">
          ⏳ 名額已滿，你已加入候補名單，有空位會按次序自動補上。
        </p>

        <div v-if="qrDataUrl" class="qr-box">
          <img :src="qrDataUrl" alt="簽到 QR code" />
          <p style="margin:.6rem 0 0;display:flex;gap:.5rem;justify-content:center;flex-wrap:wrap">
            <a :href="qrDataUrl" download="checkin-qr.png" class="btn secondary sm">下載 QR code</a>
            <a v-if="calendarUrl" :href="calendarUrl" target="_blank" rel="noopener" class="btn secondary sm"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><rect x="3" y="4" width="18" height="18" rx="2" /><line x1="16" y1="2" x2="16" y2="6" /><line x1="8" y1="2" x2="8" y2="6" /><line x1="3" y1="10" x2="21" y2="10" /></svg> 加入 Google 行事曆</a>
          </p>
          <p style="margin:.6rem 0 0"><button type="button" class="token-toggle" @click="showToken = !showToken">{{ showToken ? '收起代碼 ▲' : '手動簽到用代碼（㩒嚟睇）' }}</button></p>
          <p v-if="showToken" class="token-text">{{ result.qrToken }}</p>
        </div>
        <div v-else-if="qrFailed && result.status === 'confirmed' && !result.duplicate && !cancelled" class="qr-box">
          <p class="alert warn" style="margin:0">QR code 圖片生成失敗，報名本身已經成功。請用確認電郵入面嘅 QR code 簽到，或者用下面嘅手動簽到代碼。</p>
          <p style="margin:.6rem 0 0"><button type="button" class="token-toggle" @click="showToken = !showToken">{{ showToken ? '收起代碼 ▲' : '手動簽到用代碼（㩒嚟睇）' }}</button></p>
          <p v-if="showToken" class="token-text">{{ result.qrToken }}</p>
        </div>
        <!-- Errors outside the modal (e.g. a failed self-service cancel)
             render here; inside the modal the form has its own node. -->
        <div aria-live="polite"><Transition name="toast"><p v-if="error && !showModal" class="alert err" role="alert">{{ error }}</p></Transition></div>
        <div v-if="result && !result.duplicate && result.qrToken && !cancelled" style="margin-top:1rem">
          <template v-if="!cancelling">
            <button type="button" class="btn secondary block" @click="cancelling = true">{{ result.status === 'waitlisted' ? '退出候補名單' : '取消報名' }}</button>
          </template>
          <template v-else>
            <p class="alert warn">{{ result.status === 'waitlisted' ? '確定要退出候補名單嗎？' : '確定要取消報名嗎？取消之後 QR code 會失效，騰出嘅名額會畀候補嘅人。' }}</p>
            <div style="display:flex;gap:.75rem;flex-wrap:wrap">
              <button type="button" class="btn block" style="flex:1;background:var(--err);border-color:var(--err);color:#fff" :class="{ 'is-busy': cancelBusy }" :disabled="cancelBusy" @click="cancelRegistration">{{ cancelBusy ? '取消緊…' : '確定取消' }}</button>
              <button type="button" class="btn secondary block" style="flex:1" @click="cancelling = false">保留報名</button>
            </div>
          </template>
        </div>
        <p v-if="cancelled" class="alert ok">✅ 已經取消報名。如需再參加，可以用同一個電郵重新報名。</p>
        <div v-if="cancelled" style="margin-top:1rem">
          <button type="button" class="btn block" @click="reregister">重新報名</button>
        </div>
        <NuxtLink to="/" class="btn secondary block">返回活動列表</NuxtLink>
      </template>
    </section>


  </main>
</template>
