// One-shot results are delivered after the matching visible message has been committed and rendered.
export function workReactions() {
  const outcomes=new Map();
  const recentIds=new Set();
  let chat,completedGoal;
  return {
    switchTo(id){if(id!==chat){outcomes.clear();completedGoal=undefined;chat=id;}},
    record(e){
      if(recentIds.has(e.seq))return;
      recentIds.add(e.seq);
      if(recentIds.size>256)recentIds.delete(recentIds.values().next().value);
      if(e.chat===chat)outcomes.set(e.seq,e);
    },
    render(snapshot,previous,show){
      for(const [seq,e] of outcomes){
        if(snapshot.live?.some(run=>run.turnId===e.turnId))continue;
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
      if(goal?.id!==completedGoal || goal?.status!=='complete')completedGoal=undefined;
      if(goal && old?.id===goal.id && goal.status==='complete' && old.status!=='complete')completedGoal=goal.id;
      if(completedGoal && !snapshot.busyChats.includes(chat) && !snapshot.pending.length){
        show(chat,'celebrating');completedGoal=undefined;
      }
    },
  };
}
