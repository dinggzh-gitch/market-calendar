import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const EVENTS_PATH = path.join(ROOT, 'data', 'events.json');

function getBeijingNow() {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).formatToParts(now);

  const map = Object.fromEntries(parts.map(p => [p.type, p.value]));
  const hh = map.hour === '24' ? '00' : map.hour;
  return {
    dateStr: `${map.year}-${map.month}-${map.day}`,
    isoStr: `${map.year}-${map.month}-${map.day}T${hh}:${map.minute}:${map.second}+08:00`
  };
}

const { dateStr: TODAY_BJ, isoStr: NOW_BJ_ISO } = getBeijingNow();
const rawBefore = fs.readFileSync(EVENTS_PATH, 'utf8');
const data = JSON.parse(rawBefore);

const transitions = [];

for (const ev of data.events) {
  const effectiveEnd = ev.endDate || ev.date;
  if (effectiveEnd < TODAY_BJ && ev.status !== 'done') {
    const year = ev.date.slice(0, 4);
    const oldStatus = ev.status;
    const oldPeriod = ev.period;
    ev.status = 'done';
    if (!ev.period.endsWith('-past')) {
      ev.period = `${year}-past`;
    }
    transitions.push(`${ev.id} (${effectiveEnd}): ${oldStatus}/${oldPeriod} -> ${ev.status}/${ev.period}`);
  }
}

// Sort deterministically by date ascending, then id ascending
data.events.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
data.eventsCount = data.events.length;

// Check if semantic content changed (ignoring updatedAt)
const normalizedBefore = JSON.stringify({ ...JSON.parse(rawBefore), updatedAt: '' });
const normalizedAfter = JSON.stringify({ ...data, updatedAt: '' });
const changed = normalizedBefore !== normalizedAfter;

if (changed) {
  data.updatedAt = NOW_BJ_ISO;
  fs.writeFileSync(EVENTS_PATH, JSON.stringify(data, null, 2) + '\n', 'utf8');
  console.log(`🔄 维护完成（北京时间 ${TODAY_BJ}）：已更新 data/events.json`);
  if (transitions.length) {
    console.log(`   自动归档已过事件 (${transitions.length} 条):`);
    for (const t of transitions) console.log('   -', t);
  }
} else {
  console.log(`✓ 无需更新（北京时间 ${TODAY_BJ}）：所有事件状态与排序均为最新。`);
}

if (process.env.GITHUB_OUTPUT) {
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changed ? 'true' : 'false'}\n`, 'utf8');
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `bj_date=${TODAY_BJ}\n`, 'utf8');
}
