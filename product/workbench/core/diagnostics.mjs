// Provider errors and log messages can include conversation text. Export typed operational fields.
const counts=new Set(['at','startedAt','endedAt','updatedAt','revision','requestCount','requestsWithoutUsage',
  'physicalRequestCount','operationCount','inputTokens','outputTokens','totalTokens','cacheReadTokens','cacheWriteTokens',
  'contextWindow','usedTokens','availableTokens','tokensBefore','tokensAfter','usedRatio']);
const labels=new Set(['level','code','incidentId','phase','state','status','result','operation','coverage','kind','name']);
const branches=new Set(['logs','session','run','failure','failureDetail','stats','tools','usage','contexts','data','stop']);
export function redactDiagnostics(value,redact){
  function project(record){
    const result={};
    for(const [key,v] of Object.entries(record || {})){
      if(counts.has(key) && Number.isFinite(v))result[key]=v;
      if(labels.has(key) && typeof v==='string' && /^[a-z0-9_.:-]{1,128}$/i.test(v))result[key]=redact(v);
      if(branches.has(key) && v && typeof v==='object')result[key]=Array.isArray(v)?v.map(project):project(v);
    }
    return result;
  }
  return project(value);
}
