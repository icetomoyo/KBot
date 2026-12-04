import {SHAPES, COLORS, BIRTH_COLORS, identityFrom} from './botui/themes/solids/index.js';
import {hash} from './botui/core/core.js';

export const shapes = Object.fromEntries(SHAPES.map(({name,zh}) => [name,zh]));
export const colors = {
  red:'红', orange:'橙', amber:'琥珀', lime:'黄绿', green:'绿', teal:'青绿',
  cyan:'青', sky:'天蓝', blue:'蓝', violet:'紫', magenta:'品红', pink:'粉',
  brown:'棕', gray:'灰', black:'黑', white:'白',
};
// Silhouettes that look similar at sidebar size, irrespective of how their mesh is built.
const families = [
  ['cube','brick','tile','hexcol','can','prism'], ['gem','crystal','top'],
  ['tetra','pyramid','cone','wedge'], ['ball','egg','coin','dodeca','blob'],
  ['capsule','thumb','dome'], ['cup','bell'], ['star','flower','gear'],
];
const family = shape => families.find(group => group.includes(shape))?.[0] ?? shape;

export function originalAppearance(id) {
  const {shape,color} = id === 'kbot' ? {shape:'cube',color:'sky'} : identityFrom(id);
  return {avatarShape:shape,avatarColor:color};
}
export function validateAppearance({avatarShape,avatarColor}) {
  for (const [value,options,label] of [[avatarShape,shapes,'形状'],[avatarColor,colors,'颜色']]) {
    if (value != null && (typeof value !== 'string' || !Object.hasOwn(options,value))) {
      throw Object.assign(Error('未知的头像'+label+'，可选：'+Object.keys(options).join('、')),{code:'E_BOT_ACTION'});
    }
  }
}
export function newAppearance(id, requested, members) {
  validateAppearance(requested);
  if (id === 'kbot') return originalAppearance(id);
  const count = test => members.filter(test).length;
  const choose = (options, score) => options.map(value=>({value,rank:score(value),tie:hash(id+value)}))
    .sort((a,b) => a.rank-b.rank || a.tie-b.tie)[0].value;
  const weight = members.length+1;
  const avatarShape = requested.avatarShape ?? choose(Object.keys(shapes), shape =>
    count(b => b.avatarShape === shape)*weight + count(b => family(b.avatarShape) === family(shape)));
  const avatarColor = requested.avatarColor ?? choose(BIRTH_COLORS, color => {
    const hue = COLORS[color].hue;
    const distance = Math.min(180,...members.map(b => {
      const diff = Math.abs(hue-COLORS[b.avatarColor].hue);
      return Math.min(diff,360-diff);
    }));
    // Prefer an unused shape/colour pair, then a rarer colour, then a more distant hue.
    return (count(b => b.avatarColor === color) +
      weight*count(b => b.avatarShape === avatarShape && b.avatarColor === color))*181 - distance;
  });
  return {avatarShape,avatarColor};
}
