// Parse one job from a trusted Apple Clang driver's -### output. Never pass
// this text to a shell, and reject formats the parser cannot represent.
export function parseAppleClangJob(output, executable, firstArgument) {
  if (typeof output !== 'string' || Buffer.byteLength(output) > 1024 * 1024 || typeof executable !== 'string' || !executable.startsWith('/')) throw Error('Invalid compiler plan.');
  const outputLines = output.split('\n');
  if (outputLines.some(line => /^\s+\S/.test(line) && !/^\s*"/.test(line))) throw Error('Unsupported compiler plan job.');
  const lines = outputLines.filter(line => /^\s*"/.test(line));
  if (lines.length !== 1) throw Error('Expected one compiler plan job.');
  const line = lines[0], values = [];
  let index = 0;
  while (index < line.length) {
    while (index < line.length && /\s/.test(line[index])) index++;
    if (index === line.length) break;
    const match = line.slice(index).match(/^"(?:[^"\\\x00-\x1f]|\\.)*"/);
    if (!match) throw Error('Invalid compiler plan argument.');
    let value;
    try { value = JSON.parse(match[0]); } catch { throw Error('Unsupported compiler plan escape.'); }
    if (typeof value !== 'string' || value.includes('\0')) throw Error('Invalid compiler plan argument.');
    values.push(value); index += match[0].length;
  }
  if (values[0] !== executable || (firstArgument !== undefined && values[1] !== firstArgument)) throw Error('Unexpected compiler plan executable.');
  return values.slice(1);
}
