/* 逐层分解诊断：看 β / 大盘 / 板块 / 噪声 / 跳跃 各自的实际量级与分布 */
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

function stats(arr) {
  const n = arr.length;
  const mean = arr.reduce((a, b) => a + b, 0) / n;
  const abs = arr.map(Math.abs).sort((a, b) => a - b);
  const sd = Math.sqrt(arr.reduce((a, b) => a + (b - mean) ** 2, 0) / n);
  return { mean, sd, p50: abs[Math.floor(n * 0.5)], p90: abs[Math.floor(n * 0.9)], max: abs[n - 1] };
}
const f = v => (v * 100).toFixed(4) + '%';

console.log('各分量的实际统计（平稳期，40 只股票 × 800 tick）\n');
const acc = { beta: [], mkt: [], sec: [], noise: [], jmp: [], total: [] };
let skipped = 0;
for (let si = 0; si < 40; si++) {
  const s = World.stocks[si];
  for (let t = 0; t < 800; t++) {
    if (PriceEngine.isWild(t)) { skipped++; continue; }
    const c = PriceEngine.components(s, t);
    acc.beta.push(c.beta); acc.mkt.push(c.mkt); acc.sec.push(c.sec);
    acc.noise.push(c.noise); acc.jmp.push(c.jmp); acc.total.push(c.total);
  }
}
console.log('  分量     均值        标准差      |中位|     |90分位|    |最大|');
for (const k of ['beta', 'mkt', 'sec', 'noise', 'jmp', 'total']) {
  const s = stats(acc[k]);
  console.log(`  ${k.padEnd(7)} ${f(s.mean).padStart(10)}  ${f(s.sd).padStart(10)}  ${f(s.p50).padStart(10)}  ${f(s.p90).padStart(10)}  ${f(s.max).padStart(10)}`);
}

console.log(`\n  (跳过的狂躁期样本 ${skipped})`);

// 噪声符号的分布
const signs = [];
for (let t = 0; t < 3000; t++) signs.push(U.valueNoise(World.stocks[0].seed ^ 0x5bf03635, t, 1.0));
const pos = signs.filter(v => v >= 0).length;
console.log(`\n噪声符号：正 ${(pos / signs.length * 100).toFixed(1)}%  负 ${((signs.length - pos) / signs.length * 100).toFixed(1)}%`);

// |gauss| 的分布
const mags = [];
for (let t = 0; t < 20000; t++) mags.push(Math.abs(U.gauss(World.stocks[0].seed ^ 0x27d4eb2f, t)));
const ms = stats(mags);
console.log(`|gauss|：均值 ${ms.mean.toFixed(4)}  中位 ${ms.p50.toFixed(4)}  90分位 ${ms.p90.toFixed(4)}  最大 ${ms.max.toFixed(2)}`);

// 关键：单只股票、纯噪声下的涨跌次数
console.log('\n单只股票的收益分布（σ=0.00048）：');
const s0 = World.stocks[0];
for (const sig of [0.00048, 0.002, 0.004]) {
  CFG.price.sigmaCalm = sig;
  CFG.price.sigmaWild = sig * 4;
  let up = 0, dn = 0;
  const tot = [];
  for (let t = 0; t < 4000; t++) {
    if (PriceEngine.isWild(t)) continue;
    const c = PriceEngine.components(s0, t);
    tot.push(c.total);
    if (c.total > 0) up++; else dn++;
  }
  const st = stats(tot);
  console.log(`  σ=${String(sig).padEnd(8)} 涨 ${(up / tot.length * 100).toFixed(1)}%  跌 ${(dn / tot.length * 100).toFixed(1)}%  ` +
              `总均值 ${f(st.mean)}  总σ ${f(st.sd)}`);
}

// 假设检验：把噪声关掉，看基准是否生效
console.log('\n关掉噪声后（纯 β+大盘+板块+跳跃）：');
CFG.price.sigmaCalm = 0;
CFG.price.sigmaWild = 0;
let up2 = 0, dn2 = 0; const tot2 = [];
for (let t = 0; t < 4000; t++) {
  const c = PriceEngine.components(s0, t);
  tot2.push(c.total);
  if (c.total > 0) up2++; else dn2++;
}
console.log(`  涨 ${(up2 / tot2.length * 100).toFixed(1)}%  跌 ${(dn2 / tot2.length * 100).toFixed(1)}%  均值 ${f(stats(tot2).mean)}`);
console.log('  ↑ 如果这里不是 30/70，说明噪声符号才是决定涨跌次数的唯一因素');
