/* ============================================================================
 * 无头测试：在 Node 里跑游戏逻辑，验证数值与稳定性
 * 用法：node tools/headless.js
 * ==========================================================================*/
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const FILES = ['config', 'util', 'industries', 'stocks', 'price', 'news', 'game'];

const src = FILES.map(f =>
  `/* ==== ${f}.js ==== */\n` + fs.readFileSync(path.join(ROOT, 'js', f + '.js'), 'utf8')
).join('\n');

// 提供 window 与最小 document 占位
const sandbox = {
  window: {}, console,
  document: {
    createElement: () => ({ style: {}, classList: { add(){}, remove(){}, toggle(){} }, appendChild(){}, addEventListener(){} }),
    querySelector: () => null, querySelectorAll: () => []
  },
  performance: { now: () => Date.now() }
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(src + '\n;globalThis.__X = { CFG, U, World, Player, Game, PriceEngine, NewsEngine, StockGen, INDUSTRY_DEF, INDUSTRY_KEYS, LevelSystem, Trading, canCombine };', sandbox);

const X = sandbox.__X;
const { CFG, U, World, Player, Game, PriceEngine, NewsEngine, StockGen, INDUSTRY_DEF, LevelSystem, Trading, canCombine } = X;

/* ══════════════ 工具 ══════════════ */
const line = (s) => console.log('\n' + '─'.repeat(64) + '\n' + s + '\n' + '─'.repeat(64));
function stat(arr) {
  const n = arr.length;
  const mean = arr.reduce((a, b) => a + b, 0) / n;
  const sorted = arr.slice().sort((a, b) => a - b);
  const median = sorted[Math.floor(n / 2)];
  const sd = Math.sqrt(arr.reduce((a, b) => a + (b - mean) ** 2, 0) / n);
  return { n, mean, median, sd, min: sorted[0], max: sorted[n - 1] };
}
const pctf = (v, d = 3) => (v * 100).toFixed(d) + '%';

console.log('股海 · 无头测试');

/* ══════════════ 1. 生成 ══════════════ */
line('1. 股票生成');
const t0 = Date.now();
Game.init();
const genMs = Date.now() - t0;
// ⚠️ seed 必须在 init() 之后打印 —— init 里会 rollSeed() 换一个新种子
console.log(`种子 = ${World.seed}（每局随机，决定名字/行业/行情）`);
console.log(`生成 ${World.stocks.length} 支，耗时 ${genMs}ms`);

// 唯一性
const names = new Set(World.stocks.map(s => s.name));
const codes = new Set(World.stocks.map(s => s.code));
console.log(`名称唯一：${names.size === World.stocks.length ? '✅' : '❌ ' + names.size}`);
console.log(`代码唯一：${codes.size === World.stocks.length ? '✅' : '❌ ' + codes.size}`);

// 行业分布
const tally = {};
for (const s of World.stocks) for (const k of s.industries) tally[k] = (tally[k] || 0) + 1;
const sorted = Object.entries(tally).sort((a, b) => a[1] - b[1]);
console.log(`行业数：${sorted.length} / ${Object.keys(INDUSTRY_DEF).length}`);
console.log('最少 8 个行业：' + sorted.slice(0, 8).map(([k, v]) => `${INDUSTRY_DEF[k].name}${v}`).join(' '));
console.log('最多 5 个行业：' + sorted.slice(-5).map(([k, v]) => `${INDUSTRY_DEF[k].name}${v}`).join(' '));
const belowMin = sorted.filter(([, v]) => v < StockGen.MIN_PER_INDUSTRY);
console.log(`低于最小规模(${StockGen.MIN_PER_INDUSTRY})的行业：${belowMin.length === 0 ? '✅ 无' : '⚠️ ' + belowMin.map(([k,v])=>INDUSTRY_DEF[k].name+v).join(' ')}`);

// 行业数量分布
const multi = { 1: 0, 2: 0, 3: 0 };
for (const s of World.stocks) multi[s.industries.length]++;
console.log(`行业数分布：单${multi[1]} 双${multi[2]} 三${multi[3] || 0}`);

// 组合合法性
let illegal = 0;
for (const s of World.stocks) {
  for (let i = 0; i < s.industries.length; i++)
    for (let j = i + 1; j < s.industries.length; j++)
      if (!canCombine(s.industries[i], s.industries[j])) illegal++;
}
console.log(`非法行业组合：${illegal === 0 ? '✅ 0' : '❌ ' + illegal}`);

// 板块分布
const boards = {};
for (const s of World.stocks) boards[s.boardName] = (boards[s.boardName] || 0) + 1;
console.log('板块分布：', boards);

// 价格与市值
const prices = World.stocks.map(s => s.base);
const caps = World.stocks.map(s => s.marketCap);
const ps = stat(prices), cs = stat(caps);
console.log(`价格：中位 ${ps.median.toFixed(2)}  区间 ${ps.min.toFixed(2)} ~ ${ps.max.toFixed(2)}`);
console.log(`市值：中位 ${cs.median.toFixed(0)}亿  区间 ${cs.min.toFixed(0)} ~ ${cs.max.toFixed(0)}亿`);

console.log('\n样例（前 12 支）：');
World.stocks.slice(0, 12).forEach(s => {
  console.log(`  ${s.code}  ${s.name.padEnd(10, '　')} ${s.industryNames.join('/').padEnd(14, '　')} ${s.boardName}  ¥${s.base}`);
});

/* ══════════════ 2. 价格引擎零期望验证 ══════════════ */
line('2. 价格引擎：是否严格零期望');
const N = 6000;
const perStock = [];
const allReturns = [];
for (let i = 0; i < N; i++) {
  const s = World.stocks[i % World.stocks.length];
  let sum = 0;
  for (let t = 0; t < 400; t++) {
    const c = PriceEngine.components(s, t);
    sum += c.total;
    allReturns.push(c.total);
  }
  perStock.push(sum);
}
const rs = stat(allReturns);
const agg = stat(perStock);
console.log(`对数收益样本 ${rs.n}`);
console.log(`  单步均值 ${(rs.mean * 1e6).toFixed(3)}e-6   (期望应为 ~0)`);
console.log(`  单步标准差 ${pctf(rs.sd)}`);
console.log(`  400步累计均值 ${pctf(agg.mean)}  中位 ${pctf(agg.median)}`);
console.log(`  单只漂移量级：${pctf(agg.mean)} / 400步  → 折算每交易日 ${pctf(agg.mean * 240 / 400)}`);

// 涨跌次数
let up = 0, down = 0, flat = 0;
for (const r of allReturns) { if (r > 0) up++; else if (r < 0) down++; else flat++; }
console.log(`  涨 ${(up / rs.n * 100).toFixed(1)}% ／ 跌 ${(down / rs.n * 100).toFixed(1)}% ／ 平 ${(flat / rs.n * 100).toFixed(1)}%`);

/* ══════════════ 3. 模拟运行 ══════════════ */
line('3. 模拟运行 1 个交易日（240 tick）');
const t1 = Date.now();
for (let i = 0; i < 240; i++) Game.step();
const simMs = Date.now() - t1;
console.log(`240 tick 耗时 ${simMs}ms  （每 tick ${(simMs / 240).toFixed(1)}ms）`);

const idx = PriceEngine.computeIndex(World.stocks);
console.log(`大盘指数 ${idx.value.toFixed(2)}  ${(idx.change * 100).toFixed(3)}%`);
console.log(`市场状态 ${PriceEngine.stateAt(World.tick).name}  波动 ${PriceEngine.isWild(World.tick) ? '狂躁' : '平稳'}`);

// 全市场价格分布
const changes = World.stocks.map(s => (s.price - s.base) / s.base);
const chs = stat(changes);
console.log(`全市场涨跌：均值 ${pctf(chs.mean)}  中位 ${pctf(chs.median)}  区间 ${pctf(chs.min)} ~ ${pctf(chs.max)}`);
const risers = changes.filter(c => c > 0).length;
console.log(`上涨 ${risers} 支 ／ 下跌 ${World.stocks.length - risers} 支`);

// 价格完整性
let bad = 0;
for (const s of World.stocks) {
  if (!isFinite(s.price) || s.price <= 0) bad++;
  if (!isFinite(s.high) || !isFinite(s.low)) bad++;
}
console.log(`价格异常：${bad === 0 ? '✅ 0' : '❌ ' + bad}`);

/* ══════════════ 4. 情报系统 ══════════════ */
line('4. 情报系统');
const feed = NewsEngine.getFeed();
console.log(`情报总数 ${feed.length}`);
const bySrc = {}, byVerdict = {}, byScope = {};
for (const it of feed) {
  bySrc[it.source] = (bySrc[it.source] || 0) + 1;
  byVerdict[it._verdict] = (byVerdict[it._verdict] || 0) + 1;
  byScope[it.scope] = (byScope[it.scope] || 0) + 1;
}
console.log('来源：', bySrc);
console.log('真假（内部）：', byVerdict);
console.log('范围：', byScope);
console.log('\n样例情报：');
feed.slice(0, 6).forEach(it => {
  console.log(`  [${it.tag.label}] ${it.stars} ${it.scope}  ${it.text}`);
});

/* ══════════════ 5. 交易与税费 ══════════════ */
line('5. 交易内核');
const testStock = World.stocks[0];
console.log(`测试标的 ${testStock.name} ¥${testStock.price.toFixed(2)}  资金 ${U.money(Player.cash)}`);

const r1 = Game.playerBuy(testStock, 1, 50000);
const liqTxt = p => p.liquidationPrice === null ? '无（未加杠杆）' : p.liquidationPrice.toFixed(2);
console.log(`买入 1x:`, r1.ok ? `✅ ${r1.pos.qty}股 押金${U.money(r1.pos.margin)} 手续费${U.money(r1.fees.total)} 爆仓价 ${liqTxt(r1.pos)}` : '❌ ' + r1.msg);

// 跑几个 tick 看利息
for (let i = 0; i < 60; i++) Game.step();
console.log(`60 tick 后：现价 ${testStock.price.toFixed(2)}  持仓利息 ${Player.positions[0] ? U.money(Player.positions[0].interest) : '—'}`);

if (Player.positions[0]) {
  const rec = Game.playerClose(Player.positions[0]);
  console.log(`平仓: 毛利 ${U.money(rec.gross)}  手续费 ${U.money(rec.fee)}  利息 ${U.money(rec.interest)}  所得税 ${U.money(rec.tax)}  净 ${U.money(rec.net)}`);
}

// 杠杆测试
const r2 = Game.playerBuy(testStock, 20, 20000);
if (r2.ok) {
  console.log(`买入 20x: ✅ ${r2.pos.qty}股 仓位${U.money(r2.pos.notional)} 押金${U.money(r2.pos.margin)} 爆仓价${r2.pos.liquidationPrice.toFixed(2)}`);
  Game.playerClose(Player.positions[0]);
}

/* ══════════════ 6. 声望与等级 ══════════════ */
line('6. 声望与等级');
for (let lv = 0; lv <= 20; lv++) {
  const acc = LevelSystem.newsAccuracy(lv);
  const cost = LevelSystem.costOf(lv);
  if (lv % 2 === 0 || lv === 20) {
    console.log(`  Lv${String(lv).padStart(2)}  ${(LevelSystem.TITLES[lv] || '—').padEnd(6, '　')} 贷款×${String(LevelSystem.maxLoanMultiplier(lv)).padStart(4)}  情报 ${U.stars(acc)}  升级需 ${U.int(cost)}`);
  }
}
// 累计成本
let total = 0;
for (let lv = 0; lv < 20; lv++) total += LevelSystem.costOf(lv);
console.log(`升满 Lv20 累计需要声望 ${U.int(total)}  （约等于峰值 ${U.money(total*total)} 的一次开盘）`);

// 衰减验证
console.log('\n声望衰减（比例扣除，永远扣不到 0）：');
for (const rep of [1000000, 100000, 10000, 1000, 100, 10]) {
  const pen = Game.decayedPenalty(rep, 0.40);
  console.log(`  可用 ${String(rep).padStart(8)} → 扣 ${pen.toFixed(2).padStart(10)}  剩余 ${(rep - pen).toFixed(2)}`);
}

/* ══════════════ 7. 交易成本摩擦 ══════════════ */
line('7. 超短线惩罚（真实成本 + 所得税）');
function roundTrip(notional, gainPct) {
  const gross = notional * gainPct;
  const buyFee = Trading.fees(notional, false).total;
  const sellFee = Trading.fees(notional * (1 + gainPct), true).total;
  const tax = Math.max(0, gross) * CFG.tax.capitalGains;
  const net = gross - buyFee - sellFee - tax;
  return { gross, cost: buyFee + sellFee + tax, net, rate: net / notional };
}
for (const g of [0.003, 0.01, 0.05, 0.10]) {
  const r = roundTrip(2e6, g);
  console.log(`  仓位200万 赚${(g * 100).toFixed(1)}% → 毛利 ${U.money(r.gross)}  成本+税 ${U.money(r.cost)}  净 ${U.money(r.net)}  （成本占毛利 ${(r.cost / r.gross * 100).toFixed(0)}%）`);
}

/* ══════════════ 8. 长时间稳定性 ══════════════ */
line('8. 长时间稳定性（5 个交易日）');
try {
  for (let i = 0; i < 240 * 4; i++) Game.step();
  console.log(`跑到第 ${World.day} 个交易日，tick=${World.tick}`);
  const idx2 = PriceEngine.computeIndex(World.stocks);
  console.log(`大盘指数 ${idx2.value.toFixed(2)}  ${(idx2.change * 100).toFixed(3)}%`);
  const ch2 = stat(World.stocks.map(s => (s.price - s.base) / s.base));
  console.log(`全市场涨跌：均值 ${pctf(ch2.mean)}  中位 ${pctf(ch2.median)}  区间 ${pctf(ch2.min)} ~ ${pctf(ch2.max)}`);
  let nan = World.stocks.filter(s => !isFinite(s.price) || s.price <= 0).length;
  console.log(`价格异常：${nan === 0 ? '✅ 0' : '❌ ' + nan}`);
  console.log(`玩家资产 ${U.money(Player.equity)}  声望 ${U.int(Player.totalRep)}  Lv${Player.level}`);
  console.log(`K线缓存：${World.stocks.filter(s => s.series.length > 0).length} 支已预热 / ${World.stocks.length}`);
} catch (e) {
  console.log('❌ 长时间运行崩溃：', e.message);
  console.log(e.stack.split('\n').slice(0, 4).join('\n'));
}

console.log('\n测试结束。');
