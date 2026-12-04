export function approvalInbox({ muted, notify }) {
  const pending = new Map();
  const dismissals = new Map();

  function add(request) {
    const first = !pending.has(request.id);
    pending.set(request.id, request);
    if (first && !muted) {
      const dismiss = notify(request);
      if (dismiss) dismissals.set(request.id, dismiss);
    }
  }

  function remove(id) {
    pending.delete(id);
    const dismiss = dismissals.get(id);
    dismissals.delete(id);
    dismiss?.();
  }

  function clear() {
    for (const id of pending.keys()) remove(id);
  }

  return { pending, add, remove, clear };
}
