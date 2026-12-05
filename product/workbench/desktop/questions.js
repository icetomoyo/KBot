const storagePrefix='kbot.questionDraft.';
const suggestionKey=row=>JSON.stringify([row.duty,row.topic]);
const resultText={
  answered:'已提交回答',unanswered:'已跳过',dismissed:'问题已关闭',expired:'问题已失效',stopped:'本轮已停止，问题已关闭',
  already_resolved:'此项已处理或已失效',queued:'已记录决定，后续办理已排队',recorded:'已记录决定，本项已结案',
};

function dutyQuestion(row) {
  return {id:suggestionKey(row),chat:row.chat,bot:row.bot,duty:row.duty,topic:row.topic,body:row.body,createdAt:row.createdAt,
    questions:[{...row.form,question:row.form.question || row.topic}]};
}

function selection(question,draft) {
  if(!draft || draft.skipped)return null;
  if(question.type==='text')return draft.text?.trim() ? {options:[],text:draft.text} : null;
  const options=draft.options || [];
  const text=draft.custom && draft.text?.trim() ? draft.text : '';
  if(!options.length && !text && !draft.emptySelection)return null;
  return text ? {options,text} : {options};
}

export function questionDock(root,{call,notice,schedule,botName}) {
  const doc=root.ownerDocument;
  const el=(tag,text)=>{const node=doc.createElement(tag);if(text!=null)node.textContent=text;return node;};
  const button=(text,fn)=>{const node=el('button',text);node.type='button';node.onclick=fn;return node;};
  const heading=el('header'), title=el('strong'), nav=el('nav'), body=el('div');
  const collapse=button('',()=>{setCollapsed(!collapsed);collapse.focus();});
  nav.setAttribute('aria-label','切换待答项');
  heading.append(title,collapse);root.replaceChildren(heading,nav,body);
  let chat,items=[],current,collapsed=false,bodySignature='',navSignature='',target;
  const drafts=new Map(),submitting=new Set(),settled=new Set(),errors=new Map(),lastOpen=new Map();
  const keyFor=row=>storagePrefix+JSON.stringify([row.chat,row.id]);
  const currentItem=()=>items.find(row=>row.id===current);
  const persist=(key,draft)=>{
    drafts.set(key,draft);
    try{doc.defaultView.sessionStorage.setItem(key,JSON.stringify(draft));}catch{}
  };
  function getDraft(row) {
    const key=keyFor(row);
    const shape=row.revision || JSON.stringify(row.questions);
    let saved=drafts.get(key);
    if(!saved)try{saved=JSON.parse(doc.defaultView.sessionStorage.getItem(key));}catch{}
    const draft=saved?.shape===shape && Array.isArray(saved.answers) && Number.isInteger(saved.page) && saved.page>=0 && saved.page<row.questions.length
      ? saved : {shape,page:0,answers:[]};
    drafts.set(key,draft);return draft;
  }
  function forget(key) {
    drafts.delete(key);errors.delete(key);
    try{doc.defaultView.sessionStorage.removeItem(key);}catch{}
  }
  function setCollapsed(value) {collapsed=value;lastOpen.set(chat,{current,collapsed});draw();}
  function choose(id) {current=id;collapsed=false;lastOpen.set(chat,{current,collapsed});draw();}
  root.onkeydown=e=>{
    if(e.isComposing || e.keyCode===229){e.stopPropagation();return;}
    if(e.key==='Escape' && !collapsed){
      e.preventDefault();e.stopPropagation();setCollapsed(true);collapse.focus();
    }
  };
  function draw() {
    const row=currentItem();
    root.hidden=!row;
    if(!row){body.replaceChildren();nav.replaceChildren();bodySignature=navSignature='';return;}
    title.textContent=botName(row.bot)+' · '+items.length+' 项待答';
    collapse.textContent=collapsed?'展开':'收起';collapse.setAttribute('aria-expanded',String(!collapsed));
    body.hidden=collapsed;nav.hidden=collapsed || items.length===1;
    const newNav=JSON.stringify([chat,current,items.map(r=>[r.id,r.topic || r.questions[0].question])]);
    if(newNav!==navSignature){
      navSignature=newNav;
      const focused=nav.contains(doc.activeElement)?doc.activeElement.dataset.id:undefined;
      nav.replaceChildren(...items.map(r=>{
        const b=button(r.topic || r.questions[0].header || r.questions[0].question,()=>choose(r.id));
        b.dataset.id=r.id;b.setAttribute('aria-pressed',String(r.id===current));return b;
      }));
      if(focused)[...nav.children].find(b=>b.dataset.id===focused)?.focus({preventScroll:true});
    }
    const key=keyFor(row),draft=getDraft(row);
    const signature=JSON.stringify([row,draft.page,submitting.has(key),errors.get(key)]);
    if(signature===bodySignature)return;
    bodySignature=signature;renderForm(row,draft,key);
  }
  async function submit(row,answers) {
    const key=keyFor(row);
    if(submitting.has(key) || settled.has(key))return;
    const draft=getDraft(row);
    draft.attempt ??= answers;
    persist(key,draft);
    submitting.add(key);errors.delete(key);draw();
    try{
      let result;
      if(row.duty){
        const first=answers[0];
        result=await call('suggestion',{chat:row.chat,duty:row.duty,topic:row.topic,choice:'回答',
          answer:first.text!==undefined?{text:first.text}:{option:first.options[0]}});
      }else result=await call('answerQuestion',{chat:row.chat,id:row.id,revision:row.revision,answers});
      if(result?.status==='stale'){
        forget(key);notice('题目已更新，请查看新选项后再提交。');return;
      }
      settled.add(key);forget(key);
      notice(resultText[result?.status] || '已记录决定');
      if(chat===row.chat)items=items.filter(r=>keyFor(r)!==key);
      if(current===row.id)current=items[0]?.id;
    }catch(error){errors.set(key,error.message || '提交失败，请重试');}
    finally{submitting.delete(key);draw();schedule();}
  }
  function renderForm(row,draft,key) {
    const index=draft.page,q=row.questions[index],count=row.questions.length;
    const entry=draft.answers[index] ||= {options:[]};
    const busy=submitting.has(key);
    const field=el('fieldset'),legend=el('legend',q.question),controls=el('footer');
    const context=el('small',(row.duty?'职责建议':'本轮提问')+(count>1?' · 第 '+(index+1)+' / '+count+' 题':''));
    field.disabled=busy;field.append(legend);
    body.replaceChildren(context,field);
    if(row.body){
      const detail=el('details');detail.append(el('summary','查看依据'),el('p',row.body));body.insertBefore(detail,field);
    }
    if(q.multiSelect){
      const max=q.maxSelections ?? ((q.options?.length || 0)+(q.allowCustomInput!==false?1:0));
      field.append(el('small','可选 '+(q.minSelections ?? 1)+'–'+max+' 项'));
    }
    let textBox,customControl;
    const isText=q.type==='text';
    const save=()=>{entry.skipped=false;persist(key,draft);updateControls();};
    function option(label,description,checked,onchange){
      const line=el('label'),input=el('input'),caption=el('span',label);
      input.type=q.multiSelect?'checkbox':'radio';input.name='current-question-choice';
      input.checked=checked;input.onchange=()=>onchange(input.checked);
      if(description)caption.append(el('small',description));line.append(input,caption);field.append(line);return input;
    }
    for(const [i,opt] of (q.options || []).entries()){
      option(opt.label+(opt.recommended?'（推荐）':''),opt.description,entry.options.includes(i),checked=>{
        entry.emptySelection=false;
        if(q.multiSelect)entry.options=checked?[...entry.options,i]:entry.options.filter(n=>n!==i);
        else {entry.options=[i];entry.custom=false;if(textBox)textBox.hidden=true;}
        save();
      });
    }
    if(!isText && q.allowCustomInput!==false){
      customControl=option(q.customInputLabel || '其他答复','',!!entry.custom,checked=>{
        entry.custom=checked;entry.emptySelection=false;if(!q.multiSelect)entry.options=[];
        textBox.hidden=!checked;if(checked)textBox.focus();save();
      });
    }
    if(isText || customControl){
      textBox=el('textarea');textBox.rows=2;textBox.value=entry.text || '';
      textBox.setAttribute('aria-label',isText?q.question:(q.customInputLabel || '其他答复'));
      textBox.hidden=!isText && !entry.custom;
      textBox.placeholder=q.customInputPrompt || '输入你的回答';textBox.oninput=()=>{entry.text=textBox.value;save();};field.append(textBox);
      const hint=isText?q.default:q.customInputDefault;
      if(hint)field.append(button('使用建议文字',()=>{
        if(customControl && !entry.custom)customControl.click();
        textBox.value=hint;entry.text=hint;save();textBox.focus();
      }));
    }
    const status=el('small');status.setAttribute('aria-live','polite');
    const page=(offset)=>{draft.page+=offset;persist(key,draft);draw();body.querySelector('legend')?.focus();};
    legend.tabIndex=-1;
    if(q.multiSelect && q.minSelections===0){
      controls.append(button('明确选择零项',()=>{
        draft.answers[index]={options:[],emptySelection:true};persist(key,draft);bodySignature='';draw();
      }));
    }
    if(index>0)controls.append(button('上一题',()=>page(-1)));
    if(!row.duty && count===1){
      controls.append(button('跳过此题',()=>submit(row,[null])));
    }else if(!row.duty){
      controls.append(button('跳过此题',()=>{
        draft.answers[index]={options:[],skipped:true};persist(key,draft);
        if(index<count-1)page(1);else {bodySignature='';draw();}
      }));
    }
    const next=index<count-1?button('下一题',()=>page(1)):null;
    const send=button('',()=>submit(row,row.questions.map((question,i)=>selection(question,draft.answers[i]))));
    send.className='primary';
    if(next){next.className='primary';controls.append(next);}else controls.append(send);
    body.append(status,controls);
    if(!busy && draft.attempt){
      const error=el('p',errors.get(key) || '上一次提交的回执尚未确认。');error.setAttribute('role','alert');
      body.append(error,button('重试刚才的回答',()=>submit(row,draft.attempt)));
    }
    function updateControls(){
      const answers=row.questions.map((question,i)=>selection(question,draft.answers[i]));
      const answered=answers.filter(Boolean).length;
      const invalid=row.questions.some((question,i)=>{
        const a=answers[i],e=draft.answers[i];
        if(e?.custom && !e.skipped && !e.text?.trim())return true;
        if(!question.multiSelect || !a)return false;
        const n=a.options.length+(a.text?1:0);
        return n<(question.minSelections ?? 1) || n>(question.maxSelections ?? Infinity);
      });
      const choice=answers[0];
      if(row.duty && choice){
        const closes=choice.text===undefined && q.options[choice.options[0]]?.effect==='close';
        status.textContent=closes?'提交后记录决定并结案。':'提交后将此答复交给同事排队办理。';
      }else if(entry.skipped)status.textContent='本题已标记跳过。已答 '+answered+' 项，未答 '+(count-answered)+' 项。';
      else if(entry.emptySelection)status.textContent='本题已明确选择零项。';
      else status.textContent=count>1?'已答 '+answered+' 项，未答 '+(count-answered)+' 项':'';
      send.textContent=busy?'提交中…':row.duty?'提交决定':count===1?'提交回答':answered===0?'跳过整组':answered<count?'提交已答项':'提交回答';
      send.disabled=busy || invalid || (count===1 && !answered);
      for(const b of controls.querySelectorAll('button'))if(b!==send)b.disabled=busy;
    }
    updateControls();
    body.onkeydown=e=>{
      if(e.isComposing || e.keyCode===229){e.stopPropagation();return;}
      if(e.key==='Enter' && (e.ctrlKey || e.metaKey)){e.preventDefault();e.stopPropagation();(next || send).click();}
    };
  }
  function update(id,questions,suggestions,results=[]){
    const rows=[...questions,...suggestions.filter(s=>s.form).map(dutyQuestion)]
      .sort((a,b)=>(a.createdAt ?? 0)-(b.createdAt ?? 0));
    const open=new Set(rows.map(keyFor));
    if(chat===id)for(const row of items){
      const key=keyFor(row);
      if(!open.has(key) && !submitting.has(key)){
        if(current===row.id && !settled.has(key)){
          const result=results.find(result=>result.id===row.id);
          notice(resultText[result?.status] || resultText.already_resolved);
        }
        forget(key);
      }
    }
    if(chat!==id){
      chat=id;current=lastOpen.get(id)?.current;collapsed=lastOpen.get(id)?.collapsed || false;
      // A renderer reload may outlive a Run. Discard drafts that its current snapshot cannot resume.
      try{
        const storage=doc.defaultView.sessionStorage;
        for(const key of Object.keys(storage))if(key.startsWith(storagePrefix) && JSON.parse(key.slice(storagePrefix.length))[0]===id && !open.has(key))forget(key);
      }catch{}
    }
    for(const key of settled)if(!open.has(key) && JSON.parse(key.slice(storagePrefix.length))[0]===id)settled.delete(key);
    items=rows.filter(row=>!settled.has(keyFor(row)));
    let locate=false;
    if(target?.chat===id){
      if(items.some(row=>row.id===target.id)){current=target.id;collapsed=false;locate=true;}
      else notice('此项已处理或已失效');
      target=null;
    }
    if(!currentItem()){current=items[0]?.id;collapsed=false;}
    if(current)lastOpen.set(chat,{current,collapsed});else lastOpen.delete(chat);
    draw();
    if(locate)body.querySelector('legend')?.focus({preventScroll:true});
  }
  return {update,locate:(chat,id)=>{target={chat,id};}};
}
