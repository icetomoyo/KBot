const fields = ['inputTokens','outputTokens','cacheReadTokens','cacheWriteTokens'];
const totals = fields.map(k => 'COALESCE(SUM(u.' + k + '),0) AS ' + k).join(',');
const dayKey = d => [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
const withRate = row => ({...row,cacheHitRate:row.inputTokens ? row.cacheReadTokens / row.inputTokens : 0});

export function tokenUsage(s, clock, redact) {
  function events(chat, bot, kind, connection) {
    return e => {
      const stamp = Number.isSafeInteger(e.stamp) ? e.stamp : clock();
      if (e.type === 'tool_usage') {
        s.run(`INSERT INTO usage_tools(session,id,day,chat,bot,name,state,result) VALUES(?,?,?,?,?,?,?,?)
          ON CONFLICT(session,id) DO UPDATE SET day=excluded.day,state=excluded.state,result=excluded.result`,
          e.sessionId,e.id,dayKey(new Date(stamp)),chat,bot.id,redact(e.name),e.state,e.result ?? null);
        return;
      }
      if (e.type !== 'usage') return;
      const counts = fields.map(k => Number.isSafeInteger(e[k]) && e[k] >= 0 ? e[k] : 0);
      if (!counts.some(Boolean)) return;
      s.run(`INSERT INTO usage_ledger(stamp,day,chat,bot,provider,model,kind,inputTokens,outputTokens,cacheReadTokens,cacheWriteTokens,hostRequest)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(hostRequest) DO NOTHING`, stamp, dayKey(new Date(stamp)), chat, bot.id,
        redact(String(e.provider || connection?.provider || bot.engine || '')),redact(String(e.model || connection?.model || bot.model || '')),e.kind ?? kind,...counts,e.requestId ?? null);
    };
  }
  function summary({days = 7} = {}) {
    if (![1,7,30].includes(days)) throw Error('请选择今日、近 7 天或近 30 天');
    const today = new Date(clock());
    const day = new Date(today.getFullYear(),today.getMonth(),today.getDate()-days+1);
    const dates = [];
    while (dates.length < days) {
      dates.push(dayKey(day));
      day.setDate(day.getDate()+1);
    }
    const range = ' WHERE u.day BETWEEN ? AND ? ';
    const bounds = [dates[0],dates.at(-1)];
    const rank = ' ORDER BY SUM(u.inputTokens+u.outputTokens) DESC';
    const total = s.one('SELECT '+totals+' FROM usage_ledger u'+range,...bounds);
    const byBot = s.all('SELECT u.bot,COALESCE(b.name,d.name,u.bot) AS name,'+totals+
      ' FROM usage_ledger u LEFT JOIN bots b ON b.id=u.bot LEFT JOIN deleted_bots d ON d.id=u.bot'+range+'GROUP BY u.bot'+rank,...bounds);
    const byModel = s.all('SELECT u.provider,u.model,'+totals+' FROM usage_ledger u'+range+'GROUP BY u.provider,u.model'+rank,...bounds);
    const daily = new Map(s.all('SELECT u.day,'+totals+' FROM usage_ledger u'+range+'GROUP BY u.day',...bounds).map(row=>[row.day,row]));
    const zero = Object.fromEntries(fields.map(k=>[k,0]));
    const byTool=s.all(`SELECT u.name,COUNT(*) AS calls,SUM(CASE WHEN u.result='failed' THEN 1 ELSE 0 END) AS failed
      FROM usage_tools u`+range+'GROUP BY u.name ORDER BY calls DESC,u.name',...bounds);
    return {days,byTool,...withRate(total),byBot:byBot.map(row=>withRate({...row,name:redact(row.name)})),byModel:byModel.map(withRate),
      daily:dates.map(day=>withRate(daily.get(day) || {day,...zero}))};
  }
  return {events,summary};
}
