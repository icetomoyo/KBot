export function formatElapsed(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return seconds + ' 秒';

  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  if (hours >= 24) return parts(Math.floor(hours / 24), '天', hours % 24, '小时');
  if (hours > 0) return parts(hours, '小时', minutes % 60, '分');
  return parts(minutes, '分', seconds % 60, '秒');
}

function parts(value, unit, remainder, smallerUnit) {
  return value + ' ' + unit + (remainder ? ' ' + remainder + ' ' + smallerUnit : '');
}
