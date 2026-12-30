/**
 * Progressive modular enhancements for market-calendar-site:
 * 1. A-Share Mainboard ("沪深主板可买") badge & filter toggle across Events + News Radar
 * 2. 10-Sector × 23-Futures Cyclical Pendulum Thermometer in #view-cycles
 * 3. Sanitized Public A-Share Mainboard Wyckoff Desk & 4-Index Gate (ZERO private holdings)
 * 4. Real-time A-Share Tencent JSONP live quotes inside #view-lab Watchlist
 */
(() => {
  const LS_MB_ONLY = 'mc_mainboard_only_v1';
  const LS_WATCH = 'pb_workbench_watch_v1';

  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[c]);

  // Known ChiNext (300/301) & STAR (688/689) company names referenced in events/taxonomy
  const CHINEXT_NAMES = new Set([
    '宁德时代', '阳光电源', '中际旭创', '新易盛', '东方财富', '同花顺', '迈瑞医疗', '亿纬锂能',
    '天孚通信', '胜宏科技', '蓝思科技', '昆仑万维', '润泽科技', '光环新网', '指南针', '温氏股份',
    '锦浪科技', '爱美客', '卓胜微', '神州泰岳', '飞天诚信', '数字认证', '汇川技术', '智飞生物',
    '药明生物', '中科创达', '芒果超媒', '软通动力', '中文在线', '掌趣科技', '三环集团', '菲菱科思',
    '协创数据', '长芯博创', '博创科技', '景嘉微', '华大九天', '朗新集团', '开立医疗', '康龙化成'
  ]);
  const STAR_NAMES = new Set([
    '中芯国际', '寒武纪', '海光信息', '金山办公', '国盾量子', '绿的谐波', '中科星图', '百济神州',
    '恒玄科技', '澜起科技', '中微公司', '联影医疗', '传音控股', '石头科技', '安恒信息', '永信至诚',
    '盛美上海', '拓荆科技', '华海清科', '沪硅产业', '芯原股份', '复旦微电', '华润微', '龙芯中科',
    '晶科能源', '天合光能', '阿特斯', '固德威', '禾迈股份', '派能科技', '道通科技', '虹软科技',
    '乐鑫科技', '翱捷科技', '云天励飞', '云从科技', '合合信息', '中控技术', '奥比中光', '埃夫特'
  ]);

  function classifyAShareItem(raw) {
    const text = String(raw || '').trim();
    if (!text) return { kind: 'other', label: '' };
    if (/ETF|LOF|指数|基金/i.test(text)) return { kind: 'etf', label: 'ETF' };

    const codeMatch = text.match(/(?:sh|sz|bj)?(\d{6})/i);
    if (codeMatch) {
      const code = codeMatch[1];
      if (/^(300|301)/.test(code)) return { kind: 'restricted', label: '创业板' };
      if (/^(688|689)/.test(code)) return { kind: 'restricted', label: '科创板' };
      if (/^(43|83|87|920)/.test(code)) return { kind: 'restricted', label: '北交所' };
      if (/^(600|601|603|605|000|001|002|003)/.test(code)) return { kind: 'mainboard', label: '主板' };
    }

    for (const nm of CHINEXT_NAMES) {
      if (text.includes(nm)) return { kind: 'restricted', label: '创业板' };
    }
    for (const nm of STAR_NAMES) {
      if (text.includes(nm)) return { kind: 'restricted', label: '科创板' };
    }
    // Pure US ticker / crypto ticker check
    if (/^[A-Z0-9.\-]{1,6}$/.test(text)) return { kind: 'other', label: '' };
    // Chinese A-share company name not in restricted lists
    if (/[\u4e00-\u9fa5]{2,}/.test(text)) return { kind: 'mainboard', label: '主板' };
    return { kind: 'other', label: '' };
  }

  // ==================== 1. MAINBOARD TOGGLE & ENHANCERS ====================
  let mbOnly = localStorage.getItem(LS_MB_ONLY) === '1';

  function applyMbBodyClass() {
    document.body.classList.toggle('mb-filter-on', mbOnly);
    const btn = document.getElementById('mainboardFilterBtn');
    if (btn) {
      btn.classList.toggle('active', mbOnly);
      btn.setAttribute('aria-pressed', String(mbOnly));
    }
  }

  function mountHeaderToggle() {
    const actions = document.querySelector('.topbar-actions');
    if (!actions || document.getElementById('mainboardFilterBtn')) return;
    const btn = document.createElement('button');
    btn.id = 'mainboardFilterBtn';
    btn.type = 'button';
    btn.className = 'mb-toggle-btn';
    btn.title = '开启后弱化标注创业板/科创板，突出沪深主板与 ETF 可买标的';
    btn.innerHTML = '<span class="mb-dot" aria-hidden="true"></span><span>主板可买</span>';
    btn.addEventListener('click', () => {
      mbOnly = !mbOnly;
      localStorage.setItem(LS_MB_ONLY, mbOnly ? '1' : '0');
      applyMbBodyClass();
    });
    actions.insertBefore(btn, actions.firstChild);
    applyMbBodyClass();
  }

  let enhancingDetail = false;
  function enhanceEventDetailStocks() {
    const el = document.getElementById('detailStocks');
    if (!el || enhancingDetail) return;
    if (el.querySelector('[data-mb-enhanced="1"]')) return;
    const rawText = el.textContent.trim();
    if (!rawText) return;

    enhancingDetail = true;
    try {
      el.dataset.rawStocks = rawText;
      // Split by major market segments like "A股：...；美股：...；加密：..."
      const segs = rawText.split(/([；;]\s*)/);
      let restrictedCnt = 0;
      let mainboardCnt = 0;
      let isAShareSeg = false;

      const htmlParts = segs.map(seg => {
        if (/^[；;]\s*$/.test(seg)) return '<br>';
        const trimmed = seg.trim();
        if (!trimmed) return '';
        if (/^A股[：:]/.test(trimmed)) {
          isAShareSeg = true;
          const rest = trimmed.replace(/^A股[：:]\s*/, '');
          const tokens = rest.split(/[、，,]/).map(t => t.trim()).filter(Boolean);
          const rendered = tokens.map(tok => {
            const cls = classifyAShareItem(tok);
            if (cls.kind === 'restricted') {
              restrictedCnt++;
              return `<span class="mb-tag mb-restricted" data-mb-restricted="1" title="需开通${cls.label}权限">${esc(tok)}<span class="mb-tag-pill">${cls.label}</span></span>`;
            }
            if (cls.kind === 'etf') {
              return `<span class="mb-tag mb-etf">${esc(tok)}<span class="mb-tag-pill">ETF</span></span>`;
            }
            if (cls.kind === 'mainboard') {
              mainboardCnt++;
              return `<span class="mb-tag mb-ok">${esc(tok)}<span class="mb-tag-pill">主板</span></span>`;
            }
            return `<span class="mb-tag">${esc(tok)}</span>`;
          }).join('');
          return `<div><strong style="margin-right:4px;">A股：</strong>${rendered}</div>`;
        }
        if (/^(美股|港股|加密|币圈|商品|宏观)[：:]/.test(trimmed)) {
          isAShareSeg = false;
          return `<div style="margin-top:4px;">${esc(trimmed)}</div>`;
        }
        if (isAShareSeg) {
          return `<div>${esc(trimmed)}</div>`;
        }
        return `<div>${esc(trimmed)}</div>`;
      });

      const note = restrictedCnt > 0
        ? `<div class="mb-stocks-note">权限标注：沪深主板可买 ${mainboardCnt} 项 · 创业板/科创板 ${restrictedCnt} 项（点右上角「主板可买」可一键弱化无权限标的）</div>`
        : '';
      el.innerHTML = `<div data-mb-enhanced="1">${htmlParts.join('')}${note}</div>`;
    } finally {
      enhancingDetail = false;
    }
  }

  let enhancingNews = false;
  function enhanceNewsTargetChips() {
    const body = document.getElementById('newsDetailBody');
    if (!body || enhancingNews) return;
    enhancingNews = true;
    try {
      body.querySelectorAll('[data-add-mkt="A股"]').forEach(btn => {
        if (btn.dataset.mbTagged === '1') return;
        const sym = btn.dataset.addSym || btn.textContent;
        const cls = classifyAShareItem(sym);
        btn.dataset.mbTagged = '1';
        if (cls.kind === 'restricted') {
          btn.dataset.mbRestricted = '1';
          btn.title = `${sym}（${cls.label}，需对应板块权限）`;
          const pill = document.createElement('span');
          pill.className = 'mb-tag-pill';
          pill.style.marginLeft = '4px';
          pill.textContent = cls.label;
          btn.appendChild(pill);
        } else if (cls.kind === 'mainboard') {
          const pill = document.createElement('span');
          pill.className = 'mb-tag-pill';
          pill.style.marginLeft = '4px';
          pill.textContent = '主板';
          btn.appendChild(pill);
        }
      });
    } finally {
      enhancingNews = false;
    }
  }

  // ==================== 2. 10-SECTOR CYCLICAL PENDULUM RADAR ====================
  let cyclesData = null;
  let activeCycleStage = 'all';

  function stageBadgeClass(stage) {
    if (stage === '底部拐头') return 'badge-cycle';
    if (stage === '左侧筑底') return 'badge-tech';
    if (stage === '景气主升') return 'badge-macro';
    if (stage === '高位回落') return 'badge-policy';
    return 'badge-neutral';
  }

  function prefillWatchlistForm({ name, code, eventTitle, logic, entry, stop }) {
    const navBtn = document.querySelector('.nav-tab[data-view="lab"]');
    if (navBtn) navBtn.click();
    const setVal = (id, val) => {
      const el = document.getElementById(id);
      if (el && val !== undefined && val !== null && val !== '') el.value = String(val);
    };
    setVal('wfSymbol', name);
    setVal('wfCode', code);
    setVal('wfEvent', eventTitle);
    setVal('wfLogic', logic);
    if (entry) setVal('wfEntryPrice', entry);
    if (stop) {
      setVal('wfStopPrice', stop);
      setVal('wfSpaceStop', `跌破防守线 ${stop}`);
    }
    const form = document.getElementById('watchForm');
    if (form) form.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function renderCyclesRadar() {
    const mount = document.getElementById('cyclesRadarMount');
    if (!mount) return;
    if (!cyclesData || !Array.isArray(cyclesData.sectors) || !cyclesData.sectors.length) {
      mount.innerHTML = '';
      return;
    }
    const sectors = cyclesData.sectors;
    const stages = ['底部拐头', '左侧筑底', '景气主升', '高位回落', '波段企稳', '中位震荡']
      .filter(st => sectors.some(s => s.stage === st));

    const filtered = activeCycleStage === 'all'
      ? sectors
      : sectors.filter(s => s.stage === activeCycleStage);

    const fmtPct = v => {
      const n = Number(v || 0);
      const cls = n > 0 ? 'chg-up' : n < 0 ? 'chg-down' : 'chg-flat';
      return `<span class="${cls}">${n > 0 ? '+' : ''}${n.toFixed(1)}%</span>`;
    };

    mount.innerHTML = `
      <div class="panel cycles-radar-panel">
        <div class="cycles-head-row">
          <div>
            <h2 class="section-heading" style="margin:0;">10 大传统循环行业钟摆温度计（23 期货主连 · 1 年分位）</h2>
            <p class="section-desc" style="margin:3px 0 0;">不止猪周期，全覆盖有色、锂电、光伏硅料、纯碱玻璃、煤化工化肥、煤钢、造纸、航运。GitHub Actions 每 2 小时自动刷新。</p>
          </div>
          <span class="badge badge-cycle mono">更新 ${(cyclesData.updatedAt || '').slice(5, 16).replace('T', ' ')}</span>
        </div>

        <div class="cycles-stage-bar" id="cyclesStageBar">
          <button class="chip ${activeCycleStage === 'all' ? 'active' : ''}" data-cstage="all">全部 (${sectors.length})</button>
          ${stages.map(st => {
            const cnt = sectors.filter(s => s.stage === st).length;
            return `<button class="chip ${activeCycleStage === st ? 'active' : ''}" data-cstage="${esc(st)}">${esc(st)} (${cnt})</button>`;
          }).join('')}
        </div>

        <div class="cycles-grid">
          ${filtered.map(s => {
            const fillCls = s.pos250 <= 32 ? 'low' : s.pos250 >= 68 ? 'high' : 'mid';
            const extrasHtml = (s.extras || []).length
              ? `<div class="cycle-extras">${s.extras.map(ex =>
                  `<span class="cycle-extra-chip mono">${esc(ex.name)} 1年${Math.round(ex.pos250)}% (${ex.r20 > 0 ? '+' : ''}${Number(ex.r20).toFixed(1)}%)</span>`
                ).join('')}</div>`
              : '';
            const stocksHtml = (s.mainboardStocks || []).map(st => {
              const m = st.match(/^(.+?)\((\d{6})\)$/);
              const nm = m ? m[1] : st;
              const cd = m ? m[2] : '';
              return `<button type="button" class="cycle-stock-btn" data-cycle-add-name="${esc(nm)}" data-cycle-add-code="${esc(cd)}" data-cycle-sector="${esc(s.name)}" data-cycle-stage="${esc(s.stage)}" data-cycle-pos="${Math.round(s.pos250)}">${esc(st)}</button>`;
            }).join('');
            return `
              <article class="cycle-card">
                <div class="cycle-card-top">
                  <div>
                    <h3 class="cycle-card-title">${esc(s.name)}</h3>
                    <div class="cycle-card-sub mono">${esc(s.primaryName)} ${s.price} · 5日 ${fmtPct(s.r5)} · 20日 ${fmtPct(s.r20)}</div>
                  </div>
                  <span class="badge ${stageBadgeClass(s.stage)}" style="flex-shrink:0;">${esc(s.stage)}</span>
                </div>
                <div class="cycle-gauge-wrap">
                  <span class="mono" style="font-size:11px;color:var(--ink-muted);min-width:56px;">1年分位</span>
                  <div class="cycle-gauge-track" title="1年区间 ${s.lo250} ~ ${s.hi250}">
                    <div class="cycle-gauge-fill ${fillCls}" style="width:${Math.max(4, Math.min(100, s.pos250))}%"></div>
                  </div>
                  <span class="mono" style="font-size:12px;font-weight:700;min-width:36px;text-align:right;">${Math.round(s.pos250)}%</span>
                </div>
                ${extrasHtml}
                <div class="cycle-driver">${esc(s.driver)}</div>
                <div class="cycle-stocks-row">
                  <span style="font-size:11px;color:var(--ink-muted);">主板代表(点选加入观察池)：</span>
                  ${stocksHtml}
                </div>
              </article>
            `;
          }).join('')}
        </div>
      </div>
    `;

    mount.querySelectorAll('[data-cstage]').forEach(btn => {
      btn.addEventListener('click', () => {
        activeCycleStage = btn.dataset.cstage;
        renderCyclesRadar();
      });
    });
    mount.querySelectorAll('[data-cycle-add-name]').forEach(btn => {
      btn.addEventListener('click', () => {
        prefillWatchlistForm({
          name: btn.dataset.cycleAddName,
          code: btn.dataset.cycleAddCode,
          eventTitle: `${btn.dataset.cycleSector}（${btn.dataset.cycleStage}）`,
          logic: `商品期货 1 年分位 ${btn.dataset.cyclePos}%（${btn.dataset.cycleStage}），跟踪沪深主板龙头低位威科夫缩量承接。`
        });
      });
    });
  }

  // ==================== 3. PUBLIC A-SHARE WYCKOFF DESK PANEL ====================
  let deskData = null;

  function renderAShareDesk() {
    const mount = document.getElementById('aShareDeskMount');
    if (!mount) return;
    if (!deskData || !Array.isArray(deskData.phaseCTop)) {
      mount.innerHTML = '';
      return;
    }
    const mg = deskData.marketGate || {};
    const light = mg.light || '黄灯';
    const lightCls = light === '绿灯' ? 'desk-light-green' : light === '红灯' ? 'desk-light-red' : 'desk-light-yellow';
    const flt = deskData.filters || {};
    const idxHtml = (mg.indexes || []).map(ix => {
      const pct = ix.liveChgPct ?? ix.chg_pct ?? 0;
      const cls = pct > 0 ? 'chg-up' : pct < 0 ? 'chg-down' : 'chg-flat';
      return `<span class="desk-idx-chip mono">${esc(ix.name)} <strong class="${cls}">${pct > 0 ? '+' : ''}${Number(pct).toFixed(2)}%</strong> · 60日${Math.round(ix.pos60_pct || 0)}%</span>`;
    }).join('');

    const rowsHtml = deskData.phaseCTop.map(r => {
      const lp = r.livePrice ?? r.close;
      const pct = r.liveChgPct ?? r.chg1Pct ?? 0;
      const cls = pct > 0 ? 'chg-up' : pct < 0 ? 'chg-down' : 'chg-flat';
      const wk = r.pos2yPct !== null && r.pos2yPct !== undefined
        ? `${esc(r.wkStage)}(2年${Math.round(r.pos2yPct)}%)`
        : esc(r.wkStage || '--');
      const cycBadge = r.cycleTag ? ` <span class="badge badge-policy" style="font-size:10.5px;">${esc(r.cycleTag)}</span>` : '';
      return `
        <tr>
          <td><strong>${esc(r.name)}</strong> <span class="mono" style="color:var(--ink-muted);font-size:11.5px;">${esc(r.code)}</span>${cycBadge}</td>
          <td class="mono">${Number(lp).toFixed(2)} <span class="${cls}" style="font-size:11.5px;">${pct > 0 ? '+' : ''}${Number(pct).toFixed(2)}%</span></td>
          <td><span class="badge badge-cycle">${wk}</span></td>
          <td class="mono">${r.windowDays}日 [${r.boxLow}–${r.boxHigh}] 位${Math.round(r.boxPosPct)}%</td>
          <td class="mono">宽${Math.round(r.conc90Pct)}% / 上压${Number(r.overheadPct).toFixed(1)}% / 量${Number(r.vr5Med).toFixed(2)}x</td>
          <td class="mono" style="color:var(--macro);font-weight:600;">${Number(r.stopRef).toFixed(2)}</td>
          <td><button type="button" class="desk-add-btn" data-desk-add="${esc(r.code)}">+ 潜伏池</button></td>
        </tr>
      `;
    }).join('');

    mount.innerHTML = `
      <div class="panel desk-panel">
        <div class="cycles-head-row" style="margin-bottom:10px;">
          <div>
            <h2 class="section-heading" style="margin:0;">A 股主板威科夫蓄能公开看板（与 Server 酱联动 · 不含私密持仓）</h2>
            <p class="section-desc" style="margin:3px 0 0;">仅展示沪深主板通过 2 年周线低中位 + 筹码单峰集中 + 业绩/解禁排雷的 Phase C 观察样本（已滤雷区 ${flt.filteredSevereRisk || 0} 只 / 周线高位 ${flt.filteredHigh2y || 0} 只）。</p>
          </div>
          <span class="badge badge-neutral mono">基准日 ${esc(deskData.day || '--')}</span>
        </div>

        <div class="desk-gate-strip">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="desk-light-pill ${lightCls}">大盘${esc(light)}</span>
            <span style="font-size:12.5px;color:var(--ink-secondary);">${esc(mg.hint || '')}</span>
          </div>
          <div class="desk-idx-chips">${idxHtml}</div>
        </div>

        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>主板标的</th>
                <th>最新价</th>
                <th>2年周线位置</th>
                <th>箱体与现位</th>
                <th>90%筹码 / 上压 / 5日量</th>
                <th>防守止损</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>${rowsHtml || '<tr><td colspan="7" style="text-align:center;color:var(--ink-muted);">暂无公开观察样本</td></tr>'}</tbody>
          </table>
        </div>
      </div>
    `;

    mount.querySelectorAll('[data-desk-add]').forEach(btn => {
      btn.addEventListener('click', () => {
        const rec = deskData.phaseCTop.find(x => x.code === btn.dataset.deskAdd);
        if (!rec) return;
        prefillWatchlistForm({
          name: rec.name,
          code: rec.code,
          eventTitle: `威科夫 Phase C 蓄能观察 (${deskData.day})`,
          logic: `${rec.wkStage}(2年${Math.round(rec.pos2yPct ?? 0)}%)，${rec.windowDays}日箱位${Math.round(rec.boxPosPct)}%，90%筹码宽${Math.round(rec.conc90Pct)}%，上方套牢${rec.overheadPct}%，5日量比${rec.vr5Med}x`,
          entry: rec.livePrice ?? rec.close,
          stop: rec.stopRef
        });
      });
    });
  }

  // ==================== 4. LIVE A-SHARE TENCENT JSONP QUOTES IN VIEW-LAB ====================
  const cnQuoteCache = new Map();
  let cnFetchInFlight = false;

  function toAShareSym(rawCode) {
    const c = String(rawCode || '').trim().toLowerCase();
    if (/^(sh|sz)\d{6}$/.test(c)) return c;
    const m = c.match(/^(\d{6})(?:\.(sh|sz))?$/);
    if (!m) return '';
    const digits = m[1];
    if (m[2]) return m[2] + digits;
    if (/^(600|601|603|605|688|689|51|56|58)/.test(digits)) return 'sh' + digits;
    if (/^(000|001|002|003|300|301|159)/.test(digits)) return 'sz' + digits;
    return '';
  }

  function fetchTencentJsonp(syms) {
    return new Promise(resolve => {
      const unique = [...new Set(syms)].filter(Boolean);
      if (!unique.length || !navigator.onLine) return resolve({});
      const script = document.createElement('script');
      script.charset = 'gbk';
      script.async = true;
      const done = () => {
        clearTimeout(timer);
        if (script.parentNode) script.parentNode.removeChild(script);
        const out = {};
        for (const sym of unique) {
          const raw = window['v_' + sym];
          if (typeof raw === 'string' && raw.includes('~')) {
            const f = raw.split('~');
            const price = parseFloat(f[3]);
            const pct = parseFloat(f[32]);
            if (Number.isFinite(price) && price > 0) {
              out[sym] = { price, pct: Number.isFinite(pct) ? pct : 0, name: f[1] || '', at: Date.now() };
              cnQuoteCache.set(sym, out[sym]);
            }
          }
        }
        resolve(out);
      };
      const timer = setTimeout(done, 5500);
      script.onload = done;
      script.onerror = done;
      script.src = `https://qt.gtimg.cn/q=${unique.join(',')}&_=${Date.now()}`;
      document.head.appendChild(script);
    });
  }

  function renderAShareWatchMetrics() {
    const grid = document.getElementById('watchlistGrid');
    if (!grid) return;
    let list = [];
    try { list = JSON.parse(localStorage.getItem(LS_WATCH) || '[]'); } catch { return; }
    if (!Array.isArray(list) || !list.length) return;

    const needed = [];
    grid.querySelectorAll('[data-watch-index]').forEach(card => {
      const w = list[Number(card.dataset.watchIndex)];
      if (!w || w.stage === '已复盘归档') return;
      const sym = toAShareSym(w.code || w.symbol);
      if (!sym) return;
      const cached = cnQuoteCache.get(sym);
      if (!cached || Date.now() - cached.at > 25000) {
        needed.push(sym);
      }
      if (cached) {
        const metricsEl = card.querySelector('.watch-metrics');
        if (!metricsEl) return;
        // Remove previous A-share injected spans to avoid duplicates
        metricsEl.querySelectorAll('[data-cn-live="1"]').forEach(n => n.remove());
        const add = (label, val, cls = '') => {
          const sp = document.createElement('span');
          sp.dataset.cnLive = '1';
          sp.innerHTML = `${esc(label)}<b class="${cls}">${esc(val)}</b>`;
          metricsEl.appendChild(sp);
        };
        const now = cached.price;
        const pct = cached.pct;
        const signed = v => `${v > 0 ? '+' : ''}${v.toFixed(2)}%`;
        add('A股现价 · CNY', `${now.toFixed(2)} (${signed(pct)})`, pct > 0 ? 'chg-up' : pct < 0 ? 'chg-down' : '');
        const entry = Number(w.entryPrice);
        const stop = Number(w.stopPrice);
        const target = Number(w.targetPrice);
        if (entry > 0) add('距入场涨跌', signed((now - entry) / entry * 100));
        if (stop > 0) add('止损安全垫', signed((now - stop) / now * 100));
        if (target > 0) add('距目标空间', signed((target - now) / now * 100));
        if (stop > 0 && now <= stop) {
          const riskEl = card.querySelector('.watch-risk');
          if (riskEl && !riskEl.textContent.includes('触及止损')) {
            riskEl.textContent = riskEl.textContent ? `触及止损 · ${riskEl.textContent}` : '触及止损';
          }
        }
      }
    });

    if (needed.length && !cnFetchInFlight && navigator.onLine) {
      cnFetchInFlight = true;
      fetchTencentJsonp(needed).finally(() => {
        cnFetchInFlight = false;
        renderAShareWatchMetrics();
      });
    }
  }

  // ==================== BOOT & OBSERVERS ====================
  async function loadEnhancedData() {
    const bust = `?t=${Date.now()}`;
    const [cyRes, dkRes] = await Promise.all([
      fetch(`./data/cycles_radar.json${bust}`, { cache: 'no-cache' }).catch(() => null),
      fetch(`./data/a_share_desk.json${bust}`, { cache: 'no-cache' }).catch(() => null)
    ]);
    if (cyRes && cyRes.ok) {
      try { cyclesData = await cyRes.json(); } catch {}
    }
    if (dkRes && dkRes.ok) {
      try { deskData = await dkRes.json(); } catch {}
    }
    renderCyclesRadar();
    renderAShareDesk();
  }

  function boot() {
    mountHeaderToggle();
    loadEnhancedData();

    // Re-fetch when user clicks global refresh button
    document.getElementById('refreshDataBtn')?.addEventListener('click', () => {
      loadEnhancedData();
      cnQuoteCache.clear();
      setTimeout(renderAShareWatchMetrics, 300);
    });

    // Observe dynamic renders of Event Detail, News Detail, and Watchlist Grid
    const detailStocks = document.getElementById('detailStocks');
    if (detailStocks) {
      new MutationObserver(() => enhanceEventDetailStocks()).observe(detailStocks, { childList: true, characterData: true, subtree: true });
      enhanceEventDetailStocks();
    }
    const newsBody = document.getElementById('newsDetailBody');
    if (newsBody) {
      new MutationObserver(() => enhanceNewsTargetChips()).observe(newsBody, { childList: true, subtree: true });
      enhanceNewsTargetChips();
    }
    const watchGrid = document.getElementById('watchlistGrid');
    if (watchGrid) {
      new MutationObserver(() => setTimeout(renderAShareWatchMetrics, 50)).observe(watchGrid, { childList: true });
      setTimeout(renderAShareWatchMetrics, 250);
    }

    // Refresh A-share live quotes every 30s while on Lab tab
    setInterval(() => {
      if (!document.hidden && document.getElementById('view-lab')?.classList.contains('active')) {
        renderAShareWatchMetrics();
      }
    }, 30000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
