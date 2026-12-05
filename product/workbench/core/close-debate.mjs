// Only the final speaker uses this format. Quotes refer to public messages in
// this discussion; they do not grant access to any private conversation.
export const closingFormat = '最后仅输出 JSON：result 为简短核算与直接依据；agreed 和 disputed 各为数组，每项 {"claim":"一个命题","refs":["3.2","4.1"]}，refs 从标注的各方最新发言中选直接支持该主张的行号。所有辩手均有发言支持才能列共识；有两方就同一问题明确相反才列分歧。pending 是待核事实字符串数组，proposed 是未获回应的建议数组。只列最重要的三点。末轮首次加的条件放 proposed。不要给明确的原始数值另造平行解释。';
export const evidenceLines=body=>body.split(/\r?\n/).map(s=>s.trim()).filter(s=>s && !/^(?:#{1,6}\s|[-|: \t]+$)/.test(s));
export function numberedStatement(seq,body) {
  return evidenceLines(body).map((line,i)=>'【'+seq+'.'+(i+1)+'】 '+line).join('\n');
}

export function closeDebate(raw,statements,members) {
  let data;
  try { data=JSON.parse(raw.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi,'')); } catch {}
  if (!data || typeof data.result!=='string' || !data.result.trim() ||
      !['agreed','disputed','pending','proposed'].every(key=>Array.isArray(data[key])))
    return '本轮发言已保留，收束回复未提供可核对的结论格式，共识尚待确认。';
  const strings=items=>items.filter(s=>typeof s==='string'&&s.trim());
  const agreed=[], disputed=[], proposed=strings(data.proposed);
  const latest=new Map(statements.map(m=>[m.author,m]));
  const publicQuotes=new Map([...latest.values()].map(m=>[m.seq,m]));
  function classify(item, consensus) {
    if(typeof item==='string' && item.trim()) {
      proposed.push(item+'（发言依据待核）');
      return;
    }
    if(typeof item?.claim!=='string' || !item.claim.trim()) return;
    const witnesses=new Map();
    for(const ref of Array.isArray(item.refs)?item.refs:[]) {
      const match=/^(\d+)\.(\d+)$/.exec(String(ref));
      if(!match) continue;
      const msg=publicQuotes.get(Number(match[1]));
      const line=msg && evidenceLines(msg.body)[Number(match[2])-1];
      if(line) witnesses.set(msg.author,msg.name+'「'+(line.length>160?line.slice(0,160)+'…':line)+'」');
    }
    const supported=consensus?members.every(id=>witnesses.has(id)):witnesses.size>=2;
    if(supported) (consensus?agreed:disputed).push(item.claim+'（'+[...witnesses.values()].join('；')+'）');
    else proposed.push(item.claim+'（尚缺各方对这一表述的发言依据）');
  }
  for(const item of data.agreed) classify(item,true);
  for(const item of data.disputed) classify(item,false);
  const section=(title,items,empty)=>'### '+title+'\n\n'+(items.length?items.map(x=>'- '+x).join('\n'):empty);
  return [data.result,section('已确认的共识',agreed,'暂无具备各方发言依据的共识。'),
    section('仍有分歧',disputed,'未发现明确相反的主张。'),
    section('待核事实',strings(data.pending),'无新增待核事实。'),
    ...(proposed.length?[section('建议或待回应',proposed)]:[])].join('\n\n');
}
