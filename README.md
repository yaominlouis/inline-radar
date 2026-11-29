# inline.app 訂位雷達 (monitoring radar)

監視 [inline.app](https://inline.app) 平台上指定分店的可訂時段，一出現符合條件的「**新**」時段就發 Discord 通知。
**只做「盯 + 提醒」——不訂位、不付款。**

目前監控 6 家分店：海底撈台茂店 + 島語（台北漢來 / 高雄漢神 / 桃園台茂 / 台中漢神洲際 / 台北大巨蛋）。
時段條件預設：週五 17:00 起 + 週六 + 週日、人數 ≥ 2（高雄店只看週末）。

## Tech stack

- **Runtime** — Node.js 18+（ES modules）
- **Browser automation** — [Playwright](https://playwright.dev) 1.45。預設以 `channel: 'chrome'` 驅動**系統安裝的 Google Chrome**；或設 `BROWSER=firefox` 改用 Playwright 附帶的 Firefox
- **Headful on a headless server** — Xvfb（virtual X server）+ `HEADED=1 DISPLAY=:99`；radar 預設 headless 即可跑
- **Data source** — `https://diner-network-api.inline.app/diner-network/discover/bookable-timeslots`。裸呼叫會 401，因此由 inline.app 頁面上下文帶 **PerimeterX session cookie** 發出
- **Anti-bot** — PerimeterX（PX），狀態化 / 指紋化，會對自動化瀏覽器 hard-deny。radar 內建兩層保護：session 失效自動刷新重試、整輪 API 全失敗自動降頻
- **Notify** — Discord webhook（Webhook URL 是 secret，放 `config.json`，**不進 git**）

## 檔案

| 檔案 | 作用 |
| --- | --- |
| `radar.mjs` | 主程式：輪詢各分店可用性，新目標時段發 Discord；自排程 + 失敗自動降頻 |
| `common.mjs` | 共用模組：讀 config、展開時段、星期/時段過濾、Discord 通知、state 讀寫 |
| `session.mjs` | Playwright 瀏覽器 session：維持 PX trust、`callJSON` 帶 cookie 發 API、PX「按住不放」自動嘗試解 |
| `config.example.json` | 設定範本（複製成 `config.json` 後填入自己的 secret） |
| `package.json` | 依賴（playwright） |

## 新環境安裝

> 本專案在此機的 `node_modules` 是指向別處的 symlink，**新環境請自行 `npm install`**。

```bash
# 1) 安裝依賴
npm install

# 2) 準備瀏覽器（二擇一）
#    (A) 預設：機器上裝好 Google Chrome 即可（session 用 channel:'chrome'）
#    (B) 或用 Playwright 的 Firefox（之後加 BROWSER=firefox 跑）：
npx playwright install firefox

# 3)（僅當 headless Linux 又要 headed 模式時）裝 Xvfb：
#    sudo apt-get install xvfb   &&   Xvfb :99 &

# 4) 建立設定檔
cp config.example.json config.json
#    編輯 config.json：填入自己的 Discord webhook_url（guest 僅「訂位」功能需要，monitoring 不用）
```

## 跑

```bash
node radar.mjs                       # 常駐，依 config.radar_interval_sec 輪詢
RADAR_ONCE=1 node radar.mjs          # 只跑一輪（測試）
DRY_RUN=1 node radar.mjs             # 只打 log、不發 Discord（乾跑）
BROWSER=firefox node radar.mjs       # 切 Firefox 引擎
HEADED=1 DISPLAY=:99 node radar.mjs  # headful（需 X server，如 Xvfb :99）
```

log 會印出每輪結果（`round done in …`），新時段時有 `🚨 … 新出現 N 個 … → 已發 Discord`，
並持續輸出 `radar running: 6 targets, every 20s (整輪失敗自動降頻), …`。

## 設定（config.json）

| 鍵 | 說明 |
| --- | --- |
| `targets[]` | 要監控的分店：`id` / `name` / `companyId` / `branchId`（inline.app 公開訂位頁的 id） |
| `min_people` | 只看 ≥ 此人数的時段（預設 2） |
| `window_days` | 往後看多少天（預設 60） |
| `radar_interval_sec` | 輪詢間隔秒數（預設 20） |
| `target_slots` | `{"週幾":最早小時}`，`0`=日…`6`=六；`0`=全天、未列出的星期幾=排除。例 `{"0":0,"5":17,"6":0}` = 週五 17:00 起 + 週六/週日全天 |
| `webhook_url` | Discord webhook（**secret，不進 git**） |
| `guest` | `{name, mobile}` — 僅「訂位」功能需要，monitoring 不使用 |

**單店覆蓋**：某分店要不同規則，就在那筆 target 上加 `target_slots`（例：高雄只看週末 `{"6":0,"0":0}`）
或 `min_people`、`all_slots: true`（該店不套時段過濾）。

## 安全 / 隱私

- `config.json`（webhook_url、guest PII）、`state.json`、`profile-*/`（browser session/cookie）、`*.png` 截圖、`*.log`
  **都已在 `.gitignore` 排除**——請勿手動加入 git。
- 本專案是**監控 / 提醒**工具，不執行任何訂位或付款動作。

## 本 repo 不含

本機目錄裡另有大量**實驗 / 訂位嘗試**腳本（`book*.mjs`、`probe*.mjs`、`pxdiag.mjs`、`pxsolve.mjs`、
`fxprobe.mjs`、`explore*.mjs`、`diag*.mjs`、…）與截圖。那些是用來探索 inline.app 訂位流程的產物，
**刻意不納入本 repo**——此 repo 只保留可用的監控雷達。
