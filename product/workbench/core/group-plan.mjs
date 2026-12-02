const instruction = '为当前群选择适合发言的成员并判断用户要求。仅输出 JSON {"members":["成员ID"],"discussion":true,"noTools":false,"after":[],"debateRounds":1}。已有 fixed 时发言人由用户指定。介绍已有成果、核对其中事实或交流意见用 discussion=true，可读本群可见交付。明确委托执行新工作用 false。只有用户明确要求先别开工、只聊天或不用工具才用 noTools=true。注意否定句、引文和转折。独立意见的 after 为空；如果 B 必须看到 A 的结果才可执行，用 after:[["B的ID","A的ID"]]。根据职责和图片能力选人，通知可无人回应。根据最新用户请求决定轮数：普通问答、分别发言、只介绍成果默认 1。用户明确要多位同事来回辩论、彼此反驳或在讨论中寻求共识时，选相关各方，debateRounds 用 2 或 3。不要因历史上要求过辩论而自动沿用。';

export async function groupPlan({fixed, roster, address, hasImages, messages, classify}) {
  let statement = address.trim();
  for (const {name} of roster) statement = statement.replaceAll('@'+name,'').replaceAll('＠'+name,'');
  statement = statement.trim();
  // A standalone pause clause has no action to classify. Compound, quoted and
  // negated requests still go through the same semantic decision for all entry points.
  const paused = /^\s*(?:先别开工|先不开工|只讨论|先讨论|只聊聊|不要调用工具)[。！!\s]*$/u.test(statement);
  if (fixed.length && paused) return {members:fixed,discussion:true,noTools:true,after:[],debateRounds:1};
  const raw = await classify(instruction+' 请群外专员办事时，选一位群内同事负责派单，discussion=false。如果用户明确要求不回复，返回空 members、notificationOnly=true 和 silenceQuote（用户表达无需答复的原话）。',
    JSON.stringify({roster,fixed,hasImages,address,messages:messages.slice(-6)}));
  for (const match of String(raw).matchAll(/\{[^{}]*\}/g)) {
    let plan;
    try { plan = JSON.parse(match[0]); } catch { continue; }
    if (!Array.isArray(plan.members) || typeof plan.discussion !== 'boolean' ||
        (plan.noTools !== undefined && typeof plan.noTools !== 'boolean')) continue;
    const members = [...new Set(fixed.length ? fixed : plan.members)];
    const silent=plan.notificationOnly===true && plan.discussion && typeof plan.silenceQuote==='string' &&
      !!plan.silenceQuote.trim() && address.includes(plan.silenceQuote);
    if(!members.length && !silent) {
      if(roster.length!==1) return null;
      members.push(roster[0].id);
    }
    if (members.some(id=>!roster.some(person=>person.id===id))) return null;
    const after = plan.after ?? [];
    if (!Array.isArray(after) || after.some(pair=>!Array.isArray(pair) || pair.length!==2 ||
        pair.some(id=>!members.includes(id)))) return null;
    const ordered = [];
    while (ordered.length < members.length) {
      const next = members.find(id=>!ordered.includes(id) &&
        after.every(([who, prior])=>who!==id || ordered.includes(prior)));
      if (!next) return null;
      ordered.push(next);
    }
    const debateRounds = plan.discussion && !paused && ordered.length>1 && Number.isInteger(plan.debateRounds)
      ? Math.max(1,Math.min(3,plan.debateRounds)) : 1;
    return {members:ordered,discussion:plan.discussion,noTools:paused || plan.noTools===true,after,debateRounds};
  }
  return null;
}
