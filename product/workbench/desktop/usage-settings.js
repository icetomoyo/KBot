import { action, call, esc, selected } from './view-elements.js';

const tokens = value => Number(value ?? 0).toLocaleString('zh-CN');
export function size(bytes) {
  if (bytes < 1024) return bytes + ' B';
  const units=['KiB','MiB','GiB','TiB'];
  let n=bytes/1024, i=0;
  while (n>=1024 && i<units.length-1) { n/=1024; i++; }
  return n.toLocaleString('zh-CN',{maximumFractionDigits:1})+' '+units[i];
}

function table(caption,headings,rows) {
  if (!rows.length) return '<section><h3>'+caption+'</h3><p class="usage-empty">所选日期内暂无用量记录。</p></section>';
  const body=rows.map(values=>'<tr>'+values.map(v=>'<td>'+esc(v)+'</td>').join('')+'</tr>').join('');
  return '<table class="usage-table"><caption>'+caption+'</caption><thead><tr>'+
    headings.map(h=>'<th scope="col">'+h+'</th>').join('')+'</tr></thead><tbody>'+body+'</tbody></table>';
}

function dailyTrend(daily) {
  if (!daily.length) return '';
  const peak=Math.max(1,...daily.map(d=>d.inputTokens+d.outputTokens));
  const bars=daily.map(d=>{
    const n=d.inputTokens+d.outputTokens;
    return '<span title="'+esc(d.day+'　'+tokens(n)+' Token')+'"><i style="height:'+Number(n/peak*100)+'%"></i></span>';
  });
  return '<section class="usage-trend"><h3>每日用量</h3><div class="usage-bars" aria-hidden="true">'+bars.join('')+
    '</div><div class="usage-axis"><span>'+esc(daily[0].day)+'</span>'+
    (daily.length>1?'<span>'+esc(daily.at(-1).day)+'</span>':'')+'</div><details><summary>查看每日明细</summary>'+
    table('每日 Token',['日期','输入','输出'],daily.map(d=>[d.day,tokens(d.inputTokens),tokens(d.outputTokens)]))+'</details></section>';
}

export function drawUsage(body) {
  body.innerHTML='<div class="usage-range" aria-label="统计范围">'+[[1,'今日'],[7,'近 7 天'],[30,'近 30 天']]
    .map(([days,title])=>'<button data-days="'+days+'">'+title+'</button>').join('')+
    '</div><div id="usageReport" aria-busy="true"></div>';
  const range=body.querySelector('.usage-range'), report=body.querySelector('#usageReport');
  let revision=0;
  async function load(days) {
    const request=++revision;
    for(const btn of range.children) btn.setAttribute('aria-pressed',String(Number(btn.dataset.days)===days));
    report.setAttribute('aria-busy','true');
    report.textContent='正在读取用量…';
    try {
      const stats=await call('usageSummary',{days});
      if(request!==revision || !report.isConnected) return;
      const cards=[['输入 Token',tokens(stats.inputTokens)],['输出 Token',tokens(stats.outputTokens)],
        ['缓存读取 Token',tokens(stats.cacheReadTokens)],['缓存命中率',stats.inputTokens && Number.isFinite(stats.cacheHitRate)
          ? stats.cacheHitRate.toLocaleString('zh-CN',{style:'percent',maximumFractionDigits:1}):'—']];
      const ranking=(caption,heading,items,label)=>table(caption,[heading,'输入','输出','缓存读取'],
        items.map(item=>[label(item),tokens(item.inputTokens),tokens(item.outputTokens),tokens(item.cacheReadTokens)]));
      report.innerHTML='<div class="provider-stats">'+cards.map(([label,n])=>'<div><small>'+label+'</small><b>'+n+'</b></div>').join('')+'</div>'+
        dailyTrend(stats.daily)+ranking('按同事','同事',stats.byBot,b=>b.name || b.bot)+
        ranking('按模型','供应商 / 模型',stats.byModel,m=>[m.provider,m.model].filter(Boolean).join(' / ') || '未记录模型')+
        table('按工具',['工具','调用','失败'],stats.byTool.map(t=>[t.name,tokens(t.calls),tokens(t.failed)]));
      report.dataset.days=days;
    } catch(error) {
      if(request===revision) report.textContent=error.message;
    } finally {
      if(request===revision) report.setAttribute('aria-busy','false');
    }
  }
  range.onclick=e=>{const btn=e.target.closest('[data-days]');if(btn) load(Number(btn.dataset.days));};
  load(7);
}

export function drawBackup(body,confirmAction) {
  const panel=document.createElement('section');
  panel.className='backup-settings';
  panel.textContent='正在读取本地数据目录…';
  body.replaceChildren(panel);
  void (async()=>{
    const info=await call('dataSummary');
    if(!panel.isConnected) return;
    panel.innerHTML='<section class="settingrow"><h3>工作台数据</h3><div><p class="backup-path">'+esc(info.root)+'</p>'+
      '<dl><dt>对话数据库</dt><dd>'+size(info.databaseBytes)+'</dd><dt>同事工作区</dt><dd>'+size(info.workspaceBytes)+'</dd></dl>'+
      '<button id="openDataDir" class="soft">打开数据目录</button></div></section>'+
      '<section class="settingrow"><h3>导出备份</h3><div><p>ZIP 包含对话数据库和同事工作区。</p>'+
      '<label class="backup-credentials"><input type="checkbox" id="backupCredentials">包含本机 API 密钥</label>'+
      '<button id="exportBackup" class="soft">导出 ZIP…</button><p class="backup-result" role="status"></p></div></section>'+
      '<details><summary>如何在本机恢复备份</summary><p>先从托盘退出 KBot。将当前数据目录改名留存，再在原位置创建空目录。解压备份，将 workbench.sqlite 和 bots/ 放入新目录。将备份中的 kodax-host/ 和 auth.json 一并放回对应位置，未随备份导出的凭据可在启动后重新填写。使用原来的数据目录路径重新启动 KBot。</p></details>';
    const diagnostics=document.createElement('button');
    diagnostics.textContent='导出脱敏诊断…';diagnostics.className='soft';
    diagnostics.onclick=action(async()=>{const path=await call('exportDiagnostics',{chat:selected});if(path)panel.querySelector('.backup-result').textContent='已导出到 '+path;});
    panel.append(diagnostics);
    const credentials=panel.querySelector('#backupCredentials');
    credentials.disabled=!info.hasCredentials;
    if(!info.hasCredentials) credentials.parentElement.title='本机未保存 API 密钥';
    panel.querySelector('#openDataDir').onclick=action(()=>call('openDataDir'));
    const button=panel.querySelector('#exportBackup'), result=panel.querySelector('.backup-result');
    async function save(includeCredentials) {
      button.disabled=true;
      result.textContent='正在准备备份…';
      try {
        const path=await call('exportBackup',{includeCredentials});
        result.textContent=path?'已导出到 '+path:'已取消导出。';
      } catch(error) {result.textContent=error.message;}
      finally {button.disabled=false;}
    }
    button.onclick=action(()=>credentials.checked
      ? confirmAction('导出含密钥的备份？','备份文件将包含明文 API 密钥和 MCP 凭据，请妥善保管，勿分享给他人。',()=>save(true))
      : save(false));
  })().catch(error=>{panel.textContent=error.message;});
}
