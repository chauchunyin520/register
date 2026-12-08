<script setup lang="ts">
definePageMeta({ middleware: 'admin', layout: 'admin' })

const events = ref<any[]>([])
const modal = ref<{ type: 'delete' | 'duplicate', event: any } | null>(null)
const showCreate = ref(false)
const { notice, error, flashNotice, flashError } = useToast()
const busy = ref(false)

const statusLabel: Record<string, string> = { open: '開放報名', closed: '已截止', cancelled: '已取消' }
const statusBadge: Record<string, string> = { open: 'badge-open', closed: 'badge-closed', cancelled: 'badge-cancelled' }

async function load() {
  try {
    events.value = await $fetch<any[]>('/api/admin/events')
  } catch (e: any) {
    flashError(e?.data?.statusMessage || '載入活動失敗')
  }
}
await load()

// --- create form ---
const form = reactive({ title: '', description: '', startsAt: '', location: '', capacity: 50, closesAt: '' })
async function create() {
  busy.value = true
  try {
    await $fetch('/api/admin/events', { method: 'POST', body: { ...form, startsAt: toISO(form.startsAt), closesAt: toISO(form.closesAt) } })
    flashNotice(`✅ 已新增活動「${form.title}」`)
    showCreate.value = false
    form.title = ''; form.description = ''; form.startsAt = ''; form.location = ''; form.closesAt = ''
    await load()
  } catch (e: any) {
    flashError(e?.data?.statusMessage || '新增失敗')
  } finally { busy.value = false }
}

// --- edit panel ---
const editId = ref('')
const edit = reactive({ title: '', description: '', startsAt: '', location: '', capacity: 0, closesAt: '', status: 'open' })
function toLocalInput(iso: string | null) {
  if (!iso) return ''
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}
// datetime-local gives a naive "YYYY-MM-DDTHH:mm" with no offset.
// The server runs in UTC and would read it as UTC, shifting the time +8h.
// Convert it here in the browser, where it is correctly read as local time.
function toISO(v: string) {
  if (!v) return ''
  const d = new Date(v)
  return isNaN(d.getTime()) ? v : d.toISOString()
}
function startEdit(e: any) {
  editId.value = e.id
  edit.title = e.title; edit.description = e.description || ''
  edit.startsAt = toLocalInput(e.starts_at); edit.location = e.location || ''
  edit.capacity = e.capacity; edit.closesAt = toLocalInput(e.closes_at); edit.status = e.status
}
async function saveEdit() {
  busy.value = true
  try {
    await $fetch(`/api/admin/events/${editId.value}`, { method: 'PATCH', body: { ...edit, startsAt: toISO(edit.startsAt), closesAt: toISO(edit.closesAt) } })
    flashNotice('✅ 活動設定已儲存')
    editId.value = ''
    await load()
  } catch (e: any) {
    flashError(e?.data?.statusMessage || '儲存失敗')
  } finally { busy.value = false }
}
async function confirmModal() {
  if (!modal.value) return
  const { type, event: e } = modal.value
  busy.value = true
  try {
    if (type === 'duplicate') {
      const copy: any = await $fetch(`/api/admin/events/${e.id}/duplicate`, { method: 'POST' })
      flashNotice(`✅ 已複製活動「${copy.title}」，記得改返時間`)
    } else {
      await $fetch(`/api/admin/events/${e.id}`, { method: 'DELETE' })
      flashNotice(`✅ 已刪除活動「${e.title}」`)
      if (editId.value === e.id) editId.value = ''
    }
    await load()
    modal.value = null
  } catch (err: any) {
    modal.value = null
    flashError(err?.data?.statusMessage || (type === 'duplicate' ? '複製失敗' : '刪除失敗'))
  } finally { busy.value = false }
}

// --- poster upload (per edited event) ---
const posterMsg = ref('')
let posterMsgTimer: any = null
watch(posterMsg, (v) => {
  clearTimeout(posterMsgTimer)
  if (v) posterMsgTimer = setTimeout(() => { posterMsg.value = '' }, 4000)
})
const uploading = ref(false)
async function uploadPoster(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file || !editId.value) return
  posterMsg.value = ''; uploading.value = true
  try {
    const fd = new FormData()
    fd.append('file', file)
    await $fetch(`/api/admin/events/${editId.value}/poster`, { method: 'POST', body: fd })
    posterMsg.value = '✅ 海報已上載'
    // The upload writes a new versioned R2 key, so the next load() gives
    // the list a new poster URL and every page shows the new image at once.
    await load()
  } catch (err: any) {
    posterMsg.value = `❌ ${err?.data?.statusMessage || '上載失敗'}`
  } finally { uploading.value = false; input.value = '' }
}
const editingEvent = computed(() => events.value.find((e: any) => e.id === editId.value))
</script>

<template>
  <main class="container">
    <NuxtLink to="/admin" class="back-link">← 返回管理後台</NuxtLink>

    <section class="hero">
      <h1>活動管理</h1>
      <p>新增活動、改設定（時間、地點、名額、狀態）、上載海報，全部喺呢度處理。</p>
    </section>

    <Transition name="toast"><p v-if="notice" class="alert ok">{{ notice }}</p></Transition>
    <Transition name="toast"><p v-if="error" class="alert err">{{ error }}</p></Transition>

    <section class="panel" style="max-width:760px;margin-bottom:1.5rem">
      <h1 style="font-size:1.2rem">📋 現有活動（{{ events.length }}）</h1>
      <div v-for="e in events" :key="e.id" style="border:1px solid var(--border);border-radius:10px;padding:1rem;margin-bottom:1rem">
        <div style="display:flex;gap:1rem;align-items:flex-start;flex-wrap:wrap">
          <img v-if="e.poster_key" :src="`/api/events/${e.id}/poster?k=${encodeURIComponent(e.poster_key)}`" :alt="e.title" style="width:120px;aspect-ratio:16/9;object-fit:cover;border-radius:8px" />
          <div style="flex:1;min-width:220px">
            <strong>{{ e.title }}</strong>
            <p class="meta" style="margin:.2rem 0">🕐 {{ e.starts_at }}<span v-if="e.location"> · 📍 {{ e.location }}</span></p>
            <p class="meta" style="margin:.2rem 0"><span class="status-badge" :class="statusBadge[e.status] || ''">{{ statusLabel[e.status] || e.status }}</span> · 已確認 {{ e.taken }} / {{ e.capacity }}<span v-if="e.waitlisted"> · 候補 {{ e.waitlisted }}</span></p>
          </div>
          <div style="display:flex;gap:.5rem">
            <button class="btn secondary" @click="startEdit(e)">編輯設定</button>
            <button class="btn secondary" @click="modal = { type: 'duplicate', event: e }">📋 複製活動</button>
            <button class="btn secondary" :class="{ 'is-locked': (e.registrations ?? 0) > 0 }" :disabled="(e.registrations ?? 0) > 0" :title="(e.registrations ?? 0) > 0 ? `已有 ${e.registrations} 個報名，唔可以刪除；請改用「已取消」狀態` : ''" @click="modal = { type: 'delete', event: e }">刪除</button>
          </div>
        </div>

        <form v-if="editId === e.id" style="margin-top:1rem;border-top:1px dashed var(--border);padding-top:1rem" @submit.prevent="saveEdit">
          <label class="field">活動名稱<input v-model="edit.title" type="text" required /></label>
          <label class="field">簡介<input v-model="edit.description" type="text" /></label>
          <label class="field">開始時間<input v-model="edit.startsAt" type="datetime-local" required /></label>
          <label class="field">地點<input v-model="edit.location" type="text" /></label>
          <label class="field">名額上限<input v-model.number="edit.capacity" type="number" min="1" required /></label>
          <label class="field">報名截止時間<input v-model="edit.closesAt" type="datetime-local" /></label>
          <label class="field">狀態
            <select v-model="edit.status" style="display:block;width:100%;margin-top:.4rem;padding:.7rem .9rem;font-size:1rem;border:1px solid var(--border);border-radius:10px;background:#fff">
              <option value="open">開放報名</option>
              <option value="closed">已截止（唔再收報名）</option>
              <option value="cancelled">已取消</option>
            </select>
          </label>
          <label class="field">活動海報（PNG／JPEG／WebP／GIF，最大 5MB）
            <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" :disabled="uploading" @change="uploadPoster" />
          </label>
          <Transition name="toast"><p v-if="posterMsg" class="alert" :class="posterMsg.startsWith('✅') ? 'ok' : 'err'">{{ posterMsg }}</p></Transition>
          <div style="display:flex;gap:.5rem">
            <button type="submit" class="btn" :disabled="busy">{{ busy ? '儲存緊…' : '儲存設定' }}</button>
            <button type="button" class="btn secondary" @click="editId = ''">收起</button>
          </div>
          <p v-if="editingEvent && !editingEvent.poster_key" class="meta" style="margin-top:.5rem">呢個活動暫時未有海報。</p>
        </form>
      </div>
      <p v-if="!events.length" class="meta">暫時未有任何活動，㩒下面「展開」新增第一個啦。</p>
    </section>
    <section class="panel" style="max-width:760px">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:1rem">
        <h1 style="font-size:1.2rem;margin:0">➕ 新增活動</h1>
        <button type="button" class="btn secondary" @click="showCreate = !showCreate">{{ showCreate ? '收起 ▲' : '展開 ▼' }}</button>
      </div>
      <form v-if="showCreate" @submit.prevent="create" style="margin-top:1rem">
        <label class="field">活動名稱<input v-model="form.title" type="text" required placeholder="例如：聖誕工作坊" /></label>
        <label class="field">簡介<input v-model="form.description" type="text" placeholder="一句介紹（可留空）" /></label>
        <label class="field">開始時間<input v-model="form.startsAt" type="datetime-local" required /></label>
        <label class="field">地點<input v-model="form.location" type="text" placeholder="例如：香港（可留空）" /></label>
        <label class="field">名額上限<input v-model.number="form.capacity" type="number" min="1" required /></label>
        <label class="field">報名截止時間<input v-model="form.closesAt" type="datetime-local" /> <span style="font-weight:400;color:var(--muted)">（留空 = 直到活動開始）</span></label>
        <p class="meta">新增嘅活動會即時喺前台開放報名。</p>
        <button type="submit" class="btn block" :disabled="busy">{{ busy ? '處理緊…' : '新增活動' }}</button>
      </form>
    </section>
    <Teleport to="body">
      <div v-if="modal" class="modal-overlay" @click.self="!busy && (modal = null)">
        <div class="modal-card" role="alertdialog" aria-modal="true">
          <template v-if="!busy">
            <h2 style="margin:.1rem 0 .5rem;font-size:1.15rem">{{ modal.type === 'delete' ? '刪除活動？' : '複製活動？' }}</h2>
            <p class="meta" style="margin:.2rem 0 1.2rem">
              <template v-if="modal.type === 'delete'">
                確定要刪除「{{ modal.event.title }}」？只有未有人報名嘅活動先刪到，刪除之後無法還原。
              </template>
              <template v-else>
                將「{{ modal.event.title }}」複製成一個新活動？設定、地點、名額、時間同海報都會一齊複製，新活動標題會加「（副本）」。
              </template>
            </p>
            <div style="display:flex;justify-content:flex-end;gap:.6rem">
              <button class="btn secondary" @click="modal = null">取消</button>
              <button v-if="modal.type === 'delete'" class="btn danger" @click="confirmModal">刪除</button>
              <button v-else class="btn" @click="confirmModal">複製</button>
            </div>
          </template>
          <template v-else>
            <h2 style="margin:.1rem 0 .5rem;font-size:1.15rem">{{ modal.type === 'delete' ? '正在刪除活動…' : '正在複製活動…' }}</h2>
            <p class="meta" style="margin:.2rem 0 1rem">「{{ modal.event.title }}」，請稍候，唔好關閉視窗。</p>
            <div class="progress-track" role="progressbar" aria-label="處理中"><div class="progress-bar" /></div>
          </template>
        </div>
      </div>
    </Teleport>
  </main>
</template>

<style scoped>
.status-badge {
  display: inline-block;
  padding: .1rem .6rem;
  border-radius: 999px;
  font-size: .85rem;
  font-weight: 700;
  line-height: 1.5;
  vertical-align: middle;
}
.badge-open { background: var(--ok-bg); color: var(--ok); }
.badge-closed { background: var(--warn-bg); color: var(--warn); }
.badge-cancelled { background: var(--err-bg); color: var(--err); }
</style>
