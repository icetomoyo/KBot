import assert from 'node:assert/strict';
import test from 'node:test';
import {avatarState} from '../desktop/avatar-activity.js';

const running = (tool, target, actorId = 'writer') => ({tool, target, actorId, status:'执行中'});

test('工具动效按执行者与实际工具区分文档、代码、搜索和交付', () => {
  for (const [tool,target,expected] of [
    ['write_file','周报.md','writing'], ['edit_file','索引.TSX','coding'],
    ['read_document','分析.xlsx','reading'], ['web_search','术语','searching'],
    ['run_command','python','running'], ['group_post','评审群','sending'],
    ['mcp_call','资料库','working'],
  ]) {
    const steps = [running(tool,target), running('read_file','草案.md','helper'),
      {...running('search_files','其他文件'),status:'已完成'}];
    assert.equal(avatarState('tool','',steps,'writer'),expected);
    assert.equal(avatarState('tool','',steps,'helper'),'reading');
    assert.equal(avatarState('waiting','',steps,'writer'),'asking');
    assert.equal(avatarState('delegating','',steps,'writer'),'listening');
    assert.equal(avatarState('streaming','',steps,'writer'),'streaming');
  }
});

test('收到工具预告即可切换动效，等待模型和实际思考分别显示', () => {
  assert.equal(avatarState('tool','正在调用 run_command'),'running');
  assert.equal(avatarState('tool','联网搜索 · 文档'),'searching');
  assert.equal(avatarState('connecting'),'loading');
  assert.equal(avatarState('thinking'),'thinking');
});
test('并行检索只计算同一执行者，已有计划可投影完成进度',()=>{
  const search={tool:'web_search',actorId:'a',status:'执行中'};
  assert.equal(avatarState('tool','',[search,{...search,actorId:'b'}],'a'),'searching');
  assert.equal(avatarState('tool','',[search,{...search}],'a'),'radar');
  assert.equal(avatarState('tool','',[{...search,tool:'search_files',status:'已完成'},{...search,tool:'web_search'}],'a'),'radar');
  assert.equal(avatarState('connecting','',[],'a',{items:[{status:'completed'},{status:'in_progress'}]}),'progress');
});
test('只有用户明确要求头像表演才启动本地演出',async()=>{
  const {requestedAct}=await import('../desktop/avatar-theatre.js');
  assert.equal(requestedAct('表演一下'),'showcase');
  assert.equal(requestedAct('/表演 生气'),'angry');
  assert.equal(requestedAct('/表演 待机'),'idle');
  assert.equal(requestedAct('/表演 工作中'),'working');
  assert.equal(requestedAct('请把“表演一下”的引文改成生气'),null);
});
