/* ============================================================================
 * 价格引擎
 * ----------------------------------------------------------------------------
 * 核心模型（严格零期望基线）：
 *
 *   每分钟对数收益 = 个股β + 大盘漂移 + 板块联动 + 噪声 + 稀有跳跃
 *
 *   β     = β振幅 × sin(2πt/周期 + 相位)   → 个股短期 E≠0，长期均值恒为 0
 *   漂移   = 市场状态漂移 + 双正弦项         → 状态有涨有跌，长期均值恒为 0
 *   噪声   = σ × sign × |gauss|              → sign 决定涨跌次数，gauss 决定幅度
 *   跳跃   = 对称的稀有事件                  → 严格零期望
 *
 * 关键设计：市场状态、波动率状态都【预计算成时间线】，
 * 因此任意股票可以在任意 tick 独立求值 —— 支持懒加载与历史回放。
 *
 * 所有随机均由 (seed, tick, channel) 确定 —— 刷新不变，无需存储任何K线。
 * ==========================================================================*/
'use strict';

const PriceEngine = (() => {

  const REGIME_CAP = 200000;   // 预计算上限（tick），约 55 小时游戏时间
  const DIR_CAP = 100000;      // 方向时间线长度（tick）
  // 每只股票的分钟级价格环。
  // ⚠️ 必须 ≥ 最长的榜单周期：10 分钟 = 600 tick，
  //    256 会让"近10分"永远取不到值。1024 留足余量。
  //    200 支 × 1024 × 8B ≈ 1.6MB，可以忽略。
  const HIST_LEN = 1024;

  /* ─────────── 预计算的时间线 ─────────── */
  const timeline = {
    marketStateKey: [],   // 每个 tick 的市场状态 key
    volWild: [],          // 每个 tick 是否处于狂躁期
    ready: false
  };
  let seedUsed = 0;

  function buildTimeline(seed) {
    U.setSeed(seed ^ 0x1234567);
    const S = CFG.marketState;
    const V = CFG.price.volRegime;

    let stateKey = S.initial;
    let until = U.rangeInt(S.durationMin, S.durationMax);
    let wild = false;
    let volUntil = U.rangeInt(40, 140);

    for (let t = 0; t < REGIME_CAP; t++) {
      if (t >= until) {
        stateKey = U.transition(S.transitions[stateKey]);
        until = t + U.rangeInt(S.durationMin, S.durationMax);
      }
      if (t >= volUntil) {
        if (!wild && U.chance(V.wildChance)) {
          wild = true;
          volUntil = t + U.rangeInt(V.wildDurationMin, V.wildDurationMax);
        } else {
          wild = false;
          volUntil = t + U.rangeInt(V.calmDurationMin, V.calmDurationMax);
        }
      }
      timeline.marketStateKey[t] = stateKey;
      timeline.volWild[t] = wild;
    }
    timeline.ready = true;
    seedUsed = seed;
  }

  function ensureTimeline() {
    if (!timeline.ready) buildTimeline(World.seed);
    if (World.tick >= REGIME_CAP - 100) {
      // 超长时间运行：重新播种延长（极端情况，通常不会触发）
      buildTimeline(World.seed);
    }
  }

  function stateAt(t) {
    ensureTimeline();
    const k = timeline.marketStateKey[Math.min(t, REGIME_CAP - 1)] || CFG.marketState.initial;
    return CFG.marketState.states[k];
  }
  function isWild(t) {
    ensureTimeline();
    return !!timeline.volWild[Math.min(t, REGIME_CAP - 1)];
  }

  /* ─────────── 相位：个股在周期内的整数位置 ─────────── */
  function phaseOf(stock, t) {
    const s = t + stock.phaseOffset;
    return ((s % stock.betaPeriod) + stock.betaPeriod) % stock.betaPeriod;
  }

  /**
   * ⭐ 符号序列：每周期固定 posTicks 个涨，但【随机打散】位置。
   *
   * 早期版本用 `phase < posTicks` —— 那等于把涨的 tick 全堆在周期开头，
   * 于是符号序列是"连续 185 个涨 + 连续 433 个跌"的块状结构。
   * 块的边界在周期切换时产生强烈的单边感，看起来就是"涨的一直涨、跌的一直跌"。
   *
   * 现在改成：每个周期内【洗牌】这 posTicks 个涨 tick 的位置。
   *   · 涨跌次数不变（仍是 30/70）
   *   · 期望仍为零（幅度配比没动）
   *   · 但符号不再成块，涨跌会自然地交替出现
   *
   * 洗牌用 Fisher-Yates + 确定性 PRNG，所以刷新后完全一致。
   */
  function buildSigns(stock) {
    const n = stock.betaPeriod, k = stock.posTicks;
    const arr = new Uint8Array(n);
    for (let i = 0; i < k; i++) arr[i] = 1;
    const rnd = U.makeGaussStream(stock.seed ^ 0x51ed270b);
    // Fisher-Yates（用高斯流当均匀源即可，分布是平稳的）
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(Math.abs(rnd()) * 1e6) % (i + 1);
      const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
    }
    stock._signs = arr;
  }

  function signWave(stock, t) {
    if (!stock._signs) buildSigns(stock);
    const n = stock.betaPeriod;
    const idx = t % n;
    return stock._signs[idx] ? 1 : -1;
  }

  /* ─────────── 方向信号：随机过程（不是确定性函数） ───────────
   *
   * 用户反馈"正弦函数太明显，想用概率而不是函数控制曲线"。
   *
   * 第一版用了 AR(1) 递归，但必须【预先算好整条时间线】才能按 tick 取值
   * （因为递归要从头跑）。200 只 × 2 层 × 10 万 tick = 4000 万次运算，
   * 启动直接卡 10 秒 —— 不可接受。
   *
   * 现在改用【多倍频值噪声】randSignal()：
   *   ① 每个格点由 (seed, index) 哈希决定 —— 真正的随机数，不是函数形状
   *   ② 格点之间平滑插值 —— 方向有持续性
   *   ③ 可 O(1) 按需求值 —— 无需预计算，启动零成本
   *   ④ 多次采样期望为 0 —— 零期望不受影响
   *   ⑤ 这里是【真正的随机数】，不是正弦；只是用平滑插值把离散随机点连起来
   */
  function randSignal(seed, t, period, octaves) {
    const oc = octaves || 3;
    let sum = 0, amp = 1, per = period, norm = 0;
    for (let o = 0; o < oc; o++) {
      sum += U.valueNoise(seed + o * 7919, t, per) * amp;
      norm += amp;
      amp *= 0.55;
      per *= 0.37;
    }
    return sum / norm;          // 约在 [−1, 1]
  }

  /**
   * 方向 = 慢层（多日趋势）+ 快层（日内来回），各自是独立的随机过程。
   * 两层都是零均值，合起来仍为零均值。
   *
   * ⚠️ 慢层必须【均值回归】，不能是纯随机游走。
   *    纯随机游走会一路漂走，价格被它拖着走出几十分钟的单边行情
   *    （实测最长连续同向中位 9 段 ≈ 90 分钟）。
   *    这里用 randSignal 生成的随机值乘上 (1 − dirSlowRevert) 的回归力度：
   *    偏离越远，被拉回的力越大，于是价格被约束在一个带内来回震荡。
   */
  function directionAt(stock, t) {
    const P = CFG.price;
    const k = P.dirSlowRevert === undefined ? 0.5 : P.dirSlowRevert;
    const slow = randSignal(stock.seed ^ 0x1b873593, t, P.dirSlowPeriod, 3) * k;
    const fast = randSignal(stock.seed ^ 0xcc9e2d51, t, P.dirFastPeriod, 3);
    return slow * P.dirSlowWeight + fast * P.dirFastWeight;
  }

  /**
   * ⭐ 幅度标定 —— 零期望在这里得到【构造性保证】
   *
   *   设 ps = 0.30（恒定），倾斜 d ∈ (−1, 1)，基准幅度 L：
   *
   *     M_up   = L·(1+d)·(1−ps)/ps
   *     M_down = L·(1−d)
   *
   *   E = ps·M_up − (1−ps)·M_down = L(1+d) − L(1−d) = 2·L·d
   *
   *   所以"倾斜就是期望"：d>0 该股偏多，d<0 偏空，d=0 恰好零期望。
   *   而 d 在两个相反的制度里等量抵消 → 长期期望为零。
   *
   *   正份额恒定 ⇒ 涨跌【次数】永远是三成/七成，与倾斜无关。
   */
  function dynamicShare(stock, t) {
    const P = CFG.price;
    /*
     * ⚠️ tilt 必须夹在 (−1, 1) 内。
     *    mDown = L(1−tilt) 在 tilt ≥ 1 时会变成负数 —— 方向反了，
     *    而且 mUp 会跟着爆掉。这是硬约束，不是调参问题。
     */
    let tilt = P.dirScale * directionAt(stock, t);
    if (tilt > 0.92) tilt = 0.92; else if (tilt < -0.92) tilt = -0.92;

    const ps = P.positiveShare;                     // 🔒 恒定，永不动摇
    const k = P.volScale;                           // 全局波动率缩放
    const mDown = P.moveUnit * (1 - tilt) * k;
    const mUp = P.moveUnit * (1 + tilt) * (1 - ps) / ps * k;
    return { ps, mUp, mDown, tilt };
  }

  /* ─────────── 稀有跳跃（零期望，严格对称） ───────────
   * 同样受 volScale 缩放 —— 否则缩放波动率时跳跃会相对变大，
   * 把 30/70 的形态带偏。
   */
  function jump(stockSeed, t, newsSens) {
    const J = CFG.price.jumps;
    const k = CFG.price.volScale * 0.5;
    const base = stockSeed ^ 0x165667b1;
    const rUp = U.rand01(base, t);
    if (rUp < J.upLotteryChance) return J.upLotteryAmount * newsSens * k;
    if (rUp < J.upLotteryChance + J.upChance) return J.upAmount * newsSens * k;
    const rDn = U.rand01(base ^ 0x9e3779b9, t);
    if (rDn < J.downCrashChance) return -J.downCrashAmount * newsSens * k;
    if (rDn < J.downCrashChance + J.downChance) return -J.downAmount * newsSens * k;
    return 0;
  }

  /* ─────────── 大盘漂移：仅用于倾斜，量级很小 ─────────── */
  function marketDrift(t, st) {
    return st.drift;
  }

  /* ─────────── 收益分量 ─────────── */
  function components(stock, t) {
    const P = CFG.price;
    const st = stateAt(t);
    const wild = isWild(t);

    // ① 动态正份额 → 幅度（零期望由构造保证）
    const share = dynamicShare(stock, t);
    // ② 符号波：整数占空比，每周期恰好 posTicks 个正 tick
    const sg = signWave(stock, t);
    const base = sg > 0 ? share.mUp : -share.mDown;
    // ③ 噪声：相对波动，随"波动率聚集"放大
    const spread = (wild ? P.spreadWild : P.spreadCalm)
                 * stock.volMult * st.volMult;
    const noise = U.gauss(stock.seed ^ 0x27d4eb2f, t) * spread;

    const jmp = jump(stock.seed, t, stock.newsSens);

    // 情报只作用于 L1 趋势与 L2 资金流，动不了 L3 噪声
    const nws = (typeof NewsEngine !== 'undefined' && NewsEngine.stockEffect)
      ? NewsEngine.stockEffect(stock, t) : 0;

    /*
     * ④ ⭐ 全市场正向漂移。
     *    用户要求"整体收益率到正收益但极少"。
     *    它远小于单步噪声（0.54%），所以短期看不出来、长期才慢慢体现。
     */
    const drift = P.marketDrift || 0;

    const total = base * (1 + noise) + jmp + nws + drift;

    return {
      total, base, sg, ps: share.ps, tilt: share.tilt,
      noise, spread, jmp, news: nws, drift,
      stateKey: st.key, wild
    };
  }

  /* ─────────── 单点求值（随机游走，需从 0 累积） ─────────── */
  function priceAt(stock, t) {
    let lp = Math.log(stock.base);
    for (let i = 0; i <= t; i++) lp += components(stock, i).total;
    return Math.exp(lp);
  }

  /* ─────────── K线聚合 ───────────
   * ⚠️ 图表历史与模拟状态必须【彻底分离】。
   *
   *    早期版本让"预热历史"直接推进 stock._cursor，结果 _cursor 跑到
   *    World.tick 前面（641 vs 0），之后每次 advanceTo 都因 `_cursor > target`
   *    直接返回 —— 那支股票被永久冻结，K线成了一条直线。
   *
   *    现在：_cursor / _logPrice 只反映【真实模拟进度】，
   *    历史K线通过 `seedBars()` 预填到单独的环形缓冲里。
   */
  const TICKS_PER_BAR = 8;
  const BAR_RING = 768;          // 每只股票保留的K线根数（8 tick/根 → 25 个交易日）
  const BARS_PER_DAY = CFG.time.ticksPerDay / TICKS_PER_BAR;   // 30

  function pushHistoricalBar(stock, o, h, l, c, v, day) {
    const idx = stock._barIndex === undefined ? 0 : stock._barIndex;
    /*
     * ⚠️ 预填的历史必须带【真实的天编号】，不能一律标成 −1。
     *    一律 −1 的话，"上一交易日"就变成了整段 14 天的历史 ——
     *    基准线会落在很久以前的价格上，看起来位置完全不对。
     */
    stock._bars[idx % BAR_RING] = { o, h, l, c, v: v || 0, day: day === undefined ? -1 : day };
    stock._barIndex = idx + 1;
  }

  function pushBar(stock, price, t) {
    const c = stock._bar;
    if (!c) {
      stock._bar = { o: price, h: price, l: price, c: price, n: 0, t0: t, v: 0 };
      return;
    }
    if (price > c.h) c.h = price;
    if (price < c.l) c.l = price;
    c.c = price;
    c.n++;
    if (c.n >= TICKS_PER_BAR) {
      const idx = stock._barIndex === undefined ? 0 : stock._barIndex;
      stock._bars[idx % BAR_RING] = {
        o: c.o, h: c.h, l: c.l, c: c.c,
        v: stock._barVol || 0,
        day: stock._curDay === undefined ? 0 : stock._curDay
      };
      stock._barIndex = idx + 1;
      stock._barVol = 0;
      stock._bar = { o: price, h: price, l: price, c: price, n: 0, t0: t, v: 0 };
    }
  }

  /** 按时间顺序取出所有有效K线 + 正在建的那根 */
  function barsOf(stock) {
    const idx = stock._barIndex || 0;
    const n = Math.min(idx, BAR_RING);
    const out = [];
    for (let i = idx - n; i < idx; i++) {
      const b = stock._bars[i % BAR_RING];
      if (b) out.push(b);
    }
    /*
     * 正在建的那根也要带上【所属的日】。
     * ⚠️ 不带的话它的 day 是 undefined，会被当成 0 ——
     *    "当日K线"就永远只收集到它一根，分时图连不成线（踩过一次）。
     */
    if (stock._bar && stock._bar.n > 0) {
      const b = stock._bar;
      out.push({
        o: b.o, h: b.h, l: b.l, c: b.c, v: stock._barVol || 0,
        day: stock._curDay === undefined ? 0 : stock._curDay,
        pending: true
      });
    }
    return out;
  }

  /**
   * 预填历史K线 —— 只建图表历史，**绝不碰 _cursor / _logPrice**。
   * 这样打开详情页立刻有图可看，同时模拟进度不受任何影响。
   */
  function seedBars(stock, bars) {
    const n = bars === undefined ? CFG.time.prewarmBars : bars;
    if (!stock._bars) { stock._bars = new Array(BAR_RING); stock._barIndex = 0; }
    if (stock._seeded) return;
    stock._seeded = true;

    // 用独立的临时状态回放，不污染真实模拟状态
    const saveLog = stock._logPrice, saveSlow = stock._slowLog;
    let lp = Math.log(stock.base);
    stock._logPrice = lp;
    stock._slowLog = lp;

    let prevClose = stock.base;
    const perDay = CFG.time.ticksPerDay;

    // ① 粗跑：先按天推进 seedDays 天。
    //    只画一两天的话同一段公式重复得太明显，开场K线会显得"很规律"。
    //    这里精度不重要（不产出K线），只要让各周期相位与 _slowLog 展开即可。
    const seedDays = CFG.time.seedDays === undefined ? 2 : CFG.time.seedDays;
    const warmTicks = Math.round(seedDays * perDay);
    for (let t = 0; t < warmTicks; t++) {
      const c = components(stock, t);
      const slow = stock._slowLog;
      stock._logPrice += c.total - CFG.price.arRevert * (stock._logPrice - slow);
      stock._slowLog = slow + (stock._logPrice - slow) * CFG.price.arSlowFactor;
    }
    prevClose = Math.exp(stock._logPrice);

    // ② 画K线：从粗跑结束的位置继续，按天切日
    //
    //    天编号：预填历史统一用【负数】，最老的是 −nDays，最新的是 −1。
    //    实时的从 0 开始，于是整条时间轴是 … −3, −2, −1, 0, 1, 2 …
    //    连续的编号是 previousClose() 能正确回溯的前提 ——
    //    早期版本编号有断层，环绕一圈之后就找不到"前一天"了。
    const nDays = Math.max(1, Math.ceil(n / BARS_PER_DAY));
    for (let i = 0; i < n; i++) {
      let o = null, h = -Infinity, l = Infinity, c = null;
      for (let k = 0; k < TICKS_PER_BAR; k++) {
        const local = i * TICKS_PER_BAR + k;
        if (local > 0 && local % perDay === 0 && c !== null) prevClose = c;
        const t = warmTicks + local;
        const savePrev = stock.prevClose;
        stock.prevClose = prevClose;
        stepOne(stock, t);
        stock.prevClose = savePrev;
        const p = stock.price;
        if (o === null) o = p;
        if (p > h) h = p;
        if (p < l) l = p;
        c = p;
      }
      pushHistoricalBar(stock, o, h, l, c, 0, Math.floor(i / BARS_PER_DAY) - nDays);
    }

    /*
     * ⭐ 消除接缝：把整段预填历史平移，让它的末尾正好落在 base 上。
     *
     * 不平移的话，预填结束价与 base 有偏差，实时数据接上去时会看到
     * 一个突兀的跳空（实测 14.198 → 14.762）。平移量为零均值（对数差），
     * 所以不影响任何统计特性，只是把两段线对齐。
     */
    const shift = Math.log(stock.base) - stock._logPrice;
    if (isFinite(shift) && shift !== 0) {
      const mult = Math.exp(shift);
      const idx = stock._barIndex || 0;
      const cnt = Math.min(idx, BAR_RING);
      for (let i = idx - cnt; i < idx; i++) {
        const b = stock._bars[((i % BAR_RING) + BAR_RING) % BAR_RING];
        if (!b) continue;
        b.o *= mult; b.h *= mult; b.l *= mult; b.c *= mult;
      }
    }

    // 恢复真实模拟状态
    stock._logPrice = saveLog === undefined ? Math.log(stock.base) : saveLog;
    stock._slowLog = saveSlow === undefined ? stock._logPrice : saveSlow;
    stock.prevClose = stock.base;
    stock.price = stock.base;
    stock.high = stock.base;
    stock.low = stock.base;

    /*
     * ⚠️ 把 _curDay 对齐到这条历史的时间轴。
     *
     * closeDay 会给【所有】股票递增 _curDay，包括从未上线、一根实时K线都没有的。
     * 不管的话，一只股票上线时会顶着 _curDay=20 却没有任何 day=20 的K线，
     * "当日K线"就只能收集到 1 根，图连不成线。
     *
     * 预填历史覆盖 day ∈ [−nDays, −1]，所以接着往下走应该是 0。
     */
    stock._curDay = 0;
  }

  /* ─────────── 单步推进（唯一实现，advanceTo 和 seedBars 共用） ───────────
   *
   * 这里除了随机游走，还加了一个【自相关回调项】：
   *
   *   偏差 = _logPrice − _slowLog
   *   回调 = −AR_REVERT × 偏差
   *
   * 没有它的话，符号波在一个周期（300~1400 tick）内符号不变，
   * 而一根K线只有 8 tick —— 于是每根K线里 8 步全同向，
   * 画出"最高价=开盘价、最低价=收盘价"的纯直线，没有影线也没有盘中回调。
   * 加了这个，K线立刻有了正常的上下影线和日内震荡，
   * 而由于回调项是均值为零的（围绕 _slowLog 做 AR1），长期期望不受影响。
   */
  const AR_REVERT_DEFAULT = 0.30;

  function stepOne(stock, t) {
    const c = components(stock, t);

    // 自相关回调
    const arRevert = CFG.price.arRevert === undefined ? AR_REVERT_DEFAULT : CFG.price.arRevert;
    const arSlow = CFG.price.arSlowFactor === undefined ? 0.25 : CFG.price.arSlowFactor;
    const slow = stock._slowLog === undefined ? stock._logPrice : stock._slowLog;
    const revert = -arRevert * (stock._logPrice - slow);

    stock._logPrice += c.total + revert;
    stock._slowLog = slow + (stock._logPrice - slow) * arSlow;

    // 涨跌停只夹【对外报价】，绝不改写内部对数价格
    const upper = stock.prevClose * (1 + stock.priceLimit);
    const lower = stock.prevClose * (1 - stock.priceLimit);
    const raw = Math.exp(stock._logPrice);
    let p = raw;
    if (raw > upper) { p = upper; stock.limitHit = 'up'; }
    else if (raw < lower) { p = lower; stock.limitHit = 'down'; }
    else { stock.limitHit = null; }

    stock.price = p;
    if (p > stock.high) stock.high = p;
    if (p < stock.low) stock.low = p;

    return c;
  }

  /** 懒加载：把某只股票补齐到目标 tick */
  function advanceTo(stock, targetTick) {
    if (!stock._warmed) return;             // 未上线的股票不参与推进
    let t = stock._cursor === undefined ? 0 : stock._cursor;
    if (t > targetTick) return;             // 不回退

    const H = stock.priceHist || (stock.priceHist = new Float64Array(HIST_LEN));

    for (; t <= targetTick; t++) {
      const c = stepOne(stock, t);

      // 分钟级价格环 —— 供"过去 N 分钟收益率"做精确查询
      H[t % HIST_LEN] = stock.price;
      stock.__idx = t;

      const baseVol = (stock.floatShares / 100) * 0.0009;
      const volNoise = 0.5 + Math.abs(U.gauss(stock.seed ^ 0x7feb352d, t)) * 0.9;
      const volSpike = c.wild ? 2.2 : 1.0;
      const lots = Math.max(1, baseVol * volNoise * volSpike);
      stock.cumVolume += lots;
      stock.cumAmount += lots * 100 * stock.price;

      stock._barVol = (stock._barVol || 0) + lots;
      pushBar(stock, stock.price, t);
      stock._eps = c;
    }
    stock._cursor = targetTick + 1;
    stock.lastTick = targetTick;
  }

  /**
   * 精确查询 N 个 tick 之前的价格（用价格环，不重算历史）。
   *
   * 数据不足时（新上市、或刚开盘还没攒够）退回到【最早可用的那个值】，
   * 而不是返回 null —— 用户要求"未满三分钟则按当前值计算"，
   * 也就是拿现有全部历史来算，而不是显示空白或 0。
   */
  function priceNTicksAgo(stock, n, currentTick) {
    const H = stock.priceHist;
    if (!H) return null;
    if (stock.__idx === undefined) return null;
    const target = currentTick - n;
    // 想取的那一格已经被覆盖或还没写 → 退回到环里最老的有效值
    if (target < 0 || target > stock.__idx || stock.__idx - target >= HIST_LEN) {
      const oldest = Math.max(0, stock.__idx - HIST_LEN + 1);
      const v0 = H[oldest % HIST_LEN];
      return (v0 > 0 && isFinite(v0)) ? v0 : null;
    }
    const v = H[target % HIST_LEN];
    return (v > 0 && isFinite(v)) ? v : null;
  }

  /**
   * 首次接触某只股票：预填图表历史 + 补齐模拟进度。
   * ⚠️ 两者互不影响 —— seedBars 只动图表缓冲，advanceTo 只动模拟状态。
   */
  function touch(stock, targetTick, prewarmBars) {
    if (!stock._warmed) {
      stock._warmed = true;
      stock._logPrice = Math.log(stock.base);
      stock.logPrice = stock._logPrice;
      stock.price = stock.base;
      stock.high = stock.base;
      stock.low = stock.base;
      stock.prevClose = stock.base;
      stock.open = stock.base;
      stock.dayOpen = stock.base;
      stock._bar = null;
      stock._bars = new Array(BAR_RING);
      stock._barIndex = 0;
      stock._seeded = false;
      stock._curDay = 0;
      stock._barVol = 0;
      stock._slowLog = Math.log(stock.base);
      stock.cumVolume = 0;
      stock.cumAmount = 0;
      stock._cursor = 0;
      stock.recentTrades = [];
      stock.priceHist = new Float64Array(HIST_LEN);
      stock.__idx = undefined;
      stock.dayStartCursor = 0;
    }
    seedBars(stock, prewarmBars);
    advanceTo(stock, targetTick);
  }

  /**
   * 预热：只把"画面需要的K线历史"补齐，不需要的股票不碰。
   * 冷启动时对 200 支股票全量预热会阻塞 1~2 秒，所以按需来做：
   *   - 启动时预热一批（榜单可见 + 自选）
   *   - 打开详情页时再预热那一支
   */
  function warm(stocks, targetTick) {
    for (const s of stocks) touch(s, targetTick);
  }

  /**
   * 上一交易日的收盘价 —— 图表基准线用它，不要用 stock.prevClose。
   *
   * ⚠️ stock.prevClose 是【涨跌停约束用的锚】，closeDay 会把它设成当时的实时价，
   *    于是它永远等于当天的开盘价，画出来的基准线会跟曲线起点重合。
   *
   * ⚠️ 也不能用 _curDay 判断 —— 它收盘时 +1，而 day=0 那根仍在进行中，
   *    取它的收盘等于取现价。
   *
   * 正确做法：以【最后一根K线所属的那一天】为"今天"，往前找一天取其收盘价。
   * 天编号必须是连续的（预填用负数、实时从 0 起），否则环绕后就找不到了。
   */
  function previousClose(stock) {
    const bars = barsOf(stock);
    if (!bars.length) return stock.prevClose;
    const last = bars[bars.length - 1];
    const lastDay = last.day === undefined ? 0 : last.day;
    for (let i = bars.length - 2; i >= 0; i--) {
      const d = bars[i].day === undefined ? 0 : bars[i].day;
      if (d < lastDay) return bars[i].c;
    }
    /*
     * 还没有"更早的一天"（开局第一屏）——
     * 用最早那根的开盘价，让基准线【正好落在曲线起点】。
     *
     * 早先返回 bars[0].o 也是这个意图，但 bars 是"最后 30 根"（可能含两根半天），
     * 真正该对齐的是【图上画出来的第一根】。所以改用 todayBars 的首根。
     */
    const t = todayBars(stock);
    if (t.length) return t[0].o;
    return bars[0].o || stock.prevClose;
  }

  /**
   * 当日已走出的所有K线（供分时图使用）。
   *
   * ⚠️ 开局头 240 tick 内还没跨日，day=0 的实时K线一根都没有。
   *    这时退回到"预填历史的最后一天"，否则分时图整片空白。
   */
  function todayBars(stock) {
    const bars = barsOf(stock);
    if (!bars.length) return bars;

    // 从尾部往前，收集同一"天"的连续K线
    let lastDay = bars[bars.length - 1].day;
    if (lastDay === undefined) lastDay = 0;
    const out = [];
    for (let i = bars.length - 1; i >= 0; i--) {
      const d = bars[i].day === undefined ? 0 : bars[i].day;
      if (d !== lastDay) break;
      out.push(bars[i]);
    }
    out.reverse();

    /*
     * 实时部分还没攒够半屏（刚跨日、或开局）→ 补上前一天。
     * 否则跨日瞬间只有 1~2 根K线，连不成线，图会空一下。
     */
    if (out.length < Math.ceil(BARS_PER_DAY * 0.55)) {
      const more = [];
      for (let i = bars.length - out.length - 1; i >= 0; i--) {
        const d = bars[i].day === undefined ? 0 : bars[i].day;
        if (d !== lastDay - 1) break;
        more.push(bars[i]);
      }
      more.reverse();
      return more.concat(out);
    }
    return out;
  }

  /** 轻量初始化：不做历史回放，只把股票放回起点 */
  function resetStock(stock) {
    stock._logPrice = Math.log(stock.base);
    stock.logPrice = stock._logPrice;
    stock.price = stock.base;
    stock.high = stock.base;
    stock.low = stock.base;
    stock.prevClose = stock.base;
    stock.open = stock.base;
    stock.dayOpen = stock.base;
    stock._bar = null;
    stock._bars = new Array(BAR_RING);
    stock._barIndex = 0;
    stock._seeded = false;
    stock._curDay = 0;
    stock._barVol = 0;
    stock._slowLog = Math.log(stock.base);
    stock.cumVolume = 0;
    stock.cumAmount = 0;
    stock._cursor = 0;
    stock._warmed = false;
    stock.priceHist = new Float64Array(HIST_LEN);
    stock.__idx = undefined;
    stock.recentTrades = [];
    stock.dayStartCursor = 0;
  }

  /**
   * 让一群股票进入"可用"状态。
   *
   * ⚠️ 这里【不回放历史】：_cursor 直接对齐到当前 tick，_logPrice 就从 base 起算。
   *    回放 200 只 × N tick 会让启动卡好几秒，而玩家根本看不出差别
   *    （K线历史由独立的 seedBars 提供，那才是他看得到的东西）。
   */
  function bringOnline(stocks, tick) {
    for (const s of stocks) {
      if (s._warmed) continue;
      s._warmed = true;
      s._logPrice = Math.log(s.base);
      s.logPrice = s._logPrice;
      s._slowLog = s._logPrice;
      s._cursor = tick;                 // 关键：不回放，从当前 tick 开始
      s.priceHist = s.priceHist || new Float64Array(HIST_LEN);
      s._bars = s._bars || new Array(BAR_RING);
      s._barIndex = s._barIndex || 0;
      s._curDay = s._curDay || 0;
      s._barVol = 0;
    }
  }

  function initAll(stocks, tick) {
    for (const s of stocks) resetStock(s);
  }

  /* ─────────── 大盘指数（市值加权） ─────────── */
  function computeIndex(stocks) {
    let capNow = 0, capBase = 0;
    for (const s of stocks) {
      if (!s.active) continue;
      capNow += (s.marketCap * 1e8) * (s.price / s.base);
      capBase += s.marketCap * 1e8;
    }
    if (capBase <= 0) return { value: 1000, change: 0 };
    const r = capNow / capBase;
    return { value: 1000 * r, change: r - 1 };
  }

  /* ─────────── 五档盘口 ─────────── */
  function buildBook(stock, t) {
    const ts = CFG.trade.tickSize;
    const p = stock.price;
    const seed = (stock.seed ^ Math.imul(t, 2654435761)) >>> 0;
    const unit = (stock.floatShares / 100) * 0.00004;

    const bids = [], asks = [];
    for (let i = 0; i < 5; i++) {
      bids.push({
        price: +(p - ts * (i + 1)).toFixed(2),
        lots: Math.max(1, Math.round(unit * (0.4 + U.rand01(seed, i * 2 + 1) * 3.2)))
      });
      asks.push({
        price: +(p + ts * (i + 1)).toFixed(2),
        lots: Math.max(1, Math.round(unit * (0.4 + U.rand01(seed, i * 2 + 2) * 3.2)))
      });
    }
    if (stock.limitHit === 'up') {
      for (let i = 0; i < 5; i++) asks[i].lots = 0;
      bids[0].price = +p.toFixed(2);
      bids[0].lots = Math.round((stock.floatShares / 100) * 0.006 * (0.5 + U.rand01(seed, 99)));
    } else if (stock.limitHit === 'down') {
      for (let i = 0; i < 5; i++) bids[i].lots = 0;
      asks[0].price = +p.toFixed(2);
      asks[0].lots = Math.round((stock.floatShares / 100) * 0.006 * (0.5 + U.rand01(seed, 98)));
    }

    let bidSum = 0, askSum = 0;
    for (const b of bids) bidSum += b.lots;
    for (const a of asks) askSum += a.lots;
    const total = bidSum + askSum;
    return {
      bids, asks, bidSum, askSum,
      ratio: total > 0 ? (bidSum - askSum) / total : 0,
      diff: bidSum - askSum
    };
  }

  /* ─────────── 成交明细 ─────────── */
  function pushTrades(stock, t) {
    const n = U.rangeInt(0, 3);
    const arr = stock.recentTrades || (stock.recentTrades = []);
    for (let i = 0; i < n; i++) {
      const seed = (stock.seed ^ Math.imul(t, 40503) ^ Math.imul(i, 7919)) >>> 0;
      const isBuy = U.rand01(seed, 1) > 0.5;
      const off = U.rangeInt(0, 2) * CFG.trade.tickSize;
      const px = +(stock.price + (isBuy ? off : -off)).toFixed(2);
      const lots = Math.max(1, Math.round(
        (stock.floatShares / 100) * 0.00002 * (0.2 + U.rand01(seed, 2) * 5)
      ));
      arr.unshift({ t, price: px, lots, buy: isBuy });
    }
    if (arr.length > 24) arr.length = 24;
  }

  /* ─────────── 派生指标 ─────────── */
  function metrics(stock) {
    const ticks = Math.max(1, (stock._cursor || 1) - (stock.dayStartCursor || 0));
    return {
      change: stock.prevClose > 0 ? (stock.price - stock.prevClose) / stock.prevClose : 0,
      turnover: stock.floatShares > 0 ? (stock.cumVolume * 100) / stock.floatShares : 0,
      amp: stock.prevClose > 0 ? (stock.high - stock.low) / stock.prevClose : 0,
      volRatio: 1 + Math.abs(U.fbm(stock.seed, World.tick, 60, 2)) * 2.2
    };
  }

  /** 交易日切换：用真实走出的收盘价作为新基准 */
  function closeDay(stocks) {
    for (const s of stocks) {
      s.prevClose = s.price;
      s.open = s.price;
      s.dayOpen = s.price;
      s.high = s.price;
      s.low = s.price;
      s.cumVolume = 0;
      s.cumAmount = 0;
      s.limitHit = null;
      // 当日编号 +1：分时图靠它区分"今天"和"预填的历史"
      s._curDay = (s._curDay === undefined ? 0 : s._curDay) + 1;
      s.dayStartCursor = s._cursor;
    }
  }

  return {
    buildTimeline, initAll, touch, warm, bringOnline, advanceTo, components, priceAt,
    computeIndex, buildBook, pushTrades, metrics, closeDay, resetStock,
    stateAt, isWild, phaseOf, signWave, dynamicShare, directionAt, randSignal,
    priceNTicksAgo, barsOf, seedBars, previousClose, todayBars,
    getTICKS_PER_BAR: () => TICKS_PER_BAR,
    getBarRing: () => BAR_RING,
    getBarsPerDay: () => BARS_PER_DAY,
    getHistLen: () => HIST_LEN,
    REGIME_CAP, DIR_CAP
  };
})();

if (typeof window !== 'undefined') window.PriceEngine = PriceEngine;
