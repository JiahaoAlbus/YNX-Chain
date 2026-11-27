// Narrowly propagate termination outcomes for the original marked C++ task.
// Retained Theia 1.76 is EPL-2.0 OR GPL-2.0-only WITH Classpath-exception-2.0.
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
const require = createRequire(import.meta.url);
export const PIN = '36d8b1b64a0e7098b78967a779e3c6cb4814aa2e18628957e5c1e8d86c606e16';
const needle = '    $terminateTask(id) {\n        this.taskService.kill(id);\n    }';
export function transformCppTaskTerminate(source) {
  if (createHash('sha256').update(source).digest('hex') !== PIN || source.split(needle).length !== 2)
    throw Error('The retained task termination source changed.');
  return source.replace(needle, `    $terminateTask(id, request) {
        if (request === undefined) { this.taskService.kill(id); return; }
        if (typeof request !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(request))
            return Promise.reject(Error('Invalid original C/C++ task identity.'));
        return this.taskService.getRunningTasks().then(tasks => {
            const matches = tasks.filter(task => task.taskId === id && task.config?.__ynxExecutionRequest === request &&
                (task.config?.__ynxCppSupervision === 1 || task.config?.__ynxCppCustomWitness === 1));
            if (matches.length !== 1) throw Error('Original C/C++ task identity is unavailable.');
            return this.taskService.taskServer.kill(id);
        });
    }`);
}
export function cppTaskTerminatePlugin() {
  const vendor = require.resolve('@theia/plugin-ext/lib/main/browser/tasks-main');
  return { name: 'ynx-pinned-cpp-task-terminate', setup(build) {
    build.onLoad({ filter: /[\\/]main[\\/]browser[\\/]tasks-main\.js$/ }, async args => {
      if (args.path !== vendor) return undefined;
      return { loader: 'js', resolveDir: dirname(vendor), contents: transformCppTaskTerminate(await readFile(vendor, 'utf8')) };
    });
  } };
}
