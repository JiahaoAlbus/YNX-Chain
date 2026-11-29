// Preserve only callbacks already registered in this Theia plugin host. The
// retained Theia 1.76 source is EPL-2.0 OR GPL-2.0-only WITH Classpath-exception-2.0.
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
const require=createRequire(import.meta.url);
export const PIN='e690b5ec539f5938c2c6299c48b9ff458a4b45912c1bd062ea7b6619fc3b0b08';
const needle='return taskDtos.map(dto => converter.toTask(dto));';
const terminateNeedle='terminate: () => {\n                this.proxy.$terminateTask(executionId);\n            }';
const classNeedle='class TasksExtImpl {';
const storeNeedle='        this.executions.set(executionId, result);';
const removeNeedle='        this.executions.delete(id);';
export function transformCustomTaskFetch(source){
 if(createHash('sha256').update(source).digest('hex')!==PIN||[needle,terminateNeedle,classNeedle,storeNeedle,removeNeedle].some(value=>source.split(value).length!==2))throw Error('The retained custom task fetch source changed.');
 return source.replace(classNeedle,`const ynxTaskIdentity = value => JSON.stringify(value, (_key, item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    const sorted = Object.create(null); for (const key of Object.keys(item).sort()) sorted[key] = item[key]; return sorted;
});
class TasksExtImpl {
    $ynxDeliverObservedGoExit(execution, code) {
        const dto = execution?.task, id = execution?.id;
        if (!Number.isSafeInteger(id) || id < 0 || !Number.isInteger(code) || dto?.type !== 'ynx-go' || dto.source !== 'YNX Go' ||
            !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(dto.__ynxGoExecution || ''))
            throw Error('Original Go task identity is unresolved.');
        const identity = ynxTaskIdentity(dto), existing = this.executions.get(id);
        if (existing && this.__ynxGoTaskDtos?.get(id) !== identity) throw Error('Original Go task identity is unresolved.');
        const handle = existing || this.getTaskExecution(execution);
        if (this.executions.get(id) !== handle || this.__ynxGoTaskDtos?.get(id) !== identity) throw Error('Original Go task identity is unresolved.');
        this.$onDidEndTaskProcess(code, id);
        if (this.executions.get(id) !== handle) throw Error('Original Go task exit is unresolved.');
        this.$onDidEndTask(id);
        return { execution: dto.__ynxGoExecution };
    }`).replace(storeNeedle,`${storeNeedle}
        if (execution.task?.type === 'ynx-go' && execution.task?.source === 'YNX Go') {
            this.__ynxGoTaskDtos ||= new Map(); this.__ynxGoTaskDtos.set(executionId, ynxTaskIdentity(execution.task));
        }`).replace(removeNeedle,`${removeNeedle}
        this.__ynxGoTaskDtos?.delete(id);`).replace(terminateNeedle,`terminate: () => {
                const request = execution.task?.__ynxExecutionRequest;
                if (typeof request === 'string' && (execution.task?.__ynxCppSupervision === 1 || execution.task?.__ynxCppCustomWitness === 1)) return this.proxy.$terminateTask(executionId, request);
                if (execution.task?.type === 'ynx-go' && execution.task?.source === 'YNX Go')
                    return this.proxy.$terminateTask(executionId, { kind: 'ynx-go', runId: execution.task.runId, stage: execution.task.stage, execution: execution.task.__ynxGoExecution });
                this.proxy.$terminateTask(executionId);
            }`).replace(needle,`return taskDtos.map(dto => {
            const task = converter.toTask(dto);
            if (dto.executionType === 'customExecution' && typeof dto.executionId === 'string') {
                const callback = this.customExecutionFunctions.get(dto.executionId);
                if (callback && task.execution) task.execution.callback = callback;
            }
            return task;
        });`);
}
export function cppCustomTaskFetchPlugin(){
 const vendor=require.resolve('@theia/plugin-ext/lib/plugin/tasks/tasks');
 return{name:'ynx-pinned-cpp-custom-task-fetch',setup(build){build.onLoad({filter:/[\\/]plugin[\\/]tasks[\\/]tasks\.js$/},async args=>{
  if(args.path!==vendor)return undefined;
  return{loader:'js',resolveDir:dirname(vendor),contents:transformCustomTaskFetch(await readFile(vendor,'utf8'))};
 });}};
}
