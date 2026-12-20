/* ============================================================================
 * 个股详情页 + 标签页系统
 * ----------------------------------------------------------------------------
 * 拟真检查清单（做错一条就出戏）：
 *   1. 红涨绿跌（中国习惯）   2. 平盘灰色
 *   3. 一手 = 100 股          4. 五档顺序：卖五在上、买五在下
 *   5. 涨跌停锁定单边挂单      6. 分时图必须有均价线 + 昨收基准线
 *   7. 交易时段分段           8. 报价精度 0.01
 *   9. 数字右对齐等宽         10. 金额用万/亿
 * ==========================================================================*/
'use strict';

const Detail = (() => {

  const TABS_MAX = 8;
  let tabs = [];              // [{id, code}]
  let activeId = null;
  let chartMode = 'min';      // min | 5m | 15m | 60m | day | week
  let svgEl = null;

  /* ==================== 标签页 ==================== */
  function open(stockId) {
    if (stockId === null || stockId === undefined) return;
    // ⚡ 懒加载的股票在这里第一次补齐 K 线历史（约几毫秒）
    const st = World.stocks[stockId];
    if (st) PriceEngine.touch(st, World.tick);

    if (!tabs.find(t => t.id === stockId)) {
      tabs.push({ id: stockId, lastSeen: performance.now() });
      if (tabs.length > TABS_MAX) tabs.shift();
    }
    activeId = stockId;
    switchView('detail');
    renderTabs();
    renderDetail(true);
  }

  function closeTab(stockId, ev) {
    if (ev) ev.stopPropagation();
    tabs = tabs.filter(t => t.id !== stockId);
    if (activeId === stockId) {
      activeId = tabs.length ? tabs[tabs.length - 1].id : null;
      if (!activeId) switchView('board');
    }
    renderTabs();
    renderDetail(true);
  }

  function renderTabs() {
    const bar = U.$('#tab-bar');
    let html = `<div class="tab ${activeId === null ? 'active' : ''}" data-view="board">
        <span class="tab-ic">📊</span>大盘</div>`;
    for (const t of tabs) {
      const s = World.stocks[t.id];
      if (!s) continue;
      const chg = s.prevClose > 0 ? (s.price - s.prevClose) / s.prevClose : 0;
      html += `<div class="tab ${activeId === t.id ? 'active' : ''}" data-tab="${t.id}">
        <span class="tab-name">${s.name}</span>
        <span class="tab-chg ${UI.cls(chg)}">${U.pct(chg, 1)}</span>
        <span class="tab-x" data-tabclose="${t.id}">×</span>
      </div>`;
    }
    bar.innerHTML = html;
  }

  function switchView(v) {
    U.$('#view-board').style.display = v === 'board' ? '' : 'none';
    U.$('#view-detail').style.display = v === 'detail' ? '' : 'none';
    if (v === 'board') { activeId = null; renderTabs(); }
  }

  /* ==================== 详情页渲染 ==================== */
  function renderDetail(force) {
    if (activeId === null) return;
    const s = World.stocks[activeId];
    if (!s) return;

    renderHeader(s);
    renderChart(s);
    renderBook(s);
    renderTape(s);
    renderFundamentals(s);
    renderGuba(s);
    renderActionBar(s);
    if (force) renderTabs();
  }

  /* -------- 头部行情 -------- */
  function renderHeader(s) {
    // ⚠️ 涨跌幅基准用【上一交易日真实收盘】，不是 s.prevClose（那是涨跌停的锚）
    const pc = PriceEngine.previousClose(s);
    const chg = pc > 0 ? (s.price - pc) / pc : 0;
    const c = UI.cls(chg);
    const upLimit = pc * (1 + s.priceLimit);
    const dnLimit = pc * (1 - s.priceLimit);
    const m = PriceEngine.metrics(s);

    U.$('#d-name').textContent = s.name;
    U.$('#d-code').textContent = s.code;
    U.$('#d-board').textContent = s.boardName + ' ±' + Math.round(s.priceLimit * 100) + '%';
    U.$('#d-industries').innerHTML = s.industries.map(k =>
      `<span class="ind-chip" data-jump-ind="${k}">${INDUSTRY_DEF[k].name}</span>`).join('');

    const px = U.$('#d-price');
    px.textContent = U.price(s.price);
    px.className = 'd-price num ' + c;

    const ch = U.$('#d-change');
    ch.textContent = `${U.price(s.price - pc)}  ${U.pct(chg)} ${UI.arrow(chg)}`;
    ch.className = 'd-change num ' + c;

    // 行情网格
    const grid = [
      ['今开', U.price(s.open), UI.cls(s.open - pc)],
      ['最高', U.price(s.high), UI.cls(s.high - pc)],
      ['最低', U.price(s.low), UI.cls(s.low - pc)],
      ['昨收', U.price(pc), 'flat'],
      ['涨停', U.price(upLimit), 'up'],
      ['跌停', U.price(dnLimit), 'down'],
      ['成交量', U.volume(s.cumVolume), 'flat'],
      ['成交额', U.money(s.cumAmount), 'flat'],
      ['换手率', U.pctAbs(m.turnover), 'flat'],
      ['量比', m.volRatio.toFixed(2), m.volRatio > 1 ? 'up' : 'down'],
      ['振幅', U.pctAbs(m.amp), 'flat'],
      ['市值', U.money(s.marketCap * 1e8), 'flat']
    ];
    U.$('#d-quote-grid').innerHTML = grid.map(([k, v, cc]) =>
      `<div class="qg-cell"><span class="qg-k">${k}</span><span class="qg-v num ${cc}">${v}</span></div>`
    ).join('');
  }

  /* ==================== 图表 ==================== */
  const CHART = { w: 0, h: 0, padL: 56, padR: 54, padT: 12, padB: 66 };

  function renderChart(s) {
    const host = U.$('#d-chart');
    const rect = host.getBoundingClientRect();
    const W = Math.max(320, rect.width);
    const H = Math.max(220, rect.height);
    CHART.w = W; CHART.h = H;

    if (chartMode === 'min') drawTimeShare(host, s, W, H);
    else drawCandles(host, s, W, H, chartMode);
  }

  function scaleY(v, lo, hi, H) {
    const top = CHART.padT, bottom = H - CHART.padB;
    return bottom - (v - lo) / (hi - lo || 1) * (bottom - top);
  }

  /** 分时图：只画【当日】的走势，必须带均价线 + 昨收基准线 */
  function drawTimeShare(host, s, W, H) {
    /*
     * ⚠️ 基准线必须用【上一交易日的真实收盘价】，不能用 s.prevClose。
     *    s.prevClose 是涨跌停约束的锚，closeDay 会把它设成当时的实时价，
     *    所以它永远等于当天开盘价，画出来会跟曲线起点重合。
     */
    const base = PriceEngine.previousClose(s);
    const today = PriceEngine.todayBars(s);
    if (!today.length) { host.innerHTML = '<div class="empty">正在生成分时…</div>'; return; }

    /*
     * ⚠️ 横坐标必须【固定画满一整天】，不能只画已有的K线。
     *    否则刚开盘只有 30 根、午后 240 根 —— 整天的分度一直在变，
     *    表现为"横坐标突然变小再慢慢变大"。
     */
    const barsPerDay = PriceEngine.getBarsPerDay();
    const capacity = Math.max(barsPerDay, today.length);
    const data = today;
    const n = capacity;                  // 横轴按满格算
    const drawn = data.length;           // 实际有数据的根数

    // base 已经在函数开头用 PriceEngine.previousClose() 取好了
    const prices = data.map(b => b.c);
    let hi = Math.max(...prices, base), lo = Math.min(...prices, base);
    const pad = Math.max((hi - lo) * 0.25, base * 0.004);
    hi += pad; lo -= pad;

    const L = CHART.padL, Rt = W - CHART.padR;
    const iw = Rt - L;
    const top = CHART.padT, bottom = H - CHART.padB;

    // 横轴按满格定位：第 i 根永远在同一个位置，与"现在几点"无关
    const x = i => L + (n <= 1 ? iw / 2 : i / (n - 1) * iw);
    const y = v => scaleY(v, lo, hi, H);

    // 均价线：累计成交价 / 累计笔数（用收盘价近似）
    let cum = 0;
    const avg = data.map((b, i) => { cum += b.c; return cum / (i + 1); });

    let g = '';
    for (let i = 0; i <= 4; i++) {
      const v = lo + (hi - lo) * i / 4;
      const yy = y(v);
      g += `<line x1="${L}" y1="${yy}" x2="${Rt}" y2="${yy}" stroke="${T('border')}" stroke-width="0.6"/>`;
      g += `<text x="${L - 6}" y="${yy + 3.5}" class="ax ${v > base ? 'up' : v < base ? 'down' : 'flat'}" text-anchor="end">${v.toFixed(2)}</text>`;
      const p = (v / base - 1) * 100;
      g += `<text x="${Rt + 6}" y="${yy + 3.5}" class="ax ${p > 0 ? 'up' : p < 0 ? 'down' : 'flat'}">${p >= 0 ? '+' : ''}${p.toFixed(2)}%</text>`;
    }
    // 昨收基准线（虚线）
    const yBase = y(base);
    g += `<line x1="${L}" y1="${yBase}" x2="${Rt}" y2="${yBase}" stroke="${T('accent')}" stroke-width="1" stroke-dasharray="4 4" opacity="0.75"/>`;

    const last = data[data.length - 1].c;
    const curColor = last > base ? T('up') : last < base ? T('down') : T('flat');

    /*
     * ⭐ 折线分段分色：直接按每一段的斜率 —— 涨红、跌绿。
     *    比"按昨收基准线分色"更直观：每小段的颜色就是它自己的涨跌。
     */
    g += coloredSegments(data.map(b => b.c), x, y, 1.6);

    const avgLine = avg.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
    g += `<path d="${avgLine}" fill="none" stroke="${T('accent')}" stroke-width="1.2" opacity="0.9"/>`;

    // 成交量柱
    const volTop = bottom + 12, volBottom = H - 20;
    const maxH = Math.max(...data.map(b => (b.h - b.l) || 0.0001), 0.0001);
    data.forEach((b, i) => {
      const bw = Math.max(1.5, iw / n - 2);
      const bh = ((b.h - b.l) / maxH) * (volBottom - volTop);
      const cc = b.c >= b.o ? T('up') : T('down');
      g += `<rect x="${(x(i) - bw / 2).toFixed(1)}" y="${(volBottom - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(1, bh).toFixed(1)}" fill="${cc}" opacity="0.55"/>`;
    });

    // 交易时段分段线
    const midX = L + iw / 2;
    g += `<line x1="${midX}" y1="${top}" x2="${midX}" y2="${bottom}" stroke="${T('border')}" stroke-width="0.6" stroke-dasharray="2 3"/>`;

    // 时间轴按 A 股实际时段固定刻度：09:30 / 10:30 / 11:30|13:00 / 14:00 / 15:00
    ['09:30', '10:30', '11:30 / 13:00', '14:00', '15:00'].forEach((t, i) => {
      const xx = L + iw * (i / 4);
      g += `<text x="${xx}" y="${H - 6}" class="ax" text-anchor="middle">${t}</text>`;
    });

    // 收/开盘时刻的竖向刻度，让"今天画到哪里了"一眼可见
    const endX = L + iw;
    g += `<line x1="${endX}" y1="${top}" x2="${endX}" y2="${bottom}" stroke="${T('border')}" stroke-width="0.6"/>`;
    if (drawn < n) {
      const curX = x(drawn - 1);
      g += `<line x1="${curX}" y1="${top}" x2="${curX}" y2="${bottom}" stroke="${T('accent')}" stroke-width="0.8" stroke-dasharray="3 3" opacity="0.6"/>`;
    }

    host.innerHTML = `<svg class="chart" width="${W}" height="${H}">${g}</svg>
      <div class="chart-legend">
        <span class="lg"><i style="background:${curColor}"></i>价格</span>
        <span class="lg"><i style="background:${T('accent')}"></i>均价</span>
        <span class="lg"><i class="dash"></i>昨收 ${U.price(base)}</span>
        <span class="lg dim">当日进度 ${drawn}/${n}</span>
      </div>`;
  }

  /** 蜡烛图：从K线环里取数据按周期聚合 */
  function drawCandles(host, s, W, H, mode) {
    const agg = { '5m': 1, '15m': 2, '60m': 4, 'day': 8, 'week': 16 }[mode] || 1;
    const raw = PriceEngine.barsOf(s);
    if (!raw.length) { host.innerHTML = '<div class="empty">正在生成K线…</div>'; return; }

    // 只取完整的历史K线做聚合（正在建的那根单独留着后面补）
    const complete = raw.filter(b => !b.pending);
    const pending = raw.find(b => b.pending);

    let data = complete;
    if (agg > 1) {
      const out = [];
      for (let i = 0; i < complete.length; i += agg) {
        const grp = complete.slice(i, i + agg);
        if (!grp.length) continue;
        out.push({
          o: grp[0].o,
          c: grp[grp.length - 1].c,
          h: Math.max(...grp.map(b => b.h)),
          l: Math.min(...grp.map(b => b.l))
        });
      }
      data = out;
    }
    if (pending) data = data.concat([{ o: pending.o, h: pending.h, l: pending.l, c: pending.c }]);
    // 最多画 120 根，否则蜡烛细到看不见
    if (data.length > 120) data = data.slice(-120);
    if (!data.length) { host.innerHTML = '<div class="empty">正在生成K线…</div>'; return; }

    let hi = Math.max(...data.map(b => b.h)), lo = Math.min(...data.map(b => b.l));
    const pad = Math.max((hi - lo) * 0.08, hi * 0.002);
    hi += pad; lo -= pad;

    const L = CHART.padL, Rt = W - CHART.padR;
    const iw = Rt - L;
    const top = CHART.padT, bottom = H - CHART.padB;
    const y = v => scaleY(v, lo, hi, H);
    const bw = Math.max(1.5, iw / data.length - 1.5);

    let g = '';
    for (let i = 0; i <= 4; i++) {
      const v = lo + (hi - lo) * i / 4;
      const yy = y(v);
      g += `<line x1="${L}" y1="${yy}" x2="${Rt}" y2="${yy}" stroke="${T('border')}" stroke-width="0.6"/>`;
      g += `<text x="${L - 6}" y="${yy + 3.5}" class="ax" text-anchor="end">${v.toFixed(2)}</text>`;
    }

    // MA5 / MA10 / MA20
    const ma = (n) => data.map((_, i) => {
      if (i < n - 1) return null;
      let sum = 0;
      for (let k = i - n + 1; k <= i; k++) sum += data[k].c;
      return sum / n;
    });
    const drawMA = (arr, color, wdt) => {
      let d = '', started = false;
      arr.forEach((v, i) => {
        if (v === null) return;
        const xx = L + (i + 0.5) * (iw / data.length);
        d += `${started ? 'L' : 'M'}${xx.toFixed(1)},${y(v).toFixed(1)}`;
        started = true;
      });
      return d ? `<path d="${d}" fill="none" stroke="${color}" stroke-width="${wdt}" opacity="0.85"/>` : '';
    };
    g += drawMA(ma(5), '#f0b429', 1);
    g += drawMA(ma(10), '#4aa3ff', 1);
    g += drawMA(ma(20), '#c77dff', 1);

    // 蜡烛
    data.forEach((b, i) => {
      const xx = L + (i + 0.5) * (iw / data.length);
      const rising = b.c >= b.o;
      const color = rising ? T('up') : T('down');
      const yo = y(b.o), yc = y(b.c), yh = y(b.h), yl = y(b.l);
      g += `<line x1="${xx.toFixed(1)}" y1="${yh.toFixed(1)}" x2="${xx.toFixed(1)}" y2="${yl.toFixed(1)}" stroke="${color}" stroke-width="1"/>`;
      const bodyTop = Math.min(yo, yc), bodyH = Math.max(1, Math.abs(yc - yo));
      g += `<rect x="${(xx - bw / 2).toFixed(1)}" y="${bodyTop.toFixed(1)}" width="${bw.toFixed(1)}" height="${bodyH.toFixed(1)}" fill="${rising ? 'none' : color}" stroke="${color}" stroke-width="1"/>`;
    });

    // 成交量（用振幅近似，K线环里不存成交量）
    const volTop = bottom + 12, volBottom = H - 20;
    const maxH = Math.max(...data.map(b => (b.h - b.l) || 0.0001), 0.0001);
    data.forEach((b, i) => {
      const xx = L + (i + 0.5) * (iw / data.length);
      const bh = ((b.h - b.l) / maxH) * (volBottom - volTop);
      const cc = b.c >= b.o ? T('up') : T('down');
      g += `<rect x="${(xx - bw / 2).toFixed(1)}" y="${(volBottom - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(1, bh).toFixed(1)}" fill="${cc}" opacity="0.55"/>`;
    });

    // 持仓爆仓线（红虚线）
    const pos = Player.positions.find(p => p.stockId === s.id);
    if (pos) {
      const ly = y(pos.liquidationPrice);
      if (ly > top && ly < bottom) {
        g += `<line x1="${L}" y1="${ly.toFixed(1)}" x2="${Rt}" y2="${ly.toFixed(1)}" stroke="#ff2d55" stroke-width="1.4" stroke-dasharray="6 3"/>`;
        g += `<text x="${Rt - 4}" y="${(ly - 5).toFixed(1)}" class="ax danger" text-anchor="end">爆仓 ${U.price(pos.liquidationPrice)}</text>`;
      }
      // 开仓价
      const oy = y(pos.openPrice);
      if (oy > top && oy < bottom) {
        g += `<line x1="${L}" y1="${oy.toFixed(1)}" x2="${Rt}" y2="${oy.toFixed(1)}" stroke="#7d8896" stroke-width="0.9" stroke-dasharray="3 4"/>`;
      }
    }

    host.innerHTML = `<svg class="chart" width="${W}" height="${H}">${g}</svg>
      <div class="chart-legend">
        <span class="lg"><i style="background:#f0b429"></i>MA5</span>
        <span class="lg"><i style="background:#4aa3ff"></i>MA10</span>
        <span class="lg"><i style="background:#c77dff"></i>MA20</span>
      </div>`;
  }

  function T(k) { return CFG.theme[k]; }

  /**
   * ⭐ 按【斜率】分段着色。
   *
   * 用户要求：涨的红、跌的绿，直接看这一段的斜率。
   * 比"按昨收基准线分色"更直观 —— 每一小段的颜色就代表它自己是在涨还是在跌。
   *
   * @param {number[]} vals  价格序列
   * @param {(i:number)=>number} x  索引 → 屏幕 x
   * @param {(v:number)=>number} y  价格 → 屏幕 y
   * @param {number} width   线宽
   */
  function coloredSegments(vals, x, y, width) {
    if (vals.length < 2) {
      if (vals.length === 1) {
        return `<circle cx="${x(0).toFixed(1)}" cy="${y(vals[0]).toFixed(1)}" r="2" fill="${T('flat')}"/>`;
      }
      return '';
    }
    const up = T('up'), down = T('down'), flat = T('flat');
    let out = '';
    for (let i = 1; i < vals.length; i++) {
      const dy = vals[i] - vals[i - 1];
      const c = dy > 0 ? up : (dy < 0 ? down : flat);
      out += `<line x1="${x(i - 1).toFixed(1)}" y1="${y(vals[i - 1]).toFixed(1)}" ` +
             `x2="${x(i).toFixed(1)}" y2="${y(vals[i]).toFixed(1)}" ` +
             `stroke="${c}" stroke-width="${width}" stroke-linecap="round"/>`;
    }
    return out;
  }

  /* ==================== 五档盘口 ==================== */
  function renderBook(s) {
    const book = PriceEngine.buildBook(s, World.tick);
    const maxLots = Math.max(...book.bids.map(b => b.lots), ...book.asks.map(a => a.lots), 1);

    const row = (item, side, idx) => {
      const label = side === 'ask' ? `卖${['一', '二', '三', '四', '五'][idx]}`
                                   : `买${['一', '二', '三', '四', '五'][idx]}`;
      const dim = item.lots === 0;
      const barW = dim ? 0 : (item.lots / maxLots) * 100;
      return `<div class="book-row ${side} ${dim ? 'dim' : ''}">
        <span class="bk-label">${label}</span>
        <span class="bk-price num ${side === 'ask' ? 'down' : 'up'}">${U.price(item.price)}</span>
        <span class="bk-lots num">${dim ? '—' : U.int(item.lots)}</span>
        <span class="bk-bar" style="width:${barW}%;background:${side === 'ask' ? T('down') : T('up')}"></span>
      </div>`;
    };

    let html = '';
    // 卖五 → 卖一
    for (let i = 4; i >= 0; i--) html += row(book.asks[i], 'ask', i);
    html += `<div class="book-mid">
      <span class="bm-ratio ${book.ratio >= 0 ? 'up' : 'down'}">委比 ${(book.ratio * 100).toFixed(1)}%</span>
      <span class="bm-diff">委差 ${book.diff >= 0 ? '+' : ''}${U.int(book.diff)}</span>
    </div>`;
    // 买一 → 买五
    for (let i = 0; i < 5; i++) html += row(book.bids[i], 'bid', i);

    U.$('#d-book').innerHTML = html;
  }

  /* ==================== 成交明细 ==================== */
  function renderTape(s) {
    PriceEngine.pushTrades(s, World.tick);
    const list = (s.recentTrades || []).slice(0, 16);
    const html = list.map(t => {
      const d = new Date(World.tick * 1000);
      const hh = String(9 + Math.floor((World.tick % 240) / 60)).padStart(2, '0');
      const mm = String(World.tick % 60).padStart(2, '0');
      const ss = String((World.tick * 7) % 60).padStart(2, '0');
      const big = t.lots > 800;
      return `<div class="tape-row ${big ? 'tape-big' : ''}">
        <span class="tp-time">${hh}:${mm}:${ss}</span>
        <span class="tp-price num ${t.buy ? 'up' : 'down'}">${U.price(t.price)}</span>
        <span class="tp-lots num">${U.int(t.lots)}</span>
        <span class="tp-arrow ${t.buy ? 'up' : 'down'}">${t.buy ? '↑' : '↓'}</span>
      </div>`;
    }).join('');
    U.$('#d-tape').innerHTML = html || '<div class="empty">暂无成交</div>';
  }

  /* ==================== 资金流向 / 概念 / F10 ==================== */
  function renderFundamentals(s) {
    // 资金流向（由情报效应与噪声共同决定，属于"行情数据"）
    const eps = PriceEngine.components(s, World.tick);
    const flow = (eps.beta + eps.mkt + eps.sec) * 1e6 * 40;
    const retail = -flow * 0.37;
    U.$('#d-flow').innerHTML = `
      <div class="flow-row">
        <span>主力净流入</span>
        <b class="num ${UI.cls(flow)}">${flow >= 0 ? '+' : ''}${U.money(flow)}</b>
      </div>
      <div class="flow-row">
        <span>散户净流入</span>
        <b class="num ${UI.cls(retail)}">${retail >= 0 ? '+' : ''}${U.money(retail)}</b>
      </div>
      <div class="flow-bar">
        <div class="fb-main" style="width:${U.clamp(50 + flow / 4e5, 4, 96)}%"></div>
      </div>`;

    // 概念标签
    const concepts = s.industries.map(k => INDUSTRY_DEF[k].name);
    const extra = ['国产替代', '机构重仓', '融资融券', '沪深300', '高送转', '次新股'];
    const picked = extra.filter((_, i) => U.rand01(s.seed, i) > 0.62).slice(0, 4);
    U.$('#d-concepts').innerHTML = [...concepts, ...picked]
      .map(c => `<span class="concept">${c}</span>`).join('');

    // F10
    const rnd = (k, lo, hi) => lo + U.rand01(s.seed ^ 0xabc, k) * (hi - lo);
    const rev = s.marketCap * rnd(1, 0.35, 1.8);
    const profit = rev * rnd(2, 0.04, 0.22);
    const pe = profit > 0 ? (s.marketCap / profit) : 0;
    const f10 = [
      ['营业收入', rev.toFixed(1) + '亿'],
      ['净利润', profit.toFixed(2) + '亿'],
      ['毛利率', (rnd(3, 0.12, 0.62) * 100).toFixed(1) + '%'],
      ['ROE', (rnd(4, 0.02, 0.24) * 100).toFixed(1) + '%'],
      ['资产负债率', (rnd(5, 0.18, 0.72) * 100).toFixed(1) + '%'],
      ['每股收益', rnd(6, 0.05, 2.4).toFixed(2)],
      ['每股净资产', rnd(7, 1.2, 14).toFixed(2)],
      ['市盈率', pe > 0 && pe < 400 ? pe.toFixed(1) : '—']
    ];
    U.$('#d-f10').innerHTML = f10.map(([k, v]) =>
      `<div class="qg-cell"><span class="qg-k">${k}</span><span class="qg-v num">${v}</span></div>`).join('');

    U.$('#d-profile').textContent =
      `${s.name}（${s.code}）主营${s.industryNames.join('、')}相关业务，` +
      `总市值 ${U.money(s.marketCap * 1e8)}。公司近期经营情况正常。` +
      `（本页面所有数据均为游戏虚构内容，不构成任何投资建议。）`;
  }

  /* ==================== 股吧 ==================== */
  const GUBA_TPL = [
    '还好没卖，明天开盘就砸', '这波是主力洗盘，拿住不慌', '又骗我接盘？',
    '看着像要启动了啊', '割了割了，不玩了', '补仓！越跌越买！',
    '这票没救了', '刚上车，求祝福', '谁在砸盘，出来挨打',
    '感觉要变盘了', '这走势看不懂', '跟着大佬喝汤',
    '成本 {p}，套住了', '明天一字板', '我劝你们别追',
    '量能起来了，有机会', '庄家真会玩', '又是我一个人的下跌'
  ];

  function renderGuba(s) {
    const n = 6;
    const out = [];
    for (let i = 0; i < n; i++) {
      const seed = (s.seed ^ Math.imul(World.tick, 17) ^ i) >>> 0;
      const txt = GUBA_TPL[Math.floor(U.rand01(seed, 1) * GUBA_TPL.length) % GUBA_TPL.length]
        .replace('{p}', (s.price * (1 + U.rand01(seed, 2) * 0.3 - 0.15)).toFixed(2));
      const users = ['韭菜007', '价值投资', '追高必套', '老张看盘', '一入股市深似海',
                     '梭哈大师', '抄底小能手', '躺平中', '北向的影子', 'K线研究员'];
      const mins = Math.floor(U.rand01(seed, 3) * 55);
      out.push(`<div class="guba-row">
        <span class="gb-user">${users[Math.floor(U.rand01(seed, 4) * users.length) % users.length]}</span>
        <span class="gb-time">今天 ${String(9 + Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}</span>
        <span class="gb-text">${txt}</span>
      </div>`);
    }
    U.$('#d-guba').innerHTML = out.join('');
  }

  /* ==================== 底部操作栏 ==================== */
  function renderActionBar(s) {
    const pos = Player.positions.find(p => p.stockId === s.id);
    const bar = U.$('#d-actions');
    let html = '';
    if (pos) {
      const unreal = (s.price - pos.openPrice) * pos.qty * pos.dir;
      html += `<div class="act-pnl">
        <span>持仓 ${pos.qty}股 ${pos.dir === 1 ? '多' : '空'}${pos.leverage > 1 ? ' ' + pos.leverage + 'x' : ''}</span>
        <b class="num ${UI.cls(unreal)}">${U.shortMoney(unreal)}</b>
        <span class="dim">爆仓 ${U.price(pos.liquidationPrice)}</span>
      </div>`;
      html += `<button class="act-btn danger" data-close="${pos.id}">平 仓</button>`;
    } else {
      html += `<button class="act-btn buy" data-trade="buy">买 入</button>`;
      if (Player.level >= 3) html += `<button class="act-btn short" data-trade="short">做 空</button>`;
      else html += `<button class="act-btn disabled" disabled title="等级不足">做 空</button>`;
    }
    U.$('#d-actions').innerHTML = html;
  }

  /* ==================== 事件 ==================== */
  function bind() {
    // 标签页
    U.$('#tab-bar').addEventListener('click', e => {
      const x = e.target.closest('[data-tabclose]');
      if (x) { closeTab(+x.dataset.tabclose, e); return; }
      const t = e.target.closest('[data-tab]');
      if (t) { open(+t.dataset.tab); return; }
      const b = e.target.closest('[data-view="board"]');
      if (b) switchView('board');
    });

    // 图表周期
    U.$('#chart-tabs').addEventListener('click', e => {
      const b = e.target.closest('[data-cmode]');
      if (!b) return;
      chartMode = b.dataset.cmode;
      U.$$('#chart-tabs .seg').forEach(x => x.classList.toggle('active', x === b));
      renderChart(World.stocks[activeId]);
    });

    // 行业跳转
    document.addEventListener('click', e => {
      const chip = e.target.closest('[data-jump-ind]');
      if (chip) {
        UI.jumpIndustry(chip.dataset.jumpInd);
        switchView('board');
      }
    });

    window.addEventListener('resize', () => {
      if (activeId !== null) renderChart(World.stocks[activeId]);
    });
  }

  /* ==================== 定时刷新 ==================== */
  let lastPaint = 0;
  function tickRender() {
    if (activeId === null) return;
    const now = performance.now();
    if (now - lastPaint < 400) return;
    lastPaint = now;
    renderDetail(false);
  }

  function boot() {
    bind();
    renderTabs();
    setInterval(tickRender, 200);
  }

  return { boot, open, closeTab, switchView, renderTabs, renderDetail, bind,
           get activeId() { return activeId; } };
})();

if (typeof window !== 'undefined') window.Detail = Detail;
