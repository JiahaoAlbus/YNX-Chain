// A delayed health check or socket event belongs only to the start that made it.
export function createDebugGeneration() {
  let generation = 0;
  return {
    begin() { const current = ++generation; return () => current === generation; },
    invalidate() { generation++; },
  };
}

export function debugStartTimedOut(hasSocket: boolean, invalidate: () => void): string {
  if (!hasSocket) {
    invalidate();
    return 'Debug startup timed out before a session was opened. You can retry.';
  }
  return 'Debug startup timed out. Stop the original session and wait for cleanup before retrying.';
}
