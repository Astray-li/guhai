/* 上手曲线：模拟一个"还算聪明"的玩家，看等级推进是否顺 */
const fs = require('fs'), path = require('path'), vm = require('vm');
const FILES = ['config', 'util', 'industries', 'stocks', 'price', 'news', 'game'];
const src = FILES.map(f => fs.readFileSync(path.join(__dirname, '..', 'js', f + '.js'), 'utf8')).join('\n');
const sandbox = { window: {}, console, performance: { now: () => Date.now() },
  document: { createElement: () => ({ style: {}, classList: { add(){},remove(){},toggle(){} }, appendChild(){}, addEventListener(){} }), querySelector: () => null, querySelectorAll: () => [] } };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(src + '\n;globalThis.__X={CFG,U,World,Game,Player,PriceEngine,NewsEngine,LevelSystem,Trading};', sandbox);
const { CFG, U, World, Game, Player, PriceEngine, NewsEngine, LevelSystem, Trading } = sandbox.__X;

Game.init();
const f = v => (v * 100).toFixed(2) + '%';
const M = v => U.money(v);

console.log('上手曲线模拟\n');
console.log('  策略 A：随机选票（蒙眼玩家）');
console.log('  策略 B：挑"当前最偏多"的票（有情报的玩家）\n');
console.log('  日    A期末资产     A累计声望  Lv    B期末资产     B累计声望  Lv');
console.log('  ' + '─'.repeat(80));

/** 挑当前倾斜最大的票 —— 模拟"看懂了行情"的玩家 */
function pickBestStock() {
  let best = null, bestTilt = -Infinity;
  for (const s of World.stocks) {
    if (!s.active) continue;
    const a = PriceEngine.components(s, World.tick);
    if (a.tilt > bestTilt) { bestTilt = a.tilt; best = s; }
  }
  return best;
}

// 保存初始状态以便跑两轮
const initState = {
  cash: Player.cash, rep: Player.totalRep, spend: Player.spendRep,
  eq: Player.equity, peak: Player.peakEquity
};

function run(smart) {
  Player.cash = 100000;
  Player.totalRep = 0; Player.spendRep = 0;
  Player.equity = 100000; Player.peakEquity = 100000; Player.cycleStartEquity = 100000;
  Player.positions.length = 0;
  Game.recomputeLevel();
  const rows = [];
  for (let day = 1; day <= 14; day++) {
    const stock = smart ? pickBestStock() : U.pick(World.stocks);
    const budget = Math.max(1000, Player.cash * 0.98);
    Game.playerBuy(stock, 1, budget);
    for (let i = 0; i < 240; i++) Game.step();
    if (Player.positions.length) Game.playerClose(Player.positions[0]);
    const s = Game.newDay('sim');
    rows.push({ day, eq: Player.equity, total: Player.totalRep, lv: Player.level });
  }
  return rows;
}

const A = run(false);
const B = run(true);
for (let i = 0; i < 14; i++) {
  console.log(
    `  ${String(i + 1).padStart(2)}  ${M(A[i].eq).padStart(12)}  ${String(A[i].total).padStart(9)}  ` +
    `${String(A[i].lv).padStart(2)}   ${M(B[i].eq).padStart(12)}  ${String(B[i].total).padStart(9)}  ${String(B[i].lv).padStart(2)}`
  );
}

console.log('\n等级解锁节奏（策略 B）：');
for (let lv = 1; lv <= 20; lv++) {
  let need = 0;
  for (let i = 0; i < lv; i++) need += LevelSystem.costOf(i);
  const hit = B.find(x => x.total >= need);
  if (hit) console.log(`  Lv${String(lv).padStart(2)} ${(LevelSystem.TITLES[lv - 1] || '—').padEnd(6, '　')} 需累计 ${String(need).padStart(7)}  第 ${String(hit.day).padStart(2)} 天达到`);
  else { console.log(`  Lv${String(lv).padStart(2)} ${(LevelSystem.TITLES[lv - 1] || '—').padEnd(6, '　')} 需累计 ${String(need).padStart(7)}  14 天内未达到`); }
}

console.log('\n升满 Lv20 共需声望 ' + U.int((() => { let t = 0; for (let i = 0; i < 20; i++) t += LevelSystem.costOf(i); return t; })()));
console.log('按 √ 结算，需要资产峰值达到 ' + M(Math.pow((() => { let t = 0; for (let i = 0; i < 20; i++) t += LevelSystem.costOf(i); return t; })(), 2)));
