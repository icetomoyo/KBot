// A few OpenAI-compatible endpoints occasionally emit their native DSML envelope
// in content instead of tool_calls. Recognise it before streaming its arguments.
const starts = ['<｜｜DSML｜｜', '<||DSML||'];
export function replyText(emit) {
  let prefix = '', lineStart = true, fence = '', malformed = false;
  function line(part, end) {
    if (!lineStart) return part;
    prefix += part;
    const start = prefix.trimStart();
    const marker = /^(`{3,}|~{3,})/.exec(start)?.[1];
    if (!fence && starts.some(tag => start.startsWith(tag))) {
      malformed = true;
      prefix = '';
      return '';
    }
    // Hold ambiguous prefixes across deltas, including a Markdown fence split
    // across packets. Quoted/fenced protocol examples remain ordinary text.
    if (!end && (starts.some(tag=>tag.startsWith(start)) || /^[`~]+$/.test(start))) return '';
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence)) fence = '';
    }
    const ready = prefix;
    prefix = '';
    lineStart = false;
    return ready;
  }
  return {
    get malformed() { return malformed; },
    push(text) {
      if (malformed) return;
      let ready = '';
      const parts = text.split('\n');
      for (const [i,part] of parts.entries()) {
        const end = i < parts.length-1;
        ready += line(part,end);
        if (malformed) break;
        if (end) { ready += '\n'; lineStart = true; }
      }
      if (ready) emit(ready);
    },
    finish() { if (!malformed && prefix) emit(prefix); prefix = ''; },
  };
}

export function containsToolEnvelope(text) {
  if (!text.includes('DSML')) return false;
  const check = replyText(()=>{});
  check.push(text);
  return check.malformed;
}
