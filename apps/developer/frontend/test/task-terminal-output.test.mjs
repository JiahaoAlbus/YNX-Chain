import test from 'node:test';
import assert from 'node:assert/strict';
import { updateTaskOutput } from '../src/terminal/task-output.ts';

test('task output preserves control sequences and appends only new output', () => {
  const writes = []; let resets = 0, previous = '';
  const terminal = { write: value => writes.push(value), reset: () => { resets++; } };
  previous = updateTaskOutput(terminal, previous, 'first\r\n\u001b[');
  previous = updateTaskOutput(terminal, previous, 'first\r\n\u001b[31mred\n');
  previous = updateTaskOutput(terminal, previous, previous);
  assert.deepEqual(writes, ['first\r\n\u001b[', '31mred\n']);
  assert.equal(resets, 0);
  previous = updateTaskOutput(terminal, previous, 'replacement\n');
  assert.equal(resets, 1); assert.equal(writes.at(-1), 'replacement\n');
  previous = updateTaskOutput(terminal, previous, '');
  assert.equal(resets, 2); assert.equal(previous, '');
});
