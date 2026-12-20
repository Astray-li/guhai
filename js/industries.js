/* ============================================================================
 * 行业体系
 * ----------------------------------------------------------------------------
 * 24 个行业分成 8 组。组内可自由组合；跨组只有一条合法例外（汽车产业链）。
 * 这是命名合法性的依据 —— 生不出"锂酒科技"这种东西。
 * ==========================================================================*/
'use strict';

const INDUSTRY_DEF = {
  /* ── A 科技 ── */
  semi:      { name: '半导体',   group: 'A', roots: ['芯', '晶', '微', '半导', '硅', '光刻', '华芯', '集成'] },
  celec:     { name: '消费电子', group: 'A', roots: ['电', '讯', '达', '光电', '数码', '精密'] },
  software:  { name: '软件',     group: 'A', roots: ['软', '智', '网', '数据', '云', '信息', '数智'] },
  telecom:   { name: '通信',     group: 'A', roots: ['通', '讯', '信', '光缆', '移动', '通信'] },
  ai:        { name: 'AI',       group: 'A', roots: ['智', '算', '脑', '深', '机', '智算'] },

  /* ── B 新能源 ── */
  newenergy: { name: '新能源',   group: 'B', roots: ['能', '新能', '绿', '光', '风', '源'] },
  battery:   { name: '电池',     group: 'B', roots: ['锂', '电池', '电', '能源', '新源'] },
  solar:     { name: '光伏',     group: 'B', roots: ['光', '硅', '日', '阳', '晶', '光伏', '晶硅'] },
  wind:      { name: '风电',     group: 'B', roots: ['风', '能', '叶', '海', '风电', '风机'] },
  storage:   { name: '储能',     group: 'B', roots: ['储', '能', '容', '电', '储能', '锂电'] },

  /* ── C 医药 ── */
  pharma:    { name: '医药',     group: 'C', roots: ['药', '医', '生', '制药', '本草'] },
  bio:       { name: '生物',     group: 'C', roots: ['生', '基因', '细胞', '贝'] },
  meddev:    { name: '医疗器械', group: 'C', roots: ['医', '械', '康', '健', '医械', '康复'] },

  /* ── D 金融 ── */
  bank:      { name: '银行',     group: 'D', roots: ['银行', '银', '商', '信'] },
  broker:    { name: '券商',     group: 'D', roots: ['证券', '证', '投', '信'] },
  insurance: { name: '保险',     group: 'D', roots: ['保险', '保', '寿', '财'] },

  /* ── E 消费 ── */
  liquor:    { name: '白酒',     group: 'E', roots: ['酒', '酿', '醇', '台', '春', '陈酿', '玉液'] },
  food:      { name: '食品',     group: 'E', roots: ['食', '品', '味', '厨', '香', '鲜', '佳肴'] },
  appliance: { name: '家电',     group: 'E', roots: ['电', '家', '电器', '厨'] },
  retail:    { name: '零售',     group: 'E', roots: ['商', '贸', '百货', '超'] },
  travel:    { name: '旅游',     group: 'E', roots: ['旅', '游', '山', '酒店'] },

  /* ── F 周期 ── */
  steel:     { name: '钢铁',     group: 'F', roots: ['钢', '铁', '特钢', '冶'] },
  coal:      { name: '煤炭',     group: 'F', roots: ['煤', '炭', '矿', '能', '煤业', '焦化'] },
  metal:     { name: '有色',     group: 'F', roots: ['铜', '铝', '锌', '稀有', '矿'] },
  chemical:  { name: '化工',     group: 'F', roots: ['化', '工', '材', '化学'] },
  building:  { name: '建材',     group: 'F', roots: ['建材', '水泥', '玻璃', '石'] },

  /* ── G 军工 / 高端制造 ── */
  defense:   { name: '军工',     group: 'G', roots: ['军', '工', '兵', '航', '天', '军工', '兵器'] },
  machinery: { name: '机械',     group: 'G', roots: ['机', '重工', '装备', '精工'] },
  aviation:  { name: '航空',     group: 'G', roots: ['航', '空', '飞', '天', '航空', '航天'] },

  /* ── H 孤立（不参与任何组合）── */
  realestate:{ name: '房地产',   group: 'H', roots: ['地', '产', '置', '城', '地产', '置业'] },
  agri:      { name: '农业',     group: 'H', roots: ['农', '牧', '渔', '种', '农业', '农牧'] },
  media:     { name: '传媒',     group: 'H', roots: ['传', '媒', '影', '视', '文', '传媒', '影视'] },

  /* ── 特殊：汽车（允许与 B 组跨组组合，唯一例外）── */
  auto:      { name: '汽车',     group: 'X', roots: ['车', '汽', '驰', '骏', '汽车', '车业'] }
};

/* 组 → 行业 key 列表 */
const GROUP_MEMBERS = (() => {
  const g = {};
  for (const k in INDUSTRY_DEF) {
    const grp = INDUSTRY_DEF[k].group;
    (g[grp] = g[grp] || []).push(k);
  }
  return g;
})();

const INDUSTRY_KEYS = Object.keys(INDUSTRY_DEF);

/**
 * 判断两个行业能否组合
 * 规则：同组可组合；H 组永远孤立；汽车(X) 可与 B 组组合；X 组内部不能和 H 组
 */
function canCombine(a, b) {
  if (a === b) return false;
  const A = INDUSTRY_DEF[a], B = INDUSTRY_DEF[b];
  if (!A || !B) return false;
  if (A.group === 'H' || B.group === 'H') return false;   // 孤立组
  if (A.group === B.group) return true;                    // 同组
  // 唯一跨组例外：汽车 × 新能源产业链
  const pair = [A.group, B.group].sort().join('');
  if (pair === 'BX') return true;                          // 汽车 × B组
  return false;
}

/** 该行业能否参与多行业组合 */
function isCombinable(key) {
  return INDUSTRY_DEF[key].group !== 'H';
}

if (typeof window !== 'undefined') {
  window.INDUSTRY_DEF = INDUSTRY_DEF;
  window.GROUP_MEMBERS = GROUP_MEMBERS;
  window.INDUSTRY_KEYS = INDUSTRY_KEYS;
  window.canCombine = canCombine;
  window.isCombinable = isCombinable;
}
