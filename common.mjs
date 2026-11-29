// inline.app 訂位機器人 — 共用模組 (config / 可用性 API / 通知 / state)
// 可用性來源: diner-network-api.inline.app (非 PX 保護, 純 curl 可用)
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = __dirname;

export function loadConfig() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
}

export function logLine(...a) {
  console.log(new Date().toISOString().slice(11, 19), ...a);
}

// 台北日期 (YYYY-MM-DD), 可加 offset 天
export function tpeDate(offsetDays = 0) {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(d);
}

const API = 'https://diner-network-api.inline.app/diner-network/discover/bookable-timeslots';

/**
 * 取 branch 在 [startTime, endTime] (YYYY-MM-DD) 的可訂時段
 * @returns {Array<{date, status, times: {HH:MM: number[]}}>}
 */
export async function bookableTimeslots(branchId, startTime, endTime) {
  const res = await fetch(API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ branchId, startTime, endTime }),
  });
  const status = res.status;
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* PX captcha 或非 JSON */ }
  if (!json || !Array.isArray(json.result)) {
    throw new Error(`bookable-timeslots HTTP ${status}: ${text.slice(0, 140)}`);
  }
  return json.result;
}

/**
 * 展開成 [{date, time, pax}] — 只留 party size >= minPeople 的時段
 */
export function flattenSlots(result, minPeople) {
  const out = [];
  for (const day of result) {
    if (!day || !day.times) continue;
    for (const [time, paxRaw] of Object.entries(day.times)) {
      const sizes = (Array.isArray(paxRaw) ? paxRaw : [paxRaw])
        .filter((n) => typeof n === 'number' && n >= minPeople);
      if (sizes.length) out.push({ date: day.date, time, pax: sizes.sort((a, b) => a - b) });
    }
  }
  return out.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
}

export function bookingUrl(companyId, branchId) {
  return `https://inline.app/booking/${companyId}/${branchId}`;
}

/**
 * 目標時段過濾器 — 只保留 config.target_slots 指定的星期幾 + 時段
 *   target_slots: { "<週幾 0=日..6=六>": 最早小時 }  (0 = 全天, 未列出的星期幾 = 排除)
 *   例: { "0":0, "5":17, "6":0 } = 週五晚(17:00+) + 週六/週日全天
 * 未設定 target_slots 時回傳 true (全部).
 */
export function isTargetSlot(dateStr, timeStr, cfg = loadConfig(), prefOverride = null) {
  const pref = prefOverride !== null ? prefOverride : (cfg && cfg.target_slots);
  if (!pref) return true;
  const [y, m, d] = String(dateStr).split('-').map(Number);
  if (!y || !m || !d) return false;
  const dow = String(new Date(Date.UTC(y, m - 1, d)).getUTCDay()); // 0=Sun..6=Sat (與時區無關)
  const minHour = pref[dow];
  if (minHour == null) return false;
  const hour = parseInt(String(timeStr || '00:00').split(':')[0], 10);
  return hour >= minHour;
}

/** "2026-12-05" → "週六" (0=日..6=六, 與時區無關) */
export function weekdayName(dateStr) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  if (!y || !m || !d) return '';
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return ['週日', '週一', '週二', '週三', '週四', '週五', '週六'][dow];
}

/** "2–8 人" / "5 或 6 人" */
export function paxDesc(pax) {
  if (pax.length === 1) return `${pax[0]} 人`;
  if (pax[0] === 2 && pax[pax.length - 1] === pax.length + 1) return `2–${pax[pax.length - 1]} 人`;
  return pax.join('/') + ' 人';
}

export function slotKey(branchId, date, time) {
  return `${branchId}|${date}|${time}`;
}

export async function notify(text, { urgent = false, cfg = loadConfig() } = {}) {
  if (process.env.DRY_RUN === '1') {
    logLine(`[DRY-RUN] ${urgent ? '🚨 ' : ''}${text}`);
    return;
  }
  if (!cfg.webhook_url) { logLine('no webhook_url, skip notify'); return; }
  const body = {
    username: 'island-bot',
    content: (urgent ? '🚨 ' : '') + text,
    ...(urgent ? { tts: true } : {}),
  };
  try {
    const res = await fetch(cfg.webhook_url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) logLine('notify failed', res.status, (await res.text()).slice(0, 200));
  } catch (e) {
    logLine('notify error', e.message);
  }
}

export function readState() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'state.json'), 'utf8'));
  } catch {
    return { known: [], seeded: {}, vanishedNotified: [], booking: null };
  }
}

export function writeState(s) {
  fs.writeFileSync(path.join(ROOT, 'state.json'), JSON.stringify(s, null, 2));
}
