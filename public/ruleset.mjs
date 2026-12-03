// Shared by the lobby, room API and game engine. Only the PDF's suggested table
// rules belong here. Cosmos hand shapes and their han are part of the game itself.
const fields = [];
let group = '宝牌与一发';
function add(key, label, initial, help, options = [{value:true, label:'有'}, {value:false, label:'无'}]) {
  fields.push({key, label, group, default:initial, options, help});
}
add('ippatsu', '一发', true, '立直成立后的一巡内和牌可计一发，鸣牌会打断。');
add('dora', '表宝牌', true, '使用王牌上的第一张表宝指示牌。');
add('uraDora', '里宝牌', true, '立直和牌时使用第一张里宝指示牌。');
add('kanDora', '杠表宝牌', true, '每杠增加一张表宝指示牌，最多四张。');
add('kanUraDora', '杠里宝牌', true, '立直和牌时，每杠可追加一张里宝指示牌。');
add('redFives', '三枚赤宝牌', true, '开启后，五万、五筒、五索各有一枚赤五。');
add('kanTiming', '杠宝翻开时机', 'declaration', '即开时，杠宣告即翻。抢杠和牌也使用这次新开的指示牌。选「杠成立后」时，被抢的杠不翻。', [
  {value:'declaration', label:'宣告即开'}, {value:'completion', label:'杠成立后'}
]);
group = '起和与计点';
add('openTanyao', '食断', true, '副露后也可以断幺九起和。');
add('atozuke', '后付', true, '关闭后，副露手的每一种听张都须有确定役，抢杠等偶然役不计入这项检查。');
add('nagashiMangan', '流局满贯', false, '荒牌时，所有舍牌均为幺九且均未被鸣走，可获满贯支付。');
add('robAnkan', '暗杠抢杠和', false, '开启后，门清国士无双可以抢暗杠。');
add('kiriageMangan', '切上满贯', true, '将四番三十符、三番六十符切上至满贯。');
add('doubleYakuman', '多倍役满', false, '国士十三面、四暗刻单骑、纯正九莲和大四喜各计双倍役满。');
add('stackYakuman', '复合役满', true, '多个役满可叠加。关闭时采用最高的一项。');
add('countedYakuman', '累计役满', false, '普通役合计十三番及以上时，开启计一倍役满，关闭计三倍满。');
group = '立直与流局';
add('lowPointRiichi', '不足千点可立直', true, '点数不足一千时仍可支付立直棒。');
add('lastTurnRiichi', '无自摸巡可立直', true, '剩余活牌不足四张时仍可立直。');
add('abortiveDraws', '途中流局', false, '启用九种九牌、四风连打、四杠散了及四家立直。');
add('headBump', '荣和头跳', true, '同时荣和时只取出牌者下家方向最近的一人。关闭时允许多家荣和。');
group = '连庄与终局';
add('dealerWinRepeat', '和牌连庄', true, '庄家和牌后连庄。');
add('dealerTenpaiRepeat', '听牌连庄', true, '荒牌流局时庄家听牌则连庄。');
add('roundExtension', '南入／西入', false, '末局轮庄时若无人达到三万点，东风场可入南，半庄可入西。最多延长一圈。');
add('tobi', '击飞', false, '每局结算后，有人低于零点即终局。');
add('agariYame', '和牌终了', false, '末局庄家和牌连庄时排名第一可自动终局；启用延长赛时须达到三万点。');
add('tenpaiYame', '听牌终了', false, '末局庄家听牌连庄时排名第一可自动终局；启用延长赛时须达到三万点。');

export const RULE_FIELDS = Object.freeze(fields);
export const DEFAULT_RULES = Object.freeze(Object.fromEntries(fields.map(f => [f.key, f.default])));
const allowed = new Map(fields.map(f => [f.key, f.options.map(o => o.value)]));

export function normalizeRules(input = {}) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('房间规则格式无效');
  const result = {...DEFAULT_RULES};
  for (const [key, value] of Object.entries(input)) {
    if (!allowed.get(key)?.includes(value)) throw new TypeError('房间规则选项无效');
    result[key] = value;
  }
  return result;
}
