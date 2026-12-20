/* ============================================================================
 * 工具库：确定性随机 / 噪声 / 格式化
 * ----------------------------------------------------------------------------
 * 全部不使用 Math.random()。所有随机都由 (种子, 时间) 决定，
 * 这样刷新页面、重开游戏，K线历史完全一致，且不需要存储任何K线数据。
 * ==========================================================================*/
'use strict';

const U = (() => {

  /* ---------------- 确定性哈希 ---------------- */
  // 32 位整数混合，雪崩性足够好
  function hash2(a, b) {
    let h = (a | 0) ^ 0x9e3779b9;
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
    h = (h ^ (b | 0)) + 0x165667b1;
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    h ^= h >>> 16;
    return (h >>> 0);
  }

  function hash3(a, b, c) { return hash2(hash2(a, b), c); }

  // 由种子产生 [0,1) 浮点
  function rand01(seed, i) { return hash2(seed, i) / 4294967296; }

  // 由种子产生 [-1,1)
  function rand11(seed, i) { return rand01(seed, i) * 2 - 1; }

  /* ---------------- 确定性高斯（Box-Muller，整数驱动） ---------------- */
  function gauss(seed, i) {
    const u1 = (hash2(seed, i * 2) + 1) / 4294967297;
    const u2 = (hash2(seed, i * 2 + 1) + 1) / 4294967297;
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  }

  /**
   * ⚠️ 顺序高斯序列 —— 递归/滤波器类过程【必须】用这个，不能用 gauss()。
   *
   *    gauss(seed, i) 是"按索引取哈希"，相邻索引之间有弱相关。
   *    对于单步使用的场合完全够用，但一旦被递归过程（如 AR1
   *    均值回归）积分，这种相关性会被低通滤波放大：
   *    实测 φ=0.994 时实际标准差是理论值的 4 倍（2.82 vs 0.686）。
   *
   *    这里改成正规的 xorshift128 顺序取样，样本之间严格独立。
   */
  function makeGaussStream(seed) {
    let a = (seed | 0) || 1, b = 0x9e3779b9, c = 0x243f6a88, d = 0xb7e15162;
    function nextU32() {
      const t = a ^ (a << 11);
      a = b; b = c; c = d;
      d = (d ^ (d >>> 19)) ^ (t ^ (t >>> 8));
      return d >>> 0;
    }
    let spare = null;
    return function nextGauss() {
      if (spare !== null) { const v = spare; spare = null; return v; }
      const u1 = (nextU32() + 1) / 4294967297;
      const u2 = (nextU32() + 1) / 4294967297;
      const r = Math.sqrt(-2 * Math.log(u1));
      const th = 2 * Math.PI * u2;
      spare = r * Math.sin(th);
      return r * Math.cos(th);
    };
  }

  /* ---------------- 值噪声（连续、有界、确定） ---------------- */
  // 在整数格点上取随机值，格点之间用 smoothstep 插值
  function smoothstep(t) { return t * t * (3 - 2 * t); }

  /**
   * 一维值噪声：在 period 个 tick 内平滑变化，输出 [-1, 1]
   * @param {number} seed  种子
   * @param {number} t     当前 tick
   * @param {number} period 特征周期（tick）
   */
  function valueNoise(seed, t, period) {
    const x = t / period;
    const i0 = Math.floor(x);
    const i1 = i0 + 1;
    const f = smoothstep(x - i0);
    const v0 = rand11(seed, i0);
    const v1 = rand11(seed, i1);
    return v0 + (v1 - v0) * f;
  }

  /** 分形叠加噪声（多倍频，更自然） */
  function fbm(seed, t, period, octaves = 3) {
    let sum = 0, amp = 1, per = period, norm = 0;
    for (let o = 0; o < octaves; o++) {
      sum += valueNoise(seed + o * 7919, t, per) * amp;
      norm += amp;
      amp *= 0.5;
      per *= 0.42;
    }
    return sum / norm;
  }

  /* ---------------- 状态随机源（用于事件、生成等） ---------------- */
  let _seed = 20260101;
  function setSeed(s) { _seed = (s | 0) || 1; }
  function next() { // [0,1)
    _seed = (hash2(_seed, 0x5bd1e995) | 0);
    return (_seed >>> 0) / 4294967296;
  }
  function range(a, b) { return a + next() * (b - a); }
  function rangeInt(a, b) { return Math.floor(a + next() * (b - a + 1)); }
  function pick(arr) { return arr[Math.floor(next() * arr.length) % arr.length]; }
  function chance(p) { return next() < p; }

  /** 带权重挑选：items = [{w: number, ...}] */
  function pickWeighted(items, weightKey = 'w') {
    let total = 0;
    for (const it of items) total += it[weightKey];
    if (total <= 0) return items[0];
    let r = next() * total;
    for (const it of items) {
      r -= it[weightKey];
      if (r <= 0) return it;
    }
    return items[items.length - 1];
  }

  /** 按概率表转移：table = {key: p} */
  function transition(table) {
    let r = next();
    for (const k in table) {
      r -= table[k];
      if (r <= 0) return k;
    }
    return Object.keys(table)[0];
  }

  /* ---------------- 数组 ---------------- */
  function shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(next() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  function sum(arr, fn) {
    let s = 0;
    for (const x of arr) s += fn ? fn(x) : x;
    return s;
  }

  /* ---------------- 格式化 ---------------- */
  const CN_UNITS = [
    { v: 1e12, s: '万亿' },
    { v: 1e8,  s: '亿' },
    { v: 1e4,  s: '万' }
  ];

  /** 金额格式化：12345678 → 1234.57万 */
  function money(n) {
    if (n === null || n === undefined || isNaN(n)) return '—';
    const sign = n < 0 ? '-' : '';
    const a = Math.abs(n);
    for (const u of CN_UNITS) {
      if (a >= u.v) return sign + (a / u.v).toFixed(a / u.v >= 100 ? 0 : 2) + u.s;
    }
    return sign + a.toFixed(2);
  }

  /** 带千分位的整数 */
  function int(n) {
    if (n === null || n === undefined || isNaN(n)) return '—';
    return Math.round(n).toLocaleString('zh-CN');
  }

  /** 价格：固定两位小数 */
  function price(n) {
    if (n === null || n === undefined || isNaN(n)) return '—';
    return n.toFixed(2);
  }

  /** 百分比：+12.34% */
  function pct(n, digits = 2) {
    if (n === null || n === undefined || isNaN(n)) return '—';
    return (n >= 0 ? '+' : '') + (n * 100).toFixed(digits) + '%';
  }

  /** 不带正号的百分比 */
  function pctAbs(n, digits = 2) {
    if (n === null || n === undefined || isNaN(n)) return '—';
    return (n * 100).toFixed(digits) + '%';
  }

  /** 成交量：手 → 万手 */
  function volume(lots) {
    if (lots >= 1e4) return (lots / 1e4).toFixed(2) + '万手';
    return Math.round(lots) + '手';
  }

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }

  /* ---------------- 定性描述（零号规则：概率不外显） ---------------- */

  /**
   * 把内部准确度映射成星级。
   * ⛔ 绝不要把准确度本身写到界面上。
   * @param {number} acc 0~1 的内部准确度
   */
  function stars(acc) {
    if (acc >= 0.86) return '★★★★★';
    if (acc >= 0.80) return '★★★★☆';
    if (acc >= 0.74) return '★★★☆☆';
    if (acc >= 0.68) return '★★☆☆☆';
    return '★☆☆☆☆';
  }

  /** 把内部准确度映射成模糊人话 */
  function reliability(acc) {
    if (acc >= 0.86) return '来源极硬';
    if (acc >= 0.80) return '来源较可靠';
    if (acc >= 0.74) return '来源一般';
    if (acc >= 0.68) return '来源存疑';
    return '来源可疑';
  }

  /** 连败等级 → 人话（不给百分比） */
  function streakMood(losses) {
    if (losses >= 8) return { text: '绝地', cls: 'mood-critical' };
    if (losses >= 5) return { text: '情绪失控', cls: 'mood-bad' };
    if (losses >= 3) return { text: '手气很差', cls: 'mood-warn' };
    if (losses >= 2) return { text: '有点背', cls: 'mood-mild' };
    if (losses >= 1) return { text: '正常', cls: '' };
    return null;
  }

  /** 金额 → 极简口语（用于反馈飘字） */
  function shortMoney(n) {
    const a = Math.abs(n);
    const sign = n < 0 ? '-' : '+';
    if (a >= 1e8) return sign + (a / 1e8).toFixed(2) + '亿';
    if (a >= 1e4) return sign + (a / 1e4).toFixed(1) + '万';
    return sign + Math.round(a);
  }

  /* ---------------- DOM 小工具 ---------------- */
  function el(tag, cls, html) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html !== undefined) e.innerHTML = html;
    return e;
  }
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.from((root || document).querySelectorAll(sel)); }

  return {
    hash2, hash3, rand01, rand11, gauss, makeGaussStream,
    valueNoise, fbm, smoothstep,
    setSeed, next, range, rangeInt, pick, chance, pickWeighted, transition, shuffle, sum,
    money, int, price, pct, pctAbs, volume, clamp, lerp,
    stars, reliability, streakMood, shortMoney,
    el, $, $$
  };
})();

if (typeof window !== 'undefined') window.U = U;
