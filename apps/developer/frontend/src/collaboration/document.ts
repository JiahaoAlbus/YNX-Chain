import * as Y from "yjs";

export function readCollaborationFiles(document: Y.Doc): Record<string, string> {
  const output: Record<string, string> = {};
  for (const [path, active] of document.getMap<boolean>("paths")) {
    if (active === true) Object.defineProperty(output, path, { value: document.getText(`file:${path}`).toString(), enumerable: true, writable: true, configurable: true });
  }
  return output;
}
