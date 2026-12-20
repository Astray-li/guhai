/* 参数扫描：标定 shareSwing / spreadCalm */
const fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = path.join(__dirname, '..');
const FILES = ['config', 'util', 'industries', 'stocks', 'price', 'news', 'game'];
const src = FILES.map(f => fs.readFileSync(path.join(ROOT, 'js', f + '.js'), 'utf8')).join('\n');
const sandbox = { window: {}, console, performance: { now: () => Date.now() },
  document: { createElement: () => ({ style: {}, classList: { add(){},remove(){},toggle(){} }, appendChild(){}, addEventListener(){} }), querySelector: () => null, querySelectorAll: () => [] } };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(src + '\n;globalThis.__X={CFG,U,World,Game,PriceEngine};', sandbox);
const { CFG, U, World, Game, PriceEngine } = sandbox.__X;

Game.init();
PriceEngine.initAll(World.stocks, 0);

const STOCKS = 60, TICKS = 1200;
function measure() {
  let up = 0, dn = 0, upSum = 0, dnSum = 0;
  const all = [];
  for (let si = 0; si < STOCKS; si++) {
    const s = World.stocks[si];
    for (let t = 0; t < TICKS; t++) {
      if (PriceEngine.isWild(t)) continue;
      const c = PriceEngine.components(s, t);
      all.push(c.total);
      if (c.total > 0) { up++; upSum += c.total; }
      else if (c.total < 0) { dn++; dnSum += c.total; }
    }
  }
  const N = all.length;
  const mean = all.reduce((a, b) => a + b, 0) / N;
  const sd = Math.sqrt(all.reduce((a, b) => a + (b - mean) ** 2, 0) / N);
  // 漂移：每只股票的 1200 tick 累计
  const perStock = [];
  for (let si = 0; si < STOCKS; si++) {
    let sum = 0;
    for (let t = 0; t < TICKS; t++) sum += PriceEngine.components(World.stocks[si], t).total;
    perStock.push(sum);
  }
  const sMean = perStock.reduce((a, b) => a + b, 0) / perStock.length;
  const sAbs = perStock.map(Math.abs).reduce((a, b) => a + b, 0) / perStock.length;
  return { upPct: up / N, dnPct: dn / N, upAvg: upSum / up, dnAvg: dnSum / dn,
           mean, sd, sMean, sAbs };
}
const f = (v, d = 3) => (v * 100).toFixed(d) + '%';

console.log('【A】扫描 shareSwing（spreadCalm=0.55）');
console.log('  目标：涨≈30% 跌≈70%  涨均≈+0.70%  跌均≈−0.30%  单步均值≈0\n');
console.log('  swing   涨%     跌%    涨均      跌均      单步均值   单步σ    1200步个股漂移');
console.log('  ' + '─'.repeat(84));
for (const sw of [0, 0.05, 0.10, 0.15, 0.20, 0.25]) {
  CFG.price.shareSwing = sw;
  const m = measure();
  console.log(
    `  ${sw.toFixed(2)}   ` +
    `${(m.upPct * 100).toFixed(1).padStart(5)}%  ${(m.dnPct * 100).toFixed(1).padStart(5)}%  ` +
    `${f(m.upAvg).padStart(8)}  ${f(m.dnAvg).padStart(8)}  ` +
    `${f(m.mean, 4).padStart(9)}  ${f(m.sd).padStart(7)}  ` +
    `${f(m.sMean, 4).padStart(10)} (|中位| ${f(m.sAbs, 3)})`
  );
}

console.log('\n【B】扫描 spreadCalm（shareSwing=0.15）');
console.log('  spread   涨%     跌%    涨均      跌均      单步均值   单步σ');
console.log('  ' + '─'.repeat(78));
CFG.price.shareSwing = 0.15;
for (const sp of [0.20, 0.35, 0.55, 0.80, 1.20]) {
  CFG.price.spreadCalm = sp;
  CFG.price.spreadWild = sp * 4;
  const m = measure();
  console.log(
    `  ${sp.toFixed(2)}   ` +
    `${(m.upPct * 100).toFixed(1).padStart(5)}%  ${(m.dnPct * 100).toFixed(1).padStart(5)}%  ` +
    `${f(m.upAvg).padStart(8)}  ${f(m.dnAvg).padStart(8)}  ` +
    `${f(m.mean, 4).padStart(9)}  ${f(m.sd).padStart(7)}`
  );
}
