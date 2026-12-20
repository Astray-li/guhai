/* 信息优势检验：用上情报后，命中率能不能到 60~70%？ */
const fs = require('fs'), path = require('path'), vm = require('vm');
const FILES = ['config', 'util', 'industries', 'stocks', 'price', 'news', 'game'];
const src = FILES.map(f => fs.readFileSync(path.join(__dirname, '..', 'js', f + '.js'), 'utf8')).join('\n');
const sandbox = { window: {}, console, performance: { now: () => Date.now() },
  document: { createElement: () => ({ style: {}, classList: { add(){},remove(){},toggle(){} }, appendChild(){}, addEventListener(){} }), querySelector: () => null, querySelectorAll: () => [] } };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(src + '\n;globalThis.__X={CFG,U,World,Game,Player,PriceEngine,NewsEngine,Trading,LevelSystem};', sandbox);
const { CFG, U, World, Game, Player, PriceEngine, NewsEngine, Trading, LevelSystem } = sandbox.__X;

Game.init();
const f = (v, d = 1) => (v * 100).toFixed(d) + '%';

console.log('信息优势检验\n');

/** 基准：不看情报，随机买入 → 应该 ≈30% */
function baselineNoInfo(trials) {
  let win = 0;
  for (let i = 0; i < trials; i++) {
    const s = U.pick(World.stocks);
    let lp = 0;
    for (let t = 0; t < 20; t++) lp += PriceEngine.components(s, World.tick + t).total;
    if (lp > 0) win++;
  }
  return win / trials;
}

/** 有情报：只买"情报指向上涨"的票（玩家能看到情报，但不知道真假） */
function withInfo(trials, minStrength) {
  let win = 0, used = 0;
  for (let i = 0; i < trials; i++) {
    const s = U.pick(World.stocks);
    const e = NewsEngine.stockEffect(s, World.tick);
    if (Math.abs(e) < (minStrength || 0)) continue;
    used++;
    const dir = e > 0 ? 1 : -1;
    let lp = 0;
    for (let t = 0; t < 20; t++) lp += PriceEngine.components(s, World.tick + t).total;
    if (lp * dir > 0) win++;
  }
  return { rate: used ? win / used : 0, used };
}

// 先灌一批情报
for (let i = 0; i < 600; i++) NewsEngine.spawn(U.pick(['public', 'guba', 'analyst', 'insider']), 0);
const feed = NewsEngine.getFeed();
console.log(`情报池 ${feed.length} 条（含真假无效）`);
const vc = {}; for (const it of feed) vc[it._verdict] = (vc[it._verdict] || 0) + 1;
console.log('内部真假分布：', vc);
console.log('');

const N = 20000;
const base = baselineNoInfo(N);
console.log(`  蒙眼随机买入     命中率 ${f(base)}    ← 基准，应≈30%`);
console.log('');
console.log('  只看"有情报"的票（按情报方向下注）：');
for (const ms of [0, 0.00002, 0.00005, 0.00010]) {
  const r = withInfo(N, ms);
  console.log(`    情报强度阈值 ${String(ms).padEnd(8)} 命中率 ${f(r.rate).padStart(6)}   样本 ${r.used}`);
}

// 按情报来源分级看
console.log('\n  按情报来源（只看该来源指向的票）：');
for (const src of ['public', 'analyst', 'insider']) {
  NewsEngine.reset();
  for (let i = 0; i < 800; i++) NewsEngine.spawn(src, 0);
  let win = 0, used = 0;
  for (let i = 0; i < N; i++) {
    const s = U.pick(World.stocks);
    const e = NewsEngine.stockEffect(s, World.tick);
    if (e === 0) continue;
    used++;
    const dir = e > 0 ? 1 : -1;
    let lp = 0;
    for (let t = 0; t < 20; t++) lp += PriceEngine.components(s, World.tick + t).total;
    if (lp * dir > 0) win++;
  }
  console.log(`    ${src.padEnd(9)} 命中率 ${f(used ? win / used : 0).padStart(6)}   样本 ${used}`);
}

// 池级零漂移复查（情报不该破坏守恒）
console.log('\n  情报开着时的池均漂移（应仍≈0）：');
NewsEngine.reset();
for (let i = 0; i < 400; i++) NewsEngine.spawn('public', 0);
for (const T of [1200, 6000]) {
  const per = [];
  for (const s of World.stocks) {
    let sum = 0;
    for (let t = 0; t < T; t++) sum += PriceEngine.components(s, t).total;
    per.push(sum);
  }
  const mean = per.reduce((a, b) => a + b, 0) / per.length;
  console.log(`    窗口 ${String(T).padStart(5)}：池均 ${f(mean, 3)}`);
}
