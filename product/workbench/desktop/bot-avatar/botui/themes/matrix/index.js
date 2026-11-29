// BotUI matrix theme: a 5x5 dot screen on a coloured tile.
//
//   import {createAvatar} from './themes/matrix/index.js';
//   const bot = createAvatar({identity: 'research-bot', size: 36});
//   sidebar.append(bot.el);
//   bot.setState('thinking');

import {MatrixAvatar} from './avatar.js';
import {COLORS} from '../solids/avatar.js';
import {STATES} from '../../core/states.js';
import {GESTURES} from '../solids/motion.js';
import {EYE_STYLES} from '../solids/face.js';
import {FACES} from './engine.js';

export {MatrixAvatar, identityFrom} from './avatar.js';
export {COLORS, BIRTH_COLORS, HUES} from '../solids/avatar.js';
export {STATES, STATE_GROUPS, ALIASES, resolveState} from '../../core/states.js';
export {setAttention} from '../../core/core.js';
export {GESTURES} from '../solids/motion.js';
export {EYE_STYLES} from '../solids/face.js';
export {createMatrix, matrixShapes, matrixShapeForId, matrixEyes, paint, FACES, SCREENS} from './engine.js';

/** The tile outlines, in the same form as the solids' SHAPES. */
export const SHAPES = [
  {name: 'squircle', zh: '圆角方', group: 'tile'},
  {name: 'circle', zh: '圆', group: 'tile'},
  {name: 'hex', zh: '六边形', group: 'tile'},
];
export const GROUPS = {tile: '屏幕外形'};
/** The expressions, by name; on this screen each one is a dot pattern (see FACES). */
export const EXPRESSIONS = FACES;

/** Create an avatar. See MatrixAvatar for the options. Append `.el` to the page. */
export function createAvatar(options) { return new MatrixAvatar(options); }

/** This theme, in the form core/registry.js expects. */
export const theme = {
  name: 'matrix', zh: '点阵', create: createAvatar,
  catalog: () => ({shapes: SHAPES, colors: Object.keys(COLORS), eyes: Object.keys(EYE_STYLES), states: Object.keys(STATES), gestures: Object.keys(GESTURES), expressions: Object.keys(FACES)}),
};
