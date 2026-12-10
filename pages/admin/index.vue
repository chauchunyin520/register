<script setup lang="ts">
definePageMeta({ middleware: 'admin', layout: 'admin' })

const { isAdmin } = useAdminState()

const sendingReminder = ref(false)
const reminderResult = ref('')
let reminderTimer: any = null
watch(reminderResult, (v) => {
  clearTimeout(reminderTimer)
  if (v) reminderTimer = setTimeout(() => { reminderResult.value = '' }, 5000)
})

async function sendReminders() {
  sendingReminder.value = true
  reminderResult.value = ''
  try {
    const r: any = await $fetch('/api/admin/reminders/send', { method: 'POST' })
    reminderResult.value = `已檢查 ${r.checkedEvents} 個活動，寄出 ${r.sent} 封提醒`
  } catch (e: any) {
    reminderResult.value = '寄送失敗：' + (e?.data?.statusMessage || e?.message || '未知錯誤')
  } finally {
    sendingReminder.value = false
  }
}

async function logout() {
  await $fetch('/api/admin/logout', { method: 'POST' })
  isAdmin.value = false
  await navigateTo('/')
}
</script>

<template>
  <main class="container">
    <section class="hero">
      <h1>管理後台</h1>
      <p>你已登入。以下功能只有工作人員先用到，公開頁面唔會顯示。</p>
    </section>
    <section class="event-grid dash-grid">
      <article class="event-card">
        <h2>📷 工作人員簽到</h2>
        <p class="desc">用手機鏡頭掃描參加者 QR code，或者貼上 QR 內容簽到。</p>
        <NuxtLink class="btn" to="/admin/checkin">去簽到</NuxtLink>
      </article>
      <article class="event-card">
        <h2>🚪 門口簽到</h2>
        <p class="desc">門口專用精簡版：大鏡頭、大字結果，掃完自動重開鏡頭等下一位，啱擺喺門口部機。</p>
        <NuxtLink class="btn" to="/door">去門口簽到</NuxtLink>
      </article>
      <article class="event-card">
        <h2>🎪 活動管理</h2>
        <p class="desc">新增活動、改時間地點名額同狀態、上載海報，全部喺呢度處理。</p>
        <NuxtLink class="btn" to="/admin/events">管理活動</NuxtLink>
      </article>
      <article class="event-card">
        <h2>📡 即時簽到情況</h2>
        <p class="desc">活動進行期間，睇已簽到、未到同出席率，每 10 秒自動更新。</p>
        <NuxtLink class="btn" to="/admin/live">睇即時情況</NuxtLink>
      </article>
      <article class="event-card">
        <h2>📋 報名名單</h2>
        <p class="desc">睇每個活動嘅報名名單、簽到狀態，仲可以匯出 CSV。</p>
        <NuxtLink class="btn" to="/admin/registrations">睇名單</NuxtLink>
      </article>
      <article class="event-card">
        <h2>✉️ 活動前提醒</h2>
        <p class="desc">按每個活動設定嘅提醒時間（24 小時／4 小時前）寄提醒信俾已確認參加者，每種提醒每人最多寄一次。</p>
        <button class="btn" :disabled="sendingReminder" @click="sendReminders">{{ sendingReminder ? '寄送中…' : '寄出提醒' }}</button>
        <Transition name="toast"><p v-if="reminderResult" class="desc" style="margin-top:.5rem">{{ reminderResult }}</p></Transition>
      </article>
      <article class="event-card">
        <h2>💾 資料備份</h2>
        <p class="desc">一次過下載晒所有活動同報名紀錄（JSON，包括已歸檔同已取消），留底或者備份。</p>
        <a class="btn" href="/api/admin/backup" download>下載備份 JSON</a>
      </article>
    </section>
    <p style="margin-top:1.5rem"><button class="btn secondary" @click="logout">登出</button></p>
  </main>
</template>
