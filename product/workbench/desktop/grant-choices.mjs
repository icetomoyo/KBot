export function grantChoices(request) {
  return (request.grantSuggestions || []).map(({kind,label,id})=>({
    text:(kind==='session'?'本会话允许':'永久允许')+' · '+label,
    suggestionId:id,
  }));
}
