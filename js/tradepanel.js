/* ============================================================================
 * 交易面板：买入 / 做空 / 杠杆选择 / 押金与爆仓价预估
 * ----------------------------------------------------------------------------
 * ⛔ 零号规则：不显示利率百分比、不显示胜率、不显示赔率。
 *    只显示金额与价格（爆仓价是价格触发点，允许显示）。
 * ==========================================================================*/
'use strict';

const TradePanel = (() => {

  let current = null;      // { stockId, side }
  let leverage = 1;
  let useCash = 0;

  function open(side) {
    const s = World.stocks[Detail.activeId];
    if (!s) return;
    current = { stockId: s.id, side };
    leverage = 1;

    const slots = LevelSystem.positionSlots(Player.level);
    if (Player.positions.length >= slots) {
      toast('持股已达上限，先平掉一些');
      return;
    }
    useCash = Math.min(Player.cash, Math.max(1000, Player.cash * 0.25));
    render();
    U.$('#trade-mask').classList.add('show');
  }

  function close() {
    U.$('#trade-mask').classList.remove('show');
    current = null;
  }

  function maxLev() { return Trading.maxLeverage(); }

  /**
   * ⭐ 统一算量：手续费也计入预算。
   *    面板显示的数字与实际成交永远一致（两边都调 Trading.sizePosition）。
   */
  function quote() {
    const s = World.stocks[current.stockId];
    const z = Trading.sizePosition(s.price, leverage, useCash);
    return { s, ...z };
  }

  /** 把"全押"换算成真正能全押的金额（含手续费） */
  function fullBudget() {
    return Math.floor(Player.cash);
  }

  function render() {
    if (!current) return;
    const { s, qty, notional: realNotional, margin: realMargin, fee, total } = quote();
    const isBuy = current.side === 'buy';

    const liqOffset = 1 / leverage;
    const liqPrice = isBuy ? s.price * (1 - liqOffset) : s.price * (1 + liqOffset);

    const levOptions = [1, 2, 5, 10, 20].filter(l => l <= maxLev());
    const left = Player.cash - total;

    U.$('#trade-title').textContent =
      `${isBuy ? '买入' : '做空'} ${s.name}（${s.code}）`;

    U.$('#trade-body').innerHTML = `
      <div class="tr-row">
        <span class="tr-k">现价</span>
        <span class="tr-v num">${U.price(s.price)}</span>
      </div>
      <div class="tr-row">
        <span class="tr-k">可用资金</span>
        <span class="tr-v num">${U.money(Player.cash)}</span>
      </div>

      ${maxLev() > 1 ? `
      <div class="tr-block">
        <div class="tr-label">杠杆</div>
        <div class="lev-tabs" id="lev-tabs">
          ${levOptions.map(l => `<button class="lev-tab ${l === leverage ? 'active' : ''}" data-lev="${l}">${l}x</button>`).join('')}
        </div>
        <div class="lev-note">${leverageNote(leverage)}</div>
      </div>` : `
      <div class="tr-block">
        <div class="lev-note">等级不足，暂不可使用杠杆。提升声望等级可解锁。</div>
      </div>`}

      <div class="tr-block">
        <div class="tr-label">投入押金</div>
        <div class="cash-input">
          <input type="range" id="cash-range" min="0" max="${fullBudget()}" value="${Math.floor(useCash)}" step="1000">
          <input type="number" id="cash-num" class="num" value="${Math.floor(useCash)}">
        </div>
        <div class="quick-row">
          <button class="q-btn" data-q="0.25">25%</button>
          <button class="q-btn" data-q="0.5">50%</button>
          <button class="q-btn" data-q="0.75">75%</button>
          <button class="q-btn" data-q="1">全 押</button>
        </div>
      </div>

      <div class="tr-summary">
        <div class="tr-row"><span class="tr-k">可买数量</span><span class="tr-v num">${qty} 股（${qty / CFG.trade.lotSize} 手）</span></div>
        <div class="tr-row"><span class="tr-k">仓位市值</span><span class="tr-v num">${U.money(realNotional)}</span></div>
        <div class="tr-row"><span class="tr-k">占用押金</span><span class="tr-v num">${U.money(realMargin)}</span></div>
        <div class="tr-row"><span class="tr-k">手续费</span><span class="tr-v num dim">${U.money(fee)}</span></div>
        <div class="tr-row"><span class="tr-k">开仓后余额</span><span class="tr-v num ${left < 0 ? 'down' : 'dim'}">${U.money(Math.max(0, left))}</span></div>
        <div class="tr-row danger"><span class="tr-k">爆仓价</span><span class="tr-v num">${U.price(liqPrice)}</span></div>
      </div>

      <div class="tr-warn">${qty <= 0 ? '算上手续费，买不起一手' : ''}</div>
    `;

    U.$('#trade-confirm').textContent = isBuy ? '确认买入' : '确认做空';
    U.$('#trade-confirm').className = 'big-btn ' + (isBuy ? 'buy' : 'short');

    bindBody();
  }

  function leverageNote(l) {
    if (l <= 1) return '不加杠杆：跌多少亏多少，不会被强制平仓。';
    if (l <= 2) return '轻度杠杆：放大了收益，也放大了亏损。';
    if (l <= 5) return '中度杠杆：价格反向波动两成，押金归零。持仓期间持续计息。';
    if (l <= 10) return '高度杠杆：价格反向波动一成，押金归零。利息压力显著。';
    return '极限杠杆：价格反向波动半成就出局。你在和概率对赌。';
  }

  function bindBody() {
    const range = U.$('#cash-range');
    const num = U.$('#cash-num');

    if (range) {
      range.addEventListener('input', () => {
        useCash = +range.value;
        num.value = Math.floor(useCash);
        refreshSummary();
      });
    }
    if (num) {
      num.addEventListener('input', () => {
        useCash = U.clamp(+num.value || 0, 0, Player.cash);
        if (range) range.value = Math.floor(useCash);
        refreshSummary();
      });
    }

    // 杠杆切换
    const lt = U.$('#lev-tabs');
    if (lt) {
      lt.addEventListener('click', e => {
        const b = e.target.closest('[data-lev]');
        if (!b) return;
        leverage = +b.dataset.lev;
        render();
      });
    }

    // 快捷比例
    U.$$('.q-btn').forEach(b => {
      b.addEventListener('click', () => {
        useCash = Math.floor(Player.cash * +b.dataset.q);
        render();
      });
    });
  }

  function refreshSummary() {
    // 简化：整体重绘（数值不多，开销可忽略）
    const { s, qty, notional: realNotional, margin: realMargin, fee, total } = quote();
    const isBuy = current.side === 'buy';
    const liqPrice = isBuy ? s.price * (1 - 1 / leverage) : s.price * (1 + 1 / leverage);
    const left = Player.cash - total;

    const sum = U.$('.tr-summary');
    if (!sum) return;
    sum.innerHTML = `
      <div class="tr-row"><span class="tr-k">可买数量</span><span class="tr-v num">${qty} 股（${qty / CFG.trade.lotSize} 手）</span></div>
      <div class="tr-row"><span class="tr-k">仓位市值</span><span class="tr-v num">${U.money(realNotional)}</span></div>
      <div class="tr-row"><span class="tr-k">占用押金</span><span class="tr-v num">${U.money(realMargin)}</span></div>
      <div class="tr-row"><span class="tr-k">手续费</span><span class="tr-v num dim">${U.money(fee)}</span></div>
      <div class="tr-row"><span class="tr-k">开仓后余额</span><span class="tr-v num ${left < 0 ? 'down' : 'dim'}">${U.money(Math.max(0, left))}</span></div>
      <div class="tr-row danger"><span class="tr-k">爆仓价</span><span class="tr-v num">${U.price(liqPrice)}</span></div>`;
    const w = U.$('.tr-warn');
    if (w) w.textContent = qty <= 0 ? '算上手续费，买不起一手' : '';
  }

  function confirm() {
    if (!current) return;
    const s = World.stocks[current.stockId];
    const res = current.side === 'buy'
      ? Game.playerBuy(s, leverage, useCash)
      : Game.playerShort(s, leverage, useCash);

    if (!res.ok) { toast(res.msg); return; }

    // 开仓飘字
    const div = U.el('div', 'toast flat');
    div.textContent = `${current.side === 'buy' ? '买入' : '做空'} ${s.name} ${res.pos.qty}股 ${leverage > 1 ? leverage + 'x' : ''}`;
    U.$('#toast-layer').appendChild(div);
    setTimeout(() => div.classList.add('out'), 1400);
    setTimeout(() => div.remove(), 2200);

    close();
    UI.render(true);
    Detail.renderDetail(true);
  }

  function toast(msg) {
    const div = U.el('div', 'toast warn');
    div.textContent = msg;
    U.$('#toast-layer').appendChild(div);
    setTimeout(() => div.classList.add('out'), 1500);
    setTimeout(() => div.remove(), 2300);
  }

  function boot() {
    U.$('#trade-cancel').addEventListener('click', close);
    U.$('#trade-confirm').addEventListener('click', confirm);
    U.$('#trade-mask').addEventListener('click', e => {
      if (e.target.id === 'trade-mask') close();
    });
  }

  return { boot, open, close, toast };
})();

if (typeof window !== 'undefined') window.TradePanel = TradePanel;
