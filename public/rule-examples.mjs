import {tileHTML} from './art.mjs';

// Notation lists the standing hand, exposed groups and winning tile separately.
const yakuExamples = [
  {
    name:'五门齐', value:'1 番', hand:'1144m88p2266s115z', win:'5z',
    note:'白作第七对。万、筒、索、风牌、三元牌齐全，计五门齐，与七对子、普通型共 5 番。'
  },
  {
    name:'普通型', value:'1 番', hand:'111m12345p78999s', win:'3p', tsumo:true,
    note:'自摸的三筒可以放进一二三筒或三四五筒。按普通型放进一二三筒时，边张加 2 符，加上底符 20、自摸 2、一万暗刻 8，共 32 符进为 40 符。普通型加门前自摸，取 2 番 40 符。副露手须另有起和役才可计普通型。'
  },
  {
    name:'边张与平和', value:'高点法', hand:'12456p12345677s', win:'3p',
    note:'一二筒荣三筒，按普通型是边张，加 2 符，门清荣和为 1 番 40 符。按宇宙两面只计平和，为 1 番 30 符。本例取普通型。若改荣九筒，全手含九一二筒，只计平和。若原本拿二三筒，荣一筒同样能和成一二三筒，这一端在普通型下也是两面，可以同时计普通型和平和。'
  },
  {
    name:'纯全带幺九', value:'门清 1 番', hand:'112299m12299p11s', win:'1p',
    note:'纯全带须全手无字牌，至少有一组顺子，四个面子和雀头各含一或九。这里拆成两组九一二万、两组九一二筒和一索雀头，纯全带加二杯口为 4 番 40 符。七对子拆法只有七个对子，计七对子加普通型，4 番 25 符。按前者结算。'
  },
  {
    name:'混全带幺九', value:'门清 1 番', hand:'19m123789p23455z', win:'2m',
    note:'二万补成九一二万。两个筒子顺子各带幺九，南西北是字牌顺子，雀头是白。四个面子与雀头都带一九或字牌，并且面子中有顺子。'
  },
  {
    name:'混老头', value:'2 番', hand:'111p111s1122335z', win:'5z',
    note:'混老头全手只用一九数牌和字牌，两类都要有。本例的一筒刻子、一索刻子、两组东南西和白雀头都带幺九。东南西还满足混全带的顺子条件，门清时共计混老头 2 番、混全带 1 番、一杯口 1 番。'
  },
  {
    name:'对对和', value:'3 番', hand:'999m2p', melds:[['碰','222m'],['碰','555p'],['碰','777s']], win:'2p',
    note:'二筒作雀头，四个面子全是刻子。对对和与普通型合计 4 番。'
  },
  {
    name:'七对子', value:'门清 3 番', hand:'1144m88p2266s557z', win:'7z',
    note:'中作第七对。须凑齐七种不同的对子，四张相同的牌不能拆作两对。七对子加普通型为 4 番 25 符。'
  },
  {
    name:'国士无双（门清）', value:'役满', hand:'19m19p19s1234556z', win:'7z',
    note:'两张白已经在手，中补齐缺少的第十三种幺九牌，门清国士无双成立。'
  },
  {
    name:'国士无双（副露）', value:'固定跳满', hand:'19m19p19s1z', melds:[['吃','123z'],['吃','567z']], win:'4z', tsumo:true,
    note:'摸北后十三种幺九齐全。两张东分别在手牌和吃进的东南西里。副露国士只允许吃合法字顺，固定跳满，不计宝牌。'
  },
  {
    name:'一气通贯', value:'门清 2 番 / 副露 1 番', hand:'11m23p234567s', melds:[['吃','891s']], win:'4p',
    note:'二三四索、五六七索、八九一索从二索起首尾相接，覆盖同一花色的九个点数。本例吃过八九一索，一气通贯计 1 番。'
  },
  {
    name:'九莲宝灯', value:'门清役满', hand:'1233344455678s', win:'9s',
    note:'从四索起按四五六七八九一二三排列，四索和三索各有三张，中间七种各有一张，另有一张五索。起点可沿同一花色循环移动。'
  }
];

const windAndDragonExamples = [
  {
    name:'相邻风牌', value:'两面', hand:'899112m56777s12z', win:'3z',
    note:'东南可以接西成东南西，也可以接北成北东南。这里荣西，四组都是顺子，七索作雀头，可计平和。'
  },
  {
    name:'相对风牌', value:'嵌张', hand:'899991p12344s13z', win:'2z', riichi:true,
    note:'东、西之间填南可成东南西，填北可成西北东。两种和牌张都填在中间，各按嵌张加 2 符，平和不成立。'
  },
  {
    name:'三元牌', value:'两面', hand:'34445p12233457z', win:'6z',
    note:'白和中只听发，按三元牌循环的两面处理。荣发后四组都是顺子，雀头为四筒，可计平和。'
  }
];

function tileGroup(label, notation) {
  const faces = [];
  // Use a regular five for the printed five in these diagrams.
  for (const [, digits, suit] of notation.matchAll(/([1-9]+)([mpsz])/g)) {
    const base = {m:0, p:9, s:18, z:27}[suit];
    for (const digit of digits) {
      const kind = base + Number(digit) - 1;
      faces.push(tileHTML(kind * 4 + Number(digit === '5' && suit !== 'z')));
    }
  }
  return '<div class="rule-hand-group"><span>' + label + '</span><div class="rule-hand-tiles">' + faces.join('') + '</div></div>';
}

function exampleHTML(example, open) {
  const method = example.tsumo ? '自摸' : example.riichi ? '立直荣和' : '荣和';
  const melds = (example.melds ?? []).map(([label, tiles]) => tileGroup(label, tiles)).join('');
  return '<details class="rule-example"' + (open ? ' open' : '') + '><summary><strong>' + example.name +
    '</strong><small>' + example.value + '</small></summary><div class="rule-example-body"><div class="rule-hand">' +
    tileGroup('手牌', example.hand) + melds + tileGroup(method, example.win) + '</div><p>' + example.note + '</p></div></details>';
}

export function ruleExamplesHTML() {
  return '<h3>和牌型与番值</h3><p>同一手牌可有多种拆法，各自计算番符，取点数最高者。一般役封顶后点数相同，优先显示番数较高的拆法。</p>' +
    yakuExamples.map((example, index) => exampleHTML(example, index === 0)).join('') +
    '<h3>字牌顺子与听型</h3><p>上家的字牌可以吃成字顺，字牌顺子本身加 0 符。三色同顺、三色同刻中的三色仍指万、筒、索。</p>' +
    windAndDragonExamples.map(example => exampleHTML(example, false)).join('');
}
