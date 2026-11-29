// inline.app 瀏覽器 session — 維持 PX trust (cookie 在 .inline.app)
// radar 與 book 共用: 開 inline.app 主頁 → PX SDK 自己續期 token → 用頁面上下文發 API
// HEADED=1 + DISPLAY=:99 (Xvfb) 可跑 headed 模式 (較不容易被 challenge)
import { chromium, firefox } from 'playwright';
import path from 'path';
import { ROOT, logLine } from './common.mjs';

// BROWSER=firefox → 用 Firefox 引擎 (inline.app 訂位頁對 Chrome 是 PerimeterX 硬擋, Firefox 可過)
// 預設 chromium+chrome (radar 讀 API 走 Chrome 没问题, 維持原樣)
const USE_FIREFOX = process.env.BROWSER === 'firefox';

// PROFILE_NAME 可換 (radar 用預設, book 用 PROFILE_NAME=book 避免 profile lock 衝突)
const PROFILE = path.join(ROOT, `profile-${process.env.PROFILE_NAME || 'inline'}`);
const HOME = 'https://inline.app/zh';

let browser = null;
let ctx = null;
let page = null;

export function getPage() { return page; }

// challenge 可能在 iframe 內 (PX 常見) — 跨 frame 搜尋
function allFrames(p) { return p.frames(); }

async function pxBlocked(p) {
  for (const fr of allFrames(p)) {
    try { if ((await fr.locator('text=/按住不放|按壓不放|確認您是人類/').count()) > 0) return true; } catch { /* 跨源 frame */ }
  }
  return false;
}

async function findHoldTarget(p) {
  // (1) 可直接取得的「按住不放」按鈕 (main / 同源 frame)
  for (const fr of allFrames(p)) {
    try {
      const btn = fr.getByRole('button', { name: /按住不放/ });
      if ((await btn.count()) > 0) return { via: 'button', loc: btn.first() };
      const exact = fr.getByText('按住不放', { exact: true });
      if ((await exact.count()) > 0) return { via: 'button-text', loc: exact.first() };
    } catch { /* 跨源 frame */ }
  }
  // (2) 可讀的描述文字 (按鈕就在它正下方 ~70px)
  for (const fr of allFrames(p)) {
    try {
      const t = fr.getByText(/確認您是人類|按壓不放|按住不放/);
      if ((await t.count()) > 0) return { via: 'text', loc: t.first() };
    } catch { /* 跨源 frame */ }
  }
  // (3) 只能對 challenge iframe 框按
  return { via: 'iframe', loc: null };
}

export async function solveHold(p = page) {
  // PX 長按驗證。可能呈現為: (A) main-frame modal 的可點按鈕, (B) 跨源 px-cloud iframe。
  // 靜止長按易被判機器人 → 弧形接近 + 長按中微抖動。
  if (process.env.DEBUG_HOLD === '1') {
    logLine('frames:', JSON.stringify(allFrames(p).map((f) => f.url())));
    const dims = await p.evaluate(() =>
      [...document.querySelectorAll('iframe')].map((e) => {
        const r = e.getBoundingClientRect();
        return { w: r.width | 0, h: r.height | 0, x: r.x | 0, y: r.y | 0, src: (e.src || '').slice(0, 44) };
      })).catch(() => []);
    logLine('iframes:', JSON.stringify(dims));
  }
  for (let tries = 0; tries < 6; tries++) {
    if (!(await pxBlocked(p))) return true; // 已無 challenge
    let cx = null, cy = null, via = '?';
    const tgt = await findHoldTarget(p);
    if (tgt.loc) {
      const box = await tgt.loc.boundingBox().catch(() => null); // 相對於主頁 viewport
      if (box && box.width > 0) {
        cx = box.x + box.width / 2;
        cy = tgt.via === 'text' ? box.y + box.height + (35 + tries * 25) : box.y + box.height / 2;
        via = tgt.via;
      }
    }
    if (cx == null) {
      // 跨源 challenge iframe: 挑最大者, px-cloud 優先; 門檻放低
      const ib = await p.evaluate(() => {
        let best = null;
        for (const e of document.querySelectorAll('iframe')) {
          const r = e.getBoundingClientRect();
          if (r.width < 40 || r.height < 40) continue;
          const a = r.width * r.height;
          const boost = /px-cloud|pxcdn|perimeterx/.test(e.src || '') ? 1e6 : 1;
          if (!best || a * boost > best.a) best = { x: r.x, y: r.y, w: r.width, h: r.height, a: a * boost };
        }
        return best;
      }).catch(() => null);
      if (ib) { cx = ib.x + ib.w / 2; cy = ib.y + ib.h * Math.min(0.60 + tries * 0.06, 0.95); via = 'iframe-box'; }
    }
    if (cx == null) { logLine('hold: 找不到按鈕/文字/iframe → 重試'); await p.waitForTimeout(1500); continue; }
    logLine(`PX hold → 長按 (try ${tries + 1}/6) via ${via} @(${cx | 0},${cy | 0})`);
    await p.mouse.move(cx - 60, cy - 40, { steps: 10 });
    await p.waitForTimeout(250 + Math.random() * 300);
    await p.mouse.move(cx, cy, { steps: 14 });
    await p.waitForTimeout(400 + Math.random() * 500);
    await p.mouse.down();
    for (let s = 0; s < 60; s++) {
      await p.mouse.move(cx + (Math.random() * 10 - 5), cy + (Math.random() * 10 - 5), { steps: 2 });
      await p.waitForTimeout(90);
    }
    await p.mouse.up();
    await p.waitForTimeout(5000);
    if (!(await pxBlocked(p))) { logLine('PX hold → 通過'); return true; }
    await p.waitForTimeout(1500 + Math.random() * 1000);
  }
  return !(await pxBlocked(p));
}

async function loadHome() {
  await page.goto(HOME, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(5000); // 讓 PX SDK 跑起來
  await solveHold();
  // 人類化: 慢慢捲動行銷頁拉高 trust score, 再回到頂端
  for (let i = 0; i < 4; i++) {
    await page.mouse.wheel(0, 550);
    await page.waitForTimeout(650 + Math.random() * 500);
  }
  await page.mouse.wheel(0, -4000);
  await page.waitForTimeout(1500);
}

export async function ensureSession() {
  if (page && !page.isClosed()) return;
  const headless = process.env.HEADED !== '1';
  const engine = USE_FIREFOX ? firefox : chromium;
  logLine(`launching ${USE_FIREFOX ? 'firefox' : 'chrome'} (headless=${headless}, profile=${path.basename(PROFILE)})`);
  ctx = await engine.launchPersistentContext(PROFILE, {
    headless,
    locale: 'zh-TW',
    viewport: { width: 1400, height: 900 },
    args: USE_FIREFOX ? ['--no-first-run'] : ['--disable-blink-features=AutomationControlled'],
    ...(USE_FIREFOX ? {} : { channel: 'chrome' }),
  });
  browser = ctx;
  page = ctx.pages()[0] || (await ctx.newPage());
  page.on('pageerror', (e) => logLine('pageerror:', String(e).slice(0, 120)));
  if (!USE_FIREFOX) {
    await loadHome();
    const cs = await ctx.cookies('https://inline.app');
    logLine('inline.app cookies:', cs.map((c) => c.name).join(','));
  } else {
    // Firefox: inline.app 行銷頁可能沒有 PX challenge, 直接過 (radar 走 API, book 直接開訂位頁)
    await page.goto(HOME, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch((e) => logLine('home', e.message));
    await page.waitForTimeout(4000);
  }
}

/**
 * 在頁面上下文中發 request (帶 .inline.app 的 PX cookie)
 * @returns {{status:number, json:any|null, text:string}}
 */
export async function callJSON(url, body, { retries = 2 } = {}) {
  await ensureSession();
  let last;
  for (let i = 0; i <= retries; i++) {
    const out = await page.evaluate(async ({ url, body }) => {
      try {
        const r = await fetch(url, {
          method: body ? 'POST' : 'GET',
          headers: body ? { 'Content-Type': 'application/json' } : {},
          body: body ? JSON.stringify(body) : undefined,
        });
        const text = await r.text();
        return { status: r.status, text };
      } catch (e) {
        return { status: 0, text: String(e) };
      }
    }, { url, body });
    last = out;
    const looksBlocked = out.status === 401 || out.status === 0 || /按壓不放|captcha/i.test(out.text.slice(0, 300));
    if (!looksBlocked) {
      let json = null;
      try { json = JSON.parse(out.text); } catch { /* 非 JSON */ }
      return { status: out.status, json, text: out.text };
    }
    if (i < retries) {
      logLine(`session 失效 (status ${out.status}) → 刷新頁面重試 (${i + 1}/${retries})`);
      await loadHome().catch((e) => logLine('reload fail:', e.message));
    }
  }
  return { status: last.status, json: null, text: last.text };
}

/**
 * 在現有 session 上開一個頁面 (book 用), 遇到 PX 長按自動嘗試解
 * @returns {Promise<import('playwright').Page>}
 */
export async function openUrl(url) {
  await ensureSession();
  const p = ctx.pages()[0] || (await ctx.newPage());
  await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await p.waitForTimeout(6000);
  await solveHold(p);
  await p.waitForTimeout(2000);
  return p;
}

export async function isBlocked(p) {
  return pxBlocked(p);
}

/**
 * 開訂位頁 (PX 較嚴格): 過不了就 cool-down 重試, 不重啟整個 profile
 */
export async function openBooking(url, { maxTries = 5 } = {}) {
  await ensureSession();
  const p = ctx.pages()[0] || (await ctx.newPage());
  for (let attempt = 1; attempt <= maxTries; attempt++) {
    await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
    await p.waitForTimeout(6000);
    await solveHold(p);
    await p.waitForTimeout(2500);
    if (!(await isBlocked(p))) {
      logLine(`openBooking: PX 通過 (attempt ${attempt}/${maxTries})`);
      return p;
    }
    logLine(`openBooking: attempt ${attempt}/${maxTries} 仍被擋 → cool-down`);
    await p.goto(HOME, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
    await p.waitForTimeout(12000 + attempt * 6000);
  }
  throw new Error('openBooking: PX 持續攔截 — 等幾分鐘或換時段再試');
}

export async function closeSession() {
  const b = browser;
  browser = ctx = page = null;
  if (!b) return;
  // playwright 的 browser 是 driver 的子程序, process 結束時會被帶走; 給 close 8s 上限避免卡死
  await Promise.race([
    b.close().catch(() => {}),
    new Promise((r) => setTimeout(r, 8000)),
  ]);
}
