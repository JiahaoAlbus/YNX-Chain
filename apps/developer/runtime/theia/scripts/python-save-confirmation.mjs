// Adapt the pinned MIT Python extension at staging time. Keep its original
// bundle beside the derived one and record both hashes.
const original = 'async saveFileIfDirty(e){const t=this.documentManager.textDocuments.filter(t=>t.uri.path===e.path);if(1===t.length&&(t[0].isDirty||t[0].isUntitled))return this.serviceContainer.get(d.IWorkspaceService).save(t[0].uri)}';
const replacement = 'async saveFileIfDirty(e){const t=this.documentManager.textDocuments.filter(t=>t.uri.toString()===e.toString()),n="The Python file could not be confirmed saved. Save it before running.";const r=()=>{try{Promise.resolve(this.applicationShell.showErrorMessage(n)).catch(()=>{})}catch{}};if(t.length>1){r();throw Error(n)}if(1===t.length&&(t[0].isDirty||t[0].isUntitled)){let i;try{i=await this.serviceContainer.get(d.IWorkspaceService).save(t[0].uri)}catch(e){r();throw e}if(!i||typeof i.toString!=="function"||i.toString()!==t[0].uri.toString()||t[0].isDirty||t[0].isUntitled){r();throw Error(n)}return i}}';

export function adaptPythonSaveConfirmation(source) {
  if (typeof source !== 'string' || source.split(original).length !== 2) throw Error('The pinned Python save contract changed; review before staging.');
  return source.replace(original, replacement);
}
