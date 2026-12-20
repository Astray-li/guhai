/* ============================================================================
 * 股市增量 · 数值配置中心
 * ----------------------------------------------------------------------------
 * 所有可调数值集中在此文件。改完刷新浏览器即生效。
 * 运行时也可在控制台直接改：CFG.tax.capitalGains = 0.15
 *
 * 标注 🔒 的是结构性参数，改动会连锁影响多处设计。
 * ==========================================================================*/
'use strict';

const CFG = {

  /* ======================== ⛔ 零号规则：概率不外显 ======================== */
  // 最高优先级。代码里概率到处都有，但一个数字都不许出现在屏幕上。
  // 违反此规则的地方，先看 docs/设计与实现笔记.md
  visibility: {
    HIDE_ALL_PROBABILITIES: true,   // 🔒 不要关掉

    // 下面这些一旦为 true，就等于把概率直接写给了玩家
    showHitRate: false,
    showNewsAccuracy: false,
    showOdds: false,
    showExpectedValue: false,
    showRefundRatio: false,
    showInterestRate: false,        // 利息只显示金额，不显示费率
    showLiquidationCountdown: false,
    showFormationStats: false,      // 不显示"过去N次成功M次"
    showLevelNumbers: false,        // 等级页不写"准确度 76.7%"
    showUpDownProbability: false
  },

  /* ======================== 时间 ======================== */
  time: {
    // 逻辑 tick 间隔（毫秒）。价格每 tick 走一步。
    tickMs: 1000,
    // 一个"交易日"包含多少 tick。240 tick = 4 小时交易时段。
    ticksPerDay: 240,
    // 渲染帧间隔（毫秒）。与 tickMs 对齐即可 —— 比 tick 更密只会让数字白抖
    renderMs: 1000,
    // 涨跌幅榜的重排阈值：变化超过此值才重排序，避免闪烁
    boardReorderThreshold: 0.003,
    // 重排后高亮锁定时间（毫秒）
    boardHighlightMs: 2000,
    // 冷股票（未预热）首次被打开时，预填多少根【历史K线】。
    // ⚠️ 只影响图表显示，不影响模拟进度。
    //    每根 8 tick，420 根 ≈ 14 个交易日，够画周K（周K要 16 根聚合）。
    prewarmBars: 420,
    // 启动时预热多少只（按市值取前 N）。只够首屏即可，其余按需补。
    // 调大 → 首屏更全，但启动更慢。
    prewarmStocks: 30,
    // 首次启动时，先用"粗粒度"预演多少个交易日来生成开场历史。
    // 太短的话开场那段线会显得很规律（同一条公式重复），
    // 多跑几天（精度低一点没关系）就能让初始K线看起来自然。
    seedDays: 2
  },

  /* ======================== 核心铁律 🔒 ======================== */
  core: {
    // 🔒 无信息随手点的基础命中率。任何升级、任何等级都不能改这个数。
    baseHitRate: 0.30,
    // 用上情报后的目标命中率区间
    informedHitRateMin: 0.60,
    informedHitRateMax: 0.70
  },

  /* ======================== 价格引擎 ======================== */
  price: {
    /* ── 基准分布：三成涨得猛、七成跌得少，大盘严格零期望 ──
     *
     *   涨：占周期 positiveShare，幅度 M_up
     *   跌：占周期 (1−ps)，  幅度 M_down
     *   E = ps × M_up − (1−ps) × M_down ≡ 0
     *
     *   M_up / M_down 由 ps 反推，所以 E 恒为零 —— 这也是
     *   positiveShare 可以微调来校正"实测涨跌比"的原因。
     *
     *   ⚠️ moveUnit 是【震荡感的总开关】。
     *      它同时放大 base 与噪声，实测（arRevert=0.25）：
     *        0.0011 → 3 分钟振幅 ~1.3%
     *        0.0032 → 3 分钟振幅 ~3.1%   ← 采用
     *        更大   → 振幅上去，但价格容易撞涨跌停
     *      调它不会改变涨跌次数（那是 positiveShare 管的）。
     */
    /* ── 日内震荡（AR1 自相关回调）──
     * 没有它，符号波在一个周期内符号不变，一根K线的 8 步全同向，
     * 画出"最高价=开盘价、最低价=收盘价"的纯直线，没有影线也没有回调。
     *   revert     越大 → 回调越强，影线越明显；过大 → 变成均值回归，趋势被抹平
     *   slowFactor 越大 → 参照的均线越短，回调越频繁
     * 标定见 tools/scan-ar.js
     */
    arRevert: 0.25,
    arSlowFactor: 0.25,

    /* ── 总波动率缩放 ──
     * 等比缩放 base / 噪声 / 跳跃 三个分量。
     * 🔒 因为它对三者一视同仁，所以【不改变 30/70 的涨跌次数形态】，
     *    只改变整体波动的大小。这是唯一一个能安全调波动率的旋钮。
     *
     * 实测标定（tools/scan-vol.js，未开AR回调时）：
     *   1.00 → 钉板率 41.8%，K线被钉在涨跌停上变成直线
     *   0.50 → 钉板率 18.5%
     *   0.35 → 钉板率  6.6%
     *
     * ⚠️ 开了 AR 回调后它会吃掉一部分方差（振幅 0.297% → 0.116%），
     *    所以要反过来补偿。0.35 时代钉板率 6.6%；
     *    调到 0.80 后 3 分钟波动约 ±8%、时不时有涨跌停，手感正好。
     */
    volScale: 1.00,

    positiveShare: 0.29,   // 🔒 涨的时间占比（幅度比由它反推）
    moveUnit: 0.0032,      // 跌的基础幅度 → 涨自动为 ×(0.71/0.29) ≈ 0.783%

    /* ── 噪声：相对波动，让"这一次涨跌多少"不可预测 ──
     *   噪声 = gauss × spread，作用在 base 上。实测标定：
     *     0.10 → 涨停 3.2%   振幅 8.65%
     *     0.12 → 涨停 ~2.5%  振幅 ~8.7%   ← 采用
     *     0.20 → 涨停 5.8%   振幅 9.94%
     *     0.45 → 涨跌比被推向 34/66
     *     0.80 → 涨跌比被推向 39/61
     */
    spreadCalm: 0.12,
    spreadWild: 0.48,      // 狂躁期约 4 倍

    /* ── 方向信号：随机过程（不是确定性函数）──
     *
     * 用户要求"用概率而不是函数控制曲线"。正弦虽然数学上干净，
     * 但它是确定性的，看久了必然有被安排好的感觉。
     *
     * 现在是【多倍频值噪声】：每个格点由 (seed,index) 哈希决定 ——
     * 那是真正的随机数，只是用平滑插值把离散随机点连起来，
     * 所以既有随机性又有持续性，而且可 O(1) 按需求值（无预计算）。
     *
     *   dirSlowPeriod  慢层特征周期（tick）→ 多日趋势
     *   dirFastPeriod  快层特征周期（tick）→ 日内来回
     *   dirSlowWeight / dirFastWeight  两层权重（和决定方向总强度）
     *   dirScale       方向对涨跌幅的相对调制强度
     *
     * ⚠️ 每层输出约在 [−1,1]，dirScale 与权重相乘后必须 < 1，
     *    否则 mDown = L(1−tilt) 会变负（dynamicShare 里有兜底夹取）。
     */
    dirScale: 0.40,
    dirSlowPeriod: 900, dirSlowWeight: 0.85,
    dirFastPeriod: 180, dirFastWeight: 0.65,

    /* ── ⭐ 全市场正向漂移（每 tick 的期望收益）──
     *
     * 用户要求："增加整体收益率，到正收益但极少吧。"
     *
     * 于是整体期望不再是严格 0，而是每个 tick 有一点点正收益。
     * 0.000018 意味着：
     *   每分钟  +0.0018%
     *   每小时  +0.108%
     *   每个交易日(240tick)  +0.43%
     *
     * ⚠️ 它【远小于】单步噪声（0.54%），所以：
     *    · 短期完全看不出来，不会变成"无脑躺赢"
     *    · 长期持有才慢慢体现，符合"正收益但极少"
     *    · 交易层面的胜率几乎不变（仍由方差主导）
     *
     * 想关掉严格零期望就把这个值设成 0。
     */
    marketDrift: 0.000018,
    /* ── 波动率聚集：平稳期与狂躁期来回切换 ──
     * 这一条同时实现了"K线会失效"：狂躁期噪声放大，任何形态都被打烂
     */
    volRegime: {
      calmDurationMin: 45,   // 平稳期最短持续 tick
      calmDurationMax: 150,
      wildDurationMin: 12,   // 狂躁期最短持续 tick
      wildDurationMax: 40,
      wildChance: 0.22       // 每次切换进入狂躁期的概率
    },

    /* ── 稀有跳跃（彩票时刻 / 闪崩）──
     * ⚠️ 上下参数必须严格对称，否则会破坏零期望
     */
    jumps: {
      upChance: 0.0030,        // 每分钟 0.3%
      upAmount: 0.0150,        // +1.5%
      upLotteryChance: 0.0004,
      upLotteryAmount: 0.0450, // +4.5%（涨停彩票）
      downChance: 0.0030,      // 与上行完全对称
      downAmount: 0.0150,
      downCrashChance: 0.0004,
      downCrashAmount: 0.0450
    },

    /* ── 个股特性参数范围 ── */
    stock: {
      // 个股 β 压力：让个股短期 E≠0，但整个周期积分恒为 0
      betaAmplitudeMin: 0.0006,
      betaAmplitudeMax: 0.0028,
      // β 反转周期（tick）：多久从偏多变偏空，也是符号波的周期
      betaPeriodMin: 300,
      betaPeriodMax: 1400,
      // 个股波动率乘数范围
      volMultMin: 0.55,
      volMultMax: 2.10,
      // 事件敏感度
      newsSensitivityMin: 0.4,
      newsSensitivityMax: 1.8
    }
  },

  /* ======================== 市场状态 ======================== */
  // 全局可见。不同状态下不同情报价值完全不同。
  //
  // ⚠️ drill 一律为 0 —— 这是刻意的。
  //    状态机一旦自带方向性漂移，它的驻留概率分布就会给大盘注入系统性偏差
  //    （实测：恐慌态漂移 −0.0003 × 9.5% 驻留 = 大盘每日 −0.16%）。
  //    所以【状态只影响波动率，不影响期望】：
  //      牛市 = 波动略大 ／ 恐慌 = 波动极大
  //    大盘的零期望由个股的 30/70 构造保证，状态机不许插手。
  marketState: {
    states: {
      bull:  { key: 'bull',  name: '牛市情绪', icon: '🐂', color: '#ff4d4d', drift: 0, volMult: 1.15 },
      range: { key: 'range', name: '震荡市',   icon: '😐', color: '#c8a34a', drift: 0, volMult: 1.00 },
      bear:  { key: 'bear',  name: '熊市情绪', icon: '🐻', color: '#2fbf71', drift: 0, volMult: 1.30 },
      panic: { key: 'panic', name: '恐慌',     icon: '💥', color: '#00d0c0', drift: 0, volMult: 2.40 }
    },
    // 状态持续 tick 数
    durationMin: 90,
    durationMax: 320,
    // 初始状态
    initial: 'range',
    // 状态转移概率表（从 → 到）
    transitions: {
      bull:  { bull: 0.30, range: 0.42, bear: 0.22, panic: 0.06 },
      range: { bull: 0.26, range: 0.40, bear: 0.26, panic: 0.08 },
      bear:  { bull: 0.18, range: 0.34, bear: 0.36, panic: 0.12 },
      panic: { bull: 0.14, range: 0.40, bear: 0.34, panic: 0.12 }
    }
  },

  /* ======================== 股票池 ======================== */
  universe: {
    total: 200,          // 目标总数
    hardCap: 210,        // 🔒 硬顶，绝不允许超过
    softFloor: 190,
    // 退市（相对中位数，不能用固定值）
    delistMedianRatio: 0.08,
    delistConfirmTicks: 3,
    // 上市节奏（tick）：每多少 tick 集中上市一批
    ipoTickInterval: 240 * 5,
    ipoPerBatch: 2
  },

  /* ======================== 交易 ======================== */
  trade: {
    // 成交单位：一手 = 100 股
    lotSize: 100,
    // 价格最小变动单位
    tickSize: 0.01,
    // 最大杠杆档位
    leverages: [1, 2, 5, 10, 20],
    // 押金（保证金）率
    marginRate: { 1: 1.00, 2: 0.50, 5: 0.20, 10: 0.10, 20: 0.05 },
    // 每日利率（声望「融资部」可降）
    dailyRate: { 1: 0.0001, 2: 0.0003, 5: 0.0008, 10: 0.0015, 20: 0.0030 },
    // 强制平仓：亏损达到押金的多少倍
    forcedLiquidationMultiple: 3,
    // 爆仓线预警提前 tick 数
    liquidationWarnTicks: 30
  },

  /* ======================== 税费 🔒 打死不动 ======================== */
  tax: {
    // 真实交易成本
    stampDuty: 0.0005,      // 🔒 印花税，仅卖出单边
    transferFee: 0.00001,   // 过户费，双向
    commission: 0.00025,    // 佣金，双向
    commissionMin: 5,       // 佣金最低 5 元

    // 游戏化所得税（虚构机制，用于制造核心摩擦）
    capitalGains: 0.20,     // 🔒 资本利得税，落袋即扣
    cyclic: 0.08,           // 🔒 周期税，交易日末结算

    // 亏损结转：只能抵下一笔，不能抵本期
    carryforwardCapMultiplier: 2.0
  },

  /* ======================== 声望与等级 ======================== */
  rep: {
    // 转生（开盘）结算：floor(√峰值)
    settlementSqrt: true,
    // 强行转生的扣除
    forcedLossPenalty: {
      // 扣除量 = 可用声望 × 基础比例 × 衰减系数
      baseRatio: 0.40,
      // 衰减系数：声望越低，扣得越轻（渐近线，永远扣不到 0）
      // decay = rep / (rep + K)
      decayK: 12000
    },
    // 破产后起始额度
    postCrashRatio: 0.60,
    postCrashRecoverPerWin: 0.02,
    // 等级成本：cost(n) = base × growth^n
    //
    // ⚠️ 这里的 growth 决定了整局的节奏，是全局最敏感的数值。
    //    声望按 √峰值 结算（次线性），所以资金量必须指数增长才能喂饱指数成本。
    //    1.50 → 升满需约 80 万声望，后期会卡死（实测第 14 天仍停在 Lv8）
    //    1.38 → 升满约 62 万，配合 √ 的放大效应，节奏顺畅
    levelBaseCost: 120,
    levelGrowth: 1.38,
    levelCap: 20
  },

  /* ======================== 情报 ======================== */
  news: {
    // 准确度反曲线：acc(L) = 60 + 30 × L / (L + K)
    accuracyBase: 0.60,
    accuracySpan: 0.30,
    accuracyK: 4,
    // 三种状态占比（在"不准确"的那部分里，无效占多少）
    invalidShareOfWrong: 0.30,

    // 各来源的延迟（tick）
    sourceDelay: {
      public:   { min: 60, max: 180 },
      analyst:  { min: 10, max: 30 },
      insider:  { min: 0,  max: 0 },
      guba:     { min: 0,  max: 20 },
      channel:  { min: 0,  max: 5 }
    },

    // 生成频率（每分钟多少条）
    ratePublic: 2.2,
    rateGuba: 1.4,
    rateAnalyst: 0.35,
    rateInsider: 0.06,

    // 有效期（tick）
    ttl: { min: 20, max: 120 },
    // 同屏最多保留多少条
    maxFeed: 60
  },

  /* ======================== 表现层 ======================== */
  fx: {
    // 连败分级：只改"输的代价"和"赢的赔率"，绝不改命中率
    streakTiers: [
      { losses: 2, refund: 0.60, note: '旁白开始阴阳怪气' },
      { losses: 3, refund: 0.75, note: '屏幕边缘泛红' },
      { losses: 5, refund: 0.85, note: 'BGM 变调' },
      { losses: 8, refund: 0.85, note: '触发「绝地」支线，赔率 ×3' }
    ],
    baseRefund: 0.60
  },

  /* ======================== 新手专区 ======================== */
  tutorial: {
    stockCount: 6,
    hitRate: 0.50,        // 已从 60% 下调，减少与主板的落差
    winAmount: 0.06,
    lossAmount: 0.06,     // 严格零期望
    sigma: 0.0012,
    startCash: 20000,
    tradeLimit: 5,        // 完成多少笔后毕业
    maxPosition: 1,       // 持股上限
    symbols: [
      { code: '000001', name: '深发银行', industry: '银行',   base: 12.80 },
      { code: '600519', name: '贵州毛台', industry: '白酒',   base: 168.00 },
      { code: '000651', name: '格立电器', industry: '家电',   base: 38.60 },
      { code: '600036', name: '招商轮船', industry: '交通运输', base: 22.40 },
      { code: '601398', name: '工商银行', industry: '银行',   base: 5.60 },
      { code: '000333', name: '美的集团', industry: '家电',   base: 62.30 }
    ]
  },

  /* ======================== 玩家初始状态 ======================== */
  player: {
    startCash: 100000,
    maxPositions: 1,      // 持股上限（随等级放开）
    /* ── 持股上限 ──
     * 早期是 {0:1, 4:3, 8:5, 12:8}，开局只能持 1 支 —— 太憋屈：
     * 命中率≈50% 的行情里全仓一支就是纯赌博，也没法做行业配置。
     * 现在开局 3 支，平稳升到 24 支。
     */
    positionSlotsByLevel: { 0: 3, 2: 5, 4: 7, 6: 9, 8: 12, 10: 15, 12: 18, 14: 21, 16: 24, 20: 999 },
  },

  /* ======================== 调色（A股习惯：红涨绿跌） ======================== */
  theme: {
    up: '#ff4d4d',
    down: '#2fbf71',
    flat: '#8a9099',
    bg: '#0d1014',
    panel: '#151a21',
    panelAlt: '#1b222b',
    border: '#242c37',
    text: '#dfe6ef',
    textDim: '#7d8896',
    accent: '#f0b429'
  }
};

/* 供非模块化脚本共享 */
if (typeof window !== 'undefined') window.CFG = CFG;
