const instruction = '为当前群选择适合发言的成员并判断用户要求。仅输出 JSON {"members":["成员ID"],"discussion":true,"noTools":false,"after":[],"execution":"parallel","debateRounds":1,"synthesize":false,"synthesizer":null}。fixed 是用户点名的成员，默认全部发言。仅当用户明确只让一人评审另一人已有的材料时，members 可只选评审人。介绍已有成果、核对其中事实或交流意见用 discussion=true，可读本群可见交付。明确委托执行新工作用 false。只有用户明确要求先别开工、只聊天或不用工具才用 noTools=true。注意否定句、引文和转折。无依赖的多视角评审、头脑风暴、各自报进度用 parallel；要求依次、轮流、结合前人意见补充、有先后依赖或多轮辩论用 sequential。独立意见的 after 为空；如果 B 必须看到 A 的结果才可执行，用 after:[["B的ID","A的ID"]]。根据职责和图片能力选人，通知可无人回应。根据最新用户请求决定轮数：普通问答、分别发言、只介绍成果默认 1。用户明确要多位同事来回辩论、彼此反驳或在讨论中寻求共识时，选相关各方，debateRounds 用 2 或 3。不要因历史上要求过辩论而自动沿用。评审意见、协作交付或开放决策需要收敛时 synthesize=true；各报状态、自我介绍或明确拒绝总结用 false。synthesizer 仅填用户明确指定的收口人 ID，否则为 null（群主）。';

// Require agreement between the current request and the router before dropping a mention.
function exclusiveReview(address, roster, fixed, proposed) {
  if (fixed.length!==2 || proposed.length!==1 || !fixed.includes(proposed[0])) return false;
  const phrases=address.split(/[@＠]/u).map(part=>part.trim());
  if (phrases.length!==3 || !/^(?:请\s*)?(?:只让|只请|仅让|仅请|仅由)$/u.test(phrases[0])) return false;
  const speaker=roster.find(b=>b.id===proposed[0]);
  const reference=roster.find(b=>fixed.includes(b.id) && b.id!==proposed[0]);
  if (!speaker || !reference || speaker.name===reference.name ||
      !phrases[1].startsWith(speaker.name) || !phrases[2].startsWith(reference.name)) return false;
  const action=phrases[1].slice(speaker.name.length).trim();
  const material=phrases[2].slice(reference.name.length).trim();
  return /^(?:来|负责)?(?:评审|审阅|审核|复核|点评|检查)$/u.test(action) &&
    /^(?:(?:昨天|今天|刚刚|之前|上次)?(?:写|提交|起草|提供|整理|发布|完成))?的(?:方案|报告|文档|草案|设计|提案|代码|计划|稿件)[。.!！]?$/u.test(material);
}

// groupPlan supplies a topological order, so every prerequisite already has a wave.
export function speakingWaves(members, after, execution, rounds) {
  const waves = [], levels = new Map();
  for (let round = 1; round <= rounds; round++) {
    for (const member of members) {
      const level = execution === 'sequential' || rounds > 1 ? waves.length :
        Math.max(0, ...after.filter(([who]) => who === member.id).map(([,prior]) => levels.get(prior) + 1));
      levels.set(member.id, level);
      (waves[level] ??= []).push({bot:member.id, role:'speaker', round, wave:level+1, status:'pending'});
    }
  }
  return waves;
}

export async function groupPlan({fixed, roster, address, allowExclusive=false, hasImages, messages, classify}) {
  let statement = address.replace(/[@＠]所有人/gu,'').trim();
  for (const {name} of roster) statement = statement.replaceAll('@'+name,'').replaceAll('＠'+name,'');
  statement = statement.trim();
  // A standalone pause clause has no action to classify. Compound, quoted and
  // negated requests still go through the same semantic decision for all entry points.
  const paused = /^\s*(?:先别开工|先不开工|只讨论|先讨论|只聊聊|不要调用工具)[。！!\s]*$/u.test(statement);
  if (fixed.length && paused) return {members:fixed,discussion:true,noTools:true,after:[],execution:'parallel',debateRounds:1,synthesize:false,synthesizer:null};
  const raw = await classify(instruction+' 请群外专员办事时，选一位群内同事负责派单，discussion=false。如果用户明确要求不回复，返回空 members、notificationOnly=true 和 silenceQuote（用户表达无需答复的原话）。',
    JSON.stringify({roster,fixed,hasImages,address,messages:messages.slice(-6)}));
  for (const match of String(raw).matchAll(/\{[^{}]*\}/g)) {
    let plan;
    try { plan = JSON.parse(match[0]); } catch { continue; }
    if (!Array.isArray(plan.members) || typeof plan.discussion !== 'boolean' ||
        (plan.noTools !== undefined && typeof plan.noTools !== 'boolean')) continue;
    const exclusive=allowExclusive && exclusiveReview(address,roster,fixed,plan.members);
    const members = [...new Set(fixed.length && !exclusive ? fixed : plan.members)];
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
    const execution = plan.execution ?? (after.length ? 'sequential' : 'parallel');
    if (!['parallel','sequential'].includes(execution)) return null;
    const synthesizer = plan.synthesizer ?? null;
    if (synthesizer!==null && !roster.some(person=>person.id===synthesizer)) return null;
    return {execution,synthesize:plan.synthesize===true,synthesizer,members:ordered,discussion:plan.discussion,noTools:paused || plan.noTools===true,after,debateRounds};
  }
  return null;
}
