import fs from 'node:fs';
import path from 'node:path';
import { createNewsMapper } from './news-mapper.mjs';
import { updateCyclesRadar } from './fetch-cycles.mjs';

const ROOT = process.cwd();
const LIVE_PATH = path.join(ROOT, 'data', 'live_pulse.json');
const EVENTS_PATH = path.join(ROOT, 'data', 'events.json');
const ARCHIVE_PATH = path.join(ROOT, 'data', 'news_archive.json');
const DESK_PATH = path.join(ROOT, 'data', 'a_share_desk.json');
const ARCHIVE_RETENTION_DAYS = 14;
const ARCHIVE_MAX_ITEMS = 220;

const ALLOWED_HOSTS = new Set([
  'wallstreetcn.com',
  'finance.sina.com.cn',
  'www.sse.com.cn',
  'www.federalreserve.gov',
  'www.ecb.europa.eu',
  'www.boj.or.jp',
  'www.sec.gov',
  'cointelegraph.com',
  'decrypt.co'
]);

const ASHARE_RE = /\.(SH|SZ|BJ)\b|A股|上证|深证|创业板|科创板|沪指|沪深|北交所|中证|证监会|上交所|深交所|港股|央行|财政部|工信部|发改委|国常会|涨停|跌停|ETF|期货|券商|公告/;

function getBeijingIso(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false
  }).formatToParts(date);
  const m = Object.fromEntries(parts.map(p => [p.type, p.value]));
  const hh = m.hour === '24' ? '00' : m.hour;
  return `${m.year}-${m.month}-${m.day}T${hh}:${m.minute}:${m.second}+08:00`;
}

async function fetchWithTimeout(url, opts = {}, ms = 9000) {
  const res = await fetch(url, {
    ...opts,
    signal: AbortSignal.timeout(ms),
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; MarketCalendarBot/2.2)',
      ...(opts.headers || {})
    }
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
}

const cleanText = (s) => String(s || '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&#39;|&apos;|&#x27;/g, "'")
  .replace(/&#8217;|&#8216;/g, "'")
  .replace(/&#8220;|&#8221;|&quot;/g, '"')
  .replace(/&#8211;|&#8212;/g, '-')
  .replace(/&amp;/g, '&')
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&nbsp;/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

const safeLink = (u) => {
  try {
    const p = new URL(u);
    if (p.protocol === 'https:' && ALLOWED_HOSTS.has(p.hostname)) {
      return p.href;
    }
  } catch {}
  return '';
};

const normKey = (txt) => String(txt || '')
  .replace(/[\s【】()（）:：,，。…\-—'"]/g, '')
  .slice(0, 18)
  .toLowerCase();

let prev = { markets: {}, crypto: {}, sentiment: null, headlines: [], cnFlash: [] };
if (fs.existsSync(LIVE_PATH)) {
  try { prev = JSON.parse(fs.readFileSync(LIVE_PATH, 'utf8')); } catch {}
}

// 1. A-Share & Hong Kong via Tencent Quote (+ SH/SZ total turnover)
async function fetchChinaIndices() {
  const codes = [
    { key: 'sh', code: 'sh000001', name: '上证指数' },
    { key: 'sz', code: 'sz399001', name: '深证成指' },
    { key: 'cyb', code: 'sz399006', name: '创业板指' },
    { key: 'kc50', code: 'sh000688', name: '科创50' },
    { key: 'hstech', code: 'hkHSTECH', name: '恒生科技' }
  ];
  const res = await fetchWithTimeout(`https://qt.gtimg.cn/q=${codes.map(c => c.code).join(',')}`);
  const buf = await res.arrayBuffer();
  const text = new TextDecoder('gbk').decode(buf);
  const out = {};
  let shTurnoverYi = 0;
  let szTurnoverYi = 0;
  let quoteTime = '';
  for (const item of codes) {
    const m = text.match(new RegExp(`v_${item.code}="([^"]+)"`));
    if (!m) continue;
    const f = m[1].split('~');
    const price = parseFloat(f[3]);
    const pct = parseFloat(f[32]);
    // Verified: Tencent f[37] is turnover in 10,000 CNY (万元), so /10000 gives 亿元
    const turnoverWan = parseFloat(f[37]);
    if (item.key === 'sh' && Number.isFinite(turnoverWan) && turnoverWan > 0) {
      shTurnoverYi = turnoverWan / 10000;
      quoteTime = String(f[30] || '');
    }
    if (item.key === 'sz' && Number.isFinite(turnoverWan) && turnoverWan > 0) {
      szTurnoverYi = turnoverWan / 10000;
      if (!quoteTime) quoteTime = String(f[30] || '');
    }
    if (item.key === 'sz') continue; // sz399001 used only to compute SH+SZ total turnover
    if (Number.isFinite(price) && price > 0) {
      out[item.key] = {
        name: item.name,
        price: Number(price.toFixed(2)),
        changePct: Number.isFinite(pct) ? Number(pct.toFixed(2)) : 0,
        source: 'Tencent'
      };
    }
  }
  const totalYi = shTurnoverYi + szTurnoverYi;
  if (Number.isFinite(totalYi) && totalYi > 100) {
    const roundedYi = Math.round(totalYi);
    const label = roundedYi >= 10000 ? `${(roundedYi / 10000).toFixed(2)}万亿` : `${roundedYi}亿`;
    const hhmm = quoteTime.length >= 12 ? `${quoteTime.slice(8, 10)}:${quoteTime.slice(10, 12)}` : '';
    const isIntraday = hhmm >= '09:30' && hhmm < '14:57';
    out.cnTurnover = {
      name: '两市成交额',
      price: roundedYi,
      unit: '亿',
      changePct: 0,
      label,
      intraday: isIntraday,
      source: 'Tencent'
    };
  }
  return out;
}

// 2. Global Macro Benchmarks via Yahoo Finance (1d range ensures true previous trading day close)
async function fetchYahooSymbol(symbol, name) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1d&interval=5m`;
  const res = await fetchWithTimeout(url);
  const json = await res.json();
  const meta = json?.chart?.result?.[0]?.meta;
  if (!meta || !Number.isFinite(meta.regularMarketPrice)) return null;
  const price = meta.regularMarketPrice;
  const prevClose = meta.previousClose || meta.chartPreviousClose || price;
  const pct = prevClose ? ((price - prevClose) / prevClose) * 100 : 0;
  return {
    name,
    price: Number(price.toFixed(2)),
    changePct: Number(pct.toFixed(2)),
    source: 'Yahoo'
  };
}

async function fetchGlobalMacro() {
  const targets = [
    ['^IXIC', 'nasdaq', '纳斯达克'],
    ['^GSPC', 'sp500', '标普500'],
    ['GC=F', 'gold', 'COMEX黄金'],
    ['JPY=X', 'usdjpy', '美元/日元'],
    ['DX-Y.NYB', 'dxy', '美元指数'],
    ['^TNX', 'us10y', '10Y美债(%)']
  ];
  const settled = await Promise.allSettled(targets.map(([sym, , name]) => fetchYahooSymbol(sym, name)));
  const out = {};
  settled.forEach((r, i) => {
    if (r.status === 'fulfilled' && r.value) out[targets[i][1]] = r.value;
  });
  return out;
}

// 3. Crypto Spot via CoinGecko (fallback: OKX)
async function fetchCryptoPrices() {
  try {
    const res = await fetchWithTimeout('https://api.coingecko.com/api/v3/simple/price?ids=bitcoin,ethereum,solana&vs_currencies=usd&include_24hr_change=true');
    const j = await res.json();
    if (j?.bitcoin?.usd) {
      return {
        btc: { name: 'BTC', price: Math.round(j.bitcoin.usd), changePct: Number((j.bitcoin.usd_24h_change || 0).toFixed(2)), source: 'CoinGecko' },
        eth: { name: 'ETH', price: Number((j.ethereum?.usd || 0).toFixed(2)), changePct: Number((j.ethereum?.usd_24h_change || 0).toFixed(2)), source: 'CoinGecko' },
        sol: { name: 'SOL', price: Number((j.solana?.usd || 0).toFixed(2)), changePct: Number((j.solana?.usd_24h_change || 0).toFixed(2)), source: 'CoinGecko' }
      };
    }
  } catch {}

  const pairs = [['BTC-USDT', 'btc', 'BTC'], ['ETH-USDT', 'eth', 'ETH'], ['SOL-USDT', 'sol', 'SOL']];
  const out = {};
  const settled = await Promise.allSettled(pairs.map(([inst]) =>
    fetchWithTimeout(`https://www.okx.com/api/v5/market/ticker?instId=${inst}`).then(r => r.json())
  ));
  settled.forEach((r, i) => {
    const d = r.status === 'fulfilled' ? r.value?.data?.[0] : null;
    if (!d) return;
    const last = parseFloat(d.last);
    const open = parseFloat(d.open24h);
    const pct = open ? ((last - open) / open) * 100 : 0;
    out[pairs[i][1]] = {
      name: pairs[i][2],
      price: pairs[i][1] === 'btc' ? Math.round(last) : Number(last.toFixed(2)),
      changePct: Number(pct.toFixed(2)),
      source: 'OKX'
    };
  });
  return out;
}

// 4. Crypto Fear & Greed Index
async function fetchFearGreed() {
  const res = await fetchWithTimeout('https://api.alternative.me/fng/?limit=1');
  const j = await res.json();
  const item = j?.data?.[0];
  if (!item) return null;
  const labelMap = {
    'Extreme Fear': '极度恐慌',
    'Fear': '恐慌',
    'Neutral': '中性',
    'Greed': '贪婪',
    'Extreme Greed': '极度贪婪'
  };
  return {
    value: Number(item.value),
    label: labelMap[item.value_classification] || item.value_classification,
    rawLabel: item.value_classification
  };
}

// Generic RSS / RDF item parser
function parseRssItems(xml, sourceName, max = 5) {
  const items = [];
  const itemRegex = /<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi;
  let m;
  while ((m = itemRegex.exec(xml)) !== null && items.length < max) {
    const block = m[1];
    const getTag = (tag) => {
      const r = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i'));
      return r ? cleanText(r[1]) : '';
    };
    const title = getTag('title');
    const link = safeLink(getTag('link'));
    const pubRaw = getTag('pubDate') || getTag('dc:date') || getTag('updated');
    if (title && link) {
      let ts = 0;
      let dateIso = '';
      let timeBjt = '';
      try {
        const d = new Date(pubRaw);
        if (!isNaN(d.getTime())) {
          ts = d.getTime();
          const bjt = getBeijingIso(d);
          dateIso = bjt.slice(0, 10);
          timeBjt = bjt.slice(5, 16).replace('T', ' ');
        }
      } catch {}
      items.push({ title, link, date: dateIso, time: timeBjt, ts, source: sourceName });
    }
  }
  return items;
}

// 5. Multi-Market Deduplicated 7x24 News & Crypto Flash
async function fetchMultiMarketFlash() {
  const parseWscn = (items, sourceLabel, feedGroup, forceAShare = false) => (items || [])
    .filter(it => it && !it.is_priced && !+it.is_delete)
    .map(it => {
      const text = cleanText(it.title || it.content_text);
      const tsMs = Number(it.display_time) * 1000;
      const iso = Number.isFinite(tsMs) && tsMs > 0 ? getBeijingIso(new Date(tsMs)) : '';
      return {
        ts: tsMs || 0,
        time: iso ? iso.slice(5, 16).replace('T', ' ') : '',
        text: text.length > 150 ? text.slice(0, 149) + '…' : text,
        link: safeLink(it.uri || ''),
        ashare: forceAShare || !!it.channels?.includes('a-stock-channel') || ASHARE_RE.test(text),
        important: Number(it.score) >= 2,
        source: sourceLabel,
        feedGroup
      };
    })
    .filter(x => x.text.length >= 6 && x.ts > 0);

  const [gR, aR, uR, cR, mR, sR, ctR, dcR] = await Promise.allSettled([
    fetchWithTimeout('https://api-one-wscn.awtmt.com/apiv1/content/lives?channel=global-channel&limit=16').then(r => r.json()),
    fetchWithTimeout('https://api-one-wscn.awtmt.com/apiv1/content/lives?channel=a-stock-channel&limit=14').then(r => r.json()),
    fetchWithTimeout('https://api-one-wscn.awtmt.com/apiv1/content/lives?channel=us-stock-channel&limit=10').then(r => r.json()),
    fetchWithTimeout('https://api-one-wscn.awtmt.com/apiv1/content/lives?channel=blockchain-channel&limit=10').then(r => r.json()),
    fetchWithTimeout('https://api-one-wscn.awtmt.com/apiv1/content/lives?channel=commodity-channel&limit=8').then(r => r.json()),
    fetchWithTimeout('https://zhibo.sina.com.cn/api/zhibo/feed?page=1&page_size=14&zhibo_id=152&type=0').then(r => r.json()),
    fetchWithTimeout('https://cointelegraph.com/rss').then(r => r.text()).then(xml => parseRssItems(xml, 'Cointelegraph', 6)),
    fetchWithTimeout('https://decrypt.co/feed').then(r => r.text()).then(xml => parseRssItems(xml, 'Decrypt', 6))
  ]);

  const cnRaw = [];
  const usRaw = [];
  const cnCryptoRaw = [];
  if (gR.status === 'fulfilled') cnRaw.push(...parseWscn(gR.value?.data?.items, '见闻·全球', 'cn', false));
  if (aR.status === 'fulfilled') cnRaw.push(...parseWscn(aR.value?.data?.items, '见闻·A股', 'cn', true));
  if (mR.status === 'fulfilled') cnRaw.push(...parseWscn(mR.value?.data?.items, '见闻·商品', 'cn', false));
  if (uR.status === 'fulfilled') usRaw.push(...parseWscn(uR.value?.data?.items, '见闻·美股', 'cn', false));
  if (cR.status === 'fulfilled') cnCryptoRaw.push(...parseWscn(cR.value?.data?.items, '见闻·加密', 'crypto', false));

  if (sR.status === 'fulfilled') {
    const list = sR.value?.result?.data?.feed?.list || [];
    for (const it of list) {
      const copy = cleanText(it.rich_text);
      if (copy.length < 6) continue;
      let ext = {};
      try { ext = JSON.parse(it.ext) || {}; } catch {}
      const tsMs = Date.parse(String(it.create_time || '').replace(' ', 'T') + '+08:00') || 0;
      const iso = tsMs ? getBeijingIso(new Date(tsMs)) : '';
      cnRaw.push({
        ts: tsMs,
        time: iso ? iso.slice(5, 16).replace('T', ' ') : '',
        text: copy.length > 150 ? copy.slice(0, 149) + '…' : copy,
        link: safeLink(ext.docurl || ''),
        ashare: ASHARE_RE.test(copy),
        important: Number(it.is_focus) === 1,
        source: '新浪7×24',
        feedGroup: 'cn'
      });
    }
  }

  const intlCryptoRaw = [];
  for (const r of [ctR, dcR]) {
    if (r.status !== 'fulfilled') continue;
    for (const it of r.value) {
      if (it.title.length < 8) continue;
      intlCryptoRaw.push({
        ts: it.ts || 0,
        time: it.time || it.date || '',
        text: it.title.length > 150 ? it.title.slice(0, 149) + '…' : it.title,
        link: it.link,
        ashare: false,
        important: /ETF|Fed|SEC|hack|exploit|Bitcoin|Ethereum|Solana|upgrade|record|crash|ban/i.test(it.title),
        source: it.source,
        feedGroup: 'crypto'
      });
    }
  }

  const dedupeBucket = (arr, limit) => {
    arr.sort((a, b) => b.ts - a.ts);
    const out = [];
    const seenLinks = new Set();
    const seenNorms = [];
    for (const item of arr) {
      const nk = normKey(item.text);
      const lk = item.link || '';
      if (lk && seenLinks.has(lk)) continue;
      if (nk.length >= 8 && seenNorms.some(prev => prev === nk || (prev.length >= 10 && nk.length >= 10 && (prev.startsWith(nk) || nk.startsWith(prev))))) {
        continue;
      }
      if (lk) seenLinks.add(lk);
      if (nk) seenNorms.push(nk);
      out.push(item);
      if (out.length >= limit) break;
    }
    return out;
  };

  // Preserve balanced cross-market mix: CN/A-share (22) + US tech/macro (6) + CN Crypto (6) + Intl Crypto RSS (6) = up to 40
  const cnPicked = dedupeBucket(cnRaw, 22);
  const usPicked = dedupeBucket(usRaw, 6);
  const cnCryptoPicked = dedupeBucket(cnCryptoRaw, 6);
  const intlCryptoPicked = dedupeBucket(intlCryptoRaw, 6);
  const merged = dedupeBucket([...cnPicked, ...usPicked, ...cnCryptoPicked, ...intlCryptoPicked], 40);

  return merged.map(({ time, text, link, ashare, important, source, feedGroup }) => ({
    time, text, link, ashare, important, source, feedGroup
  }));
}

// 6. Official Announcements: SSE + Fed + ECB + BOJ + SEC
async function fetchSseHeadlines() {
  const res = await fetchWithTimeout('https://www.sse.com.cn/aboutus/mediacenter/hotandd/');
  const html = await res.text();
  const out = [];
  for (const m of html.matchAll(/<dd>\s*<span>\s*(\d{4}-\d\d-\d\d)\s*<\/span>\s*<a href="(\/aboutus\/mediacenter\/hotandd\/c\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const title = cleanText(m[3]);
    const link = safeLink('https://www.sse.com.cn' + m[2]);
    if (title && link) out.push({ title, link, date: m[1], source: '上交所要闻' });
    if (out.length >= 4) break;
  }
  return out;
}

async function fetchOfficialHeadlines() {
  const [sseR, fedR, spR, ecbR, bojR, secR] = await Promise.allSettled([
    fetchSseHeadlines(),
    fetchWithTimeout('https://www.federalreserve.gov/feeds/press_monetary.xml').then(r => r.text()).then(xml => parseRssItems(xml, '美联储政策', 3)),
    fetchWithTimeout('https://www.federalreserve.gov/feeds/speeches.xml').then(r => r.text()).then(xml => parseRssItems(xml, '美联储讲话', 2)),
    fetchWithTimeout('https://www.ecb.europa.eu/rss/press.html').then(r => r.text()).then(xml => parseRssItems(xml, '欧央行动态', 2)),
    fetchWithTimeout('https://www.boj.or.jp/en/rss/whatsnew.xml').then(r => r.text()).then(xml => parseRssItems(xml, '日央行动态', 2)),
    fetchWithTimeout('https://www.sec.gov/news/pressreleases.rss').then(r => r.text()).then(xml => parseRssItems(xml, 'SEC监管', 2))
  ]);
  const merged = [];
  const seen = new Set();
  for (const r of [sseR, fedR, spR, ecbR, bojR, secR]) {
    if (r.status !== 'fulfilled') continue;
    for (const it of r.value) {
      const k = it.link || normKey(it.title);
      if (seen.has(k)) continue;
      seen.add(k);
      merged.push({ title: it.title, link: it.link, date: it.date, source: it.source });
    }
  }
  return merged.sort((a, b) => (b.date || '').localeCompare(a.date || '')).slice(0, 14);
}

function inferBjtDate(timeOrDate, fallbackDate) {
  const s = String(timeOrDate || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{2})-(\d{2})/);
  if (m) {
    const fbYear = Number(fallbackDate.slice(0, 4));
    const fbMonth = Number(fallbackDate.slice(5, 7));
    const mm = Number(m[1]);
    // Handle Dec -> Jan year rollover cleanly
    const yr = (fbMonth === 1 && mm === 12) ? fbYear - 1 : (fbMonth === 12 && mm === 1) ? fbYear + 1 : fbYear;
    return `${yr}-${m[1]}-${m[2]}`;
  }
  return fallbackDate;
}

function daysBetweenIso(a, b) {
  const ta = Date.parse(`${a}T00:00:00+08:00`);
  const tb = Date.parse(`${b}T00:00:00+08:00`);
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return 999;
  return Math.round((tb - ta) / 86400000);
}

function updateNewsArchive(cnFlash, headlines, nowIso) {
  const todayBj = nowIso.slice(0, 10);
  let prevArchive = { items: [] };
  if (fs.existsSync(ARCHIVE_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(ARCHIVE_PATH, 'utf8'));
      if (Array.isArray(parsed?.items)) prevArchive = parsed;
    } catch {}
  }

  const incoming = [];
  for (const f of cnFlash) {
    if (!f?.impact?.matched) continue;
    const text = String(f.text || '').trim();
    const id = `fl-${normKey(text)}`;
    incoming.push({
      id,
      date: inferBjtDate(f.time, todayBj),
      time: f.time || todayBj.slice(5),
      source: f.source || '快讯',
      text,
      link: f.link || '',
      impact: f.impact
    });
  }
  for (const h of headlines) {
    if (!h?.impact?.matched) continue;
    const text = String(h.title || '').trim();
    const id = `hd-${normKey(text)}`;
    incoming.push({
      id,
      date: inferBjtDate(h.date, todayBj),
      time: h.date || todayBj,
      source: h.source || '官方公告',
      text,
      link: h.link || '',
      impact: h.impact
    });
  }

  // Merge: incoming overwrites old by id or link
  const byId = new Map();
  const seenLinks = new Set();
  for (const it of [...incoming, ...(prevArchive.items || [])]) {
    if (!it || !it.id || !it.text || !it.impact?.matched) continue;
    const age = daysBetweenIso(it.date || todayBj, todayBj);
    if (age >= ARCHIVE_RETENTION_DAYS || age < -1) continue;
    if (byId.has(it.id)) continue;
    if (it.link && seenLinks.has(it.link)) continue;
    byId.set(it.id, it);
    if (it.link) seenLinks.add(it.link);
  }

  const items = Array.from(byId.values())
    .sort((a, b) => {
      const dc = (b.date || '').localeCompare(a.date || '');
      if (dc !== 0) return dc;
      return (b.time || '').localeCompare(a.time || '');
    })
    .slice(0, ARCHIVE_MAX_ITEMS);

  // Compute 7-day rolling theme persistence leaderboard
  const themeMap = new Map();
  for (const it of items) {
    const age = daysBetweenIso(it.date || todayBj, todayBj);
    if (age < 0 || age >= 7) continue;
    for (const themeName of (it.impact?.themes || [])) {
      if (!themeMap.has(themeName)) {
        themeMap.set(themeName, {
          name: themeName,
          count: 0,
          days: new Set(),
          bullCount: 0,
          bearCount: 0,
          mixedCount: 0,
          latestTitle: it.text.slice(0, 80),
          latestDate: it.date
        });
      }
      const stat = themeMap.get(themeName);
      stat.count += 1;
      if (it.date) stat.days.add(it.date);
      if (it.impact.direction === '利好催化') stat.bullCount += 1;
      else if (it.impact.direction === '利空承压') stat.bearCount += 1;
      else if (it.impact.direction === '分化博弈') stat.mixedCount += 1;
    }
  }

  const themeTrends7d = Array.from(themeMap.values())
    .map(s => {
      let bias = '中性观察';
      if (s.bullCount > s.bearCount && s.bullCount > 0) bias = '偏多催化';
      else if (s.bearCount > s.bullCount && s.bearCount > 0) bias = '偏空承压';
      else if (s.bullCount > 0 || s.bearCount > 0 || s.mixedCount > 0) bias = '分化博弈';
      return {
        name: s.name,
        count: s.count,
        activeDays: s.days.size,
        bullCount: s.bullCount,
        bearCount: s.bearCount,
        bias,
        latestTitle: s.latestTitle,
        latestDate: s.latestDate
      };
    })
    .sort((a, b) => b.activeDays - a.activeDays || b.count - a.count)
    .slice(0, 10);

  const archivePayload = {
    schemaVersion: 1,
    updatedAt: nowIso,
    retentionDays: ARCHIVE_RETENTION_DAYS,
    items,
    themeTrends7d
  };
  fs.writeFileSync(ARCHIVE_PATH, JSON.stringify(archivePayload, null, 2) + '\n', 'utf8');
  return archivePayload;
}

function buildDailyBrief(markets, sentiment, cnFlash, nowIso) {
  const todayBj = nowIso.slice(0, 10);
  const monthNum = Number(todayBj.slice(5, 7));

  const us10y = Number(markets?.us10y?.price || 0);
  const dxy = Number(markets?.dxy?.price || 0);
  const sentVal = sentiment ? Number(sentiment.value) : null;
  const tv = markets?.cnTurnover;

  // Deterministic macro regime diagnosis
  let regime = '中性震荡 · 结构轮动';
  if (us10y >= 4.8 && sentVal !== null && sentVal <= 25) {
    regime = '高利率压制 · 极度恐慌磨底';
  } else if (us10y >= 4.8) {
    regime = '高利率压制 · 跨市场结构分化';
  } else if (tv && !tv.intraday && tv.price >= 15000 && sentVal !== null && sentVal >= 55) {
    regime = '放量活跃 · 跨市场共振偏暖';
  } else if (tv && !tv.intraday && tv.price < 10000) {
    regime = '缩量偏冷 · 防守控仓为主';
  } else if (sentVal !== null && sentVal <= 25) {
    regime = '情绪冰点 · 关注错杀低吸窗';
  }

  const parts = [];
  if (tv?.label) {
    const tag = tv.intraday ? '盘中累加' : (tv.price >= 15000 ? '放量活跃' : tv.price >= 10000 ? '常规水位' : '缩量偏冷');
    parts.push(`A股两市成交 ${tv.label}（${tag}）`);
  }
  if (us10y > 0) parts.push(`10Y美债 ${us10y.toFixed(2)}%${us10y >= 4.8 ? '（高压区）' : ''}`);
  if (dxy > 0) parts.push(`美元指数 ${dxy.toFixed(2)}`);
  if (sentVal !== null) parts.push(`加密情绪 ${sentVal}（${sentiment.label}）`);
  const waterline = parts.length ? parts.join('；') + '。' : '等待最新行情水位更新。';

  // Hot themes from current live flash
  const tMap = new Map();
  for (const f of cnFlash) {
    if (!f?.impact?.matched) continue;
    for (const name of (f.impact.themes || [])) {
      if (!tMap.has(name)) tMap.set(name, { name, count: 0, bull: 0, bear: 0, mixed: 0 });
      const s = tMap.get(name);
      s.count += 1;
      if (f.impact.direction === '利好催化') s.bull += 1;
      else if (f.impact.direction === '利空承压') s.bear += 1;
      else if (f.impact.direction === '分化博弈') s.mixed += 1;
    }
  }
  const hotThemes = Array.from(tMap.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 3)
    .map(s => ({
      name: s.name,
      count: s.count,
      bias: s.bull > s.bear ? '偏多催化' : s.bear > s.bull ? '偏空承压' : (s.mixed > 0 || (s.bull > 0 && s.bear > 0)) ? '分化博弈' : '中性观察'
    }));

  // Upcoming events within next 7~10 days (plus currently active spans)
  let next7dEvents = [];
  let monthlyAlert = `${monthNum} 月重点关注宏观流动性窗口与行业业绩节奏变化。`;
  if (fs.existsSync(EVENTS_PATH)) {
    try {
      const evJson = JSON.parse(fs.readFileSync(EVENTS_PATH, 'utf8'));
      const evs = Array.isArray(evJson?.events) ? evJson.events : [];
      next7dEvents = evs
        .filter(e => {
          if (e.status === 'done') return false;
          const startDiff = daysBetweenIso(todayBj, e.date);
          const endStr = e.endDate || e.date;
          const endDiff = daysBetweenIso(todayBj, endStr);
          return (endDiff >= 0 && startDiff <= 10);
        })
        .sort((a, b) => (a.date || '').localeCompare(b.date || ''))
        .slice(0, 3)
        .map(e => ({ id: e.id, date: e.date, title: e.title }));

      const mm = Array.isArray(evJson?.monthlyMatrix)
        ? evJson.monthlyMatrix.find(m => m.m === `${monthNum}月`)
        : null;
      if (mm) {
        monthlyAlert = `${monthNum}月提醒（${mm.tag}）：${mm.risk} 应对：${mm.tip}`;
      }
    } catch {}
  }

  return {
    date: todayBj,
    regime,
    waterline,
    hotThemes,
    next7dEvents,
    monthlyAlert
  };
}

async function refreshAShareDeskQuotes(nowIso) {
  if (!fs.existsSync(DESK_PATH)) return;
  try {
    const desk = JSON.parse(fs.readFileSync(DESK_PATH, 'utf8'));
    const top = Array.isArray(desk?.phaseCTop) ? desk.phaseCTop : [];
    const idxSyms = ['sh000001', 'sh000300', 'sz399001', 'sh000852'];
    const allSyms = [...new Set([...idxSyms, ...top.map(x => x.symbol).filter(Boolean)])];
    if (!allSyms.length) return;
    const res = await fetchWithTimeout(`https://qt.gtimg.cn/q=${allSyms.join(',')}`);
    const text = new TextDecoder('gbk').decode(await res.arrayBuffer());
    const qmap = {};
    for (const sym of allSyms) {
      const m = text.match(new RegExp(`v_${sym}="([^"]+)"`));
      if (!m) continue;
      const f = m[1].split('~');
      const price = parseFloat(f[3]);
      const pct = parseFloat(f[32]);
      if (Number.isFinite(price) && price > 0) {
        qmap[sym] = { price: Number(price.toFixed(2)), pct: Number.isFinite(pct) ? Number(pct.toFixed(2)) : 0 };
      }
    }
    if (!Object.keys(qmap).length) return;
    for (const r of top) {
      if (qmap[r.symbol]) {
        r.livePrice = qmap[r.symbol].price;
        r.liveChgPct = qmap[r.symbol].pct;
      }
    }
    if (Array.isArray(desk?.marketGate?.indexes)) {
      for (const ix of desk.marketGate.indexes) {
        if (qmap[ix.symbol]) {
          ix.livePrice = qmap[ix.symbol].price;
          ix.liveChgPct = qmap[ix.symbol].pct;
        }
      }
    }
    desk.quotesRefreshedAt = nowIso;
    fs.writeFileSync(DESK_PATH, JSON.stringify(desk, null, 2) + '\n', 'utf8');
  } catch {
    // Non-fatal: preserve existing a_share_desk.json
  }
}

async function main() {
  const [cnRes, glRes, crRes, fgRes, flRes, hdRes] = await Promise.allSettled([
    fetchChinaIndices(),
    fetchGlobalMacro(),
    fetchCryptoPrices(),
    fetchFearGreed(),
    fetchMultiMarketFlash(),
    fetchOfficialHeadlines()
  ]);

  const markets = {
    ...(prev.markets || {}),
    ...(cnRes.status === 'fulfilled' ? cnRes.value : {}),
    ...(glRes.status === 'fulfilled' ? glRes.value : {})
  };
  const crypto = {
    ...(prev.crypto || {}),
    ...(crRes.status === 'fulfilled' ? crRes.value : {})
  };
  const sentiment = (fgRes.status === 'fulfilled' && fgRes.value) ? fgRes.value : prev.sentiment;
  const rawFlash = (flRes.status === 'fulfilled' && flRes.value.length > 0) ? flRes.value : (prev.cnFlash || []);
  const rawHeadlines = (hdRes.status === 'fulfilled' && hdRes.value.length > 0) ? hdRes.value : (prev.headlines || []);

  // Attach deterministic cross-market impact transmission mapping
  const mapper = createNewsMapper();
  const cnFlash = rawFlash.map(item => ({
    ...item,
    impact: mapper.analyzeItem(item)
  }));
  const headlines = rawHeadlines.map(item => ({
    ...item,
    impact: mapper.analyzeItem(item)
  }));

  const nowIso = getBeijingIso();
  const archive = updateNewsArchive(cnFlash, headlines, nowIso);
  const dailyBrief = buildDailyBrief(markets, sentiment, cnFlash, nowIso);

  const payload = {
    schemaVersion: 2,
    updatedAt: nowIso,
    markets,
    crypto,
    sentiment,
    cnFlash,
    headlines,
    dailyBrief
  };

  fs.writeFileSync(LIVE_PATH, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  await updateCyclesRadar().catch(() => {});
  await refreshAShareDeskQuotes(nowIso).catch(() => {});
  const flashMatched = cnFlash.filter(x => x.impact?.matched).length;
  const headMatched = headlines.filter(x => x.impact?.matched).length;
  console.log(
    `📡 实时水位抓取完成：A股/宏观 ${Object.keys(markets).length} 项（成交额 ${markets.cnTurnover?.label || '--'}） · ` +
    `加密 ${Object.keys(crypto).length} 项 · 情绪 ${sentiment?.value ?? '--'} · ` +
    `跨市场快讯 ${cnFlash.length} 条（命中 ${flashMatched}） · 官方公告 ${headlines.length} 条（命中 ${headMatched}） · ` +
    `14日归档 ${archive.items.length} 条（7日热题 ${archive.themeTrends7d.length}）`
  );
}

main().catch(err => {
  console.error('❌ 实时抓取异常:', err);
  process.exit(1);
});
