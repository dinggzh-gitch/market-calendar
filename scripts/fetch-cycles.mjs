import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const OUT_PATH = path.join(ROOT, 'data', 'cycles_radar.json');

const SINA_FUTURES_URL =
  'https://stock2.finance.sina.com.cn/futures/api/jsonp.php/var%20_data=/InnerFuturesNewService.getDailyKLine?symbol=';

const CYCLE_DEFS = [
  {
    id: 'livestock',
    name: '生猪 / 养殖周期',
    primary: ['LH0', '生猪'],
    extras: [['M0', '豆粕'], ['C0', '玉米'], ['JD0', '鸡蛋']],
    mainboardStocks: ['牧原股份(002714)', '新希望(000876)', '正邦科技(002157)'],
    driver: '能繁母猪去产能→10个月后供给收缩；低位紧盯亏损去化与龙头单峰吸筹'
  },
  {
    id: 'lithium',
    name: '锂电 / 碳酸锂周期',
    primary: ['LC0', '碳酸锂'],
    extras: [],
    mainboardStocks: ['天齐锂业(002466)', '赣锋锂业(002460)', '盐湖股份(000792)'],
    driver: '高成本矿停产出清 + 储能与固态电池拉动边际需求'
  },
  {
    id: 'solar_silicon',
    name: '光伏 / 工业硅反内卷',
    primary: ['SI0', '工业硅'],
    extras: [],
    mainboardStocks: ['通威股份(600438)', '合盛硅业(603260)', '隆基绿能(601012)'],
    driver: '价格跌穿现金成本→行业自律限产与落后产能出清'
  },
  {
    id: 'industrial_metals',
    name: '有色工业金属（铜铝锡锌）',
    primary: ['CU0', '沪铜'],
    extras: [['AL0', '沪铝'], ['SN0', '沪锡'], ['ZN0', '沪锌']],
    mainboardStocks: ['紫金矿业(601899)', '中国铝业(601600)', '锡业股份(000960)'],
    driver: '矿端资本开支不足 + AI 电力与算力中心耗铜耗锡刚需'
  },
  {
    id: 'precious_metals',
    name: '贵金属（金银）周期',
    primary: ['AU0', '沪金'],
    extras: [['AG0', '沪银']],
    mainboardStocks: ['山东黄金(600547)', '中金黄金(600489)', '山金国际(000975)', '兴业银锡(000426)'],
    driver: '全球降息周期 + 央行持续购金 + 地缘避险定价'
  },
  {
    id: 'soda_glass',
    name: '纯碱 / 玻璃建材化工',
    primary: ['SA0', '纯碱'],
    extras: [['FG0', '玻璃'], ['SC0', '原油']],
    mainboardStocks: ['博源化工(000683)', '旗滨集团(601636)', '中国巨石(600176)'],
    driver: '产线冷修停产去供给 + 竣工与光伏玻璃需求边际修复'
  },
  {
    id: 'chem_fiber_fert',
    name: '煤化工 / 化纤 / 农化春耕',
    primary: ['MA0', '甲醇'],
    extras: [['TA0', 'PTA'], ['UR0', '尿素'], ['RU0', '橡胶']],
    mainboardStocks: ['万华化学(600309)', '宝丰能源(600989)', '华鲁恒升(600426)'],
    driver: '煤油价差优势 + 行业扩产尾声 + 春季农化与下游补库'
  },
  {
    id: 'coal_steel',
    name: '煤炭 / 钢铁黑色周期',
    primary: ['JM0', '焦煤'],
    extras: [['RB0', '螺纹钢']],
    mainboardStocks: ['中国神华(601088)', '陕西煤业(601225)', '盘江股份(600395)'],
    driver: '高股息防守底 + 供给端产能压减与旺季复工补库'
  },
  {
    id: 'paper',
    name: '造纸 / 纸浆周期',
    primary: ['SP0', '纸浆'],
    extras: [],
    mainboardStocks: ['太阳纸业(002078)', '仙鹤股份(603733)', '山鹰国际(600567)'],
    driver: '纸浆成本低位改善造纸毛利，需求回暖触发顺价提价周期'
  },
  {
    id: 'shipping',
    name: '航运 / 集运欧线周期',
    primary: ['EC0', '集运欧线'],
    extras: [],
    mainboardStocks: ['中远海控(601919)', '招商轮船(601872)', '中远海能(600026)'],
    driver: '运力投放节奏与航线地缘扰动共振，高弹性运价周期'
  }
];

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

export function classifyStage(m) {
  const { pos250, pos60, r5, r20 } = m;
  if (pos250 <= 32 && (r5 >= 1.2 || r20 >= 2.5)) return '底部拐头';
  if (pos250 <= 25 || (pos250 <= 35 && r20 <= -2.0)) return '左侧筑底';
  if ((pos250 >= 68 && r20 <= -5.0) || r20 <= -12.0) return '高位回落';
  if (pos250 >= 65 && r20 >= 1.0) return '景气主升';
  if (pos60 <= 25 && r5 >= 1.5) return '波段企稳';
  return '中位震荡';
}

async function fetchFuturesSeries(symbol) {
  try {
    const res = await fetch(SINA_FUTURES_URL + encodeURIComponent(symbol), {
      signal: AbortSignal.timeout(9000),
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; MarketCalendarBot/2.3)',
        'Referer': 'https://finance.sina.com.cn/'
      }
    });
    if (!res.ok) return null;
    const txt = await res.text();
    const start = txt.indexOf('[');
    const end = txt.lastIndexOf(']');
    if (start < 0 || end <= start) return null;
    const rows = JSON.parse(txt.slice(start, end + 1)).filter(x => x && x.d && Number(x.c) > 0);
    if (rows.length < 25) return null;

    const sub250 = rows.slice(-Math.min(250, rows.length));
    const sub60 = rows.slice(-Math.min(60, rows.length));
    const closes = sub250.map(x => Number(x.c));
    const cur = closes[closes.length - 1];
    if (!Number.isFinite(cur) || cur <= 0) return null;

    const lo250 = Math.min(...sub250.map(x => Number(x.l)));
    const hi250 = Math.max(...sub250.map(x => Number(x.h)));
    const lo60 = Math.min(...sub60.map(x => Number(x.l)));
    const hi60 = Math.max(...sub60.map(x => Number(x.h)));
    const pos250 = ((cur - lo250) / Math.max(hi250 - lo250, 1e-6)) * 100;
    const pos60 = ((cur - lo60) / Math.max(hi60 - lo60, 1e-6)) * 100;
    const r5 = closes.length >= 6 ? ((cur / closes[closes.length - 6]) - 1) * 100 : 0;
    const r20 = closes.length >= 21 ? ((cur / closes[closes.length - 21]) - 1) * 100 : 0;

    return {
      symbol,
      date: String(sub250[sub250.length - 1].d).slice(0, 10),
      price: Number(cur.toFixed(2)),
      r5: Number(r5.toFixed(2)),
      r20: Number(r20.toFixed(2)),
      pos60: Number(Math.max(0, Math.min(100, pos60)).toFixed(1)),
      pos250: Number(Math.max(0, Math.min(100, pos250)).toFixed(1)),
      lo250: Number(lo250.toFixed(2)),
      hi250: Number(hi250.toFixed(2))
    };
  } catch {
    return null;
  }
}

export async function updateCyclesRadar() {
  let prev = null;
  if (fs.existsSync(OUT_PATH)) {
    try { prev = JSON.parse(fs.readFileSync(OUT_PATH, 'utf8')); } catch {}
  }

  const allSyms = new Set();
  for (const d of CYCLE_DEFS) {
    allSyms.add(d.primary[0]);
    for (const [s] of d.extras) allSyms.add(s);
  }

  const symArr = Array.from(allSyms);
  const settled = await Promise.allSettled(symArr.map(s => fetchFuturesSeries(s)));
  const fetched = {};
  settled.forEach((r, i) => {
    if (r.status === 'fulfilled' && r.value) fetched[symArr[i]] = r.value;
  });

  const sectors = [];
  const stageCounts = {};
  for (const d of CYCLE_DEFS) {
    const [pSym, pName] = d.primary;
    const pm = fetched[pSym];
    if (!pm) continue;
    const stage = classifyStage(pm);
    stageCounts[stage] = (stageCounts[stage] || 0) + 1;

    const extras = [];
    for (const [eSym, eName] of d.extras) {
      const em = fetched[eSym];
      if (!em) continue;
      extras.push({
        symbol: eSym,
        name: eName,
        price: em.price,
        r5: em.r5,
        r20: em.r20,
        pos250: em.pos250,
        stage: classifyStage(em)
      });
    }

    sectors.push({
      id: d.id,
      name: d.name,
      primarySymbol: pSym,
      primaryName: pName,
      date: pm.date,
      price: pm.price,
      r5: pm.r5,
      r20: pm.r20,
      pos60: pm.pos60,
      pos250: pm.pos250,
      lo250: pm.lo250,
      hi250: pm.hi250,
      stage,
      extras,
      mainboardStocks: d.mainboardStocks,
      driver: d.driver
    });
  }

  if (sectors.length < 5 && prev && Array.isArray(prev.sectors) && prev.sectors.length >= 5) {
    console.log(`⚠️ 周期期货源返回偏少(${sectors.length})，保留上一份 data/cycles_radar.json`);
    return prev;
  }

  const payload = {
    schemaVersion: 1,
    updatedAt: getBeijingIso(),
    count: sectors.length,
    stageCounts,
    sectors
  };
  fs.writeFileSync(OUT_PATH, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  console.log(`🧭 全周期行业钟摆已更新：${sectors.length}/10 大循环行业（${Object.entries(stageCounts).map(([k, v]) => `${k} ${v}`).join(' · ')}）`);
  return payload;
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('fetch-cycles.mjs')) {
  updateCyclesRadar().catch(err => {
    console.error('❌ 周期雷达抓取失败:', err);
    process.exit(1);
  });
}
