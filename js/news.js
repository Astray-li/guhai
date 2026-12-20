/* ============================================================================
 * 情报系统
 * ----------------------------------------------------------------------------
 * 每条情报都有三个隐藏属性：方向(direction)、强度(magnitude)、真假(verdict)。
 *   ✅ 正确 → 方向真实
 *   ❌ 错误 → 方向反了
 *   ⚪ 无效 → 与真实走势无关
 *
 * 玩家只能看到"一条情报"，看不到它是哪种。这就是解读的乐趣。
 *
 * ⛔ 零号规则：准确度、真假、强度数值一律不上屏，只给星级和模糊文字。
 * ==========================================================================*/
'use strict';

const NewsEngine = (() => {

  /* ─────────── 关键字池 ─────────── */

  const SUBJECTS = [
    '某上市公司', '某新能源龙头', '北向资金', '某知名游资', '监管部门',
    '海外某央行', '某头部券商', '某行业协会', '知情人士', '公司高管',
    '某产业链上游厂商', '某大型公募', '某国资平台', '某百亿私募'
  ];

  const SUBJECTS_SPECIFIC = ['公司实控人', '董事长', '财务总监', '第一大股东', '核心技术团队'];

  const ACT_BULL = [
    '大手笔增持', '获得大额订单', '技术取得突破', '产能超预期',
    '业绩预增', '获机构密集调研', '被纳入指数', '签下战略合作协议',
    '新产品提前量产', '中标重大项目', '获得政府补贴', '海外订单放量'
  ];

  const ACT_BEAR = [
    '突遭减持', '被立案调查', '业绩暴雷', '大股东质押爆仓',
    '核心技术人员离职', '订单被取消', '遭做空机构狙击', '被出具警示函',
    '商誉大幅减值', '在建项目停工', '应收账款异常', '实控人被限制高消费'
  ];

  const ACT_NEUTRAL = [
    '发布澄清公告', '召开临时股东大会', '更换审计机构',
    '停牌核查', '延期披露年报', '调整募投项目', '变更公司名称',
    '董秘辞职', '完成工商变更登记', '回复交易所问询函'
  ];

  const TAGS = {
    public:  { label: '公开新闻', icon: '📰', cls: 'src-public' },
    analyst: { label: '券商研报', icon: '📊', cls: 'src-analyst' },
    channel: { label: '行业渠道', icon: '🗞', cls: 'src-channel' },
    insider: { label: '内部消息', icon: '📞', cls: 'src-insider' },
    guba:    { label: '股吧传闻', icon: '💬', cls: 'src-guba' }
  };

  /* ─────────── 内部状态 ─────────── */
  let feed = [];                 // 情报流（展示用）
  let sid = 1;
  let accum = { public: 0, guba: 0, analyst: 0, insider: 0 };

  /* ─────────── 准确度（内部计算，绝不上屏） ─────────── */
  function accuracyAt(level) {
    const N = CFG.news;
    return N.accuracyBase + N.accuracySpan * level / (level + N.accuracyK);
  }

  /* ─────────── 掷骰：决定这条情报是正是假还是无效 ─────────── */
  function rollVerdict(level, sourceBonus) {
    const acc = U.clamp(accuracyAt(level) + (sourceBonus || 0), 0, 0.95);
    if (U.next() < acc) return 'correct';
    return U.next() < CFG.news.invalidShareOfWrong ? 'invalid' : 'wrong';
  }

  /* ─────────── 抽一个主体 ─────────── */
  function rollSubject(scope, stock) {
    if (scope === 'stock' && stock) {
      // 个股情报：一半用具体主体，一半用公司名
      if (U.next() < 0.5) {
        return { text: `【${stock.name}】`, stock };
      }
      return { text: `【${U.pick(SUBJECTS_SPECIFIC)}】`, stock };
    }
    if (scope === 'industry') {
      return { text: `【某${U.pick(SUBJECTS)}】`, stock: null };
    }
    return { text: `【${U.pick(SUBJECTS)}】`, stock: null };
  }

  /* ─────────── 组装一条情报的文本 ─────────── */
  function composeText(subject, act, targetName) {
    const patterns = [
      `${subject}${act}`,
      `${subject}据悉将${act}`,
      `消息称${subject}${act}`,
      `${subject}被曝${act}`
    ];
    return U.pick(patterns) + (targetName ? `，涉及${targetName}` : '');
  }

  /* ─────────── 生成一条情报 ─────────── */
  function makeItem(opts) {
    const src = opts.source;
    const tag = TAGS[src];
    const delayCfg = CFG.news.sourceDelay[src] || { min: 0, max: 30 };
    const delay = U.rangeInt(delayCfg.min, delayCfg.max);

    // 来源对应的等级权重（内部用于算准确度）
    const levelBySrc = { public: 0, guba: 0, analyst: 3, channel: 6, insider: 10 };
    const level = (opts.level || 0) + (levelBySrc[src] || 0);
    const verdict = rollVerdict(level, opts.sourceBonus || 0);

    // 动作与方向
    let actPool, direction;
    const r = U.next();
    if (r < 0.42) { actPool = ACT_BULL; direction = 1; }
    else if (r < 0.78) { actPool = ACT_BEAR; direction = -1; }
    else { actPool = ACT_NEUTRAL; direction = U.next() < 0.5 ? 1 : -1; }

    const act = U.pick(actPool);
    const subject = rollSubject(opts.scope, opts.stock);
    const text = composeText(subject.text, act, opts.targetName || null);

    // 强度（内部）
    const mag = U.range(0.6, 2.4) * (opts.scope === 'market' ? 0.55 : 1);

    // 有效期
    const ttl = U.rangeInt(CFG.news.ttl.min, CFG.news.ttl.max);
    const bornTick = World.tick;
    const effectiveTick = bornTick + delay;   // 延迟生效（滞后的来源死法）

    const item = {
      id: sid++,
      source: src,
      tag,
      text,
      scope: opts.scope,                       // stock | industry | market
      stockId: opts.stock ? opts.stock.id : null,
      stockName: opts.stock ? opts.stock.name : null,
      industry: opts.industry || null,
      industryName: opts.industryName || null,

      bornTick, effectiveTick, ttl,
      delay,
      level,

      // 内部（绝不上屏）
      _direction: direction,
      _magnitude: mag,
      _verdict: verdict,
      _accuracy: accuracyAt(level),

      // 展示用（定性）
      stars: U.stars(accuracyAt(level)),
      reliability: U.reliability(accuracyAt(level)),
      expired: false
    };

    return item;
  }

  /* ─────────── 抽取目标 ─────────── */
  function pickTarget(scope) {
    const list = World.stocks.filter(s => s.active);
    if (!list.length) return null;
    if (scope === 'stock') {
      // 偏向"消息面活跃"的股票
      const w = list.map(s => ({ w: s.newsSens * s.newsSens, s }));
      return U.pickWeighted(w).s;
    }
    return U.pick(list);
  }

  /* ─────────── 生成一条完整情报（含对象选择） ─────────── */
  function spawn(source, level, scopeOverride) {
    const r = U.next();
    let scope = scopeOverride;
    if (!scope) {
      if (source === 'insider') scope = r < 0.65 ? 'stock' : 'industry';
      else if (source === 'analyst') scope = r < 0.35 ? 'stock' : (r < 0.9 ? 'industry' : 'market');
      else if (source === 'guba') scope = r < 0.85 ? 'stock' : 'industry';
      else scope = r < 0.55 ? 'stock' : (r < 0.9 ? 'industry' : 'market');
    }

    const stock = scope === 'stock' ? pickTarget('stock') : null;
    const industry = scope === 'industry' && stock ? stock.primary : null;

    const item = makeItem({
      source, level, scope, stock,
      industry,
      industryName: industry ? INDUSTRY_DEF[industry].name : null,
      targetName: stock ? stock.name : (industry ? INDUSTRY_DEF[industry].name : null)
    });

    feed.unshift(item);
    if (feed.length > CFG.news.maxFeed) feed.length = CFG.news.maxFeed;
    return item;
  }

  /* ─────────── 每 tick 推进 ─────────── */
  function step() {
    const N = CFG.news;
    // 按频率累积生成
    accum.public  += N.ratePublic  / 60;
    accum.guba    += N.rateGuba    / 60;
    accum.analyst += N.rateAnalyst / 60;
    accum.insider += N.rateInsider / 60;

    for (const src of ['public', 'guba', 'analyst', 'insider']) {
      while (accum[src] >= 1) {
        accum[src] -= 1;
        spawn(src, 0);
      }
    }

    // 过期
    for (const it of feed) {
      if (!it.expired && World.tick > it.effectiveTick + it.ttl) it.expired = true;
    }
  }

  /* ─────────── 对某只股票当前生效的方向性偏置 ───────────
   * 只作用于 L1/L2（趋势与资金流），动不了 L3 噪声。
   * 错误情报 → 反向；无效情报 → 零。
   */
  function stockEffect(stock, t) {
    let e = 0;
    for (const it of feed) {
      if (it.expired) continue;
      if (t < it.effectiveTick || t > it.effectiveTick + it.ttl) continue;
      if (it._verdict === 'invalid') continue;

      let hit = false;
      if (it.scope === 'stock' && it.stockId === stock.id) hit = true;
      else if (it.scope === 'industry' && it.industry && stock.industries.includes(it.industry)) hit = true;
      else if (it.scope === 'market') hit = true;
      if (!hit) continue;

      // 时效衰减：生效后逐渐变弱
      const age = (t - it.effectiveTick) / Math.max(1, it.ttl);
      const decay = 1 - age;
      const dir = it._verdict === 'wrong' ? -it._direction : it._direction;

      // ⚠️ 这几个量级直接决定"用了情报能不能到 60~70% 命中"。
      //    太小（原来的 0.00006/0.00016/0.00034）会被 L3 噪声完全盖住，
      //    情报就沦为装饰；现在调到与单步基准幅度（0.1%~0.23%）同量级。
      const base = it.scope === 'market' ? 0.00018
                 : it.scope === 'industry' ? 0.00042
                 : 0.00085;
      e += dir * it._magnitude * decay * base * stock.newsSens;
    }
    return e;
  }

  /* ─────────── 对外 ─────────── */
  function getFeed() { return feed; }

  function reset() {
    feed = [];
    sid = 1;
    accum = { public: 0, guba: 0, analyst: 0, insider: 0 };
  }

  /** 玩家当前等级下，新情报的准确度（内部用，用于设置 sourceBonus） */
  function accuracyForLevel(level) { return accuracyAt(level); }

  return {
    step, spawn, stockEffect, getFeed, reset,
    accuracyAt, accuracyForLevel,
    TAGS
  };
})();

if (typeof window !== 'undefined') window.NewsEngine = NewsEngine;
