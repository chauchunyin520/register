# 活動報名系統 — Nuxt + Cloudflare Pages / Workers / D1 / KV

免費活動、報名表只問電郵、QR code 簽到。

## 分工
- **Pages**：Nuxt 前端 + 部署（preset `cloudflare-pages`，輸出目錄 `dist`）
- **Workers**（Nuxt server API）：報名、名額、候補、簽到邏輯
- **D1**（綁定名 `DB`）：`events`、`registrations` 兩張表，見 `migrations/0001_init.sql`
- **KV**（綁定名 `KV`）：活動列表 60 秒快取；之後可放後台 session
- **R2**：未啟用，海報/附件需要時在 `wrangler.toml` 取消註解即可

## 關鍵設計
- 名額在 D1 內用條件式 INSERT 原子執行，滿額自動落 `waitlisted`，不會超賣；KV 絕不用來數名額
- 同一電郵同一活動只能報名一次（UNIQUE），重複報名會回傳原本的 QR code
- QR code 內容 = `registrationId + HMAC 簽名`，不含電郵等個人資料；重複掃描會提示已簽到
- 取消報名後，最早的候補者自動補上

## 本地開發
```bash
npm install
cp .dev.vars.example .dev.vars   # 改入面兩個 secret
npm run db:local                  # 套用 migration 到本地 D1（.wrangler/state/）
npm run dev                       # 日常開發（Nuxt dev server）
# 要完整測試 Pages/Workers runtime：
npm run build && npm run preview
```

## 部署到 Cloudflare Pages
```bash
npx wrangler d1 create event-db        # 將 database_id 貼入 wrangler.toml
npx wrangler kv namespace create event-kv  # 將 id 貼入 wrangler.toml
npm run db:remote
```
然後在 Cloudflare Dashboard：Workers & Pages → Create → Pages → Connect to Git，
Framework preset 選 Nuxt.js、Build command `npm run build`、Output `dist`，
並在 Settings 綁好 D1 / KV bindings，再加環境變數：
`NUXT_CHECKIN_SECRET`、`NUXT_ADMIN_TOKEN`（同選填的 Resend 兩個）。

## API 一覽
- `GET  /api/events` — 公開活動列表連剩餘名額
- `POST /api/events/:id/register` — body `{ email }`，回傳狀態 + QR token
- `POST /api/registrations/:id/cancel` — body `{ token }`，取消並自動補候補
- `POST /api/checkin` — header `x-admin-token`，body `{ token }`
- `GET  /api/admin/registrations?eventId=&format=csv` — header `x-admin-token`，名單 / CSV 匯出

## 未做（下一版）
- 確認電郵：程式已預留 Resend hook（register API 入面 TODO），填 API key 即可啟用
- 相機掃 QR：簽到頁目前支援貼上/掃描器輸入，加 `html5-qrcode` 即可用手機鏡頭
- 後台畫面：目前用 admin token + API，之後可加登入頁（session 放 KV）
