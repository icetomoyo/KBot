import test from 'node:test';
import assert from 'node:assert/strict';
import { findTeam } from '../desktop/team-search.mjs';

test('名称、全拼和首字母可找到同名同事，职责和最近访问可区分人选', () => {
  const items = [
    {id:'a', name:'合同审阅员', role:'采购条款'},
    {id:'b', name:'合同审阅员', role:'用工条款'},
    {id:'c', name:'总助', role:'协助合同审阅员'},
  ];
  for (const q of ['htsy', 'he tong shen yue', 'ＨＴＳＹ']) {
    assert.deepEqual(findTeam(items, q, ['b']).map((o) => o.id), ['b','a']);
  }
  assert.deepEqual(findTeam(items, '合同审阅员', ['c','a']).map((o) => o.id), ['a','b','c']);
  assert.deepEqual(findTeam(items, '用工').map((o) => o.id), ['b']);
  assert.deepEqual(findTeam(items.slice(0,1), '用工'), []);
});
