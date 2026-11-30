// A request belongs to the editor snapshot that started it. Cancellation
// suppresses its eventual result without pretending to cancel the server.
export function sameDiagnosticText(model: string, source: string): boolean {
  return model.replace(/\r\n|\r/g, '\n') === source.replace(/\r\n|\r/g, '\n');
}

export function requestCurrentDiagnostics<T>(request: () => Promise<T>, current: () => boolean, publish: (value: T) => void): () => void {
  let active = true;
  void Promise.resolve().then(async () => {
    if (!active || !current()) return;
    const value = await request();
    if (active && current()) publish(value);
  }).catch(() => {
    // Failure is not evidence of an empty diagnostic list. Preserve the last
    // confirmed results until a current request succeeds or the file changes.
  });
  return () => { active = false; };
}
