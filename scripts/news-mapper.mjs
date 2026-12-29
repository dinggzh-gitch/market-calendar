import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const TAXONOMY_PATH = path.join(ROOT, 'data', 'news_taxonomy.json');
const EVENTS_PATH = path.join(ROOT, 'data', 'events.json');

const ASCII_SHORT_RE = /^[A-Za-z0-9.+/-]{2,6}$/;
const ESCAPE_RE = /[.*+?^${}()|[\]\\]/g;

function buildMatcher(term) {
  const s = String(term || '').trim();
  if (!s) return null;
  const escaped = s.replace(ESCAPE_RE, '\\$&');
  // Short ASCII tickers/acronyms must match on word boundaries to avoid false hits (e.g. ETH in method, EV in every)
  if (ASCII_SHORT_RE.test(s)) {
    return new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, 'i');
  }
  return new RegExp(escaped, 'i');
}

function compileList(arr) {
  return (arr || []).map(t => ({ term: t, re: buildMatcher(t) })).filter(x => x.re);
}

const DIRECT_US_TICKERS = [
  'NVDA', 'TSLA', 'AAPL', 'MSFT', 'META', 'GOOG', 'GOOGL', 'AMZN', 'AMD', 'AVGO',
  'ASML', 'TSM', 'MU', 'PLTR', 'COIN', 'MSTR', 'IBIT', 'ETHA', 'QQQ', 'SPY', 'TLT', 'GLD', 'HOOD'
].map(t => ({ ticker: t, re: buildMatcher(t) }));

const DIRECT_CRYPTO_TICKERS = [
  'BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE', 'ADA', 'AVAX', 'LINK', 'ONDO',
  'TAO', 'RNDR', 'FET', 'AAVE', 'ARB', 'OP', 'LDO', 'SUI', 'TON', 'ENA', 'JUP', 'UNI'
].map(t => ({ ticker: t, re: buildMatcher(t) }));

const DIRECT_CN_COMPANIES = [
  '中芯国际', '北方华创', '寒武纪', '海光信息', '中际旭创', '新易盛', '工业富联', '浪潮信息',
  '宁德时代', '比亚迪', '阳光电源', '德赛西威', '立讯精密', '歌尔股份', '美的集团', '贵州茅台',
  '紫金矿业', '山东黄金', '东方财富', '中信证券', '同花顺', '恒瑞医药', '药明康德', '百济神州',
  '绿的谐波', '拓普集团', '三花智控', '鸣志电器', '中科星图', '中国卫星', '万丰奥威', '中国海油',
  '中国石油', '中国神华', '长江电力', '工商银行', '招商银行', '中国平安', '国盾量子', '九阳股份',
  '金山办公', '科大讯飞', '隆平高科', '牧原股份', '国电南瑞', '中国核电', '中远海控',
  '华电国际', '华电新能', '上海电力', '特变电工', '中国西电', '中国联通', '中航沈飞', '万华化学',
  '宝丰能源', '华鲁恒升', '天齐锂业', '赣锋锂业', '盐湖股份', '中国巨石', '旗滨集团', '远兴能源',
  '太阳纸业', '水晶光电', '美格智能', '豪威集团', '华海药业', '美年健康', '中国中免', '水井坊',
  '新希望', '正邦科技', '圣阳股份', '圣泉集团', '宗申动力', '盘江股份', '东诚药业', '通威股份'
];

const DENIAL_RE = /暂无直接业务|暂无业务往来|未开展|收入较少|占比极低|尚未形成|不存在.{0,10}相关业务|澄清.*并无|放弃.*股权/;

function extractMentionedTargets(text) {
  const aShare = [];
  const usStock = [];
  const crypto = [];

  // Match explicit Chinese company + stock code e.g. 二六三（002467.SZ） or 粤宏远A(000573.SZ)
  for (const m of text.matchAll(/([\u4e00-\u9fa5A-Za-z0-9]{2,10})\s*[（(]\s*(\d{6}\.(?:SH|SZ|BJ))\s*[）)]/gi)) {
    const rawName = m[1].replace(/^.*(?:投资者向|问询|询问|关注|持有|买入|卖出|公司|关于|向|对|为)/, '').trim();
    const cleanName = rawName.length >= 2 ? rawName : m[1].slice(-4);
    const label = `${cleanName}(${m[2].toUpperCase()})`;
    if (!aShare.includes(label)) aShare.push(label);
  }
  // Also catch headline bracket format like 【赤峰黄金：...】 when matched to a market theme
  const headCo = text.match(/^【([\u4e00-\u9fa5]{2,5}[A-Z]?)：/);
  if (headCo && !/外交部|统计局|央行|证监会|上交所|深交所|发改委|财政部|工信部|市场|机构|报道|研报/.test(headCo[1])) {
    if (!aShare.some(x => x.startsWith(headCo[1]))) aShare.push(headCo[1]);
  }
  for (const name of DIRECT_CN_COMPANIES) {
    if (text.includes(name) && !aShare.some(x => x.startsWith(name))) {
      aShare.push(name);
    }
  }
  for (const { ticker, re } of DIRECT_US_TICKERS) {
    if (re.test(text) && !usStock.includes(ticker)) usStock.push(ticker);
  }
  for (const { ticker, re } of DIRECT_CRYPTO_TICKERS) {
    if (re.test(text) && !crypto.includes(ticker)) crypto.push(ticker);
  }
  return { aShare, usStock, crypto };
}

function dedupeMerge(primary, secondary, limit = 6) {
  const out = [];
  const seen = new Set();
  for (const item of [...primary, ...secondary]) {
    const clean = String(item || '').trim();
    if (!clean) continue;
    const baseKey = clean.replace(/\(.*\)$/, '').toLowerCase();
    if (seen.has(baseKey)) continue;
    seen.add(baseKey);
    out.push(clean);
    if (out.length >= limit) break;
  }
  return out;
}

export function createNewsMapper(options = {}) {
  const taxonomyPath = options.taxonomyPath || TAXONOMY_PATH;
  const eventsPath = options.eventsPath || EVENTS_PATH;

  const taxonomy = JSON.parse(fs.readFileSync(taxonomyPath, 'utf8'));
  let events = [];
  if (fs.existsSync(eventsPath)) {
    try {
      const evData = JSON.parse(fs.readFileSync(eventsPath, 'utf8'));
      events = Array.isArray(evData?.events) ? evData.events : [];
    } catch {}
  }

  const globalBull = compileList(taxonomy.globalSentiment?.bull);
  const globalBear = compileList(taxonomy.globalSentiment?.bear);
  const globalMixed = compileList(taxonomy.globalSentiment?.mixed);

  const compiledThemes = (taxonomy.themes || []).map(t => ({
    ...t,
    kwMatchers: compileList(t.keywords),
    exMatchers: compileList(t.excludePatterns),
    posMatchers: compileList(t.positiveKeywords),
    negMatchers: compileList(t.negativeKeywords),
    evMatchers: compileList(t.eventKeywords)
  }));

  const nowMs = Date.now();
  const validEventIds = new Set(events.map(e => e.id));

  function findRelatedEvents(matchedThemes, markets) {
    if (!events.length || !matchedThemes.length) return [];
    const scored = [];
    for (const ev of events) {
      const hay = `${ev.title || ''} ${ev.summary || ''} ${(ev.impactTargets?.themes || []).join(' ')} ${(ev.impactTargets?.sectors || []).join(' ')}`;
      let score = 0;
      for (let i = 0; i < matchedThemes.length; i++) {
        const w = i === 0 ? 3 : 1.5;
        for (const m of matchedThemes[i].evMatchers) {
          if (m.re.test(hay)) score += w;
        }
      }
      if (score <= 0) continue;
      // Market alignment boost
      if (Array.isArray(ev.markets) && ev.markets.some(m => markets.includes(m))) {
        score += 1;
      }
      // Prefer upcoming/active events over distant past
      const evMs = Date.parse(`${ev.date}T00:00:00+08:00`);
      if (Number.isFinite(evMs)) {
        const daysDiff = (evMs - nowMs) / 86400000;
        if (daysDiff >= -7 && daysDiff <= 95) score += 2.5;
        else if (daysDiff > 95 && daysDiff <= 200) score += 1;
        else if (daysDiff < -30) score -= 2;
      }
      if (ev.tier === 'S') score += 0.5;
      if (score >= 2.5 && validEventIds.has(ev.id)) {
        scored.push({ id: ev.id, score, date: ev.date || '' });
      }
    }
    scored.sort((a, b) => b.score - a.score || a.date.localeCompare(b.date));
    return scored.slice(0, 2).map(x => x.id);
  }

  function analyzeItem(item) {
    const text = String(item?.text || item?.title || '').trim();
    const source = String(item?.source || '');
    if (!text) return emptyImpact();

    const isCryptoSource = /加密|CoinDesk|Cointelegraph|Decrypt|区块链/i.test(source);
    const isAShareSource = /A股|上交所|深交所/i.test(source);
    const isMacroOfficial = /美联储|欧央行|日央行|SEC/i.test(source);

    const candidates = [];
    for (const theme of compiledThemes) {
      if (theme.exMatchers.some(ex => ex.re.test(text))) continue;
      let hits = 0;
      for (const kw of theme.kwMatchers) {
        if (kw.re.test(text)) hits += 1;
      }
      if (hits <= 0) continue;
      let score = hits * 2;
      if (isCryptoSource && theme.markets.includes('加密')) score += 0.6;
      if (isAShareSource && theme.markets.includes('A股')) score += 0.4;
      if (isMacroOfficial && ['fed-rates', 'boj-yen', 'ecb-rates', 'crypto-regulation'].includes(theme.id)) score += 0.8;
      candidates.push({ theme, hits, score });
    }

    candidates.sort((a, b) => b.score - a.score || b.hits - a.hits);

    if (!candidates.length) {
      return emptyImpact();
    }

    const primary = candidates[0].theme;
    const picked = [primary];
    if (candidates[1] && candidates[1].hits >= 1 && candidates[1].score >= 2.4 && candidates[1].theme.id !== primary.id) {
      // Keep secondary only if it adds genuinely distinct signal
      picked.push(candidates[1].theme);
    }

    // Determine direction using theme-specific + global sentiment rules
    let bullScore = 0;
    let bearScore = 0;
    let mixedScore = 0;

    for (const m of primary.posMatchers) if (m.re.test(text)) bullScore += 2.2;
    for (const m of primary.negMatchers) if (m.re.test(text)) bearScore += 2.2;
    for (const m of globalBull) if (m.re.test(text)) bullScore += 1;
    for (const m of globalBear) if (m.re.test(text)) bearScore += 1;
    for (const m of globalMixed) if (m.re.test(text)) mixedScore += 1.4;

    if (DENIAL_RE.test(text)) {
      bearScore += 2.5;
      mixedScore += 1;
    }

    let direction = '中性观察';
    let analysisKey = 'neutral';
    if (bullScore >= 1.8 && bearScore >= 1.8) {
      direction = '分化博弈';
      analysisKey = 'mixed';
    } else if (bearScore > bullScore && bearScore >= 1.5) {
      direction = '利空承压';
      analysisKey = 'bear';
    } else if (bullScore > bearScore && bullScore >= 1.5) {
      direction = '利好催化';
      analysisKey = 'bull';
    } else if (mixedScore >= 1.4) {
      direction = '分化博弈';
      analysisKey = 'mixed';
    }

    const markets = [];
    for (const m of ['A股', '美股', '加密']) {
      if (picked.some(t => t.markets.includes(m))) markets.push(m);
    }

    const themes = picked.map(t => t.name);
    const concepts = dedupeMerge(
      primary.concepts || [],
      picked[1]?.concepts ? picked[1].concepts.slice(0, 2) : [],
      6
    );

    const mentioned = extractMentionedTargets(text);
    const targets = {
      aShare: dedupeMerge(mentioned.aShare, [
        ...(primary.targets?.aShare || []),
        ...(picked[1]?.targets?.aShare?.slice(0, 2) || [])
      ], 6),
      usStock: dedupeMerge(mentioned.usStock, [
        ...(primary.targets?.usStock || []),
        ...(picked[1]?.targets?.usStock?.slice(0, 2) || [])
      ], 5),
      crypto: dedupeMerge(mentioned.crypto, [
        ...(primary.targets?.crypto || []),
        ...(picked[1]?.targets?.crypto?.slice(0, 2) || [])
      ], 5)
    };

    // Ensure markets reflects explicit mentioned targets too
    if (targets.aShare.length && mentioned.aShare.length && !markets.includes('A股')) markets.unshift('A股');
    if (targets.crypto.length && mentioned.crypto.length && !markets.includes('加密')) markets.push('加密');

    let analysis = primary.analysis?.[analysisKey] || primary.analysis?.neutral || '';
    if (picked[1] && analysis && !analysis.includes(picked[1].name)) {
      analysis += ` 同步留意「${picked[1].name}」跨线联动。`;
    }

    const relatedEventIds = findRelatedEvents(picked, markets);

    return {
      matched: true,
      markets,
      themes,
      concepts,
      direction,
      targets,
      analysis,
      relatedEventIds
    };
  }

  return { analyzeItem, taxonomy };
}

export function emptyImpact() {
  return {
    matched: false,
    markets: [],
    themes: [],
    concepts: [],
    direction: '中性观察',
    targets: { aShare: [], usStock: [], crypto: [] },
    analysis: '',
    relatedEventIds: []
  };
}
