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
      'User-Agent': 'Mozilla/5.0 (compatible; MarketCalendarBot/2.1)',
      ...(opts.headers || {})
    }
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
}

const cleanText = (s) => String(s || '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&#39;|&apos;/g, "'")
  .replace(/&quot;/g, '"')
  .replace(/&amp;/g, '&')
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&nbsp;/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

const safeLink = (u) => {
  try {
    const p = new URL(u);
    if (p.protocol === 'https:' && ['wallstreetcn.com', 'finance.sina.com.cn', 'www.sse.com.cn', 'www.federalreserve.gov'].includes(p.hostname)) {
      return p.href;
    }
  } catch {}
  return '';
};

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

// 5. Multi-source deduplicated 7x24 Financial Flash (WallstreetCN Global + A-Share + Sina Finance)
async function fetchChineseFlash() {
  const parseWscn = (items, isAShare) => (items || [])
    .filter(it => it && !it.is_priced && !+it.is_delete)
    .map(it => {
      const text = cleanText(it.title || it.content_text);
      const tsMs = Number(it.display_time) * 1000;
      const iso = Number.isFinite(tsMs) && tsMs > 0 ? getBeijingIso(new Date(tsMs)) : '';
      return {
        ts: tsMs || 0,
        time: iso ? iso.slice(5, 16).replace('T', ' ') : '',
        text: text.length > 130 ? text.slice(0, 129) + '…' : text,
        link: safeLink(it.uri || ''),
        ashare: isAShare || !!it.channels?.includes('a-stock-channel') || /\.(SH|SZ|BJ)\b|A股|上证|深证|创业板|科创板|沪指|沪深|北交所|中证|证监会|上交所|深交所|港股|央行|财政部|工信部|发改委|国常会|涨停|跌停/.test(text),
        important: Number(it.score) >= 2,
        source: isAShare ? '见闻·A股' : '见闻·全球'
      };
    })
    .filter(x => x.text.length >= 6 && x.ts > 0);

  const [gR, aR, sR] = await Promise.allSettled([
    fetchWithTimeout('https://api-one-wscn.awtmt.com/apiv1/content/lives?channel=global-channel&limit=16').then(r => r.json()),
    fetchWithTimeout('https://api-one-wscn.awtmt.com/apiv1/content/lives?channel=a-stock-channel&limit=14').then(r => r.json()),
    fetchWithTimeout('https://zhibo.sina.com.cn/api/zhibo/feed?page=1&page_size=14&zhibo_id=152&type=0').then(r => r.json())
  ]);

  const raw = [];
  if (gR.status === 'fulfilled') raw.push(...parseWscn(gR.value?.data?.items, false));
  if (aR.status === 'fulfilled') raw.push(...parseWscn(aR.value?.data?.items, true));
  if (sR.status === 'fulfilled') {
    const list = sR.value?.result?.data?.feed?.list || [];
    for (const it of list) {
      const copy = cleanText(it.rich_text);
      if (copy.length < 6) continue;
      let ext = {};
      try { ext = JSON.parse(it.ext) || {}; } catch {}
      const tsMs = Date.parse(String(it.create_time || '').replace(' ', 'T') + '+08:00') || 0;
      const iso = tsMs ? getBeijingIso(new Date(tsMs)) : '';
      raw.push({
        ts: tsMs,
        time: iso ? iso.slice(5, 16).replace('T', ' ') : '',
        text: copy.length > 130 ? copy.slice(0, 129) + '…' : copy,
        link: safeLink(ext.docurl || ''),
        ashare: /\.(SH|SZ|BJ)\b|A股|上证|深证|创业板|科创板|沪指|沪深|北交所|中证|证监会|上交所|深交所|港股|央行|财政部|工信部|发改委|国常会|涨停|跌停|ETF|期货|券商|公告/.test(copy),
        important: Number(it.is_focus) === 1,
        source: '新浪7×24'
      });
    }
  }

  raw.sort((a, b) => b.ts - a.ts);
  const deduped = [];
  const seenKeys = new Set();
  for (const item of raw) {
    const norm = item.text.replace(/[\s【】()（）:：,，。…]/g, '').slice(0, 26).toLowerCase();
    const linkKey = item.link || norm;
    if (seenKeys.has(linkKey) || seenKeys.has(norm)) continue;
    seenKeys.add(linkKey);
    seenKeys.add(norm);
    deduped.push({
      time: item.time,
      text: item.text,
      link: item.link,
      ashare: item.ashare,
      important: item.important,
      source: item.source
    });
    if (deduped.length >= 20) break;
  }
  return deduped;
}

// 6. Official Announcements: SSE Exchange + Federal Reserve RSS
function parseRssItems(xml, sourceName, max = 3) {
  const items = [];
  const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
  let m;
  while ((m = itemRegex.exec(xml)) !== null && items.length < max) {
    const block = m[1];
    const getTag = (tag) => {
      const r = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
      return r ? cleanText(r[1]) : '';
    };
    const title = getTag('title');
    const link = safeLink(getTag('link'));
    const pubDate = getTag('pubDate');
    if (title && link) {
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
  const [sseR, fedR, spR] = await Promise.allSettled([
    fetchSseHeadlines(),
    fetchWithTimeout('https://www.federalreserve.gov/feeds/press_monetary.xml').then(r => r.text()).then(xml => parseRssItems(xml, '美联储政策', 3)),
    fetchWithTimeout('https://www.federalreserve.gov/feeds/speeches.xml').then(r => r.text()).then(xml => parseRssItems(xml, '美联储讲话', 3))
  ]);
  const merged = [];
  for (const r of [sseR, fedR, spR]) {
    if (r.status === 'fulfilled') merged.push(...r.value);
  }
  return merged.sort((a, b) => (b.date || '').localeCompare(a.date || '')).slice(0, 10);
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
  console.log(`📡 实时水位抓取完成：A股/宏观 ${Object.keys(live.markets).length} 项 · 加密 ${Object.keys(live.crypto).length} 项 · 情绪 ${sentiment ? sentiment.value : 'N/A'} · 多源快讯 ${cnFlash.length} 条 · 官方公告 ${headlines.length} 条`);
}

main().catch(err => {
  console.error('⚠️ 实时水位抓取异常（保留已有快照）:', err.message);
  process.exit(0);
});
