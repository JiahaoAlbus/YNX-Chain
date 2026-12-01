// Requests are invalidated whenever execution resumes or another frame is selected.
export function createDebugInspection() {
  const requests = new Set<number>();
  return {
    reset() { requests.clear(); },
    track(id: number) { requests.add(id); },
    accept(id: unknown) {
      if (typeof id !== 'number' || !requests.has(id)) return false;
      requests.delete(id); return true;
    },
  };
}

export function createVariableRequests() {
  const requests = new Map<number, { reference: number | null; offset: number; scopeReference?: number }>(), pending = new Set<number>();
  return {
    reset() { requests.clear(); pending.clear(); },
    hasPending(reference: number) { return pending.has(reference); },
    track(id: number, reference: number | null, offset = 0, scopeReference?: number) { requests.set(id, { reference, offset, ...(scopeReference === undefined ? {} : { scopeReference }) }); if (reference !== null) pending.add(reference); },
    take(id: number) { const item = requests.get(id); requests.delete(id); if (item?.reference != null) pending.delete(item.reference); return item; },
  };
}

export function releaseFailedVariableRequest(id: unknown, requests: ReturnType<typeof createVariableRequests>, scopePending: Set<number>) {
  if (typeof id !== 'number') return;
  const item = requests.take(id);
  if (item?.reference === null && item.scopeReference !== undefined) scopePending.delete(item.scopeReference);
}

// DAP advertises paging on the client; the adapter supplies per-reference
// child counts when that specific scope or variable supports paged retrieval.
export function hasVariablePagingCounts(value: { namedVariables?: unknown; indexedVariables?: unknown }): boolean {
  return [value.namedVariables, value.indexedVariables].some(count => typeof count === 'number' && Number.isSafeInteger(count) && count >= 0);
}

export function variableRequestArguments(reference: number, paged: boolean, offset: number) {
  return paged ? { variablesReference: reference, start: offset, count: 200 } : { variablesReference: reference };
}
