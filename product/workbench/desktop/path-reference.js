export function pathReference({call, loadPaths}) {
  const panel = document.getElementById('pathReference');
  const field = document.getElementById('referencePath');
  const error = document.getElementById('pathError');
  const browse = document.getElementById('pathBrowse');
  const apply = document.getElementById('pathApply');
  const plain = document.getElementById('pathText');
  let session, revision = 0;

  function close() {
    if (panel.matches(':popover-open')) panel.hidePopover();
  }
  const observer = new MutationObserver(() => {
    if (session && !session.button.isConnected) close();
  });
  panel.addEventListener('beforetoggle', e => {
    if (e.newState !== 'closed') return;
    observer.disconnect();
    session?.button.setAttribute('aria-expanded','false');
    session = null;
  });
  function open(button, ref, replace) {
    close();
    session = {button, ref, replace};
    button.setAttribute('aria-expanded','true');
    field.readOnly = !replace;
    field.value = ref.value;
    error.textContent = '';
    browse.hidden = plain.hidden = !replace;
    apply.disabled = false;
    apply.textContent = replace ? '应用' : '复制路径';
    document.getElementById('pathCaption').textContent = ref.kind === 'folder' ? '文件夹路径' : '文件路径';
    panel.showPopover({source:button});
    observer.observe(button.closest('#input, #thread'), {childList:true, subtree:true});
    field.focus();
    if (replace) field.setSelectionRange(field.value.length, field.value.length);
    else field.select();
  }
  field.oninput = () => {
    revision++;
    error.textContent = '';
    apply.disabled = false;
  };
  async function run(operation) {
    const current = session, version = ++revision;
    const valid = () => current === session && version === revision && current.button.isConnected;
    try { await operation(current, valid); }
    catch (e) {
      if (valid()) error.textContent = /ENOENT|ENOTDIR/.test(e.message) ? '找不到这个路径，请检查后重试。'
        : /EACCES|EPERM/.test(e.message) ? '没有权限读取这个路径。' : e.message;
    }
    finally { if (valid()) apply.disabled = false; }
  }
  browse.onclick = () => run(async ({ref}, valid) => {
    const selection = ref.kind === 'folder' ? (await call('pickFolder',ref.value))[0] : await call('pickFile',ref.value);
    if (valid() && selection) {
      field.value = selection;
      field.oninput();
      field.focus();
    }
  });
  function finish(replace, value) {
    close();
    replace(value);
  }
  apply.onclick = () => run(async ({replace}, valid) => {
    if (!replace) {
      await navigator.clipboard.writeText(field.value);
      if (valid()) close();
      return;
    }
    apply.disabled = true;
    const path = field.value.trim().replace(/^"(.*)"$/, '$1');
    const [ref] = await loadPaths([path]);
    if (valid()) finish(replace, ref);
  });
  plain.onclick = () => finish(session.replace, field.value);
  panel.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      const button = session.button;
      close();
      button.focus();
    } else if (e.key === 'Enter' && e.target === field) {
      e.preventDefault();
      apply.click();
    }
  });
  return {open,close};
}
