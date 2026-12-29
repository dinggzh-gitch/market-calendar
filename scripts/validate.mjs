import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const EVENTS_PATH = path.join(ROOT, 'data', 'events.json');
const LIVE_PATH = path.join(ROOT, 'data', 'live_pulse.json');
const NOTES_PATH = path.join(ROOT, 'data', 'shared_notes.json');
const TAXONOMY_PATH = path.join(ROOT, 'data', 'news_taxonomy.json');
const ARCHIVE_PATH = path.join(ROOT, 'data', 'news_archive.json');
const CYCLES_PATH = path.join(ROOT, 'data', 'cycles_radar.json');
const DESK_PATH = path.join(ROOT, 'data', 'a_share_desk.json');

const VALID_STATUS = new Set(['done', 'confirmed', 'habit', 'statutory']);
const VALID_CATEGORY = new Set(['macro', 'policy', 'tech', 'crypto', 'cycle']);
const VALID_TIER = new Set(['S', 'A']);
const VALID_MARKET = new Set(['A股', '美股', '加密']);
const VALID_DIRECTION = new Set(['利好催化', '利空承压', '分化博弈', '中性观察']);
const VALID_SCRIPT_HIT = new Set(['超预期走强', '符合预期兑现', '买预期卖事实', '不及预期走弱']);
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

function checkNonEmptyStr(val, pathLabel) {
  if (typeof val !== 'string' || !val.trim()) fail(`${pathLabel} 必须是非空字符串`);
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

const seenIds = new Set();

if (!Array.isArray(data?.events) || data.events.length === 0) {
  fail('events 必须是非空数组');
} else {
  if (data.eventsCount !== data.events.length) {
    fail(`eventsCount (${data.eventsCount}) 与实际 events.length (${data.events.length}) 不一致`);
  }

  const requiredStrings = ['id', 'date', 'dateDisplay', 'period', 'status', 'category', 'tier', 'title', 'summary', 'objective', 'macroView', 'techView'];

  data.events.forEach((ev, idx) => {
    const tag = `events[${idx}] (${ev?.id || '无id'})`;
    if (!ev || typeof ev !== 'object') {
      fail(`${tag}: 必须是对象`);
      return;
    }

    for (const field of requiredStrings) {
      checkNonEmptyStr(ev[field], `${tag}.${field}`);
    }

    if (ev.id) {
      if (seenIds.has(ev.id)) fail(`${tag}: id 重复 ("${ev.id}")`);
      seenIds.add(ev.id);
    }

    if (!isValidDateStr(ev.date)) fail(`${tag}: date "${ev.date}" 非法`);
    if (ev.endDate !== undefined && !isValidDateStr(ev.endDate)) fail(`${tag}: endDate "${ev.endDate}" 非法`);
    if (!PERIOD_REGEX.test(ev.period || '')) fail(`${tag}: period "${ev.period}" 格式无效`);
    if (!VALID_STATUS.has(ev.status)) fail(`${tag}: status "${ev.status}" 非法`);
    if (!VALID_CATEGORY.has(ev.category)) fail(`${tag}: category "${ev.category}" 非法`);
    if (!VALID_TIER.has(ev.tier)) fail(`${tag}: tier "${ev.tier}" 非法`);

    if (!Array.isArray(ev.markets) || ev.markets.length === 0 || ev.markets.some(m => !VALID_MARKET.has(m))) {
      fail(`${tag}: markets 必须是非空数组且仅包含 A股/美股/加密`);
    }

    if (!ev.capitalFlow || typeof ev.capitalFlow !== 'object') {
      fail(`${tag}: 缺少 capitalFlow 对象`);
    } else {
      for (const k of ['direction', 'aShare', 'usStock', 'crypto']) checkNonEmptyStr(ev.capitalFlow[k], `${tag}.capitalFlow.${k}`);
    }

    if (!ev.scenarios || typeof ev.scenarios !== 'object') {
      fail(`${tag}: 缺少 scenarios 对象`);
    } else {
      for (const k of ['bull', 'base', 'bear']) checkNonEmptyStr(ev.scenarios[k], `${tag}.scenarios.${k}`);
    }

    if (!ev.impactTargets || typeof ev.impactTargets !== 'object') {
      fail(`${tag}: 缺少 impactTargets 对象`);
    } else {
      if (!Array.isArray(ev.impactTargets.sectors) || !ev.impactTargets.sectors.length) fail(`${tag}.impactTargets.sectors 必须是非空数组`);
      if (!Array.isArray(ev.impactTargets.themes) || !ev.impactTargets.themes.length) fail(`${tag}.impactTargets.themes 必须是非空数组`);
      checkNonEmptyStr(ev.impactTargets.stocks, `${tag}.impactTargets.stocks`);
    }

    if (!ev.actionPlan || typeof ev.actionPlan !== 'object') {
      fail(`${tag}: 缺少 actionPlan 对象`);
    } else {
      for (const k of ['watch', 'ambush', 'entry', 'exit']) checkNonEmptyStr(ev.actionPlan[k], `${tag}.actionPlan.${k}`);
    }

    const pm = ev.postmortem;
    if (pm !== undefined) {
      if (!pm || typeof pm !== 'object' || Array.isArray(pm)) {
        fail(`${tag}.postmortem 必须是对象`);
      } else {
        if (!VALID_SCRIPT_HIT.has(pm.scriptHit)) fail(`${tag}.postmortem.scriptHit 非法`);
        for (const field of ['outcome', 'marketReaction', 'takeaway']) {
          checkNonEmptyStr(pm[field], `${tag}.postmortem.${field}`);
        }
        if (pm.sources !== undefined && (!Array.isArray(pm.sources) ||
            pm.sources.some(s => !s || typeof s.title !== 'string' || !s.title.trim() ||
              typeof s.url !== 'string' || !/^https:\/\/[^\s]+$/.test(s.url)))) {
          fail(`${tag}.postmortem.sources 资料来源非法`);
        }
        if (pm.moves !== undefined && (!Array.isArray(pm.moves) || pm.moves.length !== 3 ||
            pm.moves.some(m => !m || typeof m.name !== 'string' || !m.name.trim() ||
              !isValidDateStr(m.date) || !isValidDateStr(m.end) || m.end <= m.date ||
              !Number.isFinite(m.dayPct) || !Number.isFinite(m.threeDayPct)))) {
          fail(`${tag}.postmortem.moves 跨市场数据非法`);
        }
      }
    } else if (ev.status === 'done') {
      // Automatic date rollover can precede the close of the review window.
      if (process.argv.includes('--require-postmortems')) fail(`${tag}: 缺少事后复盘`);
      else console.warn(`${tag}: 待补复盘`);
    }

    if (!Array.isArray(ev.prompts) || ev.prompts.length === 0 || ev.prompts.some(p => typeof p !== 'string' || !p.trim())) {
      fail(`${tag}: prompts 必须是非空字符串数组`);
    }
  });
}

if (!Array.isArray(data?.monthlyMatrix) || data.monthlyMatrix.length !== 12) {
  fail('monthlyMatrix 必须包含 12 个月的数据');
}

// Validate news_taxonomy.json
let taxonomyCount = 0;
if (!fs.existsSync(TAXONOMY_PATH)) {
  fail('缺少 data/news_taxonomy.json');
} else {
  try {
    const tax = JSON.parse(fs.readFileSync(TAXONOMY_PATH, 'utf8'));
    if (!Array.isArray(tax?.themes) || tax.themes.length < 20) {
      fail('news_taxonomy.json 的 themes 数量不得少于 20 条');
    } else {
      taxonomyCount = tax.themes.length;
      const seenTaxIds = new Set();
      tax.themes.forEach((t, i) => {
        const tag = `news_taxonomy.themes[${i}] (${t?.id || '无id'})`;
        checkNonEmptyStr(t?.id, `${tag}.id`);
        checkNonEmptyStr(t?.name, `${tag}.name`);
        if (t?.id) {
          if (seenTaxIds.has(t.id)) fail(`${tag}: id 重复`);
          seenTaxIds.add(t.id);
        }
        if (!Array.isArray(t?.markets) || !t.markets.length || t.markets.some(m => !VALID_MARKET.has(m))) {
          fail(`${tag}: markets 非法`);
        }
        if (!Array.isArray(t?.keywords) || !t.keywords.length) fail(`${tag}: keywords 必须是非空数组`);
        if (!Array.isArray(t?.concepts) || !t.concepts.length) fail(`${tag}: concepts 必须是非空数组`);
        if (!t?.targets || !Array.isArray(t.targets.aShare) || !Array.isArray(t.targets.usStock) || !Array.isArray(t.targets.crypto)) {
          fail(`${tag}: targets 必须包含 aShare/usStock/crypto 数组`);
        }
        if (!t?.analysis || typeof t.analysis !== 'object') {
          fail(`${tag}: 缺少 analysis 对象`);
        } else {
          for (const k of ['bull', 'bear', 'mixed', 'neutral']) checkNonEmptyStr(t.analysis[k], `${tag}.analysis.${k}`);
        }
      });
    }
  } catch (err) {
    fail(`news_taxonomy.json 解析失败: ${err.message}`);
  }
}

function validateImpact(impact, label) {
  if (!impact) return;
  if (typeof impact !== 'object') { fail(`${label}.impact 必须是对象`); return; }
  if (typeof impact.matched !== 'boolean') fail(`${label}.impact.matched 必须是布尔值`);
  if (!VALID_DIRECTION.has(impact.direction)) fail(`${label}.impact.direction "${impact.direction}" 非法`);
  if (!Array.isArray(impact.markets) || impact.markets.some(m => !VALID_MARKET.has(m))) fail(`${label}.impact.markets 非法`);
  if (!Array.isArray(impact.themes) || !Array.isArray(impact.concepts)) fail(`${label}.impact.themes/concepts 必须是数组`);
  if (!impact.targets || !Array.isArray(impact.targets.aShare) || !Array.isArray(impact.targets.usStock) || !Array.isArray(impact.targets.crypto)) {
    fail(`${label}.impact.targets 结构非法`);
  }
  if (!Array.isArray(impact.relatedEventIds)) {
    fail(`${label}.impact.relatedEventIds 必须是数组`);
  } else {
    for (const eid of impact.relatedEventIds) {
      if (!seenIds.has(eid)) fail(`${label}.impact.relatedEventIds 包含不存在的事件 ID "${eid}"`);
    }
  }
  if (impact.matched === false && (impact.themes.length > 0 || (impact.analysis && impact.analysis.trim()))) {
    fail(`${label}.impact.matched=false 时不得强行填充 themes 或 analysis`);
  }
}

for (const [label, filePath] of [['live_pulse.json', LIVE_PATH], ['shared_notes.json', NOTES_PATH]]) {
  if (fs.existsSync(filePath)) {
    try {
      const obj = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (!obj || typeof obj !== 'object') fail(`${label} 必须是 JSON 对象`);
      if (label === 'live_pulse.json') {
        if (obj.schemaVersion !== 2) fail(`live_pulse.json schemaVersion 必须保持为 2`);
        if (obj.markets?.cnTurnover !== undefined) {
          const tv = obj.markets.cnTurnover;
          if (!tv || typeof tv !== 'object' || !Number.isFinite(tv.price) || tv.price <= 0 || typeof tv.label !== 'string' || !tv.label.trim()) {
            fail('live_pulse.markets.cnTurnover 结构非法');
          }
        }
        if (obj.dailyBrief !== undefined) {
          const db = obj.dailyBrief;
          if (!db || typeof db !== 'object') {
            fail('live_pulse.dailyBrief 必须是对象');
          } else {
            for (const k of ['date', 'regime', 'waterline', 'monthlyAlert']) {
              checkNonEmptyStr(db[k], `live_pulse.dailyBrief.${k}`);
            }
            if (!Array.isArray(db.hotThemes)) fail('live_pulse.dailyBrief.hotThemes 必须是数组');
            if (!Array.isArray(db.next7dEvents)) fail('live_pulse.dailyBrief.next7dEvents 必须是数组');
          }
        }
        if (Array.isArray(obj.cnFlash)) {
          obj.cnFlash.forEach((it, idx) => validateImpact(it?.impact, `live_pulse.cnFlash[${idx}]`));
        }
        if (Array.isArray(obj.headlines)) {
          obj.headlines.forEach((it, idx) => validateImpact(it?.impact, `live_pulse.headlines[${idx}]`));
        }
      }
    } catch (err) {
      fail(`${label} 解析失败: ${err.message}`);
    }
  }
}

let archiveCount = 0;
if (fs.existsSync(ARCHIVE_PATH)) {
  try {
    const ar = JSON.parse(fs.readFileSync(ARCHIVE_PATH, 'utf8'));
    if (ar?.schemaVersion !== 1) fail('news_archive.json schemaVersion 必须为 1');
    if (!Array.isArray(ar?.items)) fail('news_archive.json items 必须是数组');
    else {
      archiveCount = ar.items.length;
      if (ar.items.length > 220) fail(`news_archive.json items (${ar.items.length}) 超过上限 220`);
      ar.items.forEach((it, idx) => {
        checkNonEmptyStr(it?.id, `news_archive.items[${idx}].id`);
        if (!isValidDateStr(it?.date)) fail(`news_archive.items[${idx}].date "${it?.date}" 非法`);
        checkNonEmptyStr(it?.text, `news_archive.items[${idx}].text`);
        validateImpact(it?.impact, `news_archive.items[${idx}]`);
      });
    }
    if (!Array.isArray(ar?.themeTrends7d)) fail('news_archive.json themeTrends7d 必须是数组');
  } catch (err) {
    fail(`news_archive.json 解析失败: ${err.message}`);
  }
}

let cyclesCount = 0;
if (fs.existsSync(CYCLES_PATH)) {
  try {
    const cy = JSON.parse(fs.readFileSync(CYCLES_PATH, 'utf8'));
    if (cy?.schemaVersion !== 1) fail('cycles_radar.json schemaVersion 必须为 1');
    if (!Array.isArray(cy?.sectors) || cy.sectors.length === 0) {
      fail('cycles_radar.json sectors 必须是非空数组');
    } else {
      cyclesCount = cy.sectors.length;
      cy.sectors.forEach((s, idx) => {
        checkNonEmptyStr(s?.id, `cycles_radar.sectors[${idx}].id`);
        checkNonEmptyStr(s?.name, `cycles_radar.sectors[${idx}].name`);
        checkNonEmptyStr(s?.stage, `cycles_radar.sectors[${idx}].stage`);
        if (!Number.isFinite(s?.pos250)) fail(`cycles_radar.sectors[${idx}].pos250 非法`);
      });
    }
  } catch (err) {
    fail(`cycles_radar.json 解析失败: ${err.message}`);
  }
}

let deskTopCount = 0;
if (fs.existsSync(DESK_PATH)) {
  try {
    const dk = JSON.parse(fs.readFileSync(DESK_PATH, 'utf8'));
    if (dk?.schemaVersion !== 1) fail('a_share_desk.json schemaVersion 必须为 1');
    if (!Array.isArray(dk?.phaseCTop)) {
      fail('a_share_desk.json phaseCTop 必须是数组');
    } else {
      deskTopCount = dk.phaseCTop.length;
      dk.phaseCTop.forEach((r, idx) => {
        checkNonEmptyStr(r?.code, `a_share_desk.phaseCTop[${idx}].code`);
        checkNonEmptyStr(r?.name, `a_share_desk.phaseCTop[${idx}].name`);
        if (!/^(600|601|603|605|000|001|002|003)\d{3}$/.test(String(r?.code || ''))) {
          fail(`a_share_desk.phaseCTop[${idx}].code "${r?.code}" 非沪深主板代码`);
        }
      });
    }
  } catch (err) {
    fail(`a_share_desk.json 解析失败: ${err.message}`);
  }
}

if (errors.length > 0) {
  console.error(`❌ 数据校验失败（共 ${errors.length} 处错误）：`);
  errors.slice(0, 25).forEach(e => console.error('  -', e));
  process.exit(1);
}

const pmCount = (data.events || []).filter(e => e.status === 'done' && e.postmortem).length;
const doneTotal = (data.events || []).filter(e => e.status === 'done').length;
console.log(`✅ 校验通过：${data.events.length} 条深度事件（已复盘 ${pmCount}/${doneTotal}） + 12 个月度规律 + ${taxonomyCount} 条新闻主题图谱 + ${archiveCount} 条归档快讯 + ${cyclesCount} 大周期雷达 + ${deskTopCount} 只主板威科夫看板全部合法。`);
