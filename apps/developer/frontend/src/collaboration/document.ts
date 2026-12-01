import * as Y from "yjs";

const highSurrogate = (value: number) => value >= 0xd800 && value <= 0xdbff;
const lowSurrogate = (value: number) => value >= 0xdc00 && value <= 0xdfff;

export function applyLocalCollaborationFiles(document: Y.Doc, files: Record<string, string>): void {
  document.transact(() => {
    const paths = document.getMap<boolean>("paths"), next = new Set(Object.keys(files));
    for (const path of [...paths.keys()]) if (!next.has(path)) paths.delete(path);
    for (const [path, content] of Object.entries(files)) {
      if (paths.get(path) !== true) paths.set(path, true);
      const text = document.getText(`file:${path}`), previous = text.toString();
      if (previous === content) continue;
      let start = 0, oldEnd = previous.length, newEnd = content.length;
      while (start < oldEnd && start < newEnd && previous[start] === content[start]) start++;
      // Y.Text indexes use UTF-16; don't split an unchanged surrogate pair.
      if (start > 0 && highSurrogate(previous.charCodeAt(start - 1)) && lowSurrogate(previous.charCodeAt(start))) start--;
      while (oldEnd > start && newEnd > start && previous[oldEnd - 1] === content[newEnd - 1]) { oldEnd--; newEnd--; }
      if (oldEnd < previous.length && oldEnd > start && highSurrogate(previous.charCodeAt(oldEnd - 1)) && lowSurrogate(previous.charCodeAt(oldEnd))) { oldEnd++; newEnd++; }
      if (oldEnd > start) text.delete(start, oldEnd - start);
      if (newEnd > start) text.insert(start, content.slice(start, newEnd));
    }
  }, "local-ui");
}

export function readCollaborationFiles(document: Y.Doc): Record<string, string> {
  const output: Record<string, string> = {};
  for (const [path, active] of document.getMap<boolean>("paths")) {
    if (active === true) Object.defineProperty(output, path, { value: document.getText(`file:${path}`).toString(), enumerable: true, writable: true, configurable: true });
  }
  return output;
}
