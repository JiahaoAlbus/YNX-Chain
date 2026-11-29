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
const lookupNeedle='        if (result) {\n            return result;\n        }\n        result = {';
const replyNeedle='                const taskExecution = this.getTaskExecution(executionDto);';
export function transformCustomTaskFetch(source){
 if(createHash('sha256').update(source).digest('hex')!==PIN||[needle,terminateNeedle,classNeedle,storeNeedle,removeNeedle,lookupNeedle,replyNeedle].some(value=>source.split(value).length!==2))throw Error('The retained custom task fetch source changed.');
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
        const acknowledged = this.__ynxAcknowledgedGoTasks?.get(id);
        if (acknowledged && (acknowledged.identity !== identity || acknowledged.handle !== existing)) throw Error('Original Go task identity is unresolved.');
        // A delayed executeTask reply still needs the exact old handle. Never
        // evict before that reply; stop admitting this recovery if full.
        this.__ynxRetiredGoTasks ||= new Map();
        if (this.__ynxRetiredGoTasks.has(dto.__ynxGoExecution) || (!acknowledged && this.__ynxRetiredGoTasks.size >= 4096)) throw Error('Original Go task retirement is unresolved.');
        const handle = existing || this.getTaskExecution(execution);
        if (this.executions.get(id) !== handle || this.__ynxGoTaskDtos?.get(id) !== identity) throw Error('Original Go task identity is unresolved.');
        if (!acknowledged) this.__ynxRetiredGoTasks.set(dto.__ynxGoExecution, { id, identity, handle });
        this.$onDidEndTaskProcess(code, id);
        if (this.executions.get(id) !== handle) throw Error('Original Go task exit is unresolved.');
        this.$onDidEndTask(id);
        return { execution: dto.__ynxGoExecution };
    }`).replace(lookupNeedle,`        const marker = execution.task?.type === 'ynx-go' && execution.task?.source === 'YNX Go' ? execution.task.__ynxGoExecution : undefined;
        const retired = typeof marker === 'string' ? this.__ynxRetiredGoTasks?.get(marker) : undefined;
        if (retired) {
            if (retired.id !== executionId || retired.identity !== ynxTaskIdentity(execution.task)) throw Error('Original Go task identity is unresolved.');
            return retired.handle;
        }
        if (result) {
            if (marker && this.__ynxGoTaskDtos?.get(executionId) !== ynxTaskIdentity(execution.task)) throw Error('Original Go task identity is unresolved.');
            return result;
        }
        result = {`).replace(replyNeedle,`${replyNeedle}
                const marker = executionDto.task?.type === 'ynx-go' && executionDto.task?.source === 'YNX Go' ? executionDto.task.__ynxGoExecution : undefined;
                const retired = typeof marker === 'string' ? this.__ynxRetiredGoTasks?.get(marker) : undefined;
                if (retired && retired.id === executionDto.id && retired.handle === taskExecution && retired.identity === ynxTaskIdentity(executionDto.task)) this.__ynxRetiredGoTasks.delete(marker);
                else if (/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(marker || '') && this.executions.get(executionDto.id) === taskExecution) {
                    this.__ynxAcknowledgedGoTasks ||= new Map(); this.__ynxAcknowledgedGoTasks.set(executionDto.id, { identity: ynxTaskIdentity(executionDto.task), handle: taskExecution });
                }`).replace(storeNeedle,`${storeNeedle}
        if (execution.task?.type === 'ynx-go' && execution.task?.source === 'YNX Go') {
            this.__ynxGoTaskDtos ||= new Map(); this.__ynxGoTaskDtos.set(executionId, ynxTaskIdentity(execution.task));
        }`).replace(removeNeedle,`${removeNeedle}
        this.__ynxGoTaskDtos?.delete(id); this.__ynxAcknowledgedGoTasks?.delete(id);`).replace(terminateNeedle,`terminate: () => {
                const request = execution.task?.__ynxExecutionRequest;
                if (typeof request === 'string' && (execution.task?.__ynxCppSupervision === 1 || execution.task?.__ynxCppCustomWitness === 1)) return this.proxy.$terminateTask(executionId, request);
                if (execution.task?.type === 'ynx-go' && execution.task?.source === 'YNX Go')
                    return this.proxy.$terminateTask(executionId, { kind: 'ynx-go', runId: execution.task.runId, stage: execution.task.stage, execution: execution.task.__ynxGoExecution });
                if (execution.task?.type === 'ynx-go-menu' && execution.task?.source === 'YNX Go Build')
                    return this.proxy.$terminateTask(executionId, { kind: 'ynx-go-menu', runId: execution.task.runId, instance: execution.task.__ynxGoMenuExecution });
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
