// The SDK normalizes inputTokens across providers to include cache reads and writes.
export function reportUsage(usage, onEvent) {
  if (!usage) return;
  onEvent?.({type:'usage',inputTokens:usage.inputTokens,outputTokens:usage.outputTokens,
    cacheReadTokens:usage.cachedReadTokens ?? 0,cacheWriteTokens:usage.cachedWriteTokens ?? 0});
}
