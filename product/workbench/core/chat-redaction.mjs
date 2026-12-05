import MarkdownIt from 'markdown-it';

// Cover quoted local paths with spaces and children of already-masked private directories.
const quotedPath=/(["'\x60])(?:[a-z]:[\\/]|\\\\|\/(?!\/)|file:\/\/|\[本机路径\][\\/])[^\r\n]*?\1/gi;
const webLinks=/(https?:\/\/[^\s<>"'\x60），。；]+)/gi;
const pathStart=/(?:file:\/\/\/?(?:[a-z]:[\\/])?|[a-z]:[\\/]|\\\\|\[本机路径\][\\/]|(?<![a-z0-9_./])\/(?=[^/\s]))/gi;
const pathComponent=/[^\\/\r\n<>:"'\x60]*/y;
const suffix=/\.[a-z0-9]{1,12}(?=[),;\]]*(?:\s|$))(?![ \t]+(?:\(|\[))/i;
const bareFilename=/^\S*(?:[ \t]+(?:\[[^\]]*\]|\([^)]*\)))*/;
const nextClause=/[，。；：、！？（）〔〕]|\s+(?:and\s+then|before\s+you|after\s+you|then|please)\b/i;

function maskLocalPaths(text) {
  let result='',copyFrom=0,root;
  pathStart.lastIndex=0;
  while((root=pathStart.exec(text))){
    let end=pathStart.lastIndex;
    for(;;){
      pathComponent.lastIndex=end;
      const component=pathComponent.exec(text)[0];
      const separator=text[end+component.length];
      // A following slash confirms a directory. Its spaces and punctuation belong to its name.
      if(!/\s$/.test(component) && (separator==='/' || separator==='\\')){
        end+=component.length+1;
        continue;
      }
      // In prose the final component has no following slash. An extension can close a
      // spaced filename, but an extension in the next clause belongs to that clause.
      const clause=component.search(nextClause);
      const leaf=clause<0 ? component : component.slice(0,clause);
      const ext=suffix.exec(leaf);
      end+=ext ? ext.index+ext[0].length : bareFilename.exec(leaf)[0].replace(/[,;.]$/,'').length;
      break;
    }
    result+=text.slice(copyFrom,root.index)+'[本机路径]';
    copyFrom=end;
    pathStart.lastIndex=end;
  }
  return result+text.slice(copyFrom);
}

const {unescapeAll}=new MarkdownIt('zero').utils;
const queryTokens=/&#(?:x[\da-f]+|[0-9]+);?|&[a-z][\da-z]*;|\\[?&#=]|[?&#=]/gi;
const sensitiveParam=/^(?:(?:x-amz|x-goog)-(?:signature|credential|security-token)|awsaccesskeyid|signature|sig|secret|key|token|password|api[_-]?key|(?:access|refresh)[_-]?token|client[_-]?secret)$/i;
function markupText(source) {
  // HTML attributes also accept numeric references without the CommonMark terminator.
  return unescapeAll(source.replace(/&#(x[\da-f]+|[0-9]+);?/gi,'&#$1;'));
}
function redactLink(raw) {
  // Match decoded query names, but edit the original source so HTML and Markdown
  // escapes (including those outside the sensitive value) keep their meaning.
  const link=raw.replace(/^(https?:\/\/)[^/?#]*@/i,'$1');
  let inQuery=false,start=-1,valueStart=-1,copyFrom=0,result='';
  function finish(end) {
    if(valueStart>=0) {
      result+=link.slice(copyFrom,valueStart)+'[已隐藏]';
      copyFrom=end;
    }
    valueStart=-1;
  }
  for(const match of link.matchAll(queryTokens)){
    const delimiter=markupText(match[0]),next=match.index+match[0].length;
    if(delimiter==='#' || delimiter==='&' && inQuery || delimiter==='?' && !inQuery){
      inQuery=true;
      finish(match.index);
      start=next;
    } else if(delimiter==='=' && start>=0) {
      const name=markupText(link.slice(start,match.index));
      if(sensitiveParam.test(new URLSearchParams('name='+name).get('name')))valueStart=next;
      start=-1;
    }
  }
  // Leave the closing delimiter of a Markdown link outside the replaced value.
  const closing=link.match(/\)+$/)?.[0].length ?? 0;
  finish(link.length-closing);
  return result+link.slice(copyFrom);
}

export function chatRedactor(redact,privatePaths) {
  function safeText(text) {
    let safe=redact(text)
      .replace(/\b(Bearer|Basic)\s+[^\s,;]+/gi,'$1 [已隐藏]')
      .replace(/\b(?:sk-[\w-]{12,}|gh[pousr]_[\w-]{12,}|github_pat_[\w-]{12,})\b/g,'[已隐藏]')
      .replace(/(\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|password|client[_-]?secret)\s*["']?\s*[:=]\s*)("(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\s"',;&}），。；、〕]+)/gi,
        (_match,key,value)=>key+(/^["']/.test(value)?value[0]+'[已隐藏]'+value[0]:'[已隐藏]'));
    for(const path of privatePaths) safe=safe.replaceAll(path,'[本机路径]').replaceAll(path.replaceAll('\\','/'),'[本机路径]');
    return safe.replace(webLinks,redactLink);
  }
  function displayText(text) {
    return safeText(text).replace(quotedPath,(_path,quote)=>quote+'[本机路径]'+quote)
      .split(webLinks).map((part,index)=>index%2 ? part : maskLocalPaths(part)).join('');
  }
  return {safeText,displayText};
}
