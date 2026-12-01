export function debugResponseFailure(message: { type?: unknown; command?: unknown; success?: unknown; message?: unknown }): string | undefined {
  if (message.type !== 'response' || message.success !== false) return undefined;
  const command = typeof message.command === 'string' && message.command ? message.command : 'request';
  const detail = typeof message.message === 'string' && message.message ? `: ${message.message}` : '.';
  return `Debug ${command} failed${detail}`;
}

// A stopped event may arrive before the configurationDone response. Do not
// overwrite a newer pause, failure, or termination with that older response.
export function debugConfigurationComplete<T extends string>(state: T): T | 'running' {
  return state === 'connecting' ? 'running' : state;
}

export function appendDebugLog(current: string, incoming: string, limit = 131072): string {
  const marker = '\n… earlier debug output truncated …\n';
  if (limit < marker.length + 2) throw Error('Debug log limit is too small.');
  if (current.length + incoming.length <= limit) return current + incoming;
  const prefixLength = Math.floor((limit - marker.length) / 2), tailLength = limit - marker.length - prefixLength;
  const markerAt = current.length === limit && current.slice(prefixLength, prefixLength + marker.length) === marker ? prefixLength : -1;
  const combined = current + incoming;
  const prefix = markerAt >= 0 ? current.slice(0, markerAt) : combined.slice(0, prefixLength);
  const tail = markerAt >= 0 ? current.slice(markerAt + marker.length) + incoming : combined.slice(prefixLength);
  return prefix + marker + tail.slice(-tailLength);
}
