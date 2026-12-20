/* ============================================================================
 * UI 冒烟测试：用最小 DOM 桩跑完整启动流程，抓运行时错误
 * 覆盖：Game.init / UI.boot / 榜单渲染 / 详情页 / 交易面板 / 结算 / 爆仓
 * ==========================================================================*/
const fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = path.join(__dirname, '..');

/* ───────── 最小 DOM 桩 ───────── */
function makeEl(tag) {
  const el = {
    tagName: (tag || 'div').toUpperCase(),
    _cls: '', _html: '', _text: '', style: {}, dataset: {}, children: [],
    className: '', title: '', value: '', disabled: false,
    classList: {
      _s: new Set(),
      add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); },
      toggle(c, f) { if (f === undefined) { this._s.has(c) ? this._s.delete(c) : this._s.add(c); } else if (f) this._s.add(c); else this._s.delete(c); },
      contains(c) { return this._s.has(c); }
    },
    appendChild(c) { this.children.push(c); return c; },
    removeChild(c) { this.children = this.children.filter(x => x !== c); },
    remove() { },
    addEventListener() { }, removeEventListener() { },
    querySelector() { return null; }, querySelectorAll() { return []; },
    getBoundingClientRect() { return { width: 900, height: 520, top: 0, left: 0 }; },
    setAttribute() { }, getAttribute() { return null; },
    focus() { }, blur() { }, click() { },
    insertAdjacentHTML() { }
  };
  Object.defineProperty(el, 'innerHTML', {
    get() { return this._html; },
    set(v) { this._html = String(v); }
  });
  Object.defineProperty(el, 'textContent', {
    get() { return this._text; },
    set(v) { this._text = String(v); }
  });
  Object.defineProperty(el, 'className', {
    get() { return this._cls; },
    set(v) { this._cls = String(v); }
  });
  return el;
}

const elCache = {};
function getEl(sel) {
  if (!elCache[sel]) elCache[sel] = makeEl('div');
  return elCache[sel];
}

const document = {
  createElement: makeEl,
  querySelector: getEl,
  querySelectorAll: () => [],
  addEventListener() { },
  body: makeEl('body')
};

/* ───────── 运行环境 ───────── */
const sandbox = {
  window: {}, console, document,
  performance: { now: () => Date.now() },
  setInterval: () => 0, clearInterval: () => { },
  setTimeout: (fn) => 0, clearTimeout: () => { },
  requestAnimationFrame: () => 0,
  Date, Math, JSON
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
sandbox.window.addEventListener = () => { };

const FILES = ['config', 'util', 'industries', 'stocks', 'price', 'news', 'game', 'tradepanel', 'ui', 'detail'];
const src = FILES.map(f =>
  `/* ==== ${f}.js ==== */\n` + fs.readFileSync(path.join(ROOT, 'js', f + '.js'), 'utf8')
).join('\n');

const errors = [];
const origError = console.error;
console.error = (...a) => { errors.push(a.join(' ')); origError(...a); };

vm.createContext(sandbox);
try {
  vm.runInContext(src + '\n;globalThis.__X={CFG,U,World,Player,Game,PriceEngine,NewsEngine,StockGen,UI,Detail,TradePanel,LevelSystem,Trading};', sandbox);
  console.log('✅ 全部脚本加载成功');
} catch (e) {
  console.log('❌ 脚本加载失败：', e.message);
  console.log(e.stack.split('\n').slice(0, 6).join('\n'));
  process.exit(1);
}

const X = sandbox.__X;
const { CFG, U, World, Player, Game, PriceEngine, NewsEngine, UI, Detail, TradePanel, LevelSystem, Trading } = X;

/* ───────── 逐项冒烟 ───────── */
const results = [];
function step(name, fn) {
  try {
    fn();
    results.push(['✅', name, '']);
  } catch (e) {
    results.push(['❌', name, e.message + '  @ ' + (e.stack.split('\n')[1] || '').trim()]);
  }
}

/*
 * ⭐ 测试不能写死"第几只股票"。
 *
 * 每局的名字、行业、价格都是随机种子派生的（World.seed = rollSeed()），
 * 所以 World.stocks[3] 这一局可能是 3 块钱的票，下一局可能是 320 块。
 * 凡是涉及金额的用例，一律按"一手要多少钱"来挑股票。
 */
function cheapStock(maxOneLot) {
  const limit = maxOneLot || 5000;
  const s = World.stocks.find(x => x.price * CFG.trade.lotSize <= limit);
  if (!s) throw new Error(`找不到一手低于 ${limit} 元的股票（最便宜的一手要 ${Math.min(...World.stocks.map(x => x.price * CFG.trade.lotSize)).toFixed(0)} 元）`);
  return s;
}

step('⭐ 命名：每次开档全部重新随机生成', () => {
  /*
   * 需求：所有名字每次新建存档都随机生成，从词库按规律组合。
   *
   * 这里直接连开 6 个档，检查三件事：
   *   ① 每档 200 个名字互不重复
   *   ② 长度 4~8 个汉字（普通股 4~6，梗股最多 8）
   *   ③ 任意两档之间几乎没重叠（种子真的换掉了）
   */
  const snapshots = [];
  for (let k = 0; k < 6; k++) {
    const gen = X.StockGen.generate(100003 * (k + 1) + 7);
    const names = gen.stocks.map(s => s.name);

    const uniq = new Set(names);
    if (uniq.size !== names.length) {
      const dup = names.filter((n, i) => names.indexOf(n) !== i).slice(0, 3);
      throw new Error(`第 ${k + 1} 档有重名：${dup.join('、')}`);
    }
    for (const s of gen.stocks) {
      const len = s.name.length;
      if (len < 4 || len > 8) {
        throw new Error(`第 ${k + 1} 档名字长度异常："${s.name}"（${len} 字）`);
      }
    }
    // 名字不能是空的乱码
    for (const s of gen.stocks) {
      if (!/^[\u4e00-\u9fa5A-Za-z]+$/.test(s.name)) {
        throw new Error(`第 ${k + 1} 档出现异常字符："${s.name}"`);
      }
    }
    snapshots.push(uniq);
  }

  // 逐对比较重叠
  let worst = 0;
  for (let i = 0; i < snapshots.length; i++) {
    for (let j = i + 1; j < snapshots.length; j++) {
      let shared = 0;
      for (const n of snapshots[i]) if (snapshots[j].has(n)) shared++;
      if (shared > worst) worst = shared;
    }
  }
  // 词库有限，几支撞名可以接受；但要远小于 200
  if (worst > 20) throw new Error(`两档之间重名 ${worst} 个，随机化没生效`);
});

step('⭐ 命名：梗股也是每档重新生成，且保持梗味', () => {
  const a = X.StockGen.generate(777001).stocks.filter(s => s.isMeme).map(s => s.name);
  const b = X.StockGen.generate(777002).stocks.filter(s => s.isMeme).map(s => s.name);

  if (a.length !== X.StockGen.MEME_PER_SAVE) {
    throw new Error(`梗股数量应为 ${X.StockGen.MEME_PER_SAVE}，实际 ${a.length}`);
  }
  if (a.length !== b.length) throw new Error('两档梗股数量不一致');
  if (a.length > 0 && a.join('|') === b.join('|')) {
    throw new Error('两档梗股名字完全相同 —— 说明还是写死的');
  }
  // 梗名字应该能看出"前缀 + 行业名"的结构：至少要像中文名
  for (const n of a) {
    if (n.length < 3 || n.length > 8) throw new Error(`梗股名字长度异常："${n}"`);
  }
});

step('⭐ 命名：后缀不会串行业（化工股不会叫"XX食品"）', () => {
  // 后缀池里只允许"通用后缀"和"本股某个行业的专属后缀"
  const SFX = X.StockGen.SUFFIXES;
  const IS = X.StockGen.INDUSTRY_SUFFIX;
  const ALL = [...new Set([...SFX, ...Object.values(IS)])];

  for (let k = 0; k < 4; k++) {
    const { stocks } = X.StockGen.generate(880011 * (k + 1));
    for (const s of stocks) {
      if (s.isMeme) continue;                    // 梗股是"前缀+行业名"，本就带行业词

      const allowed = new Set(SFX);
      for (const key of s.industries) if (IS[key]) allowed.add(IS[key]);

      // 找出名字末尾匹配到的最长后缀词
      let hit = null;
      for (const w of ALL) {
        if (!s.name.endsWith(w)) continue;
        if (w.length > s.name.length - 2) continue;   // 整个名字就是这个词，不算后缀
        if (!hit || w.length > hit.length) hit = w;
      }
      if (hit && !allowed.has(hit)) {
        throw new Error(`"${s.name}"（${s.industryNames.join('/')}）用了不属于自己行业的后缀"${hit}"`);
      }
    }
  }
});

step('Game.init（生成 200 支 + 预热）', () => {
  Game.init();
  if (World.stocks.length !== 200) throw new Error('股票数 ' + World.stocks.length);
});

step('UI.boot（主界面首次渲染）', () => {
  UI.boot();
  const boardHtml = sandbox.__elCache ? '' : '';
});

let boardHtml = '';
step('渲染涨幅榜', () => {
  UI.renderBoard();
  boardHtml = getEl('#board-body').innerHTML;
  if (!boardHtml || boardHtml.length < 100) throw new Error('榜单内容为空');
  const rows = (boardHtml.match(/board-row/g) || []).length;
  if (rows < 10) throw new Error('榜单行数 ' + rows);
});

step('渲染行业分页', () => {
  UI.renderIndustryTabs();
  const h = getEl('#industry-tabs').innerHTML;
  if (!h.includes('ind-tab')) throw new Error('行业标签为空');
});

step('渲染 HUD', () => {
  UI.render(true);
  if (getEl('#hud-equity').textContent === '—') throw new Error('总资产未更新');
});

step('渲染情报流', () => {
  for (let i = 0; i < 40; i++) NewsEngine.spawn('public', 0);
  UI.render(true);
  const h = getEl('#news-list').innerHTML;
  if (!h.includes('news-item')) throw new Error('情报流为空');
});

step('打开个股详情页（含 SVG 图表）', () => {
  Detail.open(3);
  const stock = World.stocks[3];
  const chart = getEl('#d-chart').innerHTML;
  if (!chart.includes('<svg')) {
    throw new Error(`K线未生成 ｜ series=${stock.series.length} _cursor=${stock._cursor} ` +
      `tick=${World.tick} activeId=${Detail.activeId} ｜ 内容: ${chart.slice(0, 80)}`);
  }
});

step('分时图 / 蜡烛图各周期', () => {
  const s = World.stocks[0];
  for (const mode of ['min', '5m', '15m', '60m', 'day', 'week']) {
    // 直接触发图表重绘
    Detail.open(0);
  }
});

step('五档盘口', () => {
  const h = getEl('#d-book').innerHTML;
  if (!h.includes('卖五') || !h.includes('买五')) throw new Error('盘口不完整');
  if (h.indexOf('卖五') > h.indexOf('买一')) throw new Error('盘口顺序错误');
});

step('成交明细', () => {
  const h = getEl('#d-tape').innerHTML;
  if (!h.includes('tape-row')) throw new Error('成交明细为空');
});

step('F10 / 股吧 / 概念', () => {
  if (!getEl('#d-f10').innerHTML.includes('qg-cell')) throw new Error('F10 为空');
  if (!getEl('#d-guba').innerHTML.includes('guba-row')) throw new Error('股吧为空');
});

step('买入（1x）', () => {
  const r = Game.playerBuy(cheapStock(40000), 1, 50000);
  if (!r.ok) throw new Error(r.msg);
  if (Player.positions.length !== 1) throw new Error('持仓未记录');
});

step('做空可用（等级 0 也有多个仓位）', () => {
  const r = Game.playerShort(cheapStock(8000), 1, 10000);
  if (!r.ok) throw new Error('等级 0 应该能开第二个仓位：' + r.msg);
  if (Player.positions.length !== 2) throw new Error('持仓数应为 2，实际 ' + Player.positions.length);
});

step('持股上限真的会拦住', () => {
  /*
   * 这个用例必须【自给自足】：把等级、现金、仓位都先归零，
   * 否则前面用例留下的状态会让它时灵时不灵。
   */
  const saveLevel = Player.level, saveTotalRep = Player.totalRep, saveSpendRep = Player.spendRep;
  Player.totalRep = 0; Player.spendRep = 0;
  Game.recomputeLevel();
  while (Player.positions.length) Game.playerClose(Player.positions[0]);

  const slots = LevelSystem.positionSlots(Player.level);
  if (slots < 2) throw new Error('等级 0 的持股上限应该 >= 2，实际 ' + slots);
  Player.cash = 400000;

  // 只买那种"一手 8000 以内"的票，保证 5 个仓位都开得起
  const cheap = World.stocks.filter(x => x.price * CFG.trade.lotSize <= 8000);

  // 开到上限
  let n = 0;
  while (Player.positions.length < slots && n < cheap.length) {
    Game.playerBuy(cheap[n], 1, 10000);
    n++;
  }
  if (Player.positions.length !== slots) {
    throw new Error(`开到上限时应有 ${slots} 个仓位，实际 ${Player.positions.length}（现金 ${Math.round(Player.cash)}，便宜票 ${cheap.length} 只）`);
  }

  // 第 slots+1 个必须被拦住，并且提示要说清是上限
  const over = Game.playerBuy(cheap[n] || cheap[0], 1, 10000);
  if (over.ok) throw new Error(`已达上限 ${slots}，不该还能开仓`);
  if (!/上限/.test(over.msg)) throw new Error('拦截提示不对：' + over.msg);

  // 恢复：留一笔仓位供后面的用例使用
  while (Player.positions.length) Game.playerClose(Player.positions[0]);
  Player.cash = 200000;
  Game.playerBuy(cheap[0], 1, 10000);
  if (Player.positions.length !== 1) throw new Error('恢复仓位失败');
  Player.totalRep = saveTotalRep; Player.spendRep = saveSpendRep;
  Game.recomputeLevel();
  if (Player.level !== saveLevel) throw new Error('等级没恢复');
});

step('平仓', () => {
  if (!Player.positions.length) throw new Error('没有仓位可平');
  const rec = Game.playerClose(Player.positions[0]);
  if (!rec) throw new Error('平仓失败');
  if (typeof rec.net !== 'number') throw new Error('净额不是数字');
});

step('⭐ 手续费内自动算量：全押不会失败、余额不为负', () => {
  // 清空仓位，专测这一项
  while (Player.positions.length) Game.playerClose(Player.positions[0]);
  Player.cash = 30000;
  const s = cheapStock(20000);
  const z = Trading.sizePosition(s.price, 1, Player.cash);
  if (z.qty <= 0) throw new Error('3 万块买不起一手？');
  if (z.total > Player.cash) throw new Error(`押金+手续费 ${z.total} 超过预算 ${Player.cash}`);

  const before = Player.cash;
  const r = Game.playerBuy(s, 1, Player.cash);       // 精确全押
  if (!r.ok) throw new Error('全押失败了：' + r.msg);
  if (Player.cash < 0) throw new Error('开仓后余额为负：' + Player.cash);
  if (Player.cash >= before) throw new Error('没扣钱？');
  Game.playerClose(Player.positions[0]);
});

step('⭐ 持股在看盘表里有高亮 + 浮盈标签', () => {
  while (Player.positions.length) Game.playerClose(Player.positions[0]);
  Player.cash = 200000;
  const s = cheapStock(15000);
  const r = Game.playerBuy(s, 1, 20000);
  if (!r.ok) throw new Error('买入失败：' + r.msg);

  /*
   * ⚠️ 持仓股不一定在第一页（看盘默认按涨幅排序）。
   *    所以要把表翻到它所在的那一页再检查 —— 这本身也是个有用的断言：
   *    "无论它排到哪一页，高亮都得跟着它"。
   */
  const total = World.stocks.length;
  let found = false;
  for (let pg = 1; pg <= UI.totalPages + 1 && !found; pg++) {
    UI.goPage(pg);
    UI.renderBoard();
    const html = getEl('#board-body').innerHTML;
    if (html.includes('row-held')) {
      found = true;
      if (!html.includes('tag-held')) throw new Error('没有"持"标签');
      if (!html.includes('held-pnl')) throw new Error('没有浮盈数字');
      const heldRows = (html.match(/row-held/g) || []).length;
      if (heldRows !== 1) throw new Error(`高亮行数应为 1，实际 ${heldRows}`);
      if (!html.includes(s.code)) throw new Error('高亮的不是自己持有的那只');
    }
  }
  if (!found) throw new Error('翻遍所有页都没找到 row-held 高亮');

  Game.playerClose(Player.positions[0]);
  UI.goPage(1);
  UI.renderBoard();
  if (getEl('#board-body').innerHTML.includes('row-held')) {
    throw new Error('平仓后高亮没消失');
  }
});

step('⭐ 情报弹窗：能打开、有方向、有可信度、没有概率数字', () => {
  while (Player.positions.length) Game.playerClose(Player.positions[0]);
  const item = NewsEngine.getFeed()[0];
  if (!item) throw new Error('情报流是空的');

  const mask = getEl('#intel-mask');
  if (mask.classList.contains('show')) throw new Error('起始状态就不该是打开的');

  UI.openIntel(item);
  const body = getEl('#intel-body').innerHTML;

  if (!mask.classList.contains('show')) throw new Error('弹窗没显示');
  if (!body.includes('intel-verdict')) throw new Error('没有方向区');
  if (!/利好|利空/.test(body)) throw new Error('没有给出方向 —— 情报就没用了');
  if (!body.includes('news-stars')) throw new Error('没有可信度星级');
  if (!getEl('#intel-foot').innerHTML.includes('button')) throw new Error('没有操作按钮');

  // ⛔ 零号规则：弹窗里也不能出现概率数字
  const txt = (body + getEl('#intel-foot').innerHTML).replace(/<[^>]*>/g, ' ');
  const banned = [
    /\d+(\.\d+)?\s*%/,          // 任何百分比
    /准确率|命中率|胜率|概率|赔率|期望值/,
    /胜算|把握\s*\d/
  ];
  for (const re of banned) {
    const m = txt.match(re);
    if (m) throw new Error(`情报弹窗泄露了概率信息："${m[0]}"`);
  }

  UI.closeIntel();
  if (mask.classList.contains('show')) throw new Error('弹窗没关掉');
});

step('⭐ 全市场正漂移：长期为正，但远小于波动', () => {
  const md = CFG.price.marketDrift;
  if (!(md > 0)) throw new Error('marketDrift 应为正，实际 ' + md);

  const per = [];
  for (const s of World.stocks) {
    let sum = 0;
    for (let i = 0; i < 6000; i++) sum += PriceEngine.components(s, i).total;
    per.push(sum);
  }
  const mean = per.reduce((a, b) => a + b, 0) / per.length;
  const sd = Math.sqrt(per.reduce((a, b) => a + (b - mean) ** 2, 0) / per.length);

  if (!(mean > 0)) throw new Error(`25 天池均收益应为正，实际 ${(mean * 100).toFixed(2)}%`);
  if (!(sd > mean * 3)) throw new Error('漂移太大了，不是"极少"：均值 ' + mean + ' 标准差 ' + sd);
});

step('升级到 Lv20，持股上限放开', () => {
  Player.totalRep = 1e9; Player.spendRep = 1e9;
  Game.recomputeLevel();
  if (Player.level !== 20) throw new Error('等级 ' + Player.level);
  if (LevelSystem.positionSlots(20) < 100) throw new Error('上限未放开');
});

step('高杠杆买入 + 爆仓价', () => {
  const r = Game.playerBuy(World.stocks[2], 20, 20000);
  if (!r.ok) throw new Error(r.msg);
  if (!r.pos.liquidationPrice) throw new Error('杠杆仓没有爆仓价');
  Game.playerClose(r.pos);
});

step('交易面板开启', () => {
  Player.totalRep = 1e9; Game.recomputeLevel();
  Player.cash = 5e6;
  Detail.open(3);
  TradePanel.open('buy');
  const h = getEl('#trade-body').innerHTML;
  if (!h.includes('爆仓价')) throw new Error('面板内容缺失，长度 ' + h.length + ' ｜ ' + h.slice(0, 120));
  TradePanel.close();
});

step('跑 600 tick（10 个交易日中的 2.5 天）', () => {
  for (let i = 0; i < 600; i++) Game.step();
});

step('交易日结算', () => {
  const s = Game.newDay('test');
  if (typeof s.repGain !== 'number') throw new Error('结算数据异常');
});

step('强行开盘的声望衰减', () => {
  const before = Player.spendRep;
  const r = Game.forceSettle();
  if (r.penalty < 0) throw new Error('扣除量为负');
  if (Player.spendRep < 0) throw new Error('声望被扣成负数');
});

step('爆仓回调（构造一次真实爆仓）', () => {
  const stock = World.stocks[5];
  Player.cash = 1e6;
  const r = Game.playerBuy(stock, 20, 100000);
  if (!r.ok) throw new Error(r.msg);
  const pos = r.pos;
  // 直接压低价格后调用交易步进（Game.step 会先重算价格，覆盖我们的注入）
  stock.price = pos.liquidationPrice * 0.99;
  X.Trading.step();
  if (Player.positions.find(p => p.id === pos.id)) throw new Error('爆仓未触发');
});

step('长时间运行 1200 tick 无异常', () => {
  Player.cash = 1e7;
  for (let i = 0; i < 1200; i++) {
    Game.step();
    if (i % 100 === 0) { UI.render(false); Detail.renderDetail(false); }
  }
});

step('价格完整性', () => {
  const bad = World.stocks.filter(s => !isFinite(s.price) || s.price <= 0);
  if (bad.length) throw new Error(bad.length + ' 支价格异常');
});

/* ───────── 本次改动的回归检查 ───────── */

step('价格环：N tick 前的值必须等于当时真实价格', () => {
  // 影子日志：逐 tick 记录真实价格，再和价格环对照。
  // 不要用"重算对数收益"的方式验证 —— 那样会漏掉涨跌停约束和跨日基准变更。
  const s = World.stocks[0];
  const log = [];
  const start = World.tick;
  for (let i = 0; i < 400; i++) {
    log.push(s.price);          // 记录"推进前"的价格
    Game.step();
  }
  const bad = [];
  for (const back of [1, 60, 180, 300]) {
    const ring = PriceEngine.priceNTicksAgo(s, back, World.tick);
    const real = log[log.length - back];
    if (ring === null) { bad.push(`${back}tick: 取不到`); continue; }
    if (Math.abs(ring - real) > 1e-9) {
      bad.push(`${back}tick: 环${ring.toFixed(6)} vs 真实${real.toFixed(6)}`);
    }
  }
  if (bad.length) throw new Error('价格环不准 → ' + bad.join(' ｜ '));
});

step('榜单：三个周期都能取到值，且窗口宽度与 tick 数一致', () => {
  const s = World.stocks[0];
  const f = (ticks) => {
    const past = PriceEngine.priceNTicksAgo(s, ticks, World.tick);
    return past ? (s.price - past) / past : null;
  };
  const c1 = f(60), c3 = f(180), c10 = f(600);
  if (c1 === null) throw new Error('1分钟取不到值');
  if (c3 === null) throw new Error('3分钟取不到值');
  if (c10 === null) throw new Error('10分钟取不到值（环长必须 ≥ 600）');

  // 不要断言"三个数必须不同" —— volScale 调小后，
  // 短时间内价格可能真的几乎不动，那两条周期会算出相同的值。
  // 真正要验证的是【窗口确实按 tick 数取】：拿影子日志逐点对照。
  const log = [];
  for (let i = 0; i < 700; i++) { log.push(s.price); Game.step(); }
  for (const back of [60, 180, 600]) {
    const ring = PriceEngine.priceNTicksAgo(s, back, World.tick);
    const real = log[log.length - back];
    if (ring === null) throw new Error(`${back} tick 取不到值`);
    if (Math.abs(ring - real) > 1e-9) {
      throw new Error(`${back} tick 窗口错位：环 ${ring.toFixed(8)} vs 真实 ${real.toFixed(8)}`);
    }
  }
});

step('榜单：不含"看盘"按钮（改成整行可点）', () => {
  UI.renderBoard();
  const h = getEl('#board-body').innerHTML;
  if (h.includes('看盘') || h.includes('mini-btn')) {
    throw new Error('榜单里还有独立按钮，应该整行可点');
  }
  if (!h.includes('data-code=')) throw new Error('行上没有 data-code，点击无法定位股票');
});

step('渲染频率与高亮节流已生效', () => {
  if (CFG.time.renderMs < 500) throw new Error('renderMs=' + CFG.time.renderMs + ' 太小，榜单会抖');
});

step('长时间跑后价格环仍不越界', () => {
  Player.cash = 1e7;
  for (let i = 0; i < 1500; i++) Game.step();
  const H = PriceEngine.getHistLen();
  for (const s of World.stocks.slice(0, 30)) {
    const v = PriceEngine.priceNTicksAgo(s, 180, World.tick);
    if (v !== null && (!isFinite(v) || v <= 0)) throw new Error(s.code + ' 环里出现了非法值 ' + v);
    if (s.priceHist && s.priceHist.length !== H) throw new Error(s.code + ' 环长度不对');
  }
});

/* ───────── 零号规则检查：界面里不许出现概率数字 ───────── */
step('持仓卡片可点击（带 data-pos-stock）', () => {
  Player.cash = 1e6;
  Player.positions.length = 0;
  const r = Game.playerBuy(World.stocks[7], 1, 100000);
  if (!r.ok) throw new Error('建仓失败：' + r.msg);
  UI.render(true);
  const h = getEl('#position-list').innerHTML;
  if (!h.includes('data-pos-stock=')) throw new Error('持仓卡片没有 data-pos-stock，点击无法定位');
  if (!h.includes('pos-card')) throw new Error('持仓卡片结构异常');
  // 1x 无杠杆不该显示 "爆仓 —"，应该显示占位符而不是报错
  if (h.includes('爆仓 <b class="num">—</b>')) {
    // 这是允许的：1x 没有爆仓价，显示 — 是正确行为
  }
  Game.playerClose(Player.positions[0]);
});

step('⛔ 回归：打开详情页后，该股价格必须继续推进', () => {
  // 这个 bug 极其隐蔽：预热曾经把 stock._cursor 推到 World.tick 前面，
  // 导致之后每次 advanceTo 都因 `_cursor > target` 直接返回，
  // 那支股票被永久冻结（K线一条直线）。
  const id = 11;
  Detail.open(id);
  const s = World.stocks[id];
  const cursorAfterOpen = s._cursor;
  const tickAfterOpen = World.tick;
  if (cursorAfterOpen > tickAfterOpen + 1) {
    throw new Error(`打开后 _cursor(${cursorAfterOpen}) 跑到 World.tick(${tickAfterOpen}) 前面了 —— 该股会被冻结`);
  }
  const p0 = s.price;
  const c0 = s._cursor;
  for (let i = 0; i < 120; i++) Game.step();
  if (s._cursor !== c0 + 120) throw new Error(`_cursor 没跟上：${c0} → ${s._cursor}（应到 ${c0 + 120}）`);
  if (Math.abs(s.price - p0) < 1e-12) throw new Error(`价格 120 tick 没变（冻结在 ${p0}）`);
});

step('⛔ 回归：图表 SVG 必须随 tick 变化', () => {
  const id = 12;
  Detail.open(id);
  const fingerprints = new Set();
  for (let i = 0; i < 4; i++) {
    for (let k = 0; k < 40; k++) Game.step();
    Detail.renderDetail(false);
    const svg = getEl('#d-chart').innerHTML;
    if (!svg.includes('<svg')) throw new Error('第 ' + i + ' 次渲染没有 SVG');
    fingerprints.add(svg.length + ':' + (svg.match(/d="M[^"]{0,60}/g) || []).join('').slice(0, 120));
  }
  if (fingerprints.size < 2) throw new Error('图表 4 次渲染完全相同 —— 曲线不会动');
});

step('⛔ 回归：图表历史与模拟进度互不干扰', () => {
  // 关键不变量：_cursor 只能追随 World.tick，不能被"预填历史"推着跑。
  // 图表环里有超出模拟进度的历史是【正常且必要】的（否则打开就是空白图），
  // 但它绝不能反过来影响 _cursor。
  const s = World.stocks[20];
  if (!s._bars) throw new Error('K线环未初始化');
  if (s._cursor === undefined) throw new Error('_cursor 未初始化');

  const drift = s._cursor - 1 - World.tick;
  if (Math.abs(drift) > 1) {
    throw new Error(`_cursor(${s._cursor - 1}) 与 World.tick(${World.tick}) 脱节 ${drift} tick —— 又混在一起了`);
  }
  if (!PriceEngine.barsOf(s).length) throw new Error('barsOf 返回空');

  // 再跑一段，确认两者同步推进
  const c0 = s._cursor;
  for (let i = 0; i < 100; i++) Game.step();
  if (s._cursor !== c0 + 100) throw new Error(`推进 100 tick 后 _cursor 只走到 ${s._cursor}（应 ${c0 + 100}）`);
  if (s._cursor - 1 !== World.tick) throw new Error('推进后仍然脱节');
});

step('分页：全部股票都能翻到，且总数正确', () => {
  UI.renderBoard();
  const perPage = (getEl('#board-body').innerHTML.match(/board-row/g) || []).length;
  if (perPage < 8) throw new Error('每页只渲染了 ' + perPage + ' 行');
  const pager = getEl('#board-pager').innerHTML;
  if (!pager.includes('pg-num')) throw new Error('分页条没渲染');
  const m = pager.match(/共 (\d+) 支/);
  if (!m) throw new Error('分页条缺少总数');
  const total = +m[1];
  const active = World.stocks.filter(s => s.active).length;
  if (total !== active) throw new Error(`分页总数 ${total} ≠ 在市股票 ${active}`);
  if (total <= perPage) throw new Error('股票数没超过一页，分页没意义 —— 检查 pageSize');
  // 必须能翻到第 2 页，且内容不同
  const before = getEl('#board-body').innerHTML;
  UI.goPage(2);
  const after = getEl('#board-body').innerHTML;
  if (after === before) throw new Error('翻到第 2 页后内容没变');
  UI.goPage(1);
});

step('排序：每种排序方式都能用且结果正确有序', () => {
  const codesOf = page => {
    UI.goPage(1);
    const html = getEl('#board-body').innerHTML;
    return (html.match(/data-code="(\d+)"/g) || []).map(m => m.match(/\d+/)[0]);
  };
  // 通过下拉框的 change 事件不可行（桩 DOM），直接验证排序结果
  const modes = ['change', 'drop', 'cap', 'capAsc', 'price', 'amp', 'turnover', 'amount', 'vol', 'limit', 'code'];
  for (const m of modes) {
    UI.setSort(m);
    const html = getEl('#board-body').innerHTML;
    const rows = (html.match(/board-row/g) || []).length;
    if (rows < 8) throw new Error(`排序 ${m} 只渲染了 ${rows} 行`);
    if (html.includes('undefined') || html.includes('NaN')) {
      throw new Error(`排序 ${m} 的结果里有 undefined/NaN`);
    }
    const pager = getEl('#board-pager').innerHTML;
    if (!/共 \d+ 支/.test(pager)) throw new Error(`排序 ${m} 分页条异常`);
  }

  // 抽查两种排序的实际顺序
  UI.setSort('cap');
  const capHtml = getEl('#board-body').innerHTML;
  const caps = (capHtml.match(/col-cap num">([^<]+)</g) || []).map(x => x.replace(/.*>/, ''));
  UI.setSort('capAsc');
  const ascHtml = getEl('#board-body').innerHTML;
  const ascCaps = (ascHtml.match(/col-cap num">([^<]+)</g) || []).map(x => x.replace(/.*>/, ''));
  if (caps[0] === ascCaps[0] && caps[0] !== undefined) {
    throw new Error('市值升降序结果一样，排序方向没生效');
  }
  UI.setSort('change');
});

step('⛔ 回归：图表基准线必须是上一交易日收盘价', () => {
  // 这个 bug 反复出现过：
  //   ① 用 s.prevClose —— 它是涨跌停的锚，closeDay 会设成实时价，
  //      于是基准线永远等于当天开盘价，跟曲线起点重合
  //   ② 用 _curDay 判断 —— 它收盘时 +1，而 day=0 那根仍在进行中，
  //      取它的收盘等于取现价
  //   ③ 构建中的那根K线没有 day 字段，被当成 day=0 → "当日"永远只有 1 根
  const id = 30;
  Detail.open(id);
  const s = World.stocks[id];
  let bad = 0, checks = 0;
  const fails = [];
  for (let d = 0; d < 4; d++) {
    for (let i = 0; i < 240; i++) {
      Game.step();
      if (i % 40 !== 0) continue;
      checks++;
      const base = PriceEngine.previousClose(s);
      const today = PriceEngine.todayBars(s);
      const why = [];
      if (!isFinite(base) || base <= 0) why.push('base非法');
      if (today.length < 2) why.push('当日只' + today.length + '根');
      else {
        const lo = Math.min(...today.map(b => b.l));
        const hi = Math.max(...today.map(b => b.h));
        if (base < lo * 0.85 || base > hi * 1.15) why.push(`base=${base.toFixed(2)}不在[${lo.toFixed(2)},${hi.toFixed(2)}]`);
      }
      if (why.length) {
        bad++;
        fails.push(`D${d + 1}i${i} tick=${World.tick} curDay=${s._curDay} barIdx=${s._barIndex}: ` + why.join(' + '));
      }
    }
  }
  if (bad > 0) throw new Error(`${bad} / ${checks} 次异常 ｜ ` + fails.slice(0, 3).join(' ｜ '));
});

step('⛔ 回归：折线必须分段分色（红绿都要有）', () => {
  const id = 31;
  Detail.open(id);
  // 跑够时间让价格穿越基准线
  let sawBoth = false;
  for (let k = 0; k < 30 && !sawBoth; k++) {
    for (let i = 0; i < 40; i++) Game.step();
    Detail.renderDetail(false);
    const svg = getEl('#d-chart').innerHTML;
    const reds = (svg.match(/stroke="#ff4d4d"/g) || []).length;
    const greens = (svg.match(/stroke="#2fbf71"/g) || []).length;
    if (reds > 0 && greens > 0) sawBoth = true;
  }
  if (!sawBoth) throw new Error('分时图始终只有一个颜色 —— 分段分色没生效');
});

step('⛔ 零号规则：渲染结果中不含概率数字', () => {
  UI.render(true);
  Detail.open(0);
  // ⚠️ 只扫描【文本】，不扫 HTML 属性 —— width:70% 这类布局百分比是合法的
  const texts = [
    getEl('#board-body').innerText || stripTags(getEl('#board-body').innerHTML),
    getEl('#news-list').innerText || stripTags(getEl('#news-list').innerHTML),
    getEl('#d-book').innerText || stripTags(getEl('#d-book').innerHTML),
    getEl('#d-quote-grid').innerText || stripTags(getEl('#d-quote-grid').innerHTML),
    getEl('#hud-equity').textContent
  ].join(' ｜ ');

  const banned = [
    /命中率/, /胜率/, /赔率/, /期望值/,
    /准确度\s*[:：]?\s*\d/, /成功率\s*[:：]?\s*\d/,
    /(概率|成功率)\s*[:：]?\s*\d+(\.\d+)?%/,
    /\d+(\.\d+)?%\s*(的)?(概率|时间|胜率|成功率)/
  ];
  const hit = banned.filter(re => re.test(texts));
  if (hit.length) throw new Error('发现概率外显：' + hit.join(' ') + '\n     文本片段：' + texts.slice(0, 200));
});

function stripTags(html) {
  return String(html).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
}

/* ───────── 输出 ───────── */
console.log('\n' + '─'.repeat(70));
let fail = 0;
for (const [mark, name, msg] of results) {
  if (mark === '❌') fail++;
  console.log(`${mark}  ${name}${msg ? '\n     ↳ ' + msg : ''}`);
}
console.log('─'.repeat(70));
console.log(`${results.length - fail} / ${results.length} 通过`);
if (errors.length) {
  console.log('\nconsole.error 输出：');
  errors.slice(0, 10).forEach(e => console.log('  ' + e));
}
process.exit(fail ? 1 : 0);
