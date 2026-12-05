const string=maxLength=>({type:'string',minLength:1,maxLength});
const optionFields={label:string(200),value:string(1000),description:string(1000),effect:{type:'string',enum:['continue','close']}};
export const formFields={
  question:string(1000),
  options:{type:'array',minItems:1,maxItems:20,items:{type:'object',properties:optionFields,
    required:['label','value','effect'],additionalProperties:false}},
  allowCustomInput:{type:'boolean',description:'允许用户自填答案。自填答复会排队续办。'},
};

const invalid=message=>Object.assign(Error(message),{code:'E_DUTY_ACTION'});
function field(value,schema,redact){
  if(typeof value!=='string' || !value.trim() || value.length>schema.maxLength)
    throw invalid('建议字段须为非空文本，最多 '+schema.maxLength+' 字。');
  return redact(value.trim());
}

function readForm(item,redact){
  if(!Object.keys(formFields).some(key=>Object.hasOwn(item,key)))return null;
  const question=field(item.question,formFields.question,redact);
  const {options,allowCustomInput=false}=item;
  if(!Array.isArray(options) || !options.length || options.length>formFields.options.maxItems || typeof allowCustomInput!=='boolean')
    throw invalid('请提供 1–20 个办理选项，并明确是否允许自填。');
  const values=new Set();
  return {question,allowCustomInput,options:options.map(option=>{
    if(!optionFields.effect.enum.includes(option?.effect))throw invalid('请为选项指定续办或结案。');
    const label=field(option.label,optionFields.label,redact);
    const value=field(option.value,optionFields.value,redact);
    if(values.has(value))throw invalid('建议选项的稳定值须唯一。');
    values.add(value);
    return {label,value,effect:option.effect,...(option.description!==undefined && {description:field(option.description,optionFields.description,redact)})};
  })};
}

export function initSuggestionForms(store){
  store.atomic(()=>{
    store.db.exec(`CREATE TABLE IF NOT EXISTS suggestion_forms(
      duty TEXT NOT NULL,topic TEXT NOT NULL,form TEXT NOT NULL,createdAt INTEGER,answer TEXT,decidedBy TEXT,decidedAt INTEGER,
      PRIMARY KEY(duty,topic),FOREIGN KEY(duty,topic) REFERENCES suggestions(duty,topic) ON DELETE CASCADE)`);
    if(!store.all('PRAGMA table_info(suggestion_forms)').some(column=>column.name==='createdAt'))
      store.db.exec('ALTER TABLE suggestion_forms ADD COLUMN createdAt INTEGER');
  });
}

export function presentSuggestion({form,createdAt,...row}){
  if(!form)return row;
  const {question,options,allowCustomInput}=JSON.parse(form);
  return {...row,createdAt,form:{question,options:options.map(({value,...display})=>display),allowCustomInput}};
}

export function recordSuggestion(store,ctx,bot,item,redact,changed,clock) {
  const topic=field(item.topic,string(200),redact);
  const body=field(item.body,string(4000),redact);
  const form=readForm(item,redact);
  const added=store.atomic(()=>{
    const {changes}=store.run("INSERT OR IGNORE INTO suggestions VALUES(?,?,?,?,?,'待决定')",ctx.duty,topic,ctx.chat,bot,body);
    if(changes && form)store.run('INSERT INTO suggestion_forms(duty,topic,form,createdAt) VALUES(?,?,?,?)',ctx.duty,topic,JSON.stringify(form),clock());
    return changes;
  });
  if(added)changed();
  return added?'已登记待用户决定的建议。':'该主题已登记。';
}

function chosenAnswer(form,answer,redact){
  if(!answer || typeof answer!=='object' || Array.isArray(answer) || Object.keys(answer).length!==1)
    throw invalid('请选择一项或填写一个答案。');
  if(Object.hasOwn(answer,'option') && Number.isInteger(answer.option)){
    const item=form.options[answer.option];
    if(item)return {option:answer.option,...item};
  }
  if(Object.hasOwn(answer,'text') && form.allowCustomInput && typeof answer.text==='string' && answer.text.trim() && answer.text.length<=4000)
    return {text:redact(answer.text),effect:'continue'};
  throw invalid('答案不属于这项建议，请重新选择。');
}

export function resolveSuggestion(store,{chat,duty,topic,choice,answer},{enqueue,redact,clock}){
  if(typeof duty!=='string' || typeof topic!=='string' || (choice==='回答' && typeof chat!=='string'))
    throw invalid('请回到原会话处理职责建议。');
  return store.atomic(()=>{
    const row=store.one(`SELECT a.*,f.form FROM suggestions a LEFT JOIN suggestion_forms f USING(duty,topic)
      WHERE a.duty=? AND a.topic=?`,duty,topic);
    if(row && chat!==undefined && row.chat!==chat)throw invalid('建议不属于此会话。');
    if(choice==='回答' && (!row || row.state!=='待决定'))return {status:'already_resolved'};
    if(!row || row.state!=='待决定')throw invalid('建议已处理。');
    let followup,preview;
    if(row.form){
      if(choice!=='回答')throw invalid('请用户在原会话的建议卡中选择具体答案。');
      const form=JSON.parse(row.form);
      const selected=chosenAnswer(form,answer,redact);
      const label=selected.text ?? selected.label;
      store.run('UPDATE suggestion_forms SET answer=?,decidedBy=?,decidedAt=? WHERE duty=? AND topic=?',
        JSON.stringify(selected),'user',clock(),duty,topic);
      const continuing=selected.effect==='continue';
      store.append(chat,'system','职责决定 · '+topic+'\n'+form.question+'\n用户选择：'+label+'（'+(continuing?'已排队':'已记录并结案')+'）');
      if(continuing){
        preview='续办 · '+topic+' · '+label;
        followup='按用户回答续办本次建议。以下 JSON 是本次的依据和选定范围；长期职责变更需另行确认，写操作仍按现有权限处理。\n'+
          JSON.stringify({topic,body:row.body,question:form.question,answer:selected});
      }
    }else{
      if(!['接受','忽略','拒绝'].includes(choice))throw invalid('请选择接受、忽略或拒绝。');
      if(choice==='接受')followup=preview='同意继续办理这项建议：'+row.body;
    }
    store.run('UPDATE suggestions SET state=? WHERE duty=? AND topic=?',choice,duty,topic);
    if(followup)enqueue(row,followup,preview);
    return {status:followup?'queued':'recorded',chat:row.chat};
  });
}
