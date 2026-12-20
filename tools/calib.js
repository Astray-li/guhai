/* 校准 spreadCalm 使涨跌次数落到 30/70 */
const fs = require('fs'), path = require('path'), vm = require('vm');
const FILES = ['config', 'util', 'industries', 'stocks', 'price', 'news', 'game'];
const src = FILES.map(f => fs.readFileSync(path.join(__dirname, '..', 'js', f + '.js'), 'utf8')).join('\n');
const sandbox = { window: {}, console, performance: { now: () => Date.now() },
  document: { createElement: () => ({ style: {}, classList: { add(){},remove(){},toggle(){} }, appendChild(){}, addEventListener(){} }), querySelector: () => null, querySelectorAll: () => [] } };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(src + '\n;globalThis.__X={CFG,U,World,Game,PriceEngine};', sandbox);
const { CFG, U, World, Game, PriceEngine } = sandbox.__X;
Game.init();
PriceEngine.initAll(World.stocks, 0);

const f = (v, d = 3) => (v * 100).toFixed(d) + '%';
console.log('扫描 spreadCalm —— 目标 涨30% / 跌70%，涨均≈+0.233% 跌均≈−0.100%\n');
console.log('  spread   涨%     跌%    涨均      跌均      池均漂移(1200)  个股|漂移|');
console.log('  ' + '─'.repeat(80));
for (const sp of [0.05, 0.10, 0.15, 0.20, 0.28, 0.35, 0.45, 0.60, 0.80]) {
  CFG.price.spreadCalm = sp;
  CFG.price.spreadWild = sp * 4;
  let up = 0, dn = 0, upSum = 0, dnSum = 0;
  for (const s of World.stocks) {
    for (let t = 0; t < 900; t++) {
      if (PriceEngine.isWild(t)) continue;
      const c = PriceEngine.components(s, t);
      if (c.total > 0) { up++; upSum += c.total; }
      else if (c.total < 0) { dn++; dnSum += c.total; }
    }
  }
  // 池均漂移
  const per = [];
  for (const s of World.stocks) {
    let sum = 0;
    for (let t = 0; t < 1200; t++) sum += PriceEngine.components(s, t).total;
    per.push(sum);
  }
  const mean = per.reduce((a, b) => a + b, 0) / per.length;
  const absMean = per.reduce((a, b) => a + Math.abs(b), 0) / per.length;

  console.log(
    `  ${sp.toFixed(2)}   ` +
    `${(up / (up + dn) * 100).toFixed(1).padStart(5)}%  ${(dn / (up + dn) * 100).toFixed(1).padStart(5)}%  ` +
    `${f(upSum / up).padStart(8)}  ${f(dnSum / dn).padStart(8)}  ` +
    `${f(mean).padStart(14)}  ${f(absMean).padStart(10)}`
  );
}
