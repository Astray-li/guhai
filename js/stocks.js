/* ============================================================================
 * 股票生成器
 * ----------------------------------------------------------------------------
 * 流程：先定行业（1~3个，必须合法组合）→ 查词根池 → 字表组合 → 全市场去重
 * 同时 roll 出每只股票的性格参数（β 振幅、波动率乘数、事件敏感度）。
 * ==========================================================================*/
'use strict';

const StockGen = (() => {

  /* ============================================================================
   * 命名：全部由词库按模板组合，且【每次新建存档都重新生成一次】。
   *
   *   种子在 Game.init() 里随机滚一个（game.js 的 rollSeed()），
   *   所以每次开档看到的 200 个名字、行业分布、行情时间线都不一样。
   *
   *   词库越丰富，两次开档的差异越明显 —— 这是唯一需要维护的地方。
   * ==========================================================================*/

  /* ──────────────── 字表一：地名 ──────────────── */
  /*
   * 按区域分组；华东华南在 weights 里出现次数更多（贴近真实 A 股分布）。
   * fiction 是虚构地名 —— 让市场不至于全是"XX省"开头。
   */
  const PLACES = {
    north:  ['北京', '天津', '河北', '唐山', '石家庄', '燕山', '渤海', '京华', '华北', '保定', '邯郸', '承德'],
    east:   ['上海', '江苏', '苏州', '南京', '无锡', '浙江', '杭州', '宁波', '安徽', '福建', '厦门', '华亭',
             '温州', '绍兴', '合肥', '南昌', '济南', '青岛', '常州', '南通'],
    south:  ['广东', '深圳', '广州', '珠海', '东莞', '海南', '南海', '岭南', '珠江', '佛山', '中山',
             '惠州', '南宁', '桂林', '柳州', '汕头'],
    mid:    ['湖北', '武汉', '湖南', '长沙', '河南', '郑州', '中原', '江淮', '宜昌', '襄阳', '岳阳', '株洲'],
    west:   ['四川', '成都', '重庆', '贵州', '云南', '昆明', '蜀山', '巴蜀', '宜宾', '绵阳', '德阳', '大理'],
    northw: ['陕西', '西安', '甘肃', '兰州', '新疆', '宁夏', '青海', '天山', '宝鸡', '榆林', '银川', '西宁'],
    ne:     ['辽宁', '沈阳', '大连', '吉林', '长春', '黑龙江', '哈尔滨', '松江', '鞍山', '抚顺', '大庆', '漠河'],
    fiction: ['星海', '云岭', '雷鸣', '天河', '鸿源', '瀚宇', '澄江', '墨阳', '青岚', '锦川',
              '白鹭', '长风', '极光', '磐石', '沧澜', '昱升', '陆港', '南屿',
              '昊天', '紫霄', '望江', '临渊', '青禾', '栖霞', '栖云', '瀚海',
              '承天', '拂晓', '孤山', '浮云', '听涛', '揽月', '青锋', '苍梧']
  };
  const ALL_PLACES = [].concat(...Object.values(PLACES));

  /* ──────────────── 字表二：雅词（吉利话，做名字前缀） ──────────────── */
  const ADJECTIVES = ['东方', '中兴', '大华', '恒盛', '昌隆', '启元', '鼎新', '汇通',
                      '九州', '万象', '泰和', '宏图', '永昌', '同泰', '博远',
                      '华信', '瑞丰', '嘉禾', '正泰', '德昌', '远洋', '广联',
                      '金鼎', '天成', '利源', '荣盛', '安泰', '和顺', '顺鑫',
                      '鑫源', '中天', '长丰', '高远', '新元', '海纳', '云鼎',
                      '恒信', '启明', '弘毅', '立信', '同和', '普天', '森源'];

  /* ──────────────── 字表三：后缀（通用企业后缀） ────────────────
   *
   * ⚠️ 这里【只能放行业无关的词】。
   *    早期放进了"食品""酒业""汽车""药业"等行业词，结果化工股会撞出
   *    "中天化学食品"、银行股会撞出"招商银行传媒"这种荒唐组合。
   *    行业专属后缀改由 INDUSTRY_SUFFIX 按主行业单独取。
   */
  const SUFFIXES = ['科技', '股份', '控股', '集团', '实业', '发展', '企业', '国际',
                    '资本', '投资', '工程', '联合', '创新', '高科'];

  /* ──────────────── 字表三·补：行业专属后缀 ────────────────
   *
   * 每个行业映射到一个"当后缀读着自然"的形式。
   * 化工股才能带"化工"，银行股才能带"银行"，跨行业永远不会串。
   */
  const INDUSTRY_SUFFIX = {
    semi: '半导', celec: '电子', software: '软件', telecom: '通信', ai: '智能',
    newenergy: '新能源', battery: '电池', solar: '光伏', wind: '风电', storage: '储能',
    pharma: '医药', bio: '生物', meddev: '医疗',
    bank: '银行', broker: '证券', insurance: '保险',
    liquor: '白酒', food: '食品', appliance: '家电', retail: '零售', travel: '旅游',
    steel: '钢铁', coal: '煤炭', metal: '有色', chemical: '化工', building: '建材',
    defense: '军工', machinery: '机械', aviation: '航空',
    realestate: '地产', agri: '农业', media: '传媒',
    auto: '汽车'
  };

  /* ──────────────── 字表四：单字前缀（做三字短名用） ──────────────── */
  const SHORT_PREFIX = ['华', '恒', '瑞', '泰', '嘉', '德', '正', '广', '金', '鑫',
                        '荣', '安', '和', '长', '新', '高', '中', '大', '天', '海',
                        '东', '南', '西', '北', '光', '明', '远', '兴', '利', '源'];

  /* ──────────────── 字表五：梗股前缀 ────────────────
   *
   * 早期是 12 个写死的名字（"隔壁老王食品"那种），每次开档一模一样。
   * 现在只保留"梗"的模板：荒诞前缀 + 该股自己的行业名。
   * 于是每次开档仍有 12 支梗股，但具体叫什么各不相同。
   */
  const MEME_PREFIX = ['隔壁老王', '楼下张婶', '宇宙第一', '银河帝国', '一夜暴富',
                       '稳如老狗', '无限续杯', '会飞的猪', '董事长跑路', '涨停敢死队',
                       '天天利好', '螺丝钉', '再来一瓶', '亏钱', '韭菜收割',
                       '半夜加仓', '一把梭哈', '量子波动', '三分钟热度', '永动机',
                       '左手倒右手', '内部消息', '明天就涨', '永不跌破', '亏完为止',
                       '抄底抄到退市', '梭哈', '躺赢', '我有内幕', '涨停板',
                       '跌停板', '满地找牙', '梦里什么都有', '薛定谔', 'PPT'];
  const MEME_PER_SAVE = 12;

  /* ──────────────── 命名 ──────────────── */

  function pickPlaces() {
    // 60% 真实地名（按区域权重混合），40% 虚构地名
    if (U.next() < 0.4) return U.pick(PLACES.fiction);
    // 华东华南权重更高（A股现实分布）
    const weighted = ['east', 'east', 'east', 'south', 'south', 'north', 'north',
                      'mid', 'west', 'northw', 'ne', 'east'];
    return U.pick(PLACES[U.pick(weighted)]);
  }

  /** 合并多个行业的词根池 */
  function mergeRoots(industries) {
    const roots = [];
    for (const k of industries) {
      const def = INDUSTRY_DEF[k];
      if (def) roots.push(...def.roots);
    }
    return roots.length ? roots : ['科'];
  }

  /**
   * 生成一个普通股的名字。
   *
   * 模板权重（合计 1.0）：
   *   0.22  地名 + 词根 + 后缀      苏州精密科技
   *   0.28  词根 + 词根             立讯精密 / 隆基绿能
   *   0.14  雅词 + 词根 + 后缀      恒盛能源股份
   *   0.22  地名 + 词根             贵州茅台 / 宁德时代
   *   0.14  雅词 + 词根             泰和医疗
   *
   * ⚠️ 权重刻意让"不带后缀"的三个模板合计 0.64。
   *    带后缀的必是 6 字，早期它们占一半，结果 58% 的名字都是 6 个字，
   *    一眼看过去齐刷刷一样长。真实 A 股是 4 字为主（贵州茅台、隆基绿能），
   *    所以这里把 4 字模板的份额提上来。
   *
   * ⚠️ 长度 4~6 个汉字。
   *    早期允许 3 字，结果生出"商银行""金鼎阳"这种半截话 ——
   *    因为词根池里既有单字（"商"）又有双字（"银行"），拼起来会撞音。
   *
   * ⚠️ 带后缀的两个模板必须避开"词根 == 后缀"，
   *    否则会拼出"传媒传媒股份"这种东西。
   */
  function makeName(industries, used) {
    const roots = mergeRoots(industries);
    const longRoots = roots.filter(x => x.length >= 2);
    const pick = () => U.pick(roots);

    /*
     * 后缀池 = 通用企业后缀 + 本行业的专属后缀。
     * 这样化工厂商只会叫"XX化工/XX科技"，不会叫"XX食品"。
     */
    const indSuffix = INDUSTRY_SUFFIX[industries[0]];
    const SFX = indSuffix ? SUFFIXES.concat([indSuffix]) : SUFFIXES;

    /**
     * 需要接后缀的模板，优先取双字词根。
     *
     * 「雅词 + 单字词根 + 后缀」会拼出"普天软高科""天成容集团"这种
     * 读着像半截话的名字 —— 单字夹在两个双字之间最难看。
     * 留 15% 概率用单字，纯粹为了名字长度有点变化。
     */
    const pickForSuffix = () =>
      (longRoots.length && U.next() < 0.85) ? U.pick(longRoots) : pick();

    /**
     * 拼接若干段；只要有【相邻两段首尾同字】就判不合格。
     * 否则会拼出"中天天汽车""三星星光"这种重复字的怪名。
     */
    const build = parts => {
      for (let i = 0; i < parts.length; i++) if (!parts[i]) return null;
      for (let i = 1; i < parts.length; i++) {
        if (parts[i - 1].slice(-1) === parts[i][0]) return null;
      }
      return parts.join('');
    };

    /** 随机取后缀，但不许和词根撞（避免"传媒传媒"） */
    const pickSuffix = root => {
      for (let i = 0; i < 8; i++) {
        const sfx = U.pick(SFX);
        if (sfx !== root) return sfx;
      }
      return U.pick(SFX);
    };

    const valid = name =>
      name && name.length >= 4 && name.length <= 6 && !used.has(name);

    for (let attempt = 0; attempt < 90; attempt++) {
      const r = U.next();
      let name = null;

      if (r < 0.22) {
        const root = pickForSuffix();
        name = build([pickPlaces(), root, pickSuffix(root)]);
      } else if (r < 0.50) {
        // 词根 + 词根：两个词根加起来必须 ≥ 4 字，否则读着不完整
        const a = pick();
        let b = pick();
        for (let g = 0; b === a && roots.length > 1 && g < 8; g++) b = pick();
        /*
         * 跳过"航天航空""半导半导"这类：
         * 互相包含，或者首字相同，都会读成重复。
         */
        const redundant = a === b || a.includes(b) || b.includes(a) || a[0] === b[0];
        if (!redundant && a.length + b.length >= 4) name = build([a, b]);
      } else if (r < 0.64) {
        const root = pickForSuffix();
        name = build([U.pick(ADJECTIVES), root, pickSuffix(root)]);
      } else if (r < 0.86) {
        if (longRoots.length) name = build([pickPlaces(), U.pick(longRoots)]);
      } else {
        if (longRoots.length) name = build([U.pick(ADJECTIVES), U.pick(longRoots)]);
      }

      if (valid(name)) { used.add(name); return name; }
    }

    /* 兜底：两个必然能出合法名字的模板，交替重试 */
    for (let i = 0; i < 500; i++) {
      const root = pickForSuffix();
      const name = build([(i % 2 ? U.pick(ADJECTIVES) : pickPlaces()), root, pickSuffix(root)]);
      if (valid(name)) { used.add(name); return name; }
    }

    // 理论不可达
    const name = '无名' + used.size;
    used.add(name);
    return name;
  }

  /**
   * 梗股名字：荒诞前缀 + 该股自己的行业名（+ 可选后缀）。
   *
   * 例：隔壁老王 + 食品 → 隔壁老王食品
   *     宇宙第一 + 半导体 → 宇宙第一半导体
   *
   * 和普通股一样每次开档重新生成 —— 风格固定，内容每次不同。
   *
   * ⚠️ 总长封顶 8 个字。卡片上的名字列只有 136px，
   *    再长就会被截断成"抄底抄到退市通…"，梗就不好笑了。
   */
  function makeMemeName(industryKey, used) {
    const def = INDUSTRY_DEF[industryKey];
    const noun = def ? def.name : '科技';
    const MAX_LEN = 8;

    for (let attempt = 0; attempt < 300; attempt++) {
      const pre = U.pick(MEME_PREFIX);
      if (pre.length + noun.length > MAX_LEN) continue;
      // 前缀够短时才允许再加后缀
      const tail = (pre.length + noun.length <= MAX_LEN - 2 && U.next() < 0.25)
        ? U.pick(['股份', '集团']) : '';
      const name = pre + noun + tail;
      if (!used.has(name)) { used.add(name); return name; }
    }

    // 荒诞前缀用尽（几乎不可能）——退回普通名字
    return makeName([industryKey], used);
  }

  /* ──────────────── 代码分配 ──────────────── */

  /*
   * 板块配额：主板 55% / 创业板 30% / 科创板 15%
   *
   * ⚠️ 涨跌停阈值是【游戏化】的，不是真实 A 股数值。
   *    真实主板是 ±10%，但这个游戏刻意把日内振幅做到了 ±9% 左右
   *    （因为用户要"震荡激烈"），两者相差太近，结果就是频繁撞板、
   *    大量股票被钉在涨跌停上不动 —— 肉眼可见的横线，体验很差。
   *
   *    放宽之后：振幅可以保持激烈，同时又有"偶尔涨停"的惊喜感
   *    （日常 1~3%，而不是 15%+）。
   */
  const BOARDS = [
    { key: 'main', name: '主板',   prefixes: ['600', '000'], limit: 0.30, volMult: 1.00, count: 110 },
    { key: 'gem',  name: '创业板', prefixes: ['300'],        limit: 0.45, volMult: 1.45, count: 60 },
    { key: 'star', name: '科创板', prefixes: ['688'],        limit: 0.60, volMult: 1.90, count: 30 }
  ];

  function makeCodeAllocator() {
    const used = new Set();
    const cursors = {};
    return function alloc(board) {
      for (let guard = 0; guard < 5000; guard++) {
        const p = U.pick(board.prefixes);
        if (cursors[p] === undefined) cursors[p] = U.rangeInt(1, 400);
        const seq = cursors[p]++;
        if (seq > 999) { cursors[p] = 1; continue; }
        const code = p + String(seq).padStart(3, '0');
        if (!used.has(code)) { used.add(code); return code; }
      }
      return '000000';
    };
  }

  /* ──────────────── 行业分配（保证每行业至少 minPerIndustry 只） ──────────────── */

  const MIN_PER_INDUSTRY = 6;

  function assignIndustries(count) {
    const tally = {};
    for (const k of INDUSTRY_KEYS) tally[k] = 0;
    const result = [];

    // 可组合的行业（H 组孤立，只能单选）
    const combinable = INDUSTRY_KEYS.filter(isCombinable);

    /** 按组抽取一个合法的行业组合 */
    function rollCombo() {
      // 10% 三行业、30% 双行业、60% 单行业
      const r = U.next();
      let want = r < 0.60 ? 1 : (r < 0.90 ? 2 : 3);

      // 挑一个起始行业：优先补足数量最少的行业
      const sorted = INDUSTRY_KEYS.slice().sort((a, b) => tally[a] - tally[b]);
      const deficitPool = sorted.slice(0, 10);
      let first;
      if (U.next() < 0.55) {
        first = U.pick(deficitPool.filter(isCombinable)) || U.pick(deficitPool);
      } else {
        first = U.pick(INDUSTRY_KEYS);
      }

      if (want === 1 || !isCombinable(first)) return [first];

      // 找同组 + 合法的伙伴
      const candidates = INDUSTRY_KEYS.filter(k =>
        k !== first && canCombine(first, k) && tally[k] < 16
      );
      if (!candidates.length) return [first];

      const combo = [first];
      // 优先选数量少的
      candidates.sort((a, b) => tally[a] - tally[b]);
      combo.push(candidates[0]);
      if (want === 3 && candidates.length > 1 && U.next() < 0.5) combo.push(candidates[1]);
      return combo;
    }

    for (let i = 0; i < count; i++) {
      let combo = rollCombo();
      // 强制补足：若某行业严重不足且本只股票尚未定型，尽量纳入
      const starving = INDUSTRY_KEYS.filter(k => tally[k] < MIN_PER_INDUSTRY);
      if (starving.length && U.next() < 0.6) {
        const target = U.pick(starving);
        if (combo.includes(target)) { /* ok */ }
        else if (combo.length === 1 && canCombine(combo[0], target)) combo.push(target);
        else if (isCombinable(target) && combo.length === 1) combo = [target];
      }
      for (const k of combo) tally[k]++;
      result.push(combo);
    }

    return { combos: result, tally };
  }

  /* ──────────────── 生成 ──────────────── */

  function generate(seed) {
    U.setSeed(seed || 20260101);

    const total = CFG.universe.total;
    const usedNames = new Set();
    const allocCode = makeCodeAllocator();

    // 1) 行业分配
    const { combos, tally } = assignIndustries(total);

    // 2) 板块配额打散
    const boardPool = [];
    for (const b of BOARDS) for (let i = 0; i < b.count; i++) boardPool.push(b);
    U.shuffle(boardPool);

    // 3) 逐只生成
    const stocks = [];
    const sectors = {}; // group → 共同因子种子

    for (let i = 0; i < total; i++) {
      const industries = combos[i];
      const board = boardPool[i % boardPool.length] || BOARDS[0];
      const name = makeName(industries, usedNames);
      const code = allocCode(board);

      // 价格：不同行业价位档次不同
      const priceTier = U.pickWeighted([
        { w: 40, lo: 3,   hi: 15  },   // 低价股
        { w: 38, lo: 12,  hi: 45  },   // 中价股
        { w: 16, lo: 40,  hi: 95  },   // 高价股
        { w: 6,  lo: 90,  hi: 320 }    // 超高价股
      ]);
      const base = +(U.range(priceTier.lo, priceTier.hi)).toFixed(2);

      // 市值（亿）：对数分布，小盘多、大盘少
      const capExp = U.range(1.6, 3.4);       // 10^1.6 ≈ 40亿 ~ 10^3.4 ≈ 2500亿
      const marketCap = Math.pow(10, capExp) * 10;  // 亿

      // 波动率乘数：板块基准 × 个股系数
      const volMult = U.clamp(
        board.volMult * U.range(CFG.price.stock.volMultMin, CFG.price.stock.volMultMax),
        0.3, 4.5
      );

      // β 振幅与周期（个股的"此刻偏向哪里"）
      const betaAmp = U.range(CFG.price.stock.betaAmplitudeMin, CFG.price.stock.betaAmplitudeMax);
      const betaPeriod = U.rangeInt(CFG.price.stock.betaPeriodMin, CFG.price.stock.betaPeriodMax);
      const betaPhase = U.range(0, Math.PI * 2);

      // 符号波：每周期恰好这么多 tick 为正 —— 整数，杜绝浮点累积误差
      // 用 floor 而不是 round：round 会让约一半股票多一个正 tick，
      // 200 只叠加后表现为池级正漂移
      const posTicks = Math.max(1, Math.floor(betaPeriod * CFG.price.positiveShare));
      // 相位偏移：让各股票的周期错开
      const phaseOffset = U.rangeInt(0, betaPeriod - 1);

      // 慢趋势周期（多日级）：用非整数，避免与摆动周期共振
      const regimeLen = U.range(CFG.price.regimeLenMin, CFG.price.regimeLenMax) + 0.53;
      const regimePhase = U.range(0, Math.PI * 2);
      // 摆动周期（日内级）
      const swingLen = U.range(CFG.price.swingLenMin, CFG.price.swingLenMax) + 0.37;
      const swingPhase = U.range(0, Math.PI * 2);

      // 事件敏感度
      const newsSens = U.range(CFG.price.stock.newsSensitivityMin, CFG.price.stock.newsSensitivityMax);

      // 板块共同因子种子（同组的票共享一段行情）
      const primary = industries[0];
      const grp = INDUSTRY_DEF[primary].group;
      if (sectors[grp] === undefined) sectors[grp] = U.rangeInt(1, 1e9);

      const stock = {
        id: i,
        code,
        name,
        industries,
        industryNames: industries.map(k => INDUSTRY_DEF[k].name),
        primary,
        group: grp,
        board: board.key,
        boardName: board.name,
        priceLimit: board.limit,

        base,
        prevClose: base,
        price: base,
        open: base,
        high: base,
        low: base,
        dayOpen: base,

        marketCap,                                    // 亿
        shares: (marketCap * 1e8) / base,             // 股
        floatShares: (marketCap * 1e8) / base * U.range(0.45, 0.98),

        volMult,
        betaAmp, betaPeriod, betaPhase,
        posTicks, phaseOffset,
        regimeLen, regimePhase, swingLen, swingPhase,
        newsSens,

        // 运行时
        series: [],            // 最近 N 个 tick 的 {o,h,l,c,v}
        dayOpenTick: 0,
        cumAmount: 0,
        cumVolume: 0,
        lastTick: -1,
        listed: 0,             // 上市 tick
        delistRisk: 0,
        active: true,

        // 盘口（运行时刷新）
        book: null,
        recentTrades: [],

        seed: U.hash2(seed || 20260101, i * 7919 + 13)
      };

      stocks.push(stock);
    }

    /*
     * 4) 梗股：只把名字换成"荒诞前缀 + 该股自己的行业名"。
     *
     *    ⚠️ 不碰行业、价格、市值等其他任何参数。
     *       早期是把 MEME_STOCKS 里写死的行业一起覆盖上去的，
     *       那样 tally（行业配额统计）就和市场实际内容对不上了，
     *       会悄悄破坏"每个行业至少 MIN_PER_INDUSTRY 只"的保证。
     *
     *    名字同样每次开档重新生成：那 12 个位置永远有梗股，
     *    但具体叫什么每次都不一样。
     */
    const memeCount = Math.min(MEME_PER_SAVE, stocks.length);
    for (let i = 0; i < memeCount; i++) {
      const s = stocks[stocks.length - 1 - i];
      usedNames.delete(s.name);
      s.name = makeMemeName(s.primary, usedNames);
      s.isMeme = true;
    }

    return { stocks, sectors, tally };
  }

  return {
    generate,
    BOARDS, MIN_PER_INDUSTRY,
    // 词库对外暴露：方便测试校验，也方便以后加"换一批名字"之类的功能
    PLACES, SUFFIXES, ADJECTIVES, SHORT_PREFIX,
    INDUSTRY_SUFFIX, MEME_PREFIX, MEME_PER_SAVE
  };
})();

if (typeof window !== 'undefined') window.StockGen = StockGen;
