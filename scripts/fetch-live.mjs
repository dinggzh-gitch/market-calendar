import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const LIVE_PATH = path.join(ROOT, 'data', 'live_pulse.json');

function getBeijingIso() {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false
  }).formatToParts(now);
  const m = Object.fromEntries(parts.map(p => [p.type, p.value]));
  const hh = m.hour === '24' ? '00' : m.hour;
  return `${m.year}-${m.month}-${m.day}T${hh}:${m.minute}:${m.second}+08:00`;
}

async function fetchWithTimeout(url, opts = {}, ms = 9000) {
  const res = await fetch(url, {
    ...opts,
    signal: AbortSignal.timeout(ms),
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; MarketCalendarBot/1.0)',
      ...(opts.headers || {})
    }
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
}

// Load existing pulse as fallback so a transient API error never wipes valid data
let prev = { markets: {}, crypto: {}, sentiment: null, headlines: [] };
if (fs.existsSync(LIVE_PATH)) {
  try { prev = JSON.parse(fs.readFileSync(LIVE_PATH, 'utf8')); } catch {}
}

// 1. A-Share & Hong Kong via Tencent Quote (fast, free, GBK encoded)
async function fetchChinaIndices() {
  const codes = [
    { key: 'sh', code: 'sh000001', name: '上证指数' },
    { key: 'cyb', code: 'sz399006', name: '创业板指' },
    { key: 'kc50', code: 'sh000688', name: '科创50' },
    { key: 'hstech', code: 'hkHSTECH', name: '恒生科技' }
  ];
  const url = `https://qt.gtimg.cn/q=${codes.map(c => c.code).join(',')}`;
  const res = await fetchWithTimeout(url);
  const buf = await res.arrayBuffer();
  const text = new TextDecoder('gbk').decode(buf);
  const out = {};
  for (const item of codes) {
    const m = text.match(new RegExp(`v_${item.code}="([^"]+)"`));
    if (!m) continue;
    const f = m[1].split('~');
    const price = parseFloat(f[3]);
    const pct = parseFloat(f[32]);
    if (Number.isFinite(price)) {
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

// 2. Global Macro Benchmarks via Yahoo Finance chart API (free public JSON)
async function fetchYahooSymbol(symbol, name) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=5d&interval=1d`;
  const res = await fetchWithTimeout(url);
  const json = await res.json();
  const meta = json?.chart?.result?.[0]?.meta;
  if (!meta || !Number.isFinite(meta.regularMarketPrice)) return null;
  const price = meta.regularMarketPrice;
  const prevClose = meta.chartPreviousClose || meta.previousClose || price;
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
    const key = targets[i][1];
    if (r.status === 'fulfilled' && r.value) out[key] = r.value;
  });
  return out;
}

// 3. Crypto Spot via CoinGecko (fallback: OKX public API)
async function fetchCryptoPrices() {
  try {
    const url = 'https://api.coingecko.com/api/v3/simple/price?ids=bitcoin,ethereum,solana&vs_currencies=usd&include_24hr_change=true';
    const res = await fetchWithTimeout(url);
    const j = await res.json();
    if (j?.bitcoin?.usd) {
      return {
        btc: { name: 'BTC', price: Math.round(j.bitcoin.usd), changePct: Number((j.bitcoin.usd_24h_change || 0).toFixed(2)), source: 'CoinGecko' },
        eth: { name: 'ETH', price: Number((j.ethereum?.usd || 0).toFixed(2)), changePct: Number((j.ethereum?.usd_24h_change || 0).toFixed(2)), source: 'CoinGecko' },
        sol: { name: 'SOL', price: Number((j.solana?.usd || 0).toFixed(2)), changePct: Number((j.solana?.usd_24h_change || 0).toFixed(2)), source: 'CoinGecko' }
      };
    }
  } catch {}

  // Fallback: OKX Public Tickers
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

// 5. Official Macro RSS Headlines (Federal Reserve Monetary Policy + Press Releases)
function parseRssItems(xml, sourceName, max = 4) {
  const items = [];
  const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
  let m;
  while ((m = itemRegex.exec(xml)) !== null && items.length < max) {
    const block = m[1];
    const decodeEntities = (str) => str
      .replace(/&#39;/g, "'")
      .replace(/&apos;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>');
    const getTag = (tag) => {
      const r = block.match(new RegExp(`<${tag}[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?<\\/${tag}>`, 'i'));
      return r ? decodeEntities(r[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()) : '';
    };
    const title = getTag('title');
    const link = getTag('link');
    const pubDate = getTag('pubDate');
    if (title) {
      let dateIso = '';
      try {
        const d = new Date(pubDate);
        if (!isNaN(d.getTime())) dateIso = d.toISOString().slice(0, 10);
      } catch {}
      items.push({ title, link, date: dateIso, source: sourceName });
    }
  }
  return items;
}

async function fetchOfficialHeadlines() {
  const feeds = [
    ['https://www.federalreserve.gov/feeds/press_monetary.xml', '美联储货币政策'],
    ['https://www.federalreserve.gov/feeds/speeches.xml', '美联储官员讲话']
  ];
  const results = await Promise.allSettled(feeds.map(([url, name]) =>
    fetchWithTimeout(url).then(r => r.text()).then(xml => parseRssItems(xml, name, 3))
  ));
  const merged = [];
  for (const r of results) {
    if (r.status === 'fulfilled') merged.push(...r.value);
  }
  return merged.sort((a, b) => (b.date || '').localeCompare(a.date || '')).slice(0, 6);
}

async function main() {
  const [chinaR, globalR, cryptoR, fngR, rssR] = await Promise.allSettled([
    fetchChinaIndices(),
    fetchGlobalMacro(),
    fetchCryptoPrices(),
    fetchFearGreed(),
    fetchOfficialHeadlines()
  ]);

  const china = chinaR.status === 'fulfilled' && Object.keys(chinaR.value).length ? chinaR.value : {};
  const global = globalR.status === 'fulfilled' && Object.keys(globalR.value).length ? globalR.value : {};
  const crypto = cryptoR.status === 'fulfilled' && Object.keys(cryptoR.value).length ? cryptoR.value : {};
  const sentiment = fngR.status === 'fulfilled' && fngR.value ? fngR.value : prev.sentiment;
  const headlines = rssR.status === 'fulfilled' && rssR.value.length ? rssR.value : (prev.headlines || []);

  const mergedMarkets = { ...(prev.markets || {}), ...china, ...global };
  const mergedCrypto = { ...(prev.crypto || {}), ...crypto };

  const live = {
    schemaVersion: 1,
    updatedAt: getBeijingIso(),
    markets: mergedMarkets,
    crypto: mergedCrypto,
    sentiment,
    headlines
  };

  fs.writeFileSync(LIVE_PATH, JSON.stringify(live, null, 2) + '\n', 'utf8');
  console.log(`📡 实时水位抓取完成：A股/宏观 ${Object.keys(mergedMarkets).length} 项 · 加密 ${Object.keys(mergedCrypto).length} 项 · 情绪 ${sentiment ? sentiment.value : 'N/A'} · 官方动态 ${headlines.length} 条`);
}

main().catch(err => {
  console.error('⚠️ 实时水位抓取异常（不影响已有数据）:', err.message);
  process.exit(0);
});
