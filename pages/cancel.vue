<script setup lang="ts">
// Public self-service cancellation, linked from the confirmation /
// waitlist email. The QR token in the link is the owner's proof, so no
// login is needed. Nothing is cancelled on page load: email clients that
// prefetch links must never cancel a registration, so the cancel only
// happens when the visitor clicks 「確定取消」.
const route = useRoute()
const id = computed(() => String(route.query.id || ''))
const token = computed(() => String(route.query.token || ''))
// The email cancel link carries the event id (new links only), so a
// cancelled visitor can go straight back to re-register for the same
// event. Old links without it just show the back button as before.
// The event name is never taken from the query string — a tampered
// link could name a different event and mislead the visitor into
// cancelling a real registration. With an eventId, fetch the public
// detail for the true name; if that fails (404 / network), fall back
// to a generic wording instead of showing the query name.
const eventId = computed(() => String(route.query.eventId || ''))
const verifiedTitle = ref('')
// Whether the event is still open for registration: the public detail
// endpoint 404s for ended / cancelled / closed events, so a 404 here
// means the 「重新報名」 button would only lead to the 「活動未開放
// 報名」 page. Other fetch failures (e.g. network) leave the button
// alone — the event may still be open.
const eventNotOpen = ref(false)
onMounted(async () => {
  if (!eventId.value) return
  try {
    const ev: any = await $fetch(`/api/events/${encodeURIComponent(eventId.value)}`)
    if (ev?.title) verifiedTitle.value = String(ev.title)
    else eventNotOpen.value = true
  } catch (e: any) {
    const code = e?.data?.statusCode ?? e?.response?.status ?? e?.statusCode
    if (code === 404) eventNotOpen.value = true
    /* keep the generic wording on other failures */
  }
})
const { error, flashError } = useToast()
const confirming = ref(false)
const busy = ref(false)
const done = ref(false)

async function doCancel() {
  if (!id.value || !token.value) return
  busy.value = true
  try {
    await $fetch(`/api/registrations/${id.value}/cancel`, {
      method: 'POST', body: { token: token.value }
    })
    done.value = true
  } catch (e: any) {
    flashError(e?.data?.statusMessage || '取消失敗，請再試一次')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <main class="container">
    <NuxtLink to="/" class="btn secondary sm" style="margin-bottom:1rem">← 返回活動列表</NuxtLink>
    <section class="panel wide">
      <h1>取消報名</h1>
      <template v-if="!id || !token">
        <p class="alert err">呢條取消連結唔正確。請用確認電郵入面嘅取消連結，或者聯絡工作人員。</p>
        <NuxtLink to="/" class="btn secondary block">返回活動列表</NuxtLink>
      </template>
      <template v-else-if="done">
        <p class="alert ok">✅ 已經取消報名。如需再參加，可以用同一個電郵重新報名。</p>
        <p v-if="eventId && eventNotOpen" class="meta">呢個活動已經完結或者唔再開放報名，所以唔可以直接重新報名；請去活動列表睇下有冇其他活動。</p>
        <div style="display:flex;gap:.75rem;flex-wrap:wrap">
          <NuxtLink v-if="eventId && !eventNotOpen" :to="`/events/${encodeURIComponent(eventId)}`" class="btn block" style="flex:1">重新報名</NuxtLink>
          <NuxtLink to="/" class="btn secondary block" :style="eventId && !eventNotOpen ? 'flex:1' : ''">返回活動列表</NuxtLink>
        </div>
      </template>
      <template v-else>
        <p class="meta">{{ verifiedTitle ? `你即將取消「${verifiedTitle}」嘅報名。` : '你即將取消呢個活動嘅報名。' }}</p>
        <p class="meta">取消之後，你嘅 QR code 會即時失效，騰出嘅名額會畀候補名單上面嘅人。如果你之後想再參加，可以用同一個電郵重新報名。</p>
        <template v-if="!confirming">
          <button type="button" class="btn block" style="background:var(--err);border-color:var(--err);color:#fff" @click="confirming = true">取消報名</button>
        </template>
        <template v-else>
          <p class="alert warn">確定要取消嗎？</p>
          <div style="display:flex;gap:.75rem;flex-wrap:wrap">
            <button type="button" class="btn block" style="flex:1;background:var(--err);border-color:var(--err);color:#fff" :class="{ 'is-busy': busy }" :disabled="busy" @click="doCancel">{{ busy ? '取消緊…' : '確定取消' }}</button>
            <button type="button" class="btn secondary block" style="flex:1" @click="confirming = false">保留報名</button>
          </div>
        </template>
        <div aria-live="polite"><Transition name="toast"><p v-if="error" class="alert err" role="alert">{{ error }}</p></Transition></div>
        <p style="margin-top:1rem"><NuxtLink to="/" class="btn secondary sm">← 返回活動列表</NuxtLink></p>
      </template>
    </section>
  </main>
</template>
