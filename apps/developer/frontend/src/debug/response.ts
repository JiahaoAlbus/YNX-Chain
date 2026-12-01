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
