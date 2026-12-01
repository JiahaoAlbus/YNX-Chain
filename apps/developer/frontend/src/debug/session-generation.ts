// A delayed health check or socket event belongs only to the start that made it.
export function createDebugGeneration() {
  let generation = 0;
  return {
    begin() { const current = ++generation; return () => current === generation; },
    invalidate() { generation++; },
  };
}
