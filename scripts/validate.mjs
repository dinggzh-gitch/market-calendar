import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const EVENTS_PATH = path.join(ROOT, 'data', 'events.json');
const LIVE_PATH = path.join(ROOT, 'data', 'live_pulse.json');

const VALID_STATUS = new Set(['done', 'confirmed', 'habit', 'statutory']);
const VALID_CATEGORY = new Set(['macro', 'policy', 'tech', 'crypto', 'cycle']);
const VALID_TIER = new Set(['S', 'A']);
const VALID_MARKET = new Set(['A股', '美股', '加密']);
const PERIOD_REGEX = /^(20\d{2})-(past|dec|q[1-4])$/;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const errors = [];
const fail = (msg) => errors.push(msg);

function isValidDateStr(s) {
  if (typeof s !== 'string' || !DATE_REGEX.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

if (!fs.existsSync(EVENTS_PATH)) {
  console.error('❌ 缺少 data/events.json');
  process.exit(1);
}

let data;
try {
  data = JSON.parse(fs.readFileSync(EVENTS_PATH, 'utf8'));
} catch (err) {
  console.error('❌ data/events.json JSON 解析失败:', err.message);
  process.exit(1);
}

if (typeof data !== 'object' || data === null) {
  fail('根对象必须是 JSON Object');
} else {
  if (!Array.isArray(data.events) || data.events.length === 0) {
    fail('events 必须是非空数组');
  } else {
    if (data.eventsCount !== data.events.length) {
      fail(`eventsCount (${data.eventsCount}) 与实际 events.length (${data.events.length}) 不一致`);
    }

    const seenIds = new Set();
    const requiredStrings = ['id', 'date', 'dateDisplay', 'period', 'status', 'category', 'tier', 'title', 'summary', 'facts', 'mapping', 'playbook', 'ambush'];

    data.events.forEach((ev, idx) => {
      const tag = `events[${idx}] (${ev?.id || '无id'})`;
      if (!ev || typeof ev !== 'object') {
        fail(`${tag}: 必须是对象`);
        return;
      }

      for (const field of requiredStrings) {
        if (typeof ev[field] !== 'string' || !ev[field].trim()) {
          fail(`${tag}: 缺少必填字符串字段 "${field}"`);
        }
      }

      if (ev.id) {
        if (seenIds.has(ev.id)) fail(`${tag}: id 重复 ("${ev.id}")`);
        seenIds.add(ev.id);
      }

      if (!isValidDateStr(ev.date)) {
        fail(`${tag}: date "${ev.date}" 不是合法的 YYYY-MM-DD 日期`);
      }

      if (ev.endDate !== undefined && !isValidDateStr(ev.endDate)) {
        fail(`${tag}: endDate "${ev.endDate}" 不是合法的 YYYY-MM-DD 日期`);
      }

      if (!PERIOD_REGEX.test(ev.period || '')) {
        fail(`${tag}: period "${ev.period}" 格式无效（应为 YYYY-past / YYYY-dec / YYYY-q1..q4）`);
      }

      if (!VALID_STATUS.has(ev.status)) {
        fail(`${tag}: status "${ev.status}" 非法（允许：done/confirmed/habit/statutory）`);
      }

      if (!VALID_CATEGORY.has(ev.category)) {
        fail(`${tag}: category "${ev.category}" 非法（允许：macro/policy/tech/crypto/cycle）`);
      }

      if (!VALID_TIER.has(ev.tier)) {
        fail(`${tag}: tier "${ev.tier}" 非法（允许：S/A）`);
      }

      if (!Array.isArray(ev.markets) || ev.markets.length === 0 || ev.markets.some(m => !VALID_MARKET.has(m))) {
        fail(`${tag}: markets 必须是非空数组且仅包含 A股/美股/加密`);
      }

      if (!Array.isArray(ev.prompts) || ev.prompts.length === 0 || ev.prompts.some(p => typeof p !== 'string' || !p.trim())) {
        fail(`${tag}: prompts 必须是非空字符串数组`);
      }
    });
  }

  if (!Array.isArray(data.monthlyMatrix) || data.monthlyMatrix.length !== 12) {
    fail(`monthlyMatrix 必须包含 12 个月的数据（当前 ${data.monthlyMatrix?.length ?? 0}）`);
  } else {
    data.monthlyMatrix.forEach((m, idx) => {
      for (const k of ['m', 'tag', 'hot', 'risk', 'tip']) {
        if (typeof m?.[k] !== 'string' || !m[k].trim()) {
          fail(`monthlyMatrix[${idx}]: 缺少字段 "${k}"`);
        }
      }
    });
  }
}

if (fs.existsSync(LIVE_PATH)) {
  try {
    const live = JSON.parse(fs.readFileSync(LIVE_PATH, 'utf8'));
    if (typeof live !== 'object' || !live.updatedAt) {
      fail('data/live_pulse.json 缺少 updatedAt 字段');
    }
  } catch (err) {
    fail(`data/live_pulse.json JSON 解析失败: ${err.message}`);
  }
}

if (errors.length > 0) {
  console.error(`❌ 数据校验失败（共 ${errors.length} 处错误）：`);
  for (const e of errors) console.error('  -', e);
  process.exit(1);
}

console.log(`✅ 校验通过：${data.events.length} 条事件 + ${data.monthlyMatrix.length} 个月度规律格式完全合法。`);
