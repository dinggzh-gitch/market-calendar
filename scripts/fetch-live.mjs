import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const LIVE_PATH = path.join(ROOT, 'data', 'live_pulse.json');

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
      'User-Agent': 'Mozilla/5.0 (compatible; MarketCalendarBot/2.0)',
      ...(opts.headers || {})
    }
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
}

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

// 2. Global Macro Benchmarks via Yahoo Finance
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

// 5. Chinese 7x24 Financial Flash (WallstreetCN primary, Sina Finance fallback)
async function fetchChineseFlash() {
  try {
    const res = await fetchWithTimeout('https://api-one-wscn.awtmt.com/apiv1/content/lives?channel=global-channel&limit=10');
    const j = await res.json();
    const items = j?.data?.items || [];
    const parsed = items
      .map(it => {
        const text = (it.title || it.content_text || '').replace(/\s+/g, ' ').trim();
        const ts = it.display_time ? getBeijingIso(new Date(it.display_time * 1000)).slice(5, 16).replace('T', ' ') : '';
        return {
          time: ts,
          text: text.slice(0, 140),
          important: (it.score || 1) >= 2,
          source: '华尔街见闻'
        };
      })
      .filter(x => x.text.length > 6)
      .slice(0, 8);
    if (parsed.length) return parsed;
  } catch {}

  try {
    const res = await fetchWithTimeout('https://zhibo.sina.com.cn/api/zhibo/feed?page=1&page_size=8&zhibo_id=152&type=0');
    const j = await res.json();
    const items = j?.result?.data?.feed?.list || [];
    return items.map(it => ({
      time: (it.create_time || '').slice(5, 16),
      text: (it.rich_text || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 140),
      important: false,
      source: '新浪7×24'
    })).filter(x => x.text.length > 6);
  } catch {
    return [];
  }
}

// 6. Official Federal Reserve RSS Headlines
function parseRssItems(xml, sourceName, max = 3) {
  const items = [];
  const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
  const decodeEntities = (str) => str
    .replace(/&#39;/g, "'").replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"').replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  let m;
  while ((m = itemRegex.exec(xml)) !== null && items.length < max) {
    const block = m[1];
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
  const [chinaR, globalR, cryptoR, fngR, cnFlashR, rssR] = await Promise.allSettled([
    fetchChinaIndices(),
    fetchGlobalMacro(),
    fetchCryptoPrices(),
    fetchFearGreed(),
    fetchChineseFlash(),
    fetchOfficialHeadlines()
  ]);

  const china = chinaR.status === 'fulfilled' && Object.keys(chinaR.value).length ? chinaR.value : {};
  const global = globalR.status === 'fulfilled' && Object.keys(globalR.value).length ? globalR.value : {};
  const crypto = cryptoR.status === 'fulfilled' && Object.keys(cryptoR.value).length ? cryptoR.value : {};
  const sentiment = fngR.status === 'fulfilled' && fngR.value ? fngR.value : prev.sentiment;
  const cnFlash = cnFlashR.status === 'fulfilled' && cnFlashR.value.length ? cnFlashR.value : (prev.cnFlash || []);
  const headlines = rssR.status === 'fulfilled' && rssR.value.length ? rssR.value : (prev.headlines || []);

  const live = {
    schemaVersion: 2,
    updatedAt: getBeijingIso(),
    markets: { ...(prev.markets || {}), ...china, ...global },
    crypto: { ...(prev.crypto || {}), ...crypto },
    sentiment,
    cnFlash,
    headlines
  };

  fs.writeFileSync(LIVE_PATH, JSON.stringify(live, null, 2) + '\n', 'utf8');
  console.log(`📡 实时水位抓取完成：A股/宏观 ${Object.keys(live.markets).length} 项 · 加密 ${Object.keys(live.crypto).length} 项 · 情绪 ${sentiment ? sentiment.value : 'N/A'} · 7×24快讯 ${cnFlash.length} 条 · 美联储动态 ${headlines.length} 条`);
}

main().catch(err => {
  console.error('⚠️ 实时水位抓取异常（保留已有快照）:', err.message);
  process.exit(0);
});
