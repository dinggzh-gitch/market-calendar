import fs from 'node:fs';
import path from 'node:path';
import { createNewsMapper } from './news-mapper.mjs';

const ROOT = process.cwd();
const LIVE_PATH = path.join(ROOT, 'data', 'live_pulse.json');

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

// 1. A-Share & Hong Kong via Tencent Quote
async function fetchChinaIndices() {
  const codes = [
    { key: 'sh', code: 'sh000001', name: '上证指数' },
    { key: 'cyb', code: 'sz399006', name: '创业板指' },
    { key: 'kc50', code: 'sh000688', name: '科创50' },
    { key: 'hstech', code: 'hkHSTECH', name: '恒生科技' }
  ];
  const res = await fetchWithTimeout(`https://qt.gtimg.cn/q=${codes.map(c => c.code).join(',')}`);
  const buf = await res.arrayBuffer();
  const text = new TextDecoder('gbk').decode(buf);
  const out = {};
  for (const item of codes) {
    const m = text.match(new RegExp(`v_${item.code}="([^"]+)"`));
    if (!m) continue;
    const f = m[1].split('~');
    const price = parseFloat(f[3]);
    const pct = parseFloat(f[32]);
    if (Number.isFinite(price) && price > 0) {
      out[item.key] = {
        name: item.name,
        price: Number(price.toFixed(2)),
        changePct: Number.isFinite(pct) ? Number(pct.toFixed(2)) : 0,
        source: 'Tencent'
      };
    }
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

  const payload = {
    schemaVersion: 2,
    updatedAt: getBeijingIso(),
    markets,
    crypto,
    sentiment,
    cnFlash,
    headlines
  };

  fs.writeFileSync(LIVE_PATH, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  const flashMatched = cnFlash.filter(x => x.impact?.matched).length;
  const headMatched = headlines.filter(x => x.impact?.matched).length;
  console.log(
    `📡 实时水位抓取完成：A股/宏观 ${Object.keys(markets).length} 项 · 加密 ${Object.keys(crypto).length} 项 · ` +
    `情绪 ${sentiment?.value ?? '--'} · 跨市场快讯 ${cnFlash.length} 条（命中传导 ${flashMatched}） · ` +
    `官方公告 ${headlines.length} 条（命中传导 ${headMatched}）`
  );
}

main().catch(err => {
  console.error('❌ 实时抓取异常:', err);
  process.exit(1);
});
