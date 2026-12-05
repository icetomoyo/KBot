// Only option positions cross the desktop boundary. The Host expects the original
// values and, for a batch, the original question strings (including whitespace).
export function observeQuestions(turn,client,sessionId,runId) {
  if(!turn.bindQuestions)return;
  const binding=turn.bindQuestions({sessionId,runId});
  let previous;
  return {
    sync(interactions) {
      const items=interactions.filter(item=>item.sessionId===sessionId && item.runId===runId &&
        ['question','question_multi','question_input'].includes(item.kind));
      const signature=JSON.stringify(items);
      if(previous===signature)return;
      previous=signature;
      binding.sync(items.map(item=>describe(item,client)));
    },
    close:()=>binding.close(),
  };
}

function describe(item,client) {
  const batch=item.kind==='question_multi';
  const textOnly=item.kind==='question_input' || (!batch && item.request.kind==='input');
  const request=structuredClone(item.request);
  const originals=batch ? request.questions : [request];
  const questions=originals.map(q=>{
    const {question,header,multiSelect,minSelections,maxSelections,allowCustomInput,
      customInputLabel,customInputPrompt,customInputDefault}=q;
    const options=(q.options || []).map(({label,description,value})=>({label,...(description && {description}),
      ...(value===q.default && {recommended:true})}));
    return {question,header,options,type:textOnly?'text':'select',multiSelect,minSelections,maxSelections,
      allowCustomInput:allowCustomInput!==false,customInputLabel,customInputPrompt,customInputDefault,
      ...(textOnly && {default:q.default})};
  });
  function prepare(answers) {
    if(!Array.isArray(answers) || answers.length!==questions.length)throw Error('请按题目顺序提交或标记跳过。');
    const labels=[],selected=[];
    for(const [i,q] of originals.entries()) {
      const answer=answers[i];
      if(answer===null){labels.push(['已跳过']);continue;}
      if(!answer || !Array.isArray(answer.options) || (answer.text!==undefined && typeof answer.text!=='string'))
        throw Error('回答格式无效。');
      const indexes=answer.options,text=answer.text;
      const hasText=!!text?.trim();
      if(new Set(indexes).size!==indexes.length || indexes.some(n=>!Number.isInteger(n) || !q.options?.[n]))
        throw Error('所选选项无效。');
      if(hasText && !textOnly && q.allowCustomInput===false)throw Error('这道题未开放自填。');
      const count=indexes.length+Number(hasText);
      if(count<(q.multiSelect ? q.minSelections ?? 1 : 1) || count>(q.multiSelect ? q.maxSelections ?? Infinity : 1))
        throw Error('回答数量不符合题目要求。');
      const values=indexes.map(n=>q.options[n].value),names=indexes.map(n=>q.options[n].label);
      if(hasText){values.push({kind:'customInput',value:text});names.push(text);}
      labels.push(names);
      selected.push([q.question,textOnly ? text : q.multiSelect ? values : values[0]]);
    }
    const response=!selected.length ? {kind:'skip'} : batch ? {kind:item.kind,answers:Object.fromEntries(selected)} :
      item.kind==='question_input' ? {kind:item.kind,text:selected[0][1]} : {kind:item.kind,answer:selected[0][1]};
    return {response,summary:redact=>questions.map((q,i)=>
      redact(q.question)+'：'+(labels[i].map(redact).join('、') || '未选择选项')).join('\n')};
  }
  return {id:item.id,createdAt:item.createdAt,expiresAt:item.expiresAt,content:{kind:item.kind,request},questions,prepare,
    respond:(requestId,response)=>client.call('interaction.respond',{requestId,interactionId:item.id,response})};
}
