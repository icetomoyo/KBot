import { homedir } from 'node:os';
import { resolve, join } from 'node:path';
import { workbench } from './core/workbench.mjs';
import { dutyPollMs } from './core/duty-time.mjs';
import { loadEngines } from './engines/registry.mjs';
// The packaged Host reuses Electron's Node runtime. Child tools run in the user's normal environment.
if (process.versions.electron) delete process.env.ELECTRON_RUN_AS_NODE;
const root = resolve(
  process.env.KBOT_WORKBENCH_HOME ||
    join(process.env.LOCALAPPDATA || homedir(), 'KBot', 'workbench')
);
const engines = await loadEngines(root);
const enginePrivatePaths = engines.list().flatMap(adapter => adapter.initializeHost?.(root) || []);
const send = (m) => {
  if (process.connected) process.send(m);
};
const app = workbench({ root, sharedSkillsDir:process.env.KBOT_SHARED_SKILLS_DIR || undefined, engines, enginePrivatePaths, emit: (e) => send({ event: e }) });
await app.ready;
engines.ready.then(() => send({ event: { type:'changed' } }));
const allowed = new Set([
  'goalControl','goalView','teamOverview','changeBranch','openSide','sendSide','stopSide','decideSide',
  'searchMessages','listDeliverables','listChatFiles','botWorkspacePath','validateDelivery','validatedFile',
  'snapshot','sharedSkillsPath','refreshSkills','setReadingSize','setDefaultNewBotMode','usageSummary',
  'dataSummary','exportBackup','exportChat','setCompaction',
  'previewDelivery',
  'messageImage',
  'mentionFiles',
  'imageInputIssue',
  'saveConnection',
  'removeConnection',
  'removeKey',
  'saveBot','listMemories','saveMemory','deleteMemory',
  'createGroup',
  'submit','retryTurn',
  'decide','answerQuestion',
  'stop',
  'removeQueued','resumeQueue','steerQueued',
  'createDuty',
  'updateDuty',
  'toggleDuty',
  'suggestion',
  'longItems','itemPage','diagnostics','setSkillEnabled','setMcpEnabled','setBotCapabilities','listGrants','revokeGrant','mcpTools','saveIntegrations',
  'changeIntegration','installSkill','importMcp',
  'testConnection',
  'setJudge',
  'setDefaultConnection',
  'archiveBot',
  'restoreBot',
  'deleteBot','archivedWorkspaceBytes',
  'updateGroup',
  'deleteGroup',
  'clearChat','markChatRead','saveDraft','setChatPinned','reorderPinnedChats','startNewTopic','compactChat',
  'deleteDuty',
  'runDuty','recoverDuty',
]);
process.on('message', async (m) => {
  try {
    if (m.op === 'wake') {
      await app.tick({ wake: true });
      return;
    }
    if (!allowed.has(m.op)) throw Error('未知操作');
    send({ id: m.id, value: await app[m.op==='snapshot'?'desktopSnapshot':m.op](m.args) });
  } catch (e) {
    send({ id: m.id, error: app.redact(e.message).slice(0, 600)+(e.kodaxCode==='internal' && e.incidentId && !e.message.includes(e.incidentId)?'（事件编号 '+e.incidentId+'）':'') });
  }
});
const timer = setInterval(() => app.tick().catch(() => {}), dutyPollMs);
void app.tick({ wake: true }).catch(() => {});
process.on('disconnect', async () => {
  clearInterval(timer);
  await app.close();
  process.exit(0);
});
