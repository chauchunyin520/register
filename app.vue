<template>
  <header class="site-header">
    <div class="inner">
      <NuxtLink to="/" class="logo"><span class="dot" />活動報名</NuxtLink>
      <nav>
        <NuxtLink to="/">活動列表</NuxtLink>
        <NuxtLink to="/checkin">工作人員簽到</NuxtLink>
      </nav>
    </div>
  </header>
  <NuxtPage />
  <footer class="site-footer">
    <div class="inner">免費活動報名系統 · Nuxt + Cloudflare Pages / D1 / KV</div>
  </footer>
</template>
