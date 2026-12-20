/* ============================================================================
 * 游戏主体：世界状态 / 交易 / 声望等级 / 开盘结算
 * ----------------------------------------------------------------------------
 * ⛔ 零号规则：本文件里的概率数字一个都不许流到界面上。
 *    对外暴露的都是"金额 / 状态 / 星级"，不是概率。
 * ==========================================================================*/
'use strict';

/* ============================ 世界 ============================ */
const World = {
  seed: 20260101,          // 每次新建存档由 rollSeed() 重新滚，见 Game.init()
  tick: 0,
  day: 1,
  stocks: [],
  sectors: {},
  boardSnapshot: {},      // 榜单重排用
  dirty: { board: true, detail: true, news: true, hud: true },
  running: false,
  tutorial: false
};

/**
 * ⭐ 滚一个随机种子 —— 决定这一局的全部随机性。
 *
 * 名字、行业组合、板块归属、每只股票的行情时间线，全都由它派生。
 * 所以换个种子 = 换一个全新的市场。
 *
 * 优先用 crypto 的真随机；在不支持的环境（老浏览器 / 某些无头测试）
 * 退回 Date.now() + Math.random()，两者都拿不到时退回固定值。
 *
 * ⚠️ 返回必须是非零正整数：U.setSeed 里是 (s|0) || 1，
 *    负数虽然也能跑，但 hash2 的行为不如正数直观，统一取正。
 */
function rollSeed() {
  try {
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      const buf = new Uint32Array(1);
      crypto.getRandomValues(buf);
      const v = (buf[0] % 0x7ffffffe) + 1;
      if (isFinite(v) && v > 0) return v;
    }
  } catch (e) { /* 忽略，走下面的退路 */ }

  const v = Math.floor(Math.random() * 0x7ffffffe) + 1;
  if (isFinite(v) && v > 0) return v;
  return (Date.now() % 0x7ffffffe) + 1;
}

/* ============================ 玩家 ============================ */
const Player = {
  cash: 0,
  positions: [],           // 见 openPosition
  trades: [],              // 成交流水
  tradeSeq: 1,

  // 账户
  equity: 0,
  peakEquity: 0,
  cycleStartEquity: 0,
  cumFees: 0,              // 本周期累计税费
  cumInterest: 0,
  carryforward: 0,         // 亏损结转额度

  // 声望
  totalRep: 0,             // 累计声望（只增不减）→ 决定等级
  spendRep: 0,             // 可用声望（会掉）
  level: 0,

  // 失误
  consecutiveLosses: 0,
  mood: null,

  // 状态
  crashed: false,
  inTutorial: true,
  tutorialTrades: 0
};

/* ============================ 等级表 ============================ */
const LevelSystem = (() => {

  // 每一级：称号 + 最大贷款额倍数 + 定性描述
  const TITLES = [
    '散户', '股民', '老股民', '短线客', '操盘手',
    '游资', '职业经理人', '私募', '大佬', '大鳄',
    '资本巨鳄', '—', '—', '—', '—',
    '股神', '—', '—', '—', '传说'
  ];

  function costOf(level) {
    const R = CFG.rep;
    return Math.floor(R.levelBaseCost * Math.pow(R.levelGrowth, level));
  }

  function levelFromRep(totalRep) {
    let lv = 0, acc = 0;
    while (lv < CFG.rep.levelCap) {
      const c = costOf(lv);
      if (totalRep < acc + c) break;
      acc += c;
      lv++;
    }
    return { level: lv, spentInLevel: totalRep - acc, need: lv < CFG.rep.levelCap ? costOf(lv) : 0 };
  }

  /** 最大贷款额倍数（只放大操作规模，不改变任何概率） */
  function maxLoanMultiplier(level) {
    const table = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18.5, 20];
    return table[Math.min(level, table.length - 1)] || 20;
  }

  /** 持股上限 */
  function positionSlots(level) {
    const t = CFG.player.positionSlotsByLevel;
    let slots = 1;
    for (const k in t) if (level >= +k) slots = t[k];
    return slots;
  }

  /** 情报准确度 —— ⛔ 只用于内部计算，对外只给星级 */
  function newsAccuracy(level) {
    return NewsEngine.accuracyAt(level);
  }

  /** 该等级解锁的专属机制（对外可显示） */
  function unlocks(level) {
    const list = [];
    const threshold = [
      [1, '挂单：限价单 / 止损单'],
      [2, '5x 杠杆、券商研报'],
      [3, '做空'],
      [4, '行业渠道、持股上限提升'],
      [5, '10x 杠杆、分批建仓'],
      [6, '量化策略槽'],
      [7, '对冲、同时挂单 +1'],
      [8, '内部消息、情报槽 +1'],
      [9, '同时操盘多只'],
      [10, '龙虎榜能力'],
      [11, '情报槽 +1'],
      [12, '策略槽 +1'],
      [13, '研报能力（行业级）'],
      [14, '同时挂单 +1'],
      [15, '股神言论（影响大盘）'],
      [16, '情报槽 +1'],
      [17, '策略槽 +1'],
      [18, '同时挂单 +1'],
      [19, '做空标的扩容'],
      [20, '终极形态']
    ];
    for (const [lv, txt] of threshold) if (level >= lv) list.push(txt);
    return list;
  }

  return { costOf, levelFromRep, maxLoanMultiplier, positionSlots, newsAccuracy, unlocks, TITLES };
})();

/* ============================ 交易内核 ============================ */
const Trading = (() => {

  /** 各项真实交易成本 */
  function fees(notional, isSell) {
    const T = CFG.tax;
    const commission = Math.max(T.commissionMin, notional * T.commission);
    const transfer = notional * T.transferFee;
    const stamp = isSell ? notional * T.stampDuty : 0;
    return { commission, transfer, stamp, total: commission + transfer + stamp };
  }

  /** 开仓（含做多 / 做空 / 杠杆） */
  function open(stock, dir, leverage, cashToUse) {
    const slots = LevelSystem.positionSlots(Player.level);
    if (Player.positions.length >= slots) {
      return { ok: false, msg: `持股上限 ${slots} 支，先平掉一些` };
    }
    if (stock.limitHit === 'up') return { ok: false, msg: '涨停，没人卖给你' };
    if (stock.limitHit === 'down' && dir === -1) return { ok: false, msg: '跌停，没有券可借' };

    const lev = Math.max(1, Math.min(leverage || 1, maxLeverage()));
    const marginRate = CFG.trade.marginRate[lev] || 1;
    const budget = Math.min(cashToUse, Player.cash);
    if (budget < 1000) return { ok: false, msg: '资金太少了' };

    /*
     * ⭐ 用与交易面板【完全相同】的算法算手数 —— 含手续费。
     *    这样"面板显示能买 300 股"和"实际成交 300 股"永远不会打架。
     */
    const sized = sizePosition(stock.price, lev, budget);
    if (sized.qty < CFG.trade.lotSize) return { ok: false, msg: '算上手续费，买不起一手' };

    const qty = sized.qty;
    const realNotional = sized.notional;
    const needMargin = sized.margin;
    const f = { total: sized.fee, commission: 0, transfer: 0, stamp: 0 };

    Player.cash -= needMargin + f.total;
    Player.cumFees += f.total;

    // 1x 无杠杆 → 不会被强制平仓，没有爆仓价
    const hasLiquidation = lev > 1;
    const liqOffset = 1 / lev;
    const pos = {
      id: Player.tradeSeq++,
      stockId: stock.id,
      code: stock.code,
      name: stock.name,
      dir,                                   // 1 多 / -1 空
      leverage: lev,
      qty,
      openPrice: stock.price,
      notional: realNotional,
      margin: needMargin,
      openTick: World.tick,
      openDay: World.day,
      interest: 0,
      feesPaid: f.total,
      liquidationPrice: !hasLiquidation ? null
        : (dir === 1 ? stock.price * (1 - liqOffset) : stock.price * (1 + liqOffset)),
      peakPnl: 0
    };
    Player.positions.push(pos);

    Player.trades.unshift({
      seq: pos.id, tick: World.tick, day: World.day, type: 'open',
      code: stock.code, name: stock.name,
      dir, leverage: lev, qty, price: stock.price,
      margin: needMargin, fee: f.total
    });

    return { ok: true, pos, fees: f };
  }

  function maxLeverage() {
    // 杠杆上限随等级放开
    if (Player.level >= 7) return 20;
    if (Player.level >= 5) return 10;
    if (Player.level >= 2) return 5;
    return 2;
  }

  /**
   * ⭐ 在给定押金与杠杆下，算出【把手续费也算进去之后】实际能开的仓位。
   *
   * 早期版本只按 notional/price 算数量，手续费是额外从现金里扣的，
   * 于是"全押"按钮经常直接失败（差那几十块手续费），
   * 或者开完仓现金归零、连平仓手续费都付不出。
   *
   * 现在从总预算里【先扣手续费】再算手数，保证押金 + 手续费 ≤ 预算。
   *
   * @param {number} price      现价
   * @param {number} leverage   杠杆倍数
   * @param {number} budget     这笔交易最多能动用的现金
   * @returns {{qty:number, margin:number, notional:number, fee:number, total:number}}
   */
  function sizePosition(price, leverage, budget) {
    const lot = CFG.trade.lotSize;
    const rate = CFG.trade.marginRate[leverage] || 1;
    if (!(price > 0) || !(budget > 0)) {
      return { qty: 0, margin: 0, notional: 0, fee: 0, total: 0 };
    }
    // 单手押金 + 单手手续费（两者都随手数线性，所以可以精确解）
    const oneLotNotional = price * lot;
    const oneLotMargin = oneLotNotional * rate;
    const oneLotFee = fees(oneLotNotional, false).total;
    const perLot = oneLotMargin + oneLotFee;
    if (perLot <= 0) return { qty: 0, margin: 0, notional: 0, fee: 0, total: 0 };

    let lots = Math.floor(budget / perLot);
    // 处理手续费最低收费的阶梯（佣金有 ¥5 下限，手数小的时候不线性）
    while (lots > 0) {
      const notional = lots * oneLotNotional;
      const margin = notional * rate;
      const fee = fees(notional, false).total;
      if (margin + fee <= budget) break;
      lots--;
    }
    if (lots <= 0) return { qty: 0, margin: 0, notional: 0, fee: 0, total: 0 };

    const notional = lots * oneLotNotional;
    const margin = notional * rate;
    const fee = fees(notional, false).total;
    return { qty: lots * lot, margin, notional, fee, total: margin + fee };
  }

  /** 平仓 */
  function close(pos, stock, opts) {
    const force = opts && opts.force;
    const price = stock.price;
    const gross = (price - pos.openPrice) * pos.qty * pos.dir;

    const f = fees(price * pos.qty, true);
    // 利息
    const interest = pos.interest;

    // 亏损只能结转，不能抵扣本期
    let taxable = Math.max(0, gross);
    let usedCarry = 0;
    if (taxable > 0 && Player.carryforward > 0) {
      usedCarry = Math.min(taxable, Player.carryforward);
      taxable -= usedCarry;
      Player.carryforward -= usedCarry;
    }
    const incomeTax = taxable * CFG.tax.capitalGains;

    const net = gross - f.total - interest - incomeTax;

    // 强制平仓：亏损不超过押金的 N 倍
    const floorLoss = -(pos.margin * CFG.trade.forcedLiquidationMultiple);
    const realized = force ? Math.max(gross, floorLoss) : gross;
    const finalNet = force
      ? Math.max(realized - f.total - interest, -pos.margin * CFG.trade.forcedLiquidationMultiple - f.total - interest)
      : net;

    Player.cash += pos.margin + finalNet;
    Player.cumFees += f.total + incomeTax;
    Player.cumInterest += interest;

    // 亏损结转
    if (gross < 0) {
      const cap = Player.cycleStartEquity * CFG.tax.carryforwardCapMultiplier;
      Player.carryforward = Math.min(Player.carryforward + (-gross), cap);
    }

    // 连败情绪（只影响氛围，绝不改概率）
    if (finalNet < 0) {
      Player.consecutiveLosses++;
    } else {
      Player.consecutiveLosses = 0;
    }
    Player.mood = U.streakMood(Player.consecutiveLosses);

    const idx = Player.positions.indexOf(pos);
    if (idx >= 0) Player.positions.splice(idx, 1);

    const rec = {
      seq: pos.id, tick: World.tick, day: World.day, type: 'close',
      code: pos.code, name: pos.name, dir: pos.dir, leverage: pos.leverage,
      qty: pos.qty, openPrice: pos.openPrice, price,
      gross, fee: f.total, interest, tax: incomeTax,
      net: finalNet, forced: !!force,
      carryUsed: usedCarry
    };
    Player.trades.unshift(rec);
    if (Player.trades.length > 200) Player.trades.length = 200;

    return rec;
  }

  /** 每 tick：计息 + 检查爆仓 */
  function step() {
    const dt = 1 / CFG.time.ticksPerDay;   // 1 tick = 1/240 个交易日
    for (let i = Player.positions.length - 1; i >= 0; i--) {
      const pos = Player.positions[i];
      const stock = World.stocks[pos.stockId];
      if (!stock) continue;

      // 计息
      const rate = CFG.trade.dailyRate[pos.leverage] || 0;
      const interest = pos.notional * rate * dt;
      pos.interest += interest;
      Player.cumInterest += interest;

      // 爆仓判定（1x 无杠杆不会有爆仓价）
      if (pos.liquidationPrice !== null && pos.liquidationPrice !== undefined) {
        const hit = pos.dir === 1
          ? stock.price <= pos.liquidationPrice
          : stock.price >= pos.liquidationPrice;
        if (hit) {
          const rec = close(pos, stock, { force: true });
          Game.onLiquidation(pos, stock, rec);
          i--;
        }
      }
    }
  }

  return { open, close, step, fees, maxLeverage, sizePosition };
})();

/* ============================ 游戏 ============================ */
const Game = (() => {

  let loopHandle = null;
  let lastTickTime = 0;
  let paused = false;

  /* ---------- 初始化 ---------- */
  function init() {
    /*
     * ⭐ 每次新建存档都换种子 —— 名字、行业组合、行情时间线全部重来。
     *
     * 目前还没有存档系统（刷新即新局），所以这一句等于
     * "每刷新一次 = 一个全新的市场"。
     * 将来接入存档时，这里要改成：有存档就读档里的 seed，没有才 roll。
     */
    World.seed = rollSeed();

    const gen = StockGen.generate(World.seed);
    World.stocks = gen.stocks;
    World.sectors = gen.sectors;
    World.tally = gen.tally;

    PriceEngine.buildTimeline(World.seed);

    /*
     * ⚡ 性能：让全部股票立刻"上线"，但【不回放历史】。
     *
     * 回放 200 只 × 数百 tick 会让启动卡好几秒，而玩家看不出差别 ——
     * K线历史由独立的 seedBars 按需提供，那才是他真正看得到的东西。
     * 这里只把 _cursor 对齐到当前 tick（开局是 0，等于不做任何事）。
     */
    PriceEngine.initAll(World.stocks, World.tick);
    PriceEngine.bringOnline(World.stocks, World.tick);

    NewsEngine.reset();

    Player.cash = CFG.player.startCash;
    Player.equity = Player.cash;
    Player.peakEquity = Player.cash;
    Player.cycleStartEquity = Player.cash;

    refreshEquity();
    recomputeLevel();
  }

  /* ---------- 账户 ---------- */
  function refreshEquity() {
    let v = Player.cash;
    for (const pos of Player.positions) {
      const stock = World.stocks[pos.stockId];
      if (!stock) continue;
      const unreal = (stock.price - pos.openPrice) * pos.qty * pos.dir;
      v += pos.margin + unreal - pos.interest;
    }
    Player.equity = v;
    if (v > Player.peakEquity) Player.peakEquity = v;
  }

  // 保底线：账户永不归零
  function bailout() {
    const floor = Player.cycleStartEquity * 0.05;
    if (Player.cash < floor && Player.positions.length === 0) {
      Player.cash = floor;
      return true;
    }
    return false;
  }

  /* ---------- 声望与等级 ---------- */
  function recomputeLevel() {
    const r = LevelSystem.levelFromRep(Player.totalRep);
    Player.level = r.level;
    Player.levelProgress = r;
  }

  /** 声望衰减：越低扣得越少（渐近线，永远扣不到 0） */
  function decayedPenalty(rep, baseRatio) {
    const K = CFG.rep.forcedLossPenalty.decayK;
    const decay = rep / (rep + K);       // 0 → 0, ∞ → 1
    return rep * baseRatio * decay;
  }

  /** 强行开盘（亏损状态下主动结算） */
  function forceSettle() {
    const lossRatio = U.clamp(
      (Player.cycleStartEquity - Player.equity) / Math.max(1, Player.cycleStartEquity),
      0, 1
    );
    const wantPenalty = lossRatio > 0;
    let penalty = 0;
    if (wantPenalty) {
      penalty = decayedPenalty(Player.spendRep, CFG.rep.forcedLossPenalty.baseRatio * lossRatio);
      Player.spendRep = Math.max(0, Player.spendRep - penalty);
    }
    return { lossRatio, penalty };
  }

  /* ---------- 开盘（一个交易日结束，进入下一个） ---------- */
  function newDay(reason) {
    // 周期税
    const profit = Player.equity - Player.cycleStartEquity;
    let cyclicTax = 0;
    if (profit > 0) {
      cyclicTax = profit * CFG.tax.cyclic;
      Player.cash -= cyclicTax;
      Player.cumFees += cyclicTax;
    }

    // 声望结算：floor(√峰值)
    const gain = Math.floor(Math.sqrt(Math.max(0, Player.peakEquity)));
    Player.totalRep += gain;
    Player.spendRep += gain;
    recomputeLevel();

    const summary = {
      day: World.day,
      peak: Player.peakEquity,
      finalEquity: Player.equity,
      profit,
      cyclicTax,
      repGain: gain,
      totalRep: Player.totalRep,
      level: Player.level,
      reason: reason || 'normal'
    };

    // 结算后重置周期
    World.day++;
    Player.carryforward = 0;
    Player.cumFees = 0;
    Player.cumInterest = 0;
    Player.consecutiveLosses = 0;
    Player.mood = null;

    // 用真实收盘价作为新基准（closeDay 会同时重置 dayStartCursor）
    PriceEngine.closeDay(World.stocks);

    Player.cycleStartEquity = Player.equity;
    Player.peakEquity = Player.equity;
    Player.crashed = false;

    return summary;
  }

  /* ---------- 爆仓回调 ---------- */
  function onLiquidation(pos, stock, rec) {
    World.dirty.hud = true;
    if (typeof UI !== 'undefined' && UI.onLiquidation) UI.onLiquidation(pos, stock, rec);
  }

  /* ---------- 主循环 ---------- */
  function step() {
    World.tick++;

    // 价格推进。冷股票（尚未预热）会在这一步第一次补齐历史，
    // 单次约几毫秒，均匀摊在后续 tick 上，不会造成卡顿。
    for (const s of World.stocks) {
      if (!s.active) continue;
      PriceEngine.advanceTo(s, World.tick);
    }

    // 情报
    NewsEngine.step();

    // 交易
    Trading.step();

    // 账户
    refreshEquity();
    bailout();

    // 交易日切换
    if (World.tick % CFG.time.ticksPerDay === 0) {
      const s = newDay('daily');
      if (typeof UI !== 'undefined' && UI.onDayClose) UI.onDayClose(s);
    }

    World.dirty.board = true;
    World.dirty.detail = true;
    World.dirty.news = true;
    World.dirty.hud = true;
  }

  function start() {
    if (!loopHandle) {
      let acc = 0;
      lastTickTime = performance.now();
      loopHandle = setInterval(() => {
        if (paused) return;
        step();
      }, CFG.time.tickMs);
    }
    World.running = true;
  }

  function stop() { World.running = false; }
  function togglePause() { paused = !paused; return paused; }
  function isPaused() { return paused; }

  /* ---------- 对外 ---------- */
  function playerBuy(stock, leverage, cashToUse) {
    return Trading.open(stock, 1, leverage, cashToUse);
  }
  function playerShort(stock, leverage, cashToUse) {
    return Trading.open(stock, -1, leverage, cashToUse);
  }
  function playerClose(pos) {
    const stock = World.stocks[pos.stockId];
    if (!stock) return null;
    const rec = Trading.close(pos, stock, {});
    World.dirty.hud = true;
    return rec;
  }

  return {
    init, start, stop, step, togglePause, isPaused,
    refreshEquity, newDay, forceSettle, recomputeLevel, decayedPenalty,
    onLiquidation,
    playerBuy, playerShort, playerClose,
    get paused() { return paused; }
  };
})();

if (typeof window !== 'undefined') {
  window.World = World;
  window.Player = Player;
  window.LevelSystem = LevelSystem;
  window.Trading = Trading;
  window.Game = Game;
}
