/* 价格健康度检查：涨跌停命中率 / 冻结股票 / 波动量级 */
const fs = require('fs'), path = require('path'), vm = require('vm');
const FILES = ['config', 'util', 'industries', 'stocks', 'price', 'news', 'game'];
const src = FILES.map(f => fs.readFileSync(path.join(__dirname, '..', 'js', f + '.js'), 'utf8')).join('\n');
const sb = { window: {}, console, performance: { now: () => Date.now() },
  document: { createElement: () => ({ style: {}, classList: { add(){},remove(){},toggle(){} }, appendChild(){}, addEventListener(){} }), querySelector: () => null, querySelectorAll: () => [] } };
sb.globalThis = sb;
vm.createContext(sb);
vm.runInContext(src + '\n;globalThis.__X={CFG,U,World,Game,PriceEngine};', sb);
const { CFG, U, World, Game, PriceEngine } = sb.__X;

Game.init();
const N = World.stocks.length;
console.log(`初始 ${N} 支\n`);

/* ── 1. 涨跌停命中率 ── */
console.log('── 涨跌停命中率 ──');
const t0 = Date.now();
let up = 0, dn = 0, none = 0, frozen = 0;
const frozenAtEnd = [];
for (let i = 0; i < 720; i++) {
  Game.step();
  for (const x of World.stocks) {
    if (x.limitHit === 'up') up++;
    else if (x.limitHit === 'down') dn++;
    else none++;
  }
}
const tot = up + dn + none;
console.log(`  涨停 ${(up / tot * 100).toFixed(3)}%  跌停 ${(dn / tot * 100).toFixed(3)}%  正常 ${(none / tot * 100).toFixed(2)}%   (${Date.now() - t0}ms / 720 tick)`);

/* ── 2. 当前被钉住的股票 ── */
const stuck = World.stocks.filter(x => x.limitHit);
console.log(`  当前钉在涨跌停上：${stuck.length} 支 ${stuck.length ? '(' + stuck.slice(0,6).map(x=>x.code+(x.limitHit==='up'?'涨':'跌')).join(' ') + ')' : '✅'}`);

/* ── 3. 冻结检测：连续 60 tick 价格一个数都不变 ── */
console.log('\n── 冻结检测（连续 60 tick 价格完全不变）──');
const frozenList = [];
for (const x of World.stocks) {
  const seen = new Set();
  const start = x._cursor;
  for (let t = start; t < start + 60; t++) {
    PriceEngine.advanceTo(x, t);
    seen.add(x.price.toFixed(8));
  }
  if (seen.size <= 1) frozenList.push(x.code + (x.limitHit === 'up' ? '(涨)' : x.limitHit === 'down' ? '(跌)' : ''));
}
console.log(`  ${frozenList.length} / ${N} 支冻结 ${frozenList.length ? '：' + frozenList.slice(0, 12).join(' ') : '✅'}`);

/* ── 4. 波动量级 ── */
console.log('\n── 3 分钟涨跌幅分布（全市场）──');
const chg3 = [];
for (const x of World.stocks) {
  const past = PriceEngine.priceNTicksAgo(x, 180, World.tick);
  if (past) chg3.push(x.price / past - 1);
}
chg3.sort((a, b) => a - b);
const q = p => chg3[Math.floor(chg3.length * p)];
console.log(`  样本 ${chg3.length}`);
console.log(`  最小 ${(chg3[0] * 100).toFixed(2)}%  10%分位 ${(q(0.1) * 100).toFixed(2)}%  中位 ${(q(0.5) * 100).toFixed(2)}%  90%分位 ${(q(0.9) * 100).toFixed(2)}%  最大 ${(chg3[chg3.length - 1] * 100).toFixed(2)}%`);
const upN = chg3.filter(v => v > 0).length;
console.log(`  上涨 ${upN} 支 / 下跌 ${chg3.length - upN} 支`);

/* ── 5. 单只股票的轨迹 ── */
console.log('\n── 单只股票 300 tick 轨迹（3 支）──');
for (const x of [World.stocks[0], World.stocks[50], World.stocks[150]]) {
  const trail = [];
  const start = x._cursor;
  for (let t = start; t < start + 300; t++) {
    PriceEngine.advanceTo(x, t);
    if ((t - start) % 40 === 0) trail.push(x.price.toFixed(3));
  }
  console.log(`  ${x.name.padEnd(10, '　')} ${trail.join(' → ')}`);
}

/* ── 6. 日线级别：不应出现死亡螺旋 ── */
console.log('\n── 5 个交易日后的价格分布 ──');
for (let i = 0; i < 240 * 4; i++) Game.step();
const ratios = World.stocks.map(x => x.price / x.base);
ratios.sort((a, b) => a - b);
const qq = p => ratios[Math.min(ratios.length - 1, Math.floor(ratios.length * p))];
console.log(`  相对初始价：最低 ${(qq(0) * 100 - 100).toFixed(1)}%  10%分位 ${(qq(0.1) * 100 - 100).toFixed(1)}%  中位 ${(qq(0.5) * 100 - 100).toFixed(1)}%  90%分位 ${(qq(0.9) * 100 - 100).toFixed(1)}%  最高 ${(qq(1) * 100 - 100).toFixed(1)}%`);
const dead = World.stocks.filter(x => x.price / x.base < 0.2).length;
const moon = World.stocks.filter(x => x.price / x.base > 5).length;
console.log(`  跌破 20% 的：${dead} 支   翻 5 倍以上的：${moon} 支`);
console.log(`  当前钉住的：${World.stocks.filter(x => x.limitHit).length} 支`);

/* ── 7. 异常值排查 ── */
console.log('\n── 非法价格排查 ──');
const bad = World.stocks.filter(x =>
  !isFinite(x.price) || x.price <= 0 ||
  !isFinite(x.logPrice) || !isFinite(x.prevClose) || x.prevClose <= 0 ||
  !isFinite(x.high) || !isFinite(x.low)
);
if (!bad.length) console.log('  ✅ 无异常');
else {
  for (const x of bad.slice(0, 8)) {
    console.log(`  ${x.code} ${x.name}: price=${x.price} logPrice=${x.logPrice} prevClose=${x.prevClose} ` +
      `high=${x.high} low=${x.low} base=${x.base} limit=${x.priceLimit} board=${x.board}`);
  }
}
const nanRatio = World.stocks.filter(x => !isFinite(x.price / x.base));
console.log(`  比值非有限：${nanRatio.length} 支`);
for (const x of nanRatio.slice(0, 3)) {
  console.log(`    ${x.code} price=${x.price} base=${x.base}`);
}
