<script setup lang="ts">
definePageMeta({ middleware: 'admin', layout: 'admin' })
import { fmtDateTime } from '../../shared/dates'

const events = ref<any[]>([])
const statusFilter = ref('all')
const page = ref(1)
const total = ref(0)
const totalPages = ref(1)
const counts = ref<Record<string, number>>({ all: 0, open: 0, closed: 0, cancelled: 0, archived: 0, draft: 0, upcoming: 0 })
const archivedEnabled = ref(false)
const draftEnabled = ref(false)
const reminderEnabled = ref(false)
const filterPills = computed(() => {
  const base = [{ k: 'all', label: '全部' }, { k: 'upcoming', label: '未開始' }, { k: 'open', label: '開放報名' }, { k: 'closed', label: '已截止' }, { k: 'cancelled', label: '已取消' }]
  if (draftEnabled.value) base.push({ k: 'draft', label: '草稿' })
  if (archivedEnabled.value) base.push({ k: 'archived', label: '已歸檔' })
  return base
})
const modal = ref<{ type: 'delete' | 'duplicate' | 'archive' | 'draft', event: any } | null>(null)
// New values for the duplicate modal, pre-filled from the source event so
// the admin can keep them or set new ones. The close time defaults to the
// same as the start time, and follows the start time until the admin edits
// the close time by hand.
const dup = reactive({ title: '', startsAt: '', closesAt: '' })
const dupClosesEdited = ref(false)
function openDuplicate(e: any) {
  dup.title = `${e.title}（副本）`
  dup.startsAt = toLocalInput(e.starts_at)
  dup.closesAt = toLocalInput(e.starts_at)
  dupClosesEdited.value = false
  modal.value = { type: 'duplicate', event: e }
}
function onDupStartsChange() {
  if (!dupClosesEdited.value) dup.closesAt = dup.startsAt
}
const showCreate = ref(false)
const { notice, error, flashNotice, flashError } = useToast()
const busy = ref(false)
// Confirm modal a11y: Escape / focus trap / focus return. While an
// operation is in flight Escape must not close it (same rule as the
// backdrop click).
const { cardRef: modalCardRef, focusInitial: focusModal } = useModalA11y({
  isOpen: () => !!modal.value,
  close: () => { modal.value = null },
  canClose: () => !busy.value
})

const statusLabel: Record<string, string> = { open: '開放報名', closed: '已截止', cancelled: '已取消' }
const statusBadge: Record<string, string> = { open: 'badge-open', closed: 'badge-closed', cancelled: 'badge-cancelled' }

// Calendar date (yyyy-MM-dd) of a datetime in Hong Kong time. Returns
// null for an invalid date — an event with a corrupt starts_at must not
// throw and break the whole list render; it just shows no day badge.
function hkDate(d: string | number | Date): string | null {
  const t = new Date(d)
  if (isNaN(t.getTime())) return null
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Hong_Kong', year: 'numeric', month: '2-digit', day: '2-digit' }).format(t)
}

// Day status of an event, by its start day in HKT: on the event day it
// shows 已開始; on later days it shows 已結束. Cancelled, archived and
// draft events never show either — they are not happening.
function dayStatus(e: any): 'started' | 'ended' | null {
  if (e.status === 'cancelled' || e.archived || e.draft || !e.starts_at) return null
  const startDay = hkDate(e.starts_at)
  if (!startDay) return null
  const today = hkDate(Date.now())
  if (startDay === today) return 'started'
  if (startDay < today) return 'ended'
  return null
}

// Per-event reminder times (migration 0008): stored as JSON, e.g.
// '[24,4]'. '[]' means no reminders — a valid value, NOT a missing one.
// Only missing / unparsable / invalid values fall back to [24], matching
// the server version in server/utils/reminders.ts.
function parseReminderHours(raw: unknown): number[] {
  const normalize = (values: unknown[]): number[] | null => {
    const hours: number[] = []
    for (const v of values) {
      const n = Number(v)
      if (!Number.isInteger(n) || n < 1 || n > 168) return null
      if (!hours.includes(n)) hours.push(n)
    }
    if (hours.length > 5) return null
    return hours.sort((a, b) => b - a)
  }
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (Array.isArray(v)) {
      const hours = normalize(v)
      if (hours) return hours
    }
  } catch { /* fall through */ }
  return [24]
}
function reminderLabel(e: any): string | null {
  if (!reminderEnabled.value || e.reminder_hours === undefined) return null
  const hours = parseReminderHours(e.reminder_hours)
  if (!hours.length) return '唔寄提醒'
  return `提醒：${hours.map((h) => `${h} 小時前`).join('、')}`
}
function toReminderHours(r24: boolean, r4: boolean): number[] {
  const hours: number[] = []
  if (r24) hours.push(24)
  if (r4) hours.push(4)
  return hours
}

// Session expired (the admin cookie lasts 8 hours): send the admin back
// to login, returning here after login — same 401 check as the door
// kiosk page (pages/door.vue). Client-side only: during SSR load() runs
// without the browser's cookies (see below), so a server-side 401 is
// not proof the session is gone — the middleware already guards the page.
function kickToLogin(e: any): boolean {
  if (!import.meta.client) return false
  const status = e?.response?.status ?? e?.data?.statusCode ?? e?.statusCode
  if (status === 401) {
    navigateTo('/login?redirect=/admin/events')
    return true
  }
  return false
}

// Request sequencing: fast filter/page switches can land responses
// out of order — a slow reply for the previous view must never
// overwrite the current list. Only the latest load may write state.
let loadSeq = 0
// Returns the fetched page, or null when the reply was stale (a newer
// load overtook it) or failed. Callers that need the fresh rows — e.g.
// refreshEditLock after a mutation — use the return value instead of
// events.value, which a stale reply leaves untouched.
async function load() {
  const seq = ++loadSeq
  try {
    // On the server (first load / refresh), $fetch does not forward the
    // browser's cookies by itself — pass the request cookie header
    // explicitly, like middleware/admin.ts does, or every SSR hit would
    // look logged-out and 401 (which kickToLogin must not act on).
    const headers = import.meta.server ? useRequestHeaders(['cookie']) : undefined
    const data: any = await $fetch('/api/admin/events', { query: { status: statusFilter.value === 'all' ? undefined : statusFilter.value, page: page.value, limit: 10 }, headers })
    if (seq !== loadSeq) return null
    events.value = data.events
    total.value = data.total
    totalPages.value = data.totalPages
    counts.value = data.counts
    archivedEnabled.value = data.archivedEnabled ?? false
    draftEnabled.value = data.draftEnabled ?? false
    reminderEnabled.value = data.reminderEnabled ?? false
    page.value = data.page
    return data
  } catch (e: any) {
    if (seq !== loadSeq) return null
    // On 401 the session is gone: go to login instead of leaving a stale
    // list on screen where every later action would fail with 401.
    if (!kickToLogin(e)) flashError(e?.data?.statusMessage || '載入活動失敗')
    return null
  }
}
function setFilter(s: string) {
  // While a mutation (save / archive / draft / poster upload) is in
  // flight, its load() must not be superseded by a filter switch — the
  // superseded load returns null and refreshEditLock would have no
  // fresh rows to read the new optimistic-lock token from.
  if (busy.value || uploading.value) return
  statusFilter.value = s
  page.value = 1
  load()
}
function goPage(p: number) {
  if (busy.value || uploading.value) return
  page.value = p
  load()
}
async function setArchived(e: any, archived: boolean) {
  busy.value = true
  try {
    await $fetch(`/api/admin/events/${e.id}/archive`, { method: 'POST', body: { archived } })
    flashNotice(archived ? `✅ 已歸檔「${e.title}」` : `✅ 已取消歸檔「${e.title}」`)
    const data = await load()
    refreshEditLock(e.id, data?.events)
  } catch (err: any) {
    flashError(err?.data?.statusMessage || '歸檔失敗')
  } finally { busy.value = false }
}
async function setDraft(e: any, draft: boolean) {
  busy.value = true
  try {
    const res: any = await $fetch(`/api/admin/events/${e.id}/draft`, { method: 'POST', body: { draft } })
    // The endpoint restores 'closed' → 'open' on publish only when the
    // event has not started and its effective close has not passed; say
    // so honestly when it stays closed (it needs its times extended).
    flashNotice(draft ? `✅ 「${e.title}」已設為草稿` : (res?.status === 'open' ? `✅ 「${e.title}」已發布，前台可以見到` : `✅ 「${e.title}」已發布，但狀態係已截止，前台暫時見唔到（要改期先可以開放報名）`))
    const data = await load()
    refreshEditLock(e.id, data?.events)
  } catch (err: any) {
    flashError(err?.data?.statusMessage || (draft ? '設為草稿失敗' : '發布失敗'))
  } finally { busy.value = false }
}
// Publishing a draft is one-click (like unarchiving); hiding a public
// event asks first, like archiving.
function askDraft(e: any) {
  if (e.draft) { setDraft(e, false); return }
  modal.value = { type: 'draft', event: e }
}
await load()

// --- create form ---
const form = reactive({ title: '', description: '', startsAt: '', location: '', capacity: 50, closesAt: '', draft: false, rem24: true, rem4: false })
// Poster chosen in the create form (optional). It is uploaded right after
// the event is created — the poster endpoint needs an event id, so the
// upload cannot happen in the same request as the create.
const createPosterFile = ref<File | null>(null)
const createPosterInput = ref<HTMLInputElement | null>(null)
// The create form's defaults: capacity 50, 24h reminder on, everything
// else empty. Anything different means the admin typed something.
function createDirty(): boolean {
  return form.title !== '' || form.description !== '' || form.startsAt !== '' || form.location !== '' || form.capacity !== 50 || form.closesAt !== '' || form.draft || !form.rem24 || form.rem4 || !!createPosterFile.value
}
// Collapsing the create form throws away what was typed — ask first,
// but only when there is actually something to lose. A collapsed form
// also drops the chosen poster: otherwise the file input looks empty
// while createPosterFile still holds it, and the next create would
// silently upload an invisible file.
function toggleCreate() {
  if (showCreate.value && createDirty() && !confirm('你有未儲存嘅改動，收起會丟失，確定？')) return
  showCreate.value = !showCreate.value
  if (!showCreate.value) {
    createPosterFile.value = null
    if (createPosterInput.value) createPosterInput.value.value = ''
  }
}
function onCreatePoster(e: Event) {
  const input = e.target as HTMLInputElement
  createPosterFile.value = input.files?.[0] || null
}
async function create() {
  if (busy.value) return
  if (!Number.isInteger(form.capacity) || form.capacity < 1) {
    flashError('名額上限要係 1 或以上嘅整數')
    return
  }
  busy.value = true
  try {
    const created: any = await $fetch('/api/admin/events', { method: 'POST', body: { ...form, startsAt: toISO(form.startsAt), closesAt: toISO(form.closesAt), reminderHours: reminderEnabled.value ? toReminderHours(form.rem24, form.rem4) : undefined } })
    let posterFailed = ''
    if (createPosterFile.value) {
      try {
        const fd = new FormData()
        fd.append('file', createPosterFile.value)
        await $fetch(`/api/admin/events/${created.id}/poster`, { method: 'POST', body: fd })
      } catch (err: any) {
        posterFailed = err?.data?.statusMessage || '上載失敗'
      }
    }
    flashNotice(created.draft
      ? `✅ 已儲存草稿「${form.title}」，發布之後先會喺前台顯示`
      : `✅ 已新增活動「${form.title}」${createPosterFile.value && !posterFailed ? '（海報已上載）' : ''}`)
    if (posterFailed) flashError(`海報上載失敗：${posterFailed}，請喺編輯設定再上載`)
    // Decide the filter before clearing the form: a new event whose
    // effective close has already passed will be auto-closed on load.
    const targetFilter = filterForNewEvent(form.startsAt, form.closesAt, Boolean(created.draft))
    showCreate.value = false
    form.title = ''; form.description = ''; form.startsAt = ''; form.location = ''; form.capacity = 50; form.closesAt = ''; form.draft = false; form.rem24 = true; form.rem4 = false
    createPosterFile.value = null
    if (createPosterInput.value) createPosterInput.value.value = ''
    statusFilter.value = targetFilter; page.value = 1
    await load()
  } catch (e: any) {
    flashError(e?.data?.statusMessage || '新增失敗')
  } finally { busy.value = false }
}

// --- edit panel ---
const editId = ref('')
const edit = reactive({ title: '', description: '', startsAt: '', location: '', capacity: 0, closesAt: '', status: 'open', rem24: true, rem4: false, updatedAt: undefined as string | undefined })
// Snapshot of the edit panel when an event is opened for editing.
// saveEdit only sends fields that changed (so an event whose stored
// close time is already past its start can still have its other settings
// edited — the server only validates times that are actually being
// changed), and startEdit uses it to warn before discarding unsaved
// changes. updatedAt is NOT part of the snapshot: it is the
// optimistic-lock token (L3) and is always sent when the loaded event
// carried one, even if nothing else changed.
const editSnapshot = ref<{ title: string, description: string, startsAt: string, location: string, capacity: number, closesAt: string, status: string, rem24: boolean, rem4: boolean } | null>(null)
function editDirty(): boolean {
  const snap = editSnapshot.value
  if (!editId.value || !snap) return false
  return edit.title !== snap.title || edit.description !== snap.description || edit.startsAt !== snap.startsAt || edit.location !== snap.location || edit.capacity !== snap.capacity || edit.closesAt !== snap.closesAt || edit.status !== snap.status || edit.rem24 !== snap.rem24 || edit.rem4 !== snap.rem4
}
// Collapsing the edit panel throws away unsaved changes, same as
// switching edit target (startEdit) — ask first.
function collapseEdit() {
  if (editDirty() && !confirm('你有未儲存嘅改動，收起會丟失，確定？')) return
  editId.value = ''
}
// All event times are Hong Kong wall time (UTC+8), whatever the admin
// browser's local timezone is: datetime-local inputs show the HKT wall
// time and are read back as HKT, so the stored instant never shifts.
const HKT_OFFSET_MS = 8 * 60 * 60 * 1000
function toLocalInput(iso: string | null) {
  if (!iso) return ''
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Hong_Kong', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d)
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`
}
// datetime-local gives a naive "YYYY-MM-DDTHH:mm" with no offset.
// Read it as Hong Kong wall time (UTC+8) — not as the browser's local
// time — so an admin in another timezone stores the same instant.
function toISO(v: string) {
  if (!v) return ''
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(v)
  if (m) {
    const [, y, mo, da, h, mi, s] = m
    return new Date(Date.UTC(+y, +mo - 1, +da, +h, +mi, s ? +s : 0) - HKT_OFFSET_MS).toISOString()
  }
  const d = new Date(v)
  return isNaN(d.getTime()) ? v : d.toISOString()
}

// Real-time time check: the registration close time must not be after
// the event start time (same rule the server enforces). Both values are
// HKT wall time from datetime-local inputs, so comparing the instants
// via toISO is exact. Empty or unparsable values are not an error here —
// the server reports those when the form is submitted.
function closeAfterStart(startsAt: string, closesAt: string): boolean {
  if (!startsAt || !closesAt) return false
  const start = new Date(toISO(startsAt)).getTime()
  const close = new Date(toISO(closesAt)).getTime()
  if (isNaN(start) || isNaN(close)) return false
  return close > start
}
const createTimesInvalid = computed(() => closeAfterStart(form.startsAt, form.closesAt))
const editTimesInvalid = computed(() => closeAfterStart(edit.startsAt, edit.closesAt))
const dupTimesInvalid = computed(() => closeAfterStart(dup.startsAt, dup.closesAt))
// Which filter a newly created / duplicated event will actually appear
// under. A new event whose effective close (closesAt ?? startsAt) has
// already passed is flipped to 'closed' by lazy auto-close on the next
// list load, so switching to 'open' would show an empty list and look
// like the create failed. Same instant comparison as the server rule.
function filterForNewEvent(startsAt: string, closesAt: string, draft: boolean): string {
  if (draft) return 'draft'
  const effClose = toISO(closesAt) || toISO(startsAt)
  if (effClose && new Date(effClose).getTime() <= Date.now()) return 'closed'
  return 'open'
}
// Reopening a closed/cancelled event whose effective close has already
// passed would be flipped straight back to closed by lazy auto-close,
// so block it inline instead of a misleading success. Only when the
// status is actually being changed to open — keeping an already-open
// event open (e.g. editing its title) is not blocked.
const editReopenInvalid = computed(() => {
  if (edit.status !== 'open') return false
  if (editingEvent.value?.status === 'open') return false
  const effClose = toISO(edit.closesAt) || toISO(edit.startsAt)
  if (!effClose) return false
  const t = new Date(effClose).getTime()
  return !isNaN(t) && t <= Date.now()
})
// Poster upload, archive and draft all stamp a new updated_at on the
// event row. An edit panel opened before that mutation still holds the
// old optimistic-lock token, so its next save would 409 even though no
// other admin touched the event. After such a mutation, re-read the
// token from the freshly loaded list (the caller passes the page it just
// fetched). If the caller has no fresh page — its load() was superseded
// or failed — fetch one here instead of trusting events.value, which is
// the pre-mutation list with the old token: "refreshing" from it would
// roll the token back to the stale value and the next save would 409
// anyway. If even that fetch fails, skip the refresh and leave the old
// token (the next save then 409s honestly). If the event left this list
// (archived / drafted out of the current filter), the panel no longer
// has a row to belong to: close it rather than leave a stale token
// that 409s every save — the admin can reopen it under the matching
// filter, where startEdit loads the fresh token. Only close silently
// when nothing is unsaved; otherwise ask first.
async function refreshEditLock(id: string, freshEvents?: any[]) {
  if (editId.value !== id) return
  let list = freshEvents
  if (!list) {
    const data = await load()
    if (!data) return
    list = data.events
  }
  const fresh = (list ?? []).find((e: any) => e.id === id)
  if (fresh) { edit.updatedAt = fresh.updated_at ?? undefined; return }
  if (!editDirty() || confirm('呢個活動已經離開而家嘅列表，未儲存嘅改動會丟失，確定收起編輯？')) editId.value = ''
}
function startEdit(e: any) {
  // Re-clicking 編輯設定 on the event already being edited must not
  // silently reset the form: nothing changed → leave the panel exactly
  // as it is; unsaved changes → ask before reloading discards them.
  if (editId.value === e.id) {
    if (!editDirty()) return
    if (!confirm('你有未儲存嘅改動，重新載入呢個活動會丟失，確定？')) return
  } else if (editId.value && editDirty() && !confirm('你有未儲存嘅改動，轉去編輯另一個活動會丟失，確定？')) {
    // Switching to another event would silently discard unsaved
    // changes — ask first.
    return
  }
  editId.value = e.id
  edit.title = e.title; edit.description = e.description || ''
  edit.startsAt = toLocalInput(e.starts_at); edit.location = e.location || ''
  edit.capacity = e.capacity; edit.closesAt = toLocalInput(e.closes_at); edit.status = e.status
  edit.updatedAt = e.updated_at ?? undefined
  const hours = parseReminderHours(e.reminder_hours)
  edit.rem24 = hours.includes(24); edit.rem4 = hours.includes(4)
  editSnapshot.value = { title: edit.title, description: edit.description, startsAt: edit.startsAt, location: edit.location, capacity: edit.capacity, closesAt: edit.closesAt, status: edit.status, rem24: edit.rem24, rem4: edit.rem4 }
}
async function saveEdit() {
  // Poster upload and save are mutually exclusive: the upload stamps
  // updated_at, so a save in parallel would 409 on the optimistic lock.
  if (busy.value || uploading.value) return
  if (!Number.isInteger(edit.capacity) || edit.capacity < 1) {
    flashError('名額上限要係 1 或以上嘅整數')
    return
  }
  busy.value = true
  try {
    // Backstop for the inline reopen check: a reopen whose effective
    // close has passed would be flipped back to closed on the next load.
    if (editReopenInvalid.value) {
      flashError('報名截止時間已過，要延長截止時間或開始時間先可以重新開放報名')
      return
    }
    // Only send fields the admin actually changed. The server only
    // validates times that are being changed, so an event whose stored
    // close time is already past its start can still have its other
    // settings edited. updatedAt is always sent when the loaded event
    // carried one — it is the optimistic-lock token (L3), not an
    // editable field, so it never counts as a change by itself.
    const snap = editSnapshot.value
    const body: Record<string, any> = {}
    let changed = false
    if (!snap || edit.title !== snap.title) { body.title = edit.title; changed = true }
    if (!snap || edit.description !== snap.description) { body.description = edit.description; changed = true }
    if (!snap || edit.startsAt !== snap.startsAt) { body.startsAt = toISO(edit.startsAt); changed = true }
    if (!snap || edit.location !== snap.location) { body.location = edit.location; changed = true }
    if (!snap || edit.capacity !== snap.capacity) { body.capacity = edit.capacity; changed = true }
    if (!snap || edit.closesAt !== snap.closesAt) { body.closesAt = toISO(edit.closesAt); changed = true }
    if (!snap || edit.status !== snap.status) { body.status = edit.status; changed = true }
    if (!snap || edit.rem24 !== snap.rem24 || edit.rem4 !== snap.rem4) {
      if (reminderEnabled.value) { body.reminderHours = toReminderHours(edit.rem24, edit.rem4); changed = true }
    }
    if (edit.updatedAt) body.updatedAt = edit.updatedAt
    if (!changed) {
      // Nothing changed — no need to call the API.
      editId.value = ''
      return
    }
    const saved: any = await $fetch(`/api/admin/events/${editId.value}`, { method: 'PATCH', body })
    // A capacity increase auto-promotes waitlisted people, but the
    // promotion loop is capped per request: if some are still waiting,
    // say how many and how to get them in (raise capacity again, or
    // promote them one by one) instead of silently leaving them.
    // (The server reports the promoted count as promotedCount; fall
    // back to the promoted list's length if it ever comes as an array.)
    const promotedCount = saved?.promotedCount ?? (Array.isArray(saved?.promoted) ? saved.promoted.length : saved?.promoted ?? 0)
    flashNotice(saved?.remainingWaitlisted > 0
      ? `✅ 活動設定已儲存（已轉正 ${promotedCount} 位候補，仲有 ${saved.remainingWaitlisted} 位候補未轉正，可以再加名額或者逐個手動轉正）`
      : '✅ 活動設定已儲存')
    editId.value = ''
    await load()
  } catch (e: any) {
    flashError(e?.data?.statusMessage || '儲存失敗')
  } finally { busy.value = false }
}
async function confirmModal() {
  if (!modal.value || busy.value) return
  const { type, event: e } = modal.value
  busy.value = true
  try {
    if (type === 'duplicate') {
      if (!dup.title.trim()) {
        busy.value = false
        flashError('請填新活動嘅名稱')
        return
      }
      if (!dup.startsAt) {
        busy.value = false
        flashError('請填新活動嘅開始時間')
        return
      }
      const copy: any = await $fetch(`/api/admin/events/${e.id}/duplicate`, { method: 'POST', body: { title: dup.title.trim(), startsAt: toISO(dup.startsAt), closesAt: toISO(dup.closesAt) } })
      flashNotice(copy.draft ? `✅ 已複製活動「${copy.title}」，已儲存為草稿` : `✅ 已複製活動「${copy.title}」`)
      // Same as create: a copy whose effective close has already passed
      // will be auto-closed on load, so switch to the filter it lands in.
      statusFilter.value = filterForNewEvent(dup.startsAt, dup.closesAt, Boolean(copy.draft)); page.value = 1
    } else if (type === 'archive') {
      await $fetch(`/api/admin/events/${e.id}/archive`, { method: 'POST', body: { archived: true } })
      flashNotice(`✅ 已歸檔「${e.title}」`)
      const data = await load()
      refreshEditLock(e.id, data?.events)
      modal.value = null
      return
    } else if (type === 'draft') {
      await $fetch(`/api/admin/events/${e.id}/draft`, { method: 'POST', body: { draft: true } })
      flashNotice(`✅ 「${e.title}」已設為草稿`)
      const data = await load()
      refreshEditLock(e.id, data?.events)
      modal.value = null
      return
    } else {
      await $fetch(`/api/admin/events/${e.id}`, { method: 'DELETE' })
      flashNotice(`✅ 已刪除活動「${e.title}」`)
      if (editId.value === e.id) editId.value = ''
    }
    await load()
    modal.value = null
  } catch (err: any) {
    // A failed duplicate keeps the modal open so the admin can fix the
    // inputs and retry instead of retyping them. Delete / archive have
    // no inputs, so those modals close as before.
    if (type !== 'duplicate') modal.value = null
    flashError(err?.data?.statusMessage || (type === 'duplicate' ? '複製失敗' : type === 'archive' ? '歸檔失敗' : type === 'draft' ? '設為草稿失敗' : '刪除失敗'))
  } finally {
    busy.value = false
    // A failed duplicate returns the modal to its form phase; the
    // focused button was removed meanwhile, so pull focus back in.
    if (modal.value) nextTick(focusModal)
  }
}

// --- poster upload (per edited event) ---
const posterMsg = ref('')
// The message belongs to one event: it only renders in that event's
// edit panel, never in another event's panel opened meanwhile.
const posterMsgEventId = ref('')
let posterMsgTimer: any = null
watch(posterMsg, (v) => {
  clearTimeout(posterMsgTimer)
  if (v) posterMsgTimer = setTimeout(() => { posterMsg.value = '' }, 4000)
})
const uploading = ref(false)
async function uploadPoster(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  // Mutually exclusive with saving (see saveEdit): the upload stamps
  // updated_at, so a parallel save would 409.
  if (!file || !editId.value || uploading.value || busy.value) { input.value = ''; return }
  const targetId = editId.value
  posterMsg.value = ''; posterMsgEventId.value = targetId; uploading.value = true
  try {
    const fd = new FormData()
    fd.append('file', file)
    await $fetch(`/api/admin/events/${targetId}/poster`, { method: 'POST', body: fd })
    posterMsg.value = '✅ 海報已上載'
    // The upload writes a new versioned R2 key, so the next load() gives
    // the list a new poster URL and every page shows the new image at once.
    // It also stamps a new updated_at on the event row — re-read the
    // optimistic-lock token from the fresh list, or the edit panel still
    // holds the old token and its next save 409s for no reason.
    const data = await load()
    refreshEditLock(targetId, data?.events)
  } catch (err: any) {
    posterMsg.value = `❌ ${err?.data?.statusMessage || '上載失敗'}`
  } finally { uploading.value = false; input.value = '' }
}
const editingEvent = computed(() => events.value.find((e: any) => e.id === editId.value))
</script>

<template>
  <main class="container">
    <NuxtLink to="/admin" class="btn secondary sm" style="margin-bottom:1rem">← 返回管理後台</NuxtLink>

    <section class="hero">
      <h1>活動管理</h1>
      <p>新增活動、改設定（時間、地點、名額、狀態）、上載海報，全部喺呢度處理。</p>
    </section>

    <div aria-live="polite"><Transition name="toast"><p v-if="notice" class="alert ok">{{ notice }}</p></Transition></div>
    <div aria-live="polite"><Transition name="toast"><p v-if="error" class="alert err" role="alert">{{ error }}</p></Transition></div>

    <section class="panel" style="max-width:760px;margin-bottom:1.5rem">
      <h1 style="font-size:1.2rem"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-3px"><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" /><rect x="8" y="2" width="8" height="4" rx="1" /></svg> 現有活動（{{ total }}）</h1>
      <div style="display:flex;gap:.5rem;flex-wrap:wrap;margin-bottom:1rem">
        <button v-for="f in filterPills" :key="f.k" type="button" :aria-pressed="statusFilter === f.k"
          :disabled="busy || uploading"
          @click="setFilter(f.k)"
          :style="`padding:.6rem 1rem;border-radius:999px;border:1px solid var(--border);cursor:pointer;${statusFilter === f.k ? 'background:var(--brand);color:#fff;border-color:var(--brand)' : 'background:var(--surface)'}`">
          {{ f.label }}（{{ counts[f.k] || 0 }}）
        </button>
      </div>
      <div v-for="e in events" :key="e.id" style="border:1px solid var(--border);border-radius:10px;padding:1rem;margin-bottom:1rem">
        <div style="display:flex;gap:1rem;align-items:flex-start;flex-wrap:wrap">
          <img v-if="e.poster_key" loading="lazy" :src="`/api/events/${e.id}/poster?k=${encodeURIComponent(e.poster_key)}`" :alt="e.title" style="width:120px;aspect-ratio:16/9;object-fit:cover;border-radius:8px" />
          <div style="flex:1;min-width:220px">
            <strong>{{ e.title }}</strong>
            <p class="meta" style="margin:.2rem 0"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg> {{ fmtDateTime(e.starts_at) }}<span v-if="e.location"> · <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-7-5.5-7-11a7 7 0 0 1 14 0c0 5.5-7 11-7 11z" /><circle cx="12" cy="10" r="2.5" /></svg> {{ e.location }}</span></p>
            <p class="meta" style="margin:.2rem 0"><span class="status-badge" :class="statusBadge[e.status] || ''">{{ statusLabel[e.status] || e.status }}</span><span v-if="e.draft" class="status-badge badge-draft" style="margin-left:.4rem"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z" /></svg> 草稿</span><span v-if="dayStatus(e) === 'started'" class="live-ind" style="margin-left:.4rem"><span class="live-btn" aria-label="活動已開始">▶</span>已開始</span><span v-else-if="dayStatus(e) === 'ended'" class="status-badge badge-ended" style="margin-left:.4rem">已結束</span> · 已確認 {{ e.taken }} / {{ e.capacity }}<span v-if="e.waitlisted"> · 候補 {{ e.waitlisted }}</span><span v-if="reminderLabel(e)"> · {{ reminderLabel(e) }}</span></p>
          </div>
          <div style="display:flex;gap:.5rem;flex-wrap:wrap">
            <button class="btn secondary sm" :disabled="busy || uploading" @click="startEdit(e)">編輯設定</button>
            <button class="btn secondary sm" :disabled="busy || uploading" @click="openDuplicate(e)"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" /><rect x="8" y="2" width="8" height="4" rx="1" /></svg> 複製活動</button>
            <button v-if="archivedEnabled" class="btn secondary sm" :disabled="busy || uploading" @click="e.archived ? setArchived(e, false) : modal = { type: 'archive', event: e }">{{ e.archived ? '取消歸檔' : '歸檔' }}</button>
            <button v-if="draftEnabled" class="btn secondary sm" :disabled="busy || uploading" @click="askDraft(e)"><span v-if="e.draft"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><path d="M3 11l18-5v12L3 13v-2z" /><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6" /></svg> 發布</span><span v-else><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z" /></svg> 設為草稿</span></button>
            <button class="btn secondary sm" :class="{ 'is-locked': (e.registrations ?? 0) > 0 }" :disabled="busy || uploading || (e.registrations ?? 0) > 0" :title="(e.registrations ?? 0) > 0 ? `已有 ${e.registrations} 個報名，唔可以刪除；請改用「已取消」狀態` : ''" @click="modal = { type: 'delete', event: e }">刪除</button>
          </div>
        </div>

        <form v-if="editId === e.id" style="margin-top:1rem;border-top:1px dashed var(--border);padding-top:1rem" @submit.prevent="saveEdit">
          <label class="field">活動名稱<input v-model="edit.title" type="text" required maxlength="200" :disabled="busy || uploading" /></label>
          <label class="field">簡介<textarea v-model="edit.description" rows="3" maxlength="5000" :disabled="busy || uploading" /></label>
          <label class="field">開始時間<input v-model="edit.startsAt" type="datetime-local" required :disabled="busy || uploading" /></label>
          <label class="field">地點<input v-model="edit.location" type="text" maxlength="200" :disabled="busy || uploading" /></label>
          <label class="field">名額上限<input v-model.number="edit.capacity" type="number" min="1" step="1" required :disabled="busy || uploading" /></label>
          <label class="field">報名截止時間<input v-model="edit.closesAt" type="datetime-local" :disabled="busy || uploading" /></label>
          <p v-if="editTimesInvalid" class="alert err" style="margin:.4rem 0 0">❌ 報名截止時間唔可以遲過活動開始時間</p>
          <label class="field">狀態
            <select v-model="edit.status" :disabled="busy || uploading" style="display:block;width:100%;margin-top:.4rem;padding:.7rem .9rem;font-size:1rem;border:1px solid var(--border);border-radius:10px;background:#fff">
              <option value="open">開放報名</option>
              <option value="closed">已截止（唔再收報名）</option>
              <option value="cancelled">已取消</option>
            </select>
          </label>
          <p v-if="editReopenInvalid" class="alert err" style="margin:.4rem 0 0">❌ 報名截止時間已過，要延長截止時間或開始時間先可以重新開放報名</p>
          <label v-if="reminderEnabled" class="field">活動前提醒（開場前幾耐寄提醒信）
            <span style="display:flex;gap:1rem;align-items:center;margin-top:.4rem;font-weight:400">
              <label style="display:flex;align-items:center;gap:.4rem"><input v-model="edit.rem24" type="checkbox" :disabled="busy || uploading" style="width:1.1rem;height:1.1rem;accent-color:var(--brand)" /> 24 小時前</label>
              <label style="display:flex;align-items:center;gap:.4rem"><input v-model="edit.rem4" type="checkbox" :disabled="busy || uploading" style="width:1.1rem;height:1.1rem;accent-color:var(--brand)" /> 4 小時前</label>
              <span style="color:var(--muted)">（兩個都唔揀 = 唔寄提醒）</span>
            </span>
          </label>
          <p v-else class="meta">提醒個人化設定需要先執行 migration 0008（檔案喺 migrations/0008_reminder_settings.sql）。</p>
          <label class="field">活動海報（PNG／JPEG／WebP／GIF，最大 5MB）
            <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" :disabled="uploading || busy" @change="uploadPoster" />
          </label>
          <div aria-live="polite"><Transition name="toast"><p v-if="posterMsg && posterMsgEventId === e.id" class="alert" :class="posterMsg.startsWith('✅') ? 'ok' : 'err'" :role="posterMsg.startsWith('✅') ? undefined : 'alert'">{{ posterMsg }}</p></Transition></div>
          <div style="display:flex;gap:.5rem">
            <button type="submit" class="btn" :class="{ 'is-busy': busy }" :disabled="busy || uploading || editTimesInvalid || editReopenInvalid">{{ busy ? '儲存緊…' : '儲存設定' }}</button>
            <button type="button" class="btn secondary" :disabled="busy || uploading" @click="collapseEdit">收起</button>
          </div>
          <p v-if="editingEvent && !editingEvent.poster_key" class="meta" style="margin-top:.5rem">呢個活動暫時未有海報。</p>
        </form>
      </div>
      <p v-if="!events.length" class="meta">{{ statusFilter === 'all' ? '暫時未有任何活動，㩒下面「展開」新增第一個啦。' : statusFilter === 'upcoming' ? '暫時未有未開始嘅活動。' : '呢個狀態暫時未有活動。' }}</p>
      <nav v-if="totalPages > 1" style="display:flex;align-items:center;justify-content:center;gap:1rem;margin-top:1rem">
        <button type="button" class="btn secondary" :disabled="page <= 1 || busy || uploading" @click="goPage(page - 1)">← 上一頁</button>
        <span class="meta">第 {{ page }} 頁，共 {{ totalPages }} 頁（共 {{ total }} 個活動）</span>
        <button type="button" class="btn secondary" :disabled="page >= totalPages || busy || uploading" @click="goPage(page + 1)">下一頁 →</button>
      </nav>
    </section>
    <section class="panel" style="max-width:760px">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:1rem">
        <h1 style="font-size:1.2rem;margin:0"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-3px"><path d="M12 5v14M5 12h14" /></svg> 新增活動</h1>
        <button type="button" class="btn secondary" :disabled="busy" @click="toggleCreate">{{ showCreate ? '收起 ▲' : '展開 ▼' }}</button>
      </div>
      <form v-if="showCreate" @submit.prevent="create" style="margin-top:1rem">
        <label class="field">活動名稱<input v-model="form.title" type="text" required maxlength="200" placeholder="例如：聖誕工作坊" :disabled="busy" /></label>
        <label class="field">簡介<textarea v-model="form.description" rows="3" maxlength="5000" placeholder="一句介紹（可留空）" :disabled="busy" /></label>
        <label class="field">開始時間<input v-model="form.startsAt" type="datetime-local" required :disabled="busy" /></label>
        <label class="field">地點<input v-model="form.location" type="text" maxlength="200" placeholder="例如：香港（可留空）" :disabled="busy" /></label>
        <label class="field">名額上限<input v-model.number="form.capacity" type="number" min="1" step="1" required :disabled="busy" /></label>
        <label class="field">報名截止時間<input v-model="form.closesAt" type="datetime-local" :disabled="busy" /> <span style="font-weight:400;color:var(--muted)">（留空 = 直到活動開始）</span></label>
        <p v-if="createTimesInvalid" class="alert err" style="margin:.4rem 0 0">❌ 報名截止時間唔可以遲過活動開始時間</p>
        <label v-if="draftEnabled" class="field" style="display:flex;align-items:center;gap:.5rem"><input v-model="form.draft" type="checkbox" :disabled="busy" style="width:1.1rem;height:1.1rem;accent-color:var(--brand)" /> 儲存為草稿（唔即時開放報名，準備好之後撳「發布」）</label>
        <p v-else class="meta">草稿功能需要先執行 migration 0007（檔案喺 migrations/0007_draft.sql），執行之後呢度會多個「儲存為草稿」選項。</p>
        <label v-if="reminderEnabled" class="field">活動前提醒（開場前幾耐寄提醒信）
          <span style="display:flex;gap:1rem;align-items:center;margin-top:.4rem;font-weight:400">
            <label style="display:flex;align-items:center;gap:.4rem"><input v-model="form.rem24" type="checkbox" :disabled="busy" style="width:1.1rem;height:1.1rem;accent-color:var(--brand)" /> 24 小時前</label>
            <label style="display:flex;align-items:center;gap:.4rem"><input v-model="form.rem4" type="checkbox" :disabled="busy" style="width:1.1rem;height:1.1rem;accent-color:var(--brand)" /> 4 小時前</label>
            <span style="color:var(--muted)">（兩個都唔揀 = 唔寄提醒）</span>
          </span>
        </label>
        <p v-else class="meta">提醒個人化設定需要先執行 migration 0008（檔案喺 migrations/0008_reminder_settings.sql），執行之後呢度會多個提醒時間選項。</p>
        <label class="field">活動海報（PNG／JPEG／WebP／GIF，最大 5MB，可留空）
          <input ref="createPosterInput" type="file" accept="image/png,image/jpeg,image/webp,image/gif" :disabled="busy" @change="onCreatePoster" />
        </label>
        <p class="meta">{{ form.draft ? '會儲存為草稿，發布之後先會喺前台顯示。' : '新增嘅活動會即時喺前台開放報名。' }}</p>
        <button type="submit" class="btn block" :class="{ 'is-busy': busy }" :disabled="busy || createTimesInvalid">{{ busy ? '處理緊…' : '新增活動' }}</button>
      </form>
    </section>
    <Teleport to="body">
      <Transition name="modal-scale">
        <div v-if="modal" class="modal-overlay modal-transition" @click.self="!busy && (modal = null)">
        <div ref="modalCardRef" class="modal-card" role="alertdialog" aria-modal="true" aria-labelledby="events-modal-title">
          <template v-if="!busy">
            <h2 id="events-modal-title" style="margin:.1rem 0 .5rem;font-size:1.15rem">{{ modal.type === 'delete' ? '刪除活動？' : modal.type === 'archive' ? '歸檔活動？' : modal.type === 'draft' ? '設為草稿？' : '複製活動？' }}</h2>
            <p class="meta" style="margin:.2rem 0 1.2rem">
              <template v-if="modal.type === 'delete'">
                確定要刪除「{{ modal.event.title }}」？只有未有人報名嘅活動先刪到，刪除之後無法還原。
              </template>
              <template v-else-if="modal.type === 'archive'">
                將「{{ modal.event.title }}」歸檔？歸檔之後，呢個活動唔會再喺前台同管理員下拉選單出現，但所有報名紀錄會保留，隨時可以取消歸檔。
              </template>
              <template v-else-if="modal.type === 'draft'">
                將「{{ modal.event.title }}」設為草稿？設為草稿之後，呢個活動唔會再喺前台同管理員下拉選單出現，但所有報名紀錄會保留，隨時可以撳「發布」再開放報名。
              </template>
              <template v-else>
                將「{{ modal.event.title }}」複製成一個新活動？設定、地點、名額同海報都會一齊複製，名稱同時間可以喺下面改。
              </template>
            </p>
            <template v-if="modal.type === 'duplicate'">
              <label class="field">新活動名稱<input v-model="dup.title" type="text" required maxlength="200" /></label>
              <label class="field">新活動開始時間<input v-model="dup.startsAt" type="datetime-local" required @change="onDupStartsChange" /></label>
              <label class="field">新活動報名截止時間<input v-model="dup.closesAt" type="datetime-local" @input="dupClosesEdited = true" /> <span style="font-weight:400;color:var(--muted)">（預設同開始時間一樣；留空 = 直到活動開始）</span></label>
              <p v-if="dupTimesInvalid" class="alert err" style="margin:.4rem 0 0">❌ 報名截止時間唔可以遲過活動開始時間</p>
              <p v-if="draftEnabled" class="meta" style="margin:.2rem 0 0">複製出嚟嘅活動會先儲存為草稿，準備好之後撳「發布」先會喺前台顯示。</p>
              <p v-if="reminderEnabled" class="meta" style="margin:.2rem 0 0">複製出嚟嘅活動會沿用原本活動嘅提醒設定。</p>
            </template>
            <div style="display:flex;justify-content:flex-end;gap:.6rem">
              <button class="btn secondary" data-modal-cancel @click="modal = null">取消</button>
              <button v-if="modal.type === 'delete'" class="btn danger" @click="confirmModal">刪除</button>
              <button v-else-if="modal.type === 'archive'" class="btn" @click="confirmModal">歸檔</button>
              <button v-else-if="modal.type === 'draft'" class="btn" @click="confirmModal">設為草稿</button>
              <button v-else class="btn" :disabled="dupTimesInvalid" @click="confirmModal">複製</button>
            </div>
          </template>
          <template v-else>
            <h2 id="events-modal-title" style="margin:.1rem 0 .5rem;font-size:1.15rem">{{ modal.type === 'delete' ? '正在刪除活動…' : modal.type === 'archive' ? '正在歸檔活動…' : modal.type === 'draft' ? '正在設為草稿…' : '正在複製活動…' }}</h2>
            <p class="meta" style="margin:.2rem 0 1rem">「{{ modal.event.title }}」，請稍候，唔好關閉視窗。</p>
            <div class="progress-track" role="progressbar" aria-label="處理中"><div class="progress-bar" /></div>
          </template>
        </div>
        </div>
      </Transition>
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
.badge-draft { background: var(--bg); color: var(--muted); border: 1px solid var(--border); }
.badge-ended { background: var(--bg); color: var(--muted); border: 1px solid var(--border); }
/* Round "started" indicator: a green circular button with a pulsing ring. */
.live-ind { display: inline-flex; align-items: center; gap: .35rem; color: var(--ok); font-weight: 700; vertical-align: middle; }
.live-btn { display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; border-radius: 50%; background: #22c55e; color: #fff; font-size: .7rem; line-height: 1; animation: live-pulse 1.6s infinite; }
@keyframes live-pulse {
  0% { box-shadow: 0 0 0 0 rgba(34, 197, 94, .45); }
  70% { box-shadow: 0 0 0 8px rgba(34, 197, 94, 0); }
  100% { box-shadow: 0 0 0 0 rgba(34, 197, 94, 0); }
}
@media (prefers-reduced-motion: reduce) { .live-btn { animation: none; } }
</style>
