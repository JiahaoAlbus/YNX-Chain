type OutputTerminal = { write(data: string): void; reset(): void };

// The caller configures xterm's convertEol. Keep output bytes unchanged here,
// including CRLF and escape sequences split across consecutive updates.
export function updateTaskOutput(terminal: OutputTerminal, previous: string, output: string): string {
  if (output.startsWith(previous)) {
    const addition = output.slice(previous.length);
    if (addition) terminal.write(addition);
  } else {
    terminal.reset();
    if (output) terminal.write(output);
  }
  return output;
}
