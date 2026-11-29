// inline.app 訂位雷達 — 輪詢 diner-network-api 可用性, 新時段 (>=min_people) 發 Discord
// 用法:
//   node radar.mjs            # 常駐 (radar_interval_sec 間隔)
//   RADAR_ONCE=1 node radar.mjs   # 只跑一輪 (測試)
//   DRY_RUN=1 node radar.mjs      # 只打 log, 不發 Discord
// 首次看到某目標 → 發一份「初始掃描」摘要 (不逐格刷屏); 之後只在出現新時段時發 🚨
import {
  loadConfig, logLine, tpeDate, flattenSlots, isTargetSlot, weekdayName,
  bookingUrl, paxDesc, slotKey, notify, readState, writeState,
} from './common.mjs';
import { ensureSession, callJSON, closeSession } from './session.mjs';

const API = 'https://diner-network-api.inline.app/diner-network/discover/bookable-timeslots';

const cfg = loadConfig();
const MIN = cfg.min_people ?? 2;
const WINDOW = cfg.window_days ?? 60;
const INTERVAL = (cfg.radar_interval_sec ?? 45) * 1000;
const ONCE = process.env.RADAR_ONCE === '1';

const DAY = { 0: '週日', 1: '週一', 2: '週二', 3: '週三', 4: '週四', 5: '週五', 6: '週六' };
function targetDescFrom(pref) {
  if (!pref) return '全部時段';
  return Object.entries(pref)
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .map(([d, h]) => `${DAY[d]}${h ? ` ${h}:00 起` : ' 全天'}`)
    .join(' + ');
}
const TDESC = targetDescFrom(cfg.target_slots);

const state = readState();

process.on('SIGINT', () => { logLine('SIGINT, exiting'); closeSession().finally(() => process.exit(0)); });

function targetKeys(k) {
  return state.known.filter((x) => x.split('|')[0] === k);
}

function sampleLines(t, slots, n) {
  return slots.slice(0, n)
    .map((s) => `- ${s.date} ${weekdayName(s.date)} ${s.time} (${paxDesc(s.pax)})`)
    .join('\n');
}

async function checkTarget(t) {
  const start = tpeDate(0);
  const end = tpeDate(WINDOW);
  const out = await callJSON(API, { branchId: t.branchId, startTime: start, endTime: end });
  if (!out.json || !Array.isArray(out.json.result)) {
    logLine(`[${t.id}] API 失敗: status=${out.status} ${out.text.slice(0, 120)}`);
    return false; // 本輪跳過, 下輪再試
  }
  const result = out.json.result;
  const minFor = t.min_people ?? MIN;
  const prefFor = t.all_slots ? null : (t.target_slots ?? cfg.target_slots);
  const descFor = targetDescFrom(prefFor);
  const slots = flattenSlots(result, minFor).filter((s) => isTargetSlot(s.date, s.time, cfg, prefFor));
  const cur = new Set(slots.map((s) => slotKey(t.branchId, s.date, s.time)));
  const prev = new Set(targetKeys(t.branchId));

  const newSlots = slots.filter((s) => !prev.has(slotKey(t.branchId, s.date, s.time)));
  const vanished = prev.size ? [...prev].filter((k) => !cur.has(k)) : [];

  // 更新 known: 該目標的舊 keys 換成當前 keys
  const other = state.known.filter((k) => k.split('|')[0] !== t.branchId);
  state.known = [...other, ...[...cur]];
  const firstSeeded = !state.seeded[t.id];
  state.seeded[t.id] = true;

  const url = bookingUrl(t.companyId, t.branchId);

  if (firstSeeded) {
    if (slots.length === 0) {
      await notify(`📡 ${t.name} 初始掃描 (${start}→${end}): 無 ≥${minFor} 人 + 目標時段(${descFor}) 的位子, 繼續盯`, { urgent: false });
    } else {
      const txt = `📡 ${t.name} 初始掃描: ${WINDOW} 天內共 ${slots.length} 個 ≥${minFor} 人 + 目標時段(${descFor})\n${sampleLines(t, slots, 5)}\n(還有 ${Math.max(0, slots.length - 5)} 個)\n${url}`;
      await notify(txt, { urgent: false });
    }
    logLine(`[${t.id}] 初始掃描 ${slots.length} 個目標時段 (≥${minFor} 人, ${descFor})`);
  } else {
    if (newSlots.length > 0) {
      if (newSlots.length > 200) {
        // 日曆大改版 → 只發摘要, 不逐格刷屏
        const txt = `🚨 ${t.name} 日曆更新: ${newSlots.length} 個新時段 ≥${minFor} 人 (${descFor})\n${sampleLines(t, newSlots, 8)}\n(還有 ${newSlots.length - 8} 個)\n${url}`;
        await notify(txt, { urgent: true });
      } else {
        const txt = `🚨 ${t.name} 新出現 ${newSlots.length} 個 ≥${minFor} 人 (${descFor}):\n${sampleLines(t, newSlots, 8)}${newSlots.length > 8 ? `\n(還有 ${newSlots.length - 8} 個)` : ''}\n${url}`;
        await notify(txt, { urgent: true });
      }
      logLine(`[${t.id}] 新目標時段 ${newSlots.length} 個 → 已發 Discord`);
    }
    if (vanished.length > 0) {
      // 依用戶要求: inline 位子消失不需通知 (可能已被訂走或幽靈位), 只留 log
      logLine(`[${t.id}] 消失時段 ${vanished.length} 個 (依設定不通知)`);
    }
  }
  writeState(state);
  return true;
}

async function cycle() {
  const t0 = Date.now();
  let fails = 0;
  for (const t of cfg.targets) {
    let ok = false;
    try { ok = await checkTarget(t); } catch (e) { logLine(`[${t.id}] error: ${String(e.message).slice(0, 120)}`); }
    if (!ok) fails++;
    await new Promise((r) => setTimeout(r, 300));
  }
  logLine(`round done in ${((Date.now() - t0) / 1000).toFixed(1)}s${fails ? ` (API 失敗 ${fails}/${cfg.targets.length})` : ''}`);
  return fails;
}

await ensureSession();
await cycle();
if (ONCE) { logLine('RADAR_ONCE=1, exit'); await closeSession(); process.exit(0); }

// 自排程 tick: 健康時用 BASE 間隔; 整輪「所有目標 API 都失敗」= PX/session 可能被打死 → 自動降頻保護, 恢復後自動回頻率
const BASE = INTERVAL;
const COOLDOWN = Math.max(BASE, 90 * 1000);
let allFailStreak = 0;

function schedule(delay) { setTimeout(tick, delay); }
async function tick() {
  let fails;
  try { fails = await cycle(); } catch (e) { logLine('cycle error', e.message); fails = cfg.targets.length; }
  if (fails >= cfg.targets.length) {
    allFailStreak++;
    const delay = allFailStreak >= 2 ? COOLDOWN : BASE * 2;
    logLine(`⚠ 整輪 API 全失敗 (連續 ${allFailStreak} 輪) → 降頻至 ${Math.round(delay / 1000)}s (PX/session 可能需重啟)`);
    schedule(delay);
  } else {
    if (allFailStreak) logLine(`API 恢復 → 回到 ${BASE / 1000}s 頻率`);
    allFailStreak = 0;
    schedule(BASE);
  }
}
schedule(BASE);
logLine(`radar running: ${cfg.targets.length} targets, every ${BASE / 1000}s (整輪失敗自動降頻), min ${MIN} pax, window ${WINDOW}d, 目標時段 ${TDESC}`);
