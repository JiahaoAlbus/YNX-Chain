type EditableProject = { id: string; revision: number; files: Record<string, string> };

export function applyEditorContent<T extends EditableProject>(project: T, projectId: string, path: string, content: string): T {
  if (project.id !== projectId || !Object.hasOwn(project.files, path) || project.files[path] === content) return project;
  return { ...project, revision: project.revision + 1, files: { ...project.files, [path]: content } };
}

export function savedWorkspaceIsCurrent(savedProjectId: string, savedKey: string, currentProjectId: string, currentKey: string): boolean {
  return savedProjectId === currentProjectId && savedKey === currentKey;
}
