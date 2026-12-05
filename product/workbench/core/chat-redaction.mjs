// Cover quoted local paths with spaces and children of already-masked private directories.
const quotedPath=/(["'\x60])(?:[a-z]:[\\/]|\\\\|\/(?!\/)|file:\/\/|\[本机路径\][\\/])[^\r\n]*?\1/gi;
const webLinks=/(https?:\/\/[^\s<>"'\x60），。；]+)/gi;
const pathStart=/(?:file:\/\/\/?(?:[a-z]:[\\/])?|[a-z]:[\\/]|\\\\|\[本机路径\][\\/]|(?<![a-z0-9_./])\/(?=[^/\s]))/i;
const pathWord=/[^\s\\/<>:"'\x60[\]），。；：、,;〔〕]+/;
// An unquoted space belongs to the path when a later separator or filename extension
// completes that component. An extensionless final component stops at whitespace.
const directory=new RegExp('(?:'+pathWord.source+'(?:[ \\t]+'+pathWord.source+')*[\\\\/])*');
const filename=/[^\r\n\\/<>:"'\x60[\]），。；：、,;〔〕]*?\.[a-z0-9]{1,12}(?=$|[\s)\]），。；：、,;〕])/;
const localPath=new RegExp(pathStart.source+directory.source+'(?:'+filename.source+'|'+pathWord.source+'|)','gi');

export function chatRedactor(redact,privatePaths) {
  function safeText(text) {
    let safe=redact(text)
      .replace(/\b(Bearer|Basic)\s+[^\s,;]+/gi,'$1 [已隐藏]')
      .replace(/\b(?:sk-[\w-]{12,}|gh[pousr]_[\w-]{12,}|github_pat_[\w-]{12,})\b/g,'[已隐藏]')
      .replace(/(\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|password|client[_-]?secret)\s*["']?\s*[:=]\s*)("(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\s"',;&}），。；、〕]+)/gi,
        (_match,key,value)=>key+(/^["']/.test(value)?value[0]+'[已隐藏]'+value[0]:'[已隐藏]'));
    for(const path of privatePaths) safe=safe.replaceAll(path,'[本机路径]').replaceAll(path.replaceAll('\\','/'),'[本机路径]');
    return safe.replace(webLinks,link=>link.replace(/^(https?:\/\/)[^/?#]*@/i,'$1')
      .replace(/([?&#](?:(?:x-amz|x-goog)-(?:signature|credential|security-token)|awsaccesskeyid|signature|sig|secret|key)=)[^&#)\s]*/gi,'$1[已隐藏]'));
  }
  function displayText(text) {
    return safeText(text).replace(quotedPath,(_path,quote)=>quote+'[本机路径]'+quote)
      .split(webLinks).map((part,index)=>index%2 ? part : part.replace(localPath,'[本机路径]')).join('');
  }
  return {safeText,displayText};
}
