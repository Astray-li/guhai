/* 复现：曲线不动 + 买入后收益恒为 0 */
const fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = path.join(__dirname, '..');

function makeEl(tag) {
  const el = { tagName: (tag || 'div').toUpperCase(), _cls: '', _html: '', _text: '', style: {}, dataset: {}, children: [],
    title: '', value: '', disabled: false,
    classList: { _s: new Set(), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); },
      toggle(c, f) { if (f === undefined) { this._s.has(c) ? this._s.delete(c) : this._s.add(c); } else if (f) this._s.add(c); else this._s.delete(c); },
      contains(c) { return this._s.has(c); } },
    appendChild(c) { this.children.push(c); return c; }, removeChild(c) {}, remove() {},
    addEventListener() {}, removeEventListener() {},
    querySelector() { return null; }, querySelectorAll() { return []; },
    getBoundingClientRect() { return { width: 900, height: 520, top: 0, left: 0 }; },
    setAttribute() {}, getAttribute() { return null; }, focus() {}, blur() {}, click() {}, insertAdjacentHTML() {} };
  Object.defineProperty(el, 'innerHTML', { get() { return this._html; }, set(v) { this._html = String(v); } });
  Object.defineProperty(el, 'textContent', { get() { return this._text; }, set(v) { this._text = String(v); } });
  Object.defineProperty(el, 'className', { get() { return this._cls; }, set(v) { this._cls = String(v); } });
  return el;
}
const cache = {};
const getEl = s => cache[s] || (cache[s] = makeEl());
const doc = { createElement: makeEl, querySelector: getEl, querySelectorAll: () => [], addEventListener() {}, body: makeEl() };

const FILES = ['config', 'util', 'industries', 'stocks', 'price', 'news', 'game', 'tradepanel', 'ui', 'detail'];
const src = FILES.map(f => fs.readFileSync(path.join(ROOT, 'js', f + '.js'), 'utf8')).join('\n');
const sb = { window: {}, console, document: doc, performance: { now: () => Date.now() },
  setInterval: () => 0, clearInterval: () => {}, setTimeout: () => 0, clearTimeout: () => {},
  requestAnimationFrame: () => 0, Date, Math, JSON };
sb.window = sb; sb.globalThis = sb; sb.window.addEventListener = () => {};
vm.createContext(sb);
vm.runInContext(src + ';globalThis.__X={CFG,U,World,Player,Game,PriceEngine,UI,Detail,TradePanel,Trading,LevelSystem};', sb);
const { CFG, U, World, Player, Game, PriceEngine, UI, Detail, TradePanel } = sb.__X;

UI.boot();
const M = v => U.money(v);

console.log('══════ 复现 1：个股价格在详情页打开后还会不会变？══════\n');
Detail.open(0);
const s = World.stocks[0];
console.log(`标目：${s.name} (${s.code})`);

const snaps = [];
for (let i = 0; i < 6; i++) {
  for (let k = 0; k < 60; k++) Game.step();
  Detail.renderDetail(false);           // 模拟详情页的定时重绘
  const chart = getEl('#d-chart').innerHTML;
  snaps.push({ i, price: s.price.toFixed(4), cursor: s._cursor, series: s.series.length,
               bar: s._bar ? s._bar.n : -1, chartLen: chart.length,
               chartHash: chart.length + ':' + chart.slice(200, 260) });
  console.log(`  第${i + 1}次(60tick后) 价=${s.price.toFixed(4)} cursor=${s._cursor} series=${s.series.length} 在建柱=${s._bar ? s._bar.n : '-'} 图长=${chart.length}`);
}

const prices = snaps.map(x => x.price);
const unique = new Set(prices).size;
console.log(`\n  价格是否在变：${unique > 1 ? '✅ 变了 ' + unique + ' 种' : '❌ 完全没变'}`);
const hashes = new Set(snaps.map(x => x.chartHash));
console.log(`  图表内容是否在变：${hashes.size > 1 ? '✅ 变了 ' + hashes.size + ' 种' : '❌ 完全一样'}`);

console.log('\n══════ 复现 1b：tick 到底有没有推进 ══════\n');
{
  const st = World.stocks[0];
  const before = World.tick;
  console.log(`  step 前: World.tick=${World.tick}  _cursor=${st._cursor}  price=${st.price.toFixed(4)}`);
  Game.step();
  console.log(`  1 次 step 后: World.tick=${World.tick}  _cursor=${st._cursor}  price=${st.price.toFixed(4)}`);
  Game.step();
  console.log(`  2 次 step 后: World.tick=${World.tick}  _cursor=${st._cursor}  price=${st.price.toFixed(4)}`);

  // 看看有多少股票的 cursor 落后于 tick
  let lag = 0, maxLag = 0, minCursor = Infinity;
  for (const x of World.stocks) {
    const d = World.tick - (x._cursor - 1);
    if (d > 1) lag++;
    maxLag = Math.max(maxLag, d);
    minCursor = Math.min(minCursor, x._cursor);
  }
  console.log(`  落后的股票数 = ${lag} / ${World.stocks.length}   最大落后 ${maxLag} tick   最小 _cursor = ${minCursor}`);
}

console.log('\n══════ 复现 1c：单独看这只票的 advanceTo ══════\n');
{
  const st = World.stocks[0];
  const target = World.tick;
  const p0 = st.price, c0 = st._cursor;
  PriceEngine.advanceTo(st, target);
  console.log(`  手动 advanceTo(${target}): cursor ${c0} → ${st._cursor}, price ${p0.toFixed(4)} → ${st.price.toFixed(4)}`);
  // 再推进一步
  const p1 = st.price;
  PriceEngine.advanceTo(st, target + 10);
  console.log(`  手动 advanceTo(${target + 10}): price ${p1.toFixed(4)} → ${st.price.toFixed(4)}, cursor → ${st._cursor}`);
  console.log(`  World.tick 现在是 ${World.tick}`);
}
Player.cash = 1e6;
const t = World.stocks[5];
const r = Game.playerBuy(t, 1, 200000);
if (!r.ok) { console.log('买入失败:', r.msg); }
else {
  console.log(`买入 ${t.name}：${r.pos.qty}股 @ ${r.pos.openPrice.toFixed(2)}  押金 ${M(r.pos.margin)}`);
  console.log('  tick   现价      开仓价    浮动盈亏');
  for (let i = 0; i < 8; i++) {
    for (let k = 0; k < 30; k++) Game.step();
    const pos = Player.positions[0];
    if (!pos) { console.log('  仓位没了'); break; }
    const unreal = (t.price - pos.openPrice) * pos.qty * pos.dir;
    console.log(`  ${String((i + 1) * 30).padStart(4)}  ${t.price.toFixed(4).padStart(9)}  ${pos.openPrice.toFixed(4).padStart(9)}  ${M(unreal).padStart(12)}`);
  }
}

console.log('\n══════ 复现 3：行情本身的波动量级 ══════\n');
const s2 = World.stocks[0];
let hi = s2.price, lo = s2.price;
const T0 = World.tick;
for (let i = 0; i < 180; i++) { Game.step(); hi = Math.max(hi, s2.price); lo = Math.min(lo, s2.price); }
console.log(`  3 分钟内：最高 ${hi.toFixed(3)}  最低 ${lo.toFixed(3)}  振幅 ${((hi / lo - 1) * 100).toFixed(3)}%`);
console.log(`  当前价 ${s2.price.toFixed(3)}  3分钟前 ${(PriceEngine.priceNTicksAgo(s2, 180, World.tick) || 0).toFixed(3)}`);

// 全市场 3 分钟振幅分布
const amps = [];
for (const st of World.stocks.slice(0, 80)) {
  const past = PriceEngine.priceNTicksAgo(st, 180, World.tick);
  if (past) amps.push(Math.abs(st.price / past - 1));
}
amps.sort((a, b) => a - b);
console.log(`  全市场 3 分钟涨跌幅绝对值：中位 ${(amps[Math.floor(amps.length / 2)] * 100).toFixed(3)}%  最大 ${(amps[amps.length - 1] * 100).toFixed(3)}%`);
