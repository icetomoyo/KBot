// One-shot results are delivered after the matching visible message has been committed and rendered.
export function workReactions() {
  const outcomes=new Map();
  const lastOutcome=new Map();
  let chat;
  return {
    switchTo(id){if(id!==chat){outcomes.clear();chat=id;}},
    record(e){
      if(e.seq<=(lastOutcome.get(e.chat) ?? 0))return;
      lastOutcome.set(e.chat,e.seq);
      if(e.chat===chat)outcomes.set(e.seq,e);
    },
    render(snapshot,previous,show){
      for(const [seq,e] of outcomes){
        outcomes.delete(seq);
        if(snapshot.busyChats.includes(chat) || snapshot.pending.length || !snapshot.messages.some(m=>m.seq===seq))continue;
        show(e.bot,e.result,seq);
      }
      if(!previous)return;
      for(const d of snapshot.duties){
        if(d.state==='待核对' && previous.duties.some(old=>old.id===d.id && old.state!=='待核对'))show(d.bot,'alerting');
      }
      for(const p of snapshot.pending){
        if(!previous.pending.some(old=>old.id===p.id))show(p.bot,'notifying');
      }
      const goal=snapshot.longGoal,old=previous.longGoal;
      if(goal && old?.id===goal.id && !snapshot.busyChats.includes(chat) && !snapshot.pending.length){
        if(goal.status==='complete' && old.status!=='complete')show(chat,'celebrating');
        else if(old.team?.some(member=>!goal.team?.some(row=>row.id===member.id)))show(chat,'receiving');
      }
    },
  };
}
