/* ============================================================================
 * 主界面：HUD / 大盘指数 / 涨幅榜 / 行业分页 / 新闻流 / 持仓
 * ----------------------------------------------------------------------------
 * ⛔ 零号规则：界面上不出现任何概率数字。星级和模糊文字才是概率的表达方式。
 * ==========================================================================*/
'use strict';

const UI = (() => {

  const T = CFG.theme;
  let boardPeriod = 'm3';         // m1 | m3 | m10
  let boardIndustry = 'all';
  let boardSort = 'change';       // 见 SORTERS
  let boardPage = 1;              // 当前页（从 1 开始）
  let boardPageCount = 1;         // 总页数（渲染时更新）
  let lastRankMap = {};           // code → 上次排名（只有排名真的变了才高亮）
  let rankFrozen = {};            // code → 高亮到期时间戳
  let rankSettle = {};            // code → 排名稳定观察期

  // 周期的 tick 数。m3 = 3 分钟 = 180 tick，用价格环精确查询
  const PERIOD_TICKS = { m1: 60, m3: 180, m10: 600 };

  /**
   * 排序器。val 返回可比较的数值，dir = -1 表示降序（大的在前）。
   * 需要行情的排序项都基于"近 N 分钟"窗口，换周期时会跟着变。
   */
  const SORTERS = {
    change:   { label: '涨幅从高到低', val: (s, chg) => chg,               dir: -1 },
    drop:     { label: '跌幅从大到小', val: (s, chg) => chg,               dir: 1 },
    cap:      { label: '市值从大到小', val: (s) => s.marketCap,            dir: -1 },
    capAsc:   { label: '市值从小到大', val: (s) => s.marketCap,            dir: 1 },
    price:    { label: '价格从高到低', val: (s) => s.price,                dir: -1 },
    amp:      { label: '振幅从大到小', val: (s) => (s.high - s.low) / (s.prevClose || 1), dir: -1 },
    turnover: { label: '换手率从高到低', val: (s) => (s.floatShares > 0 ? s.cumVolume * 100 / s.floatShares : 0), dir: -1 },
    amount:   { label: '成交额从高到低', val: (s) => s.cumAmount,          dir: -1 },
    vol:      { label: '波动率从高到低', val: (s) => s.volMult,            dir: -1 },
    limit:    { label: '涨停优先', val: (s) => (s.limitHit === 'up' ? 2 : s.limitHit === 'down' ? 1 : 0), dir: -1 },
    code:     { label: '代码顺序', val: (s) => s.code,                     dir: 1 }
  };

  /* ==================== 涨跌样式 ==================== */
  function cls(chg) {
    if (chg > 0.0001) return 'up';
    if (chg < -0.0001) return 'down';
    return 'flat';
  }

  function arrow(chg) {
    if (chg > 0.0001) return '▲';
    if (chg < -0.0001) return '▼';
    return '—';
  }

  /**
   * 某周期的收益率。
   * m1 / m3 用分钟级价格环【精确】查询（180 tick 就是 180 tick）；
   * 数据不足（冷股票刚预热）时退回 K 线序列近似。
   */
  function changeOver(stock, ticks) {
    if (ticks <= 1) {
      return stock.prevClose > 0 ? (stock.price - stock.prevClose) / stock.prevClose : 0;
    }
    // ① 精确：价格环
    const past = PriceEngine.priceNTicksAgo(stock, ticks, World.tick);
    if (past !== null && past > 0) return (stock.price - past) / past;

    // ② 近似：K线序列（每根 = TICKS_PER_BAR 个 tick）
    const perBar = PriceEngine.getTICKS_PER_BAR();
    const bars = Math.max(1, Math.round(ticks / perBar));
    const s = stock.series;
    if (!s.length) return 0;
    if (s.length <= bars) {
      const first = s[0].o;
      return first > 0 ? (stock.price - first) / first : 0;
    }
    const base = s[s.length - 1 - bars].c;
    return base > 0 ? (stock.price - base) / base : 0;
  }

  /* ==================== HUD ==================== */
  function renderHUD() {
    const eq = Player.equity;
    const chg = Player.cycleStartEquity > 0
      ? (eq - Player.cycleStartEquity) / Player.cycleStartEquity : 0;

    U.$('#hud-equity').textContent = U.money(eq);
    const eqChg = U.$('#hud-equity-chg');
    eqChg.textContent = U.pct(chg) + ' ' + arrow(chg);
    eqChg.className = 'hud-chg ' + cls(chg);

    U.$('#hud-cash').textContent = U.money(Player.cash);
    U.$('#hud-tax').textContent = U.money(Player.cumFees);
    U.$('#hud-interest').textContent = U.money(Player.cumInterest);
    U.$('#hud-carry').textContent = U.money(Player.carryforward);
    U.$('#hud-day').textContent = '第 ' + World.day + ' 个交易日';

    // 声望与等级
    U.$('#hud-rep').textContent = U.int(Player.spendRep);
    U.$('#hud-rep-total').textContent = U.int(Player.totalRep);
    U.$('#hud-level').textContent = Player.level;
    U.$('#hud-title').textContent = LevelSystem.TITLES[Player.level] || '—';

    // 等级进度条（用进度条代替数字，符合零号规则）
    const p = Player.levelProgress;
    const bar = U.$('#level-bar');
    if (p && p.need > 0) {
      bar.style.width = U.clamp(p.spentInLevel / p.need, 0, 1) * 100 + '%';
      U.$('#level-hint').textContent = '距离下一级还差一些声望';
    } else {
      bar.style.width = '100%';
      U.$('#level-hint').textContent = '已达当前上限';
    }

    // 持股上限
    const slots = LevelSystem.positionSlots(Player.level);
    U.$('#hud-slots').textContent = Player.positions.length + ' / ' + (slots >= 999 ? '∞' : slots);

    // 持仓浮动盈亏（含利息，才是真实到手）
    const unrealEl = U.$('#hud-unreal');
    if (unrealEl) {
      let unreal = 0;
      for (const p of Player.positions) {
        const s = World.stocks[p.stockId];
        if (!s) continue;
        unreal += (s.price - p.openPrice) * p.qty * p.dir - p.interest;
      }
      unrealEl.textContent = Player.positions.length ? U.shortMoney(unreal) : '—';
      unrealEl.className = 'hc-v num ' + (Player.positions.length ? cls(unreal) : '');
    }

    // 情绪
    const moodEl = U.$('#hud-mood');
    if (Player.mood) {
      moodEl.textContent = Player.mood.text;
      moodEl.className = 'mood ' + Player.mood.cls;
      moodEl.style.display = '';
    } else {
      moodEl.style.display = 'none';
    }

    // 波动率指示灯
    const wild = PriceEngine.isWild(World.tick);
    const lamp = U.$('#vol-lamp');
    lamp.className = 'vol-lamp ' + (wild ? 'vol-wild' : 'vol-calm');
    lamp.title = wild ? '波动剧烈' : '波动平稳';

    // 市场状态
    const st = PriceEngine.stateAt(World.tick);
    const stEl = U.$('#market-state');
    stEl.textContent = st.icon + ' ' + st.name;
    stEl.style.color = st.color;
    stEl.style.borderColor = st.color + '55';

    // 大盘指数
    const idx = PriceEngine.computeIndex(World.stocks);
    U.$('#idx-value').textContent = idx.value.toFixed(2);
    const idxChg = U.$('#idx-chg');
    idxChg.textContent = U.pct(idx.change) + ' ' + arrow(idx.change);
    idxChg.className = 'idx-chg ' + cls(idx.change);
  }

  /* ==================== 涨幅榜 ==================== */
  function boardUniverse() {
    let list = World.stocks.filter(s => s.active);
    if (boardIndustry !== 'all') {
      const related = relatedIndustries(boardIndustry);
      list = list.filter(s => s.industries.some(k => related.includes(k)));
    }
    return list;
  }

  /** 行业 + 关联行业（让玩家自然发现板块联动） */
  function relatedIndustries(key) {
    const def = INDUSTRY_DEF[key];
    if (!def) return [key];
    const out = [key];
    for (const k of INDUSTRY_KEYS) {
      if (k !== key && canCombine(key, k)) out.push(k);
    }
    return out;
  }

  function renderBoard() {
    const tbody = U.$('#board-body');
    const list = boardUniverse();
    const ticks = PERIOD_TICKS[boardPeriod] || 180;

    // 计算收益率
    const rows = list.map(s => ({ s, chg: changeOver(s, ticks) }));

    const sorter = SORTERS[boardSort] || SORTERS.change;
    rows.sort((a, b) => {
      const va = sorter.val(a.s, a.chg);
      const vb = sorter.val(b.s, b.chg);
      if (va < vb) return -1 * sorter.dir;
      if (va > vb) return 1 * sorter.dir;
      // 同值时按代码稳定排序，避免每次刷新顺序乱跳
      return a.s.code < b.s.code ? -1 : (a.s.code > b.s.code ? 1 : 0);
    });

    // ── 分页：全部股票都要能看到，允许上下翻页 ──
    const perPage = pageSize();
    const pageCount = Math.max(1, Math.ceil(rows.length / perPage));
    boardPageCount = pageCount;
    if (boardPage > pageCount) boardPage = pageCount;
    if (boardPage < 1) boardPage = 1;
    const start = (boardPage - 1) * perPage;
    const view = rows.slice(start, start + perPage);
    const now = performance.now();

    /* 持股映射：stockId → 仓位（同一只票可能有多笔，取第一笔即可） */
    const heldMap = new Map();
    for (const p of Player.positions) if (!heldMap.has(p.stockId)) heldMap.set(p.stockId, p);

    /*
     * 降低跳动的三件事：
     *   ① 只有【排名真的变了】才高亮，不是"数值变了"就高亮
     *   ② 排名变动要连续出现两次才生效（过滤单帧抖动）
     *   ③ 生效后高亮锁定，锁定期内不再跳
     * 排名用【全表真实名次】(start + i + 1)，不是页内序号，
     * 这样翻页/换排序时不会因为页码不同而误判"排名变了"。
     */
    const html = view.map((r, i) => {
      const s = r.s;
      const c = cls(r.chg);
      const newRank = start + i + 1;
      const oldRank = lastRankMap[s.code];

      let moved = false;
      if (oldRank !== undefined && oldRank !== newRank) {
        if (rankSettle[s.code] === newRank) {
          moved = true;
          rankFrozen[s.code] = now + CFG.time.boardHighlightMs;
        } else {
          rankSettle[s.code] = newRank;   // 先记下，等下一次确认
        }
      } else {
        rankSettle[s.code] = newRank;
      }
      lastRankMap[s.code] = newRank;
      const frozen = (rankFrozen[s.code] || 0) > now;

      const limitTag = s.limitHit === 'up' ? '<span class="tag tag-limit-up">涨停</span>'
        : s.limitHit === 'down' ? '<span class="tag tag-limit-down">跌停</span>' : '';

      /*
       * ⭐ 持股高亮：看盘表里把自己持有的股票标出来。
       *    同时把该股自己的浮动盈亏显示在名称后面 ——
       *    这样一眼就能看出"我手上这些现在怎么样"。
       */
      const myPos = heldMap.get(s.id);
      const heldCls = myPos ? 'row-held' : '';
      let heldTag = '';
      if (myPos) {
        const pnl = (s.price - myPos.openPrice) * myPos.qty * myPos.dir;
        const dirTxt = myPos.dir === 1 ? '多' : '空';
        const levTxt = myPos.leverage > 1 ? myPos.leverage + 'x' : '';
        heldTag = `<span class="tag tag-held">持${dirTxt}${levTxt}</span>` +
          `<span class="held-pnl num ${cls(pnl)}">${U.shortMoney(pnl)}</span>`;
      }

      return `<tr class="board-row ${frozen ? 'row-moved' : ''} ${heldCls}" data-code="${s.code}">
        <td class="col-rank">${newRank}</td>
        <td class="col-code">${s.code}</td>
        <td class="col-name"><span class="sname">${s.name}</span>${limitTag}${heldTag}</td>
        <td class="col-ind">${s.industryNames.slice(0, 2).join(' · ')}</td>
        <td class="col-price num ${c}">${U.price(s.price)}</td>
        <td class="col-chg num ${c}">${U.pct(r.chg)} ${arrow(r.chg)}</td>
        <td class="col-hl num up">${U.price(s.high)}</td>
        <td class="col-lh num down">${U.price(s.low)}</td>
        <td class="col-cap num">${U.money(s.marketCap * 1e8)}</td>
      </tr>`;
    }).join('');

    tbody.innerHTML = html;
    renderPager(rows.length, perPage, pageCount, start);
  }

  /** 每页放多少行：跟着内容区高度走，填满为止 */
  function pageSize() {
    const scroller = U.$('.board-scroll');
    const h = scroller && scroller.getBoundingClientRect
      ? (scroller.getBoundingClientRect().height || 620)
      : 620;
    return Math.max(8, Math.floor((h - 34) / 36));
  }

  /** 分页条 */
  function renderPager(total, perPage, pageCount, start) {
    const bar = U.$('#board-pager');
    if (!bar) return;
    const from = total ? start + 1 : 0;
    const to = Math.min(start + perPage, total);

    // 页码按钮：最多显示 7 个，中间用省略号
    let nums = '';
    const mk = (p, label, active) =>
      `<button class="pg-num ${active ? 'active' : ''}" data-page="${p}">${label || p}</button>`;
    if (pageCount <= 7) {
      for (let p = 1; p <= pageCount; p++) nums += mk(p, null, p === boardPage);
    } else {
      nums += mk(1, null, boardPage === 1);
      let lo = Math.max(2, boardPage - 2), hi = Math.min(pageCount - 1, boardPage + 2);
      if (lo > 2) nums += `<span class="pg-gap">…</span>`;
      for (let p = lo; p <= hi; p++) nums += mk(p, null, p === boardPage);
      if (hi < pageCount - 1) nums += `<span class="pg-gap">…</span>`;
      nums += mk(pageCount, null, boardPage === pageCount);
    }

    bar.innerHTML = `
      <button class="pg-btn" data-page="1" ${boardPage === 1 ? 'disabled' : ''}>« 首页</button>
      <button class="pg-btn" data-page="${boardPage - 1}" ${boardPage === 1 ? 'disabled' : ''}>‹ 上一页</button>
      <span class="pg-nums">${nums}</span>
      <button class="pg-btn" data-page="${boardPage + 1}" ${boardPage === pageCount ? 'disabled' : ''}>下一页 ›</button>
      <button class="pg-btn" data-page="${pageCount}" ${boardPage === pageCount ? 'disabled' : ''}>末页 »</button>
      <span class="pg-info">${from}–${to} / 共 ${total} 支</span>
    `;
  }

  function goPage(p) {
    boardPage = p;
    lastRankMap = {}; rankSettle = {}; rankFrozen = {};
    renderBoard();
    const sc = U.$('.board-scroll');
    if (sc) sc.scrollTop = 0;
  }

  /** 切换排序（供下拉框和测试调用） */
  function setSort(key) {
    if (!SORTERS[key]) return false;
    boardSort = key;
    boardPage = 1;
    lastRankMap = {}; rankSettle = {}; rankFrozen = {};
    const sel = U.$('#board-sort-select');
    if (sel) sel.value = key;
    renderBoard();
    return true;
  }

  function sortKeys() { return Object.keys(SORTERS); }

  /* ==================== 行业分页 ==================== */
  function renderIndustryTabs() {
    const bar = U.$('#industry-tabs');
    // 按当前行业数量排序，多的在前
    const counts = {};
    for (const s of World.stocks) {
      if (!s.active) continue;
      for (const k of s.industries) counts[k] = (counts[k] || 0) + 1;
    }
    const keys = INDUSTRY_KEYS.slice().sort((a, b) => (counts[b] || 0) - (counts[a] || 0));

    let html = `<button class="ind-tab ${boardIndustry === 'all' ? 'active' : ''}" data-ind="all">全部</button>`;
    for (const k of keys) {
      html += `<button class="ind-tab ${boardIndustry === k ? 'active' : ''}" data-ind="${k}">
        ${INDUSTRY_DEF[k].name}<span class="ind-count">${counts[k] || 0}</span></button>`;
    }
    bar.innerHTML = html;

    // 关联行业提示
    const hint = U.$('#industry-hint');
    if (boardIndustry === 'all') {
      hint.textContent = `${World.stocks.filter(s => s.active).length} 支`;
    } else {
      const rel = relatedIndustries(boardIndustry).filter(k => k !== boardIndustry);
      hint.textContent = `关联：` + rel.slice(0, 6).map(k => INDUSTRY_DEF[k].name).join(' / ');
    }

    // 表头跟着周期变，避免出现"近10分"却写着"近3分"
    const th = U.$('#th-chg');
    if (th) th.textContent = '近' + (boardPeriod === 'm1' ? '1' : boardPeriod === 'm3' ? '3' : '10') + '分';
  }

  /* ==================== 持仓 ==================== */
  function renderPositions() {
    const box = U.$('#position-list');
    if (!Player.positions.length) {
      box.innerHTML = `<div class="empty">空仓中。没有仓位也是一种仓位。</div>`;
      return;
    }
    const now = performance.now();
    box.innerHTML = Player.positions.map(p => {
      const s = World.stocks[p.stockId];
      const unreal = (s.price - p.openPrice) * p.qty * p.dir;
      const c = cls(unreal);
      const dirTag = p.dir === 1
        ? '<span class="tag tag-long">多</span>'
        : '<span class="tag tag-short">空</span>';
      const levTag = p.leverage > 1 ? `<span class="tag tag-lev">${p.leverage}x</span>` : '';
      // 1x 无杠杆没有爆仓价，不要显示 "—"
      const liqTxt = p.liquidationPrice === null || p.liquidationPrice === undefined
        ? '—'
        : U.price(p.liquidationPrice);
      const danger = p.liquidationPrice === null ? 1
        : (p.dir === 1 ? (s.price - p.liquidationPrice) / s.price
                       : (p.liquidationPrice - s.price) / s.price);

      return `<div class="pos-card ${danger < 0.03 ? 'pos-danger' : ''}"
                   data-pos-stock="${p.stockId}" title="点击查看该股详情">
        <div class="pos-head">
          <span class="pos-name">${p.name}</span>
          <span class="pos-code num">${p.code}</span>
          ${dirTag}${levTag}
          <span class="pos-pnl num ${c}">${U.shortMoney(unreal)}</span>
        </div>
        <div class="pos-line">
          <span>成本 <b class="num">${U.price(p.openPrice)}</b></span>
          <span>现价 <b class="num ${cls(s.price - p.openPrice)}">${U.price(s.price)}</b></span>
          <span>${p.qty}股</span>
        </div>
        <div class="pos-line dim">
          <span>爆仓 <b class="num">${liqTxt}</b></span>
          <span>押金 ${U.money(p.margin)}</span>
          <span>利息 ${U.money(p.interest)}</span>
        </div>
        <div class="pos-actions">
          <button class="mini-btn warn" data-close="${p.id}">平仓</button>
        </div>
      </div>`;
    }).join('');
  }

  /* ==================== 情报详情弹窗 ==================== */
  /*
   * ⛔ 零号规则：绝不显示准确度数字、真假判定、赔率。
   *
   *    但【方向】必须给出 —— 那就是情报的内容本身。
   *    情报说"某公司获得大额订单"，读者自然理解为利好；
   *    至于这条消息是真是假，要靠星级 + 玩家自己的判断。
   */
  let intelCurrent = null;

  function openIntel(item) {
    intelCurrent = item;
    const isBull = item._direction > 0;
    const scopeTxt = item.scope === 'market' ? '全市场'
      : item.scope === 'industry' ? (item.industryName || '行业')
      : '个股';

    U.$('#intel-title').textContent = '情报详情';

    const targetLine = item.scope === 'market'
      ? '<span class="intel-link" data-intel-market="1">整个市场</span>'
      : item.scope === 'industry'
        ? `<span class="intel-link" data-intel-ind="${item.industry}">${item.industryName || '行业'}</span>`
        : `<span class="intel-link" data-intel-stock="${item.stockId}">${item.stockName}（${item.code || ''}）</span>`;

    U.$('#intel-body').innerHTML = `
      <div class="intel-src">
        <span class="src ${item.tag.cls}">${item.tag.icon} ${item.tag.label}</span>
        <span class="scope ${item.scope === 'market' ? 'scope-mkt' : item.scope === 'industry' ? 'scope-ind' : 'scope-stk'}">${scopeTxt}</span>
        <span class="intel-delay">${item.delay > 0 ? '滞后消息' : '即时消息'}</span>
      </div>

      <div class="intel-text">${item.text}</div>

      <div class="intel-verdict ${isBull ? 'bull' : 'bear'}">
        <span class="iv-arrow">${isBull ? '▲' : '▼'}</span>
        <span class="iv-label">消息指向</span>
        <span class="iv-value">${isBull ? '利好' : '利空'}</span>
      </div>

      <div class="intel-grid">
        <div class="ig-row"><span class="ig-k">影响范围</span><span class="ig-v">${scopeTxt}</span></div>
        <div class="ig-row"><span class="ig-k">涉及标的</span><span class="ig-v">${targetLine}</span></div>
        <div class="ig-row"><span class="ig-k">来源可信度</span><span class="ig-v"><span class="news-stars">${item.stars}</span> ${item.reliability}</span></div>
        <div class="ig-row"><span class="ig-k">登出时间</span><span class="ig-v num">${fmtTick(item.bornTick)}</span></div>
        <div class="ig-row"><span class="ig-k">状态</span><span class="ig-v">${item.expired ? '已失效' : (World.tick >= item.effectiveTick ? '已生效' : '尚未生效')}</span></div>
      </div>

      <div class="intel-hint">
        消息本身不保证真假。可信度越高的来源越值得参考，但没有任何来源是永远正确的。
      </div>
    `;

    // 底部操作按钮
    const btns = [];
    if (item.scope === 'market') {
      btns.push(`<button class="big-btn ghost" data-intel-market="1">去大盘</button>`);
    } else if (item.scope === 'industry') {
      btns.push(`<button class="big-btn ghost" data-intel-ind="${item.industry}">看该行业</button>`);
    } else if (item.stockId !== null) {
      const held = Player.positions.some(p => p.stockId === item.stockId);
      btns.push(`<button class="big-btn ghost" data-intel-stock="${item.stockId}">查看该股</button>`);
      if (held) {
        btns.push(`<button class="big-btn warn" data-intel-close="${item.stockId}">平掉持仓</button>`);
      } else {
        btns.push(`<button class="big-btn ${isBull ? 'buy' : 'short'}" data-intel-trade="${item.stockId}" data-side="${isBull ? 'buy' : 'short'}">
          ${isBull ? '顺势买入' : '顺势做空'}</button>`);
      }
    }
    btns.push(`<button class="big-btn ghost" id="intel-close-btn">关闭</button>`);
    U.$('#intel-foot').innerHTML = btns.join('');

    U.$('#intel-mask').classList.add('show');
  }

  function closeIntel() {
    U.$('#intel-mask').classList.remove('show');
    intelCurrent = null;
  }

  function fmtTick(t) {
    const day = Math.floor(t / CFG.time.ticksPerDay) + 1;
    const rem = t % CFG.time.ticksPerDay;
    const totalMin = 9 * 60 + 30 + rem;      // 从 09:30 起算
    const hh = String(Math.floor(totalMin / 60)).padStart(2, '0');
    const mm = String(totalMin % 60).padStart(2, '0');
    return `第${day}日 ${hh}:${mm}`;
  }

  function bindIntel() {
    const mask = U.$('#intel-mask');
    if (!mask) return;

    mask.addEventListener('click', e => {
      if (e.target.id === 'intel-mask') return closeIntel();
      if (e.target.id === 'intel-close-btn') return closeIntel();

      // 跳到个股详情
      const stk = e.target.closest('[data-intel-stock]');
      if (stk) {
        const id = +stk.dataset.intelStock;
        closeIntel();
        switchView('detail');
        Detail.open(id);
        return;
      }
      // 跳到行业
      const ind = e.target.closest('[data-intel-ind]');
      if (ind) {
        closeIntel();
        switchView('board');
        jumpIndustry(ind.dataset.intelInd);
        return;
      }
      // 大盘 → 回看盘
      if (e.target.closest('[data-intel-market]')) {
        closeIntel();
        switchView('board');
        return;
      }
      // 直接顺势开仓
      const trade = e.target.closest('[data-intel-trade]');
      if (trade) {
        const id = +trade.dataset.intelTrade;
        const side = trade.dataset.side;
        closeIntel();
        switchView('detail');
        Detail.open(id);
        TradePanel.open(side);
        return;
      }
      // 平掉该股持仓
      const cls2 = e.target.closest('[data-intel-close]');
      if (cls2) {
        const id = +cls2.dataset.intelClose;
        const s = World.stocks[id];
        closeIntel();
        Game.playerClose(s);
        render(true);
        return;
      }
    });
  }

  /* ==================== 新闻流 ==================== */
  function renderNews() {
    const box = U.$('#news-list');
    const feed = NewsEngine.getFeed().slice(0, 30);
    if (!feed.length) {
      box.innerHTML = `<div class="empty">暂无消息</div>`;
      return;
    }
    const held = new Set(Player.positions.map(p => p.stockId));

    box.innerHTML = feed.map(it => {
      const mine = (it.stockId !== null && held.has(it.stockId));
      const scopeTag = it.scope === 'market' ? '<span class="scope scope-mkt">全市场</span>'
        : it.scope === 'industry' ? `<span class="scope scope-ind">${it.industryName || '行业'}</span>`
        : '<span class="scope scope-stk">个股</span>';

      // 注：这里不显示方向、不显示准确度数字，只给星级
      //     点开卡片才看得到完整情报（含方向）—— 那才是"读情报"这个动作
      return `<div class="news-item ${it.expired ? 'expired' : ''} ${mine ? 'news-mine' : ''}"
                   data-intel="${it.id}" title="点击查看情报详情">
        <div class="news-top">
          <span class="src ${it.tag.cls}">${it.tag.icon} ${it.tag.label}</span>
          ${scopeTag}
          <span class="news-stars" title="${it.reliability}">${it.stars}</span>
          <span class="news-time">${it.delay > 0 ? '滞后' : '即时'}</span>
        </div>
        <div class="news-text">${it.text}</div>
        <div class="news-foot">
          <span class="news-target">
            ${it.stockName || it.industryName || '大盘'}
          </span>
          <span class="news-reliab">${it.reliability}</span>
          <span class="news-more">详情 ›</span>
        </div>
      </div>`;
    }).join('');
  }

  /* ==================== 主渲染 ==================== */
  let lastBoardPaint = 0;

  function render(force) {
    const now = performance.now();
    if (World.dirty.hud || force) renderHUD();
    // 持仓改到 1 秒一次：每帧重建 DOM 会让表格看起来在抖
    if (now - lastPosPaint > 1000 || force) { renderPositions(); lastPosPaint = now; }
    if (World.dirty.news || force) { renderNews(); World.dirty.news = false; }

    if (now - lastBoardPaint > CFG.time.renderMs || force) {
      renderBoard();
      lastBoardPaint = now;
    }
    World.dirty.hud = false;
  }
  let lastPosPaint = 0;

  /* ==================== 事件绑定 ==================== */
  function bind() {
    // 榜单周期
    U.$('#period-tabs').addEventListener('click', e => {
      const b = e.target.closest('[data-period]');
      if (!b) return;
      boardPeriod = b.dataset.period;
      U.$$('#period-tabs .seg').forEach(x => x.classList.toggle('active', x === b));
      boardPage = 1;
      lastRankMap = {}; rankSettle = {}; rankFrozen = {};
      renderIndustryTabs();     // 表头"近N分"跟着变
      renderBoard();
    });

    // 排序（下拉框）
    const sortSel = U.$('#board-sort-select');
    if (sortSel) {
      sortSel.addEventListener('change', () => {
        boardSort = sortSel.value;
        boardPage = 1;
        lastRankMap = {}; rankSettle = {}; rankFrozen = {};
        renderBoard();
      });
    }

    // 分页
    U.$('#board-pager').addEventListener('click', e => {
      const b = e.target.closest('[data-page]');
      if (!b || b.disabled) return;
      goPage(+b.dataset.page);
    });

    // 行业分页
    U.$('#industry-tabs').addEventListener('click', e => {
      const b = e.target.closest('[data-ind]');
      if (!b) return;
      boardIndustry = b.dataset.ind;
      boardPage = 1;
      renderIndustryTabs();
      lastRankMap = {}; rankSettle = {}; rankFrozen = {};
      renderBoard();
    });

    // 点击整行 → 打开该股详情页
    U.$('#board-body').addEventListener('click', e => {
      const row = e.target.closest('tr[data-code]');
      if (!row) return;
      const stock = World.stocks.find(s => s.code === row.dataset.code);
      if (stock) Detail.open(stock.id);
    });

    // 看盘 / 平仓（事件委托）
    document.addEventListener('click', e => {
      // 情报卡片优先（它在新闻流里，不能和 [data-open] 抢）
      const intelCard = e.target.closest('[data-intel]');
      if (intelCard && !e.target.closest('#intel-mask')) {
        const id = +intelCard.dataset.intel;
        const item = NewsEngine.getFeed().find(x => x.id === id);
        if (item) { openIntel(item); return; }
      }

      const openBtn = e.target.closest('[data-open]');
      if (openBtn) {
        const v = openBtn.dataset.open;
        if (v !== '') {
          const id = /^\d+$/.test(v) ? +v : World.stocks.find(s => s.code === v)?.id;
          if (id !== undefined && id !== null) Detail.open(id);
        }
        return;
      }
      const closeBtn = e.target.closest('[data-close]');
      if (closeBtn) {
        const pos = Player.positions.find(p => p.id === +closeBtn.dataset.close);
        if (pos) {
          const rec = Game.playerClose(pos);
          if (rec && UI.onTradeClosed) UI.onTradeClosed(rec);
          render(true);
        }
        return;
      }
      // 点击持仓卡片 → 打开该股详情（平仓按钮已在上面拦截）
      const posCard = e.target.closest('[data-pos-stock]');
      if (posCard) {
        Detail.open(+posCard.dataset.posStock);
        return;
      }
      const tradeBtn = e.target.closest('[data-trade]');
      if (tradeBtn) {
        TradePanel.open(tradeBtn.dataset.trade);
        return;
      }
    });

    // 暂停
    U.$('#btn-pause').addEventListener('click', () => {
      const p = Game.togglePause();
      U.$('#btn-pause').textContent = p ? '▶ 继续' : '⏸ 暂停';
    });
  }

  /* ==================== 启动 ==================== */
  function boot() {
    Game.init();
    bind();
    bindIntel();
    renderIndustryTabs();
    render(true);
    Game.start();

    // 渲染循环
    setInterval(() => render(false), CFG.time.renderMs);
  }

  /* ==================== 生命周期回调 ==================== */
  function onDayClose(summary) {
    // 交易日结束：弹结算单
    const box = U.$('#modal-layer');
    const div = U.el('div', 'modal-mask');
    const profitCls = cls(summary.profit);
    div.innerHTML = `<div class="modal settlement">
      <div class="settle-head">第 ${summary.day} 个交易日 · 收盘结算</div>
      <div class="settle-row"><span>期末资产</span><b class="num">${U.money(summary.finalEquity)}</b></div>
      <div class="settle-row"><span>本日峰值</span><b class="num">${U.money(summary.peak)}</b></div>
      <div class="settle-row"><span>本日盈亏</span><b class="num ${profitCls}">${U.shortMoney(summary.profit)}</b></div>
      <div class="settle-row"><span>结算税</span><b class="num">${U.money(summary.cyclicTax)}</b></div>
      <div class="settle-row hl"><span>声望结算</span><b class="num">+${U.int(summary.repGain)}</b></div>
      <div class="settle-row"><span>当前等级</span><b>Lv.${summary.level} ${LevelSystem.TITLES[summary.level] || ''}</b></div>
      <div class="settle-quote">${profitCls === 'up'
        ? '“今天你跑赢了大盘。”'
        : profitCls === 'down' ? '“今天市场没记住你的名字。”' : '“平淡的一天。”'}</div>
      <button class="big-btn" id="btn-open-bell">开 盘</button>
    </div>`;
    box.appendChild(div);
    U.$('#btn-open-bell').addEventListener('click', () => div.remove());
  }

  function onLiquidation(pos, stock, rec) {
    const box = U.$('#modal-layer');
    const div = U.el('div', 'modal-mask');
    div.innerHTML = `<div class="modal liquidation">
      <div class="liq-head">⚠ 强制平仓</div>
      <div class="liq-body">
        <div>${stock.name}（${stock.code}）触及爆仓线</div>
        <div class="liq-price">爆仓价 <b class="num">${U.price(pos.liquidationPrice)}</b></div>
        <div class="liq-loss">损失 <b class="num down">${U.money(Math.abs(rec ? rec.net : -pos.margin))}</b></div>
      </div>
      <div class="liq-note">“感谢使用本平台，我们已为您保护性平仓。”</div>
      <button class="big-btn" id="btn-liq-ok">知道了</button>
    </div>`;
    box.appendChild(div);
    U.$('#btn-liq-ok').addEventListener('click', () => div.remove());
  }

  function onTradeClosed(rec) {
    // 浮动提示
    const cls2 = rec.net >= 0 ? 'up' : 'down';
    const div = U.el('div', 'toast ' + cls2);
    div.textContent = `${rec.name} 平仓 ${U.shortMoney(rec.net)}`;
    U.$('#toast-layer').appendChild(div);
    setTimeout(() => div.classList.add('out'), 1400);
    setTimeout(() => div.remove(), 2200);
  }

  function jumpIndustry(key) {
    boardIndustry = key;
    boardPage = 1;
    renderIndustryTabs();
    lastRankMap = {}; rankSettle = {}; rankFrozen = {};
    renderBoard();
    switchView('board');
  }

  function switchView(v) {
    U.$('#view-board').style.display = v === 'board' ? '' : 'none';
    U.$('#view-detail').style.display = v === 'detail' ? '' : 'none';
  }

  return { boot, render, renderBoard, renderIndustryTabs, jumpIndustry, switchView,
           goPage, setSort, sortKeys,
           cls, arrow, openIntel, closeIntel,
           onDayClose, onLiquidation, onTradeClosed,
           get boardPeriod() { return boardPeriod; },
           get boardSort() { return boardSort; },
           get boardPage() { return boardPage; },
           get totalPages() { return boardPageCount; } };
})();

if (typeof window !== 'undefined') window.UI = UI;
