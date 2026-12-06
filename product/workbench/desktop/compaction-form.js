import {action,call,notice} from './view-elements.js';

export function compactionForm(policy, refresh, chat) {
  const form=document.createElement('form');
  form.className='compaction-form';
  form.innerHTML='<label>触发比例（15%～90%）<input type="number" name="percent" min="15" max="90" step="1" required></label>'+
    '<details><summary>高级选项</summary><label>固定 Token 上限<input type="number" name="tokens" min="0" step="1" placeholder="不设上限"></label>'+
    '<small>先达到比例或上限时触发。留空或填 0 可清除固定上限。模型可用容量较小时会提前触发。</small></details>'+
    '<div><button type="submit">保存</button></div>';
  const {percent,tokens}=form.elements;
  percent.value=policy.percent;
  tokens.value=policy.tokens || '';
  form.querySelector('details').open=policy.tokens>0;
  async function save(value) {
    await call('setCompaction',{scope:chat?'chat':'global',chat,policy:value});
    await refresh();
    notice(value===null?'已恢复跟随全局设置。':'自动压缩设置已保存，下轮私聊生效。');
  }
  form.onsubmit=action(async e=>{
    e.preventDefault();
    await save({percent:percent.valueAsNumber,tokens:tokens.value===''?0:tokens.valueAsNumber});
  });
  if(chat && !policy.inherited){
    const reset=document.createElement('button');
    reset.type='button';reset.textContent='恢复跟随全局';
    reset.onclick=action(()=>save(null));
    form.lastElementChild.append(reset);
  }
  return form;
}
