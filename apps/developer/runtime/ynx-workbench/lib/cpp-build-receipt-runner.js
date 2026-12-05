'use strict';

// This runner is intentionally not registered until its request identity and
// private target are supplied by an authenticated product task entry point.
// A missing or lost build exit remains unknown; it never authorizes a run.
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
function freezeSnapshot(value, seen = new WeakSet()) {
  if (!value || typeof value !== 'object' || seen.has(value)) return value;
  seen.add(value);
  for (const item of Object.values(value)) freezeSnapshot(item, seen);
  return Object.freeze(value);
}
function createCppBuildReceiptRunner({ delegate, createTarget, authorize }) {
  const requests = new Map();
  return {
    async run(config, context) {
      // Authorization and eventual dispatch must inspect the same values even
      // if the caller mutates its original object during an asynchronous step.
      config = freezeSnapshot(structuredClone(config));
      const { request, stage } = config || {};
      if (!UUID.test(request || '') || !['build', 'run'].includes(stage)) throw Error('Invalid C/C++ task identity.');
      await authorize(config, context);
      if (stage === 'build') {
        if (requests.has(request)) throw Error('Original C/C++ build identity is already in use.');
        const state = { status: 'preparing' }; requests.set(request, state);
        try {
          const target = await createTarget(config, context);
          await target.validate(false);
          state.target = target; state.context = context; state.status = 'starting';
          const task = await delegate.run({ ...config, type: 'process', executionType: 'process', args: [...config.args, '-o', target.binary] }, context);
          state.status = 'running';
          task.onExit(event => {
            // A mismatched receipt is unresolved; a later event cannot
            // silently overwrite that state and authorize the executable.
            if (state.status !== 'running') return;
            if (event?.taskId !== task.id || event?.ctx !== context || event?.config?.request !== request || event?.config?.stage !== 'build') { state.status = 'unknown'; return; }
            state.status = event.code === 0 && !event.signal ? 'built' : 'failed';
          });
          return task;
        } catch (error) { state.status = 'unknown'; throw error; }
      }
      const state = requests.get(request);
      if (!state || state.status !== 'built' || state.context !== context) throw Error('Original successful C/C++ build is unavailable.');
      state.status = 'claiming';
      try {
        await state.target.validate(true);
        const task = await delegate.run({ ...config, type: 'process', executionType: 'process', command: state.target.binary, args: [] }, context);
        state.status = 'run-started';
        task.onExit(() => { state.status = 'finished'; });
        return task;
      } catch (error) { state.status = 'unknown'; throw error; }
    },
  };
}
module.exports = { createCppBuildReceiptRunner };
