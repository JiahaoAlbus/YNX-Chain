'use strict';
const vscode=require('vscode');
const {createGoTasks}=require('./go-tasks.cjs');
const t=(message,...args)=>vscode.l10n?.t ? vscode.l10n.t(message,...args) : message.replace(/\{(\d+)\}/g,(match,index)=>args[index]===undefined?match:String(args[index]));
function activate(context) {
 const workflow=createGoTasks(vscode,context,process.env,t);
 context.subscriptions.push(vscode.commands.registerCommand('ynx.go.cancelMenu',(id,instance)=>workflow.cancelMenu(id,instance)));
 const notice=(method,message,...args)=>{
  // Informational UI completion is not task execution or cleanup authority.
  try {Promise.resolve(vscode.window[method](t(message,...args))).catch(()=>undefined);}
  catch { /* A disposed notification cannot replace the task result. */ }
 };
 for(const [id,method] of [['ynx.go.configure','configure'],['ynx.go.build','build'],['ynx.go.run','run'],['ynx.go.test','test'],['ynx.go.cancel','cancel']])context.subscriptions.push(vscode.commands.registerCommand(id,async(request)=>{
  try {
   if((method==='build' || method==='test') && request && Object.prototype.hasOwnProperty.call(request,'__ynxExpectedWorkspaceUri')){
    const expected=request.__ynxExpectedWorkspaceUri,folders=vscode.workspace?.workspaceFolders,uri=Array.isArray(folders)&&folders.length===1?folders[0]?.uri:undefined;
    if(typeof expected!=='string' || !expected.startsWith('file:') || uri?.scheme!=='file' || uri.toString()!==expected)throw Error(t('The original Go workspace changed. Select the project and try again.'));
   }
   if(method==='run' && request && Object.prototype.hasOwnProperty.call(request,'__ynxExpectedEditorUri')){
    const expected=request.__ynxExpectedEditorUri,uri=vscode.window.activeTextEditor?.document?.uri;
    if(typeof expected!=='string' || !expected.startsWith('file:') || uri?.scheme!=='file' || uri.toString()!==expected)throw Error(t('The original Go editor changed. Select the file and run again.'));
   }
   const currentFile=method==='run' && request && Object.prototype.hasOwnProperty.call(request,'__ynxExpectedEditorUri');
   const result=await workflow[method](...(currentFile?[{currentFile:true}]:[]));
   if(result?.detached && result.inputUnverified)notice('showWarningMessage','The Go task belongs to the previous project and its result was not verified. Check its original task terminal.');
   else if(result?.cancelled && result.inputUnverified && Number.isInteger(result.observedExitCode))notice('showWarningMessage','Go task exited with code {0}, but input verification was cancelled. Check its task terminal.',result.observedExitCode);
   else if(result?.unknown)notice('showWarningMessage','Go task ended without a process result. Check its task terminal before running again.');
   else if(Number.isInteger(result?.exitCode) && result.exitCode!==0)notice('showWarningMessage',method==='test'?'Go tests failed with code {0}. See its task terminal output.':method==='build'?'Go build failed with code {0}. See its task terminal output.':'Go program exited with code {0}. See its task terminal output.',result.exitCode);
   return method==='run' && result===undefined ? false : result;
  }catch(error){
   let message='The Go command failed. Check the task terminal and project configuration, then retry.';
   try {if(typeof error?.message==='string'&&error.message)message=error.message;}catch{}
   notice('showErrorMessage',message);
   // Preserve a real process exit without presenting it as a verified
   // outcome when its inputs could not be reconciled after execution.
   try {if(((method==='test' && error?.code==='YNX_GO_TEST_UNVERIFIED') || (method==='build' && error?.code==='YNX_GO_BUILD_UNVERIFIED')) && Number.isInteger(error.exitCode))return {inputUnverified:true,observedExitCode:error.exitCode};} catch {}
   if(method==='run')return false;
  }
 }));
}
module.exports={activate};
