import assert from 'node:assert/strict';
import test from 'node:test';
import { formatElapsed } from '../desktop/elapsed.mjs';

test('task timers show the largest elapsed unit and its adjacent remainder', () => {
  for (const [ms, expected] of [
    [-1000, '0 秒'],
    [59_999, '59 秒'],
    [60_000, '1 分'],
    [515_000, '8 分 35 秒'],
    [3_599_999, '59 分 59 秒'],
    [3_600_000, '1 小时'],
    [3_725_000, '1 小时 2 分'],
    [86_399_999, '23 小时 59 分'],
    [86_400_000, '1 天'],
    [183_845_000, '2 天 3 小时'],
  ]) assert.equal(formatElapsed(ms), expected);
});
