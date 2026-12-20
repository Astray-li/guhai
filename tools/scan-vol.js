/* 放宽涨跌停后：加大全市场震荡 */
const fs = require('fs'), path = require('path'), vm = require('vm');
const FILES = ['config', 'util', 'industries', 'stocks', 'price', 'news', 'game'];
const src = FILES.map(f => fs.readFileSync(path.join(__dirname, '..', 'js', f + '.js'), 'utf8')).join('\n');
const sb = { window: {}, console, performance: { now: () => Date.now() },
  document: { createElement: () => ({ style: {}, classList: { add(){},remove(){},toggle(){} }, appendChild(){}, addEventListener(){} }), querySelector: () => null, querySelectorAll: () => [] } };
sb.globalThis = sb;
vm.createContext(sb);
vm.runInContext(src + '\n;globalThis.__X={CFG,U,World,Game,PriceEngine,StockGen};', sb);
const { CFG, U, World, Game, PriceEngine, StockGen } = sb.__X;

const q = (a, p) => { const s = a.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };
const pc = v => (v * 100).toFixed(2) + '%';

console.log('当前板块阈值：');
StockGen.BOARDS.forEach(b => console.log(`  ${b.name}  ±${(b.limit * 100).toFixed(0)}%  volMult=${b.volMult}`));
console.log('');

function test(mu, sc, ds, label) {
  CFG.price.moveUnit = mu;
  CFG.price.spreadCalm = sc; CFG.price.spreadWild = sc * 4;
  CFG.price.dirScale = ds;
  Game.init();
  const ps = World.stocks.map(() => ({ hi: 0, lo: 0, amp: [] }));
  let lu = 0, ld = 0, ln = 0, fm = 0;
  const byBoard = { 主板: [], 创业板: [], 科创板: [] };
  for (let d = 0; d < 6; d++) {
    for (let k = 0; k < ps.length; k++) { ps[k].hi = -Infinity; ps[k].lo = Infinity; }
    for (let i = 0; i < 240; i++) {
      Game.step();
      World.stocks.forEach((s, k) => {
        if (s.limitHit === 'up') lu++; else if (s.limitHit === 'down') ld++; else ln++;
        if (s.price > ps[k].hi) ps[k].hi = s.price;
        if (s.price < ps[k].lo) ps[k].lo = s.price;
      });
    }
    World.stocks.forEach((s, k) => {
      const a = (ps[k].hi - ps[k].lo) / (s.prevClose || 1);
      ps[k].amp.push(a);
      if (byBoard[s.boardName]) byBoard[s.boardName].push(a);
    });
    const f = World.stocks.filter(s => s.limitHit).length;
    if (f > fm) fm = f;
  }
  const amps = ps.flatMap(r => r.amp);
  const c3 = [];
  for (const s of World.stocks) { const p = PriceEngine.priceNTicksAgo(s, 180, World.tick); if (p) c3.push(Math.abs(s.price / p - 1)); }
  let up = 0, dn = 0; const all = [];
  for (const s of World.stocks) for (let t = 0; t < 400; t++) { const c = PriceEngine.components(s, t); all.push(c.total); if (c.total > 0) up++; else dn++; }
  const mean = all.reduce((a, b) => a + b, 0) / all.length;
  const per = [];
  for (const s of World.stocks) { let sum = 0; for (let i = 0; i < 1200; i++) sum += PriceEngine.components(s, i).total; per.push(sum); }
  const drift = per.reduce((a, b) => a + b, 0) / per.length;
  const boardTxt = Object.keys(byBoard).map(b => `${b} ${pc(q(byBoard[b], 0.5))}`).join('  ');
  console.log(`  ${label.padEnd(22)} 振幅 ${pc(q(amps, 0.5)).padStart(7)}(90分位 ${pc(q(amps, 0.9)).padStart(7)})  ` +
    `3分 ${pc(q(c3, 0.5)).padStart(6)}  涨停 ${((lu / (lu + ld + ln)) * 100).toFixed(2).padStart(5)}%  钉 ${String(fm).padStart(2)}  ` +
    `涨跌 ${(up / (up + dn) * 100).toFixed(1)}/${(dn / (up + dn) * 100).toFixed(1)}  均值 ${(mean * 1e6).toFixed(0).padStart(4)}e-6  漂移 ${(drift * 100).toFixed(2).padStart(6)}%`);
  console.log(`  ${''.padEnd(22)} 板块振幅：${boardTxt}`);
}

console.log('扫描（板已放宽到 30/45/60%）\n');
for (const mu of [0.0007, 0.0009, 0.0012, 0.0016]) test(mu, 0.12, 0.35, `mu=${mu}`);
console.log('\n配合 dirScale：');
for (const ds of [0.45, 0.55]) test(0.0012, 0.12, ds, `mu=0.0012 ds=${ds}`);
