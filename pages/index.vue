<script setup lang="ts">
const { data: events } = await useFetch('/api/events')
</script>

<template>
  <main style="max-width:720px;margin:2rem auto;padding:0 1rem;font-family:system-ui">
    <h1>活動報名</h1>
    <p v-if="!events?.length">暫時未有開放報名的活動。</p>
    <article v-for="e in events" :key="e.id" style="border:1px solid #ddd;border-radius:8px;padding:1rem;margin:1rem 0">
      <h2 style="margin:0 0 .5rem">{{ e.title }}</h2>
      <p style="margin:.25rem 0">{{ e.starts_at }} · {{ e.location }}</p>
      <p style="margin:.25rem 0">剩餘名額：{{ e.seatsLeft }} / {{ e.capacity }}</p>
      <NuxtLink :to="`/events/${e.id}`">詳情及報名 →</NuxtLink>
    </article>
  </main>
</template>
