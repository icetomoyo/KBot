import {join} from 'node:path';
import {KODAX_TOOLS,setAgentConfigHome,resolveToolOutputDir} from '@kodax-ai/kodax/coding';

// One Host serves one profile. This boot-time setting is shared by that profile's Bots.
export function initializeHost(root) {
  setAgentConfigHome(join(root, 'kodax-host'));
  return [resolveToolOutputDir()];
}

const native = {
  skill: ['skill', 'read'],
  bash: ['run_command', 'exec'],
  read: ['read_file', 'read'],
  write: ['write_file', 'write'],
  edit: ['edit_file', 'write'],
  multi_edit: ['multi_edit', 'write'],
  insert_after_anchor: ['insert_after_anchor', 'write'],
  undo: ['undo', 'write'],
  todo_create: ['todo_create', 'internal'],
  todo_update: ['todo_update', 'internal'],
  todo_list: ['todo_list', 'read'],
  todo_get: ['todo_get', 'read'],
  glob: ['list_files', 'read'],
  grep: ['search_files', 'read'],
  web_search: ['web_search', 'read'],
  web_fetch: ['web_fetch', 'read'],
};
export function nativeTools({activeGoal=false,directUser=false}={}) {
  const offered={...native,...(activeGoal && {get_goal:['get_goal','read'],update_goal:['update_goal','internal']}),
    ...(directUser && {ask_user_question:['ask_user_question','internal']})};
  return KODAX_TOOLS.filter((t) => Object.hasOwn(offered, t.name))
    .map((t) => ({
      name: t.name,
      kind: offered[t.name][0],
      effect: offered[t.name][1],
      native: true,
    }));
}
export function shellEnvironment() {
  const set = {};
  const windows = process.platform === 'win32';
  if (windows && process.env.APPDATA?.trim()) set.APPDATA = process.env.APPDATA;
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY']) {
    // Windows environment names are case-insensitive; POSIX clients may read either spelling.
    for (const name of windows ? [key] : [key, key.toLowerCase()]) {
      const value = process.env[name];
      if (value?.trim() && (key === 'NO_PROXY' || !value.includes('@'))) set[name] = value;
    }
  }
  return { inherit: 'none', set };
}
