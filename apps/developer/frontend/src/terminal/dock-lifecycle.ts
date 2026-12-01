type Context = { projectId: string; runtimeId?: string };

export function retainTerminalDock(active: boolean, owner: Context | undefined, current: Context, blocked: boolean): boolean {
  return active && !blocked && owner?.projectId === current.projectId && owner.runtimeId === current.runtimeId;
}
