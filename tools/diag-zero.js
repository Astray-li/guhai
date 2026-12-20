/* 零期望的总账：全池 + 长窗口，验证"大盘守恒、个股有趋势" */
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

const f = (v, d = 3) => (v * 100).toFixed(d) + '%';
const all = World.stocks;

function driftOver(T) {
  const per = [];
  for (const s of all) {
    let sum = 0;
    for (let t = 0; t < T; t++) sum += PriceEngine.components(s, t).total;
    per.push(sum);
  }
  const mean = per.reduce((a, b) => a + b, 0) / per.length;
  const absMean = per.reduce((a, b) => a + Math.abs(b), 0) / per.length;
  const sd = Math.sqrt(per.reduce((a, b) => a + (b - mean) ** 2, 0) / per.length);
  return { mean, absMean, sd, min: Math.min(...per), max: Math.max(...per) };
}

console.log('大盘守恒 vs 个股趋势（全 200 支）\n');
console.log('  窗口(tick)  池均漂移     池均|漂移|   个股σ      最负        最正       ≈交易日');
console.log('  ' + '─'.repeat(88));
for (const T of [240, 1200, 6000, 24000, 60000]) {
  const r = driftOver(T);
  console.log(
    `  ${String(T).padStart(7)}   ${f(r.mean).padStart(9)}   ${f(r.absMean).padStart(10)}   ` +
    `${f(r.sd).padStart(8)}   ${f(r.min).padStart(9)}   ${f(r.max).padStart(9)}   ${(T / 240).toFixed(1)}`
  );
}

// 涨跌次数
console.log('\n涨跌次数与幅度（平稳期，全池）');
for (const T of [1200, 24000]) {
  let up = 0, dn = 0, upSum = 0, dnSum = 0;
  for (const s of all) {
    for (let t = 0; t < T; t++) {
      if (PriceEngine.isWild(t)) continue;
      const c = PriceEngine.components(s, t);
      if (c.total > 0) { up++; upSum += c.total; }
      else if (c.total < 0) { dn++; dnSum += c.total; }
    }
  }
  console.log(`  窗口 ${String(T).padStart(6)}：涨 ${(up / (up + dn) * 100).toFixed(1)}%  跌 ${(dn / (up + dn) * 100).toFixed(1)}%` +
              `   涨均 ${f(upSum / up)}   跌均 ${f(dnSum / dn)}`);
}

// 零期望的构造性验证：倾斜为 0 时是否精确
console.log('\n构造性验证：把 tiltStrength 设为 0');
CFG.price.tiltStrength = 0;
for (const T of [1200, 6000]) {
  const r = driftOver(T);
  console.log(`  窗口 ${String(T).padStart(6)}：池均 ${f(r.mean)}   个股σ ${f(r.sd)}   |漂移|均 ${f(r.absMean)}`);
}
CFG.price.tiltStrength = 0.012;

// 连续价格路径的直观检查
console.log('\n价格路径抽查（1200 tick，从 100 起算）：');
for (const s of all.slice(0, 8)) {
  let lp = Math.log(100), lo = 100, hi = 100;
  for (let t = 0; t < 1200; t++) {
    lp += PriceEngine.components(s, t).total;
    const p = Math.exp(lp);
    lo = Math.min(lo, p); hi = Math.max(hi, p);
  }
  const end = Math.exp(lp);
  console.log(`  ${s.name.padEnd(10, '　')} 终值 ${end.toFixed(2).padStart(7)}  区间 ${lo.toFixed(2)} ~ ${hi.toFixed(2)}  (${f(end / 100 - 1)})`);
}
