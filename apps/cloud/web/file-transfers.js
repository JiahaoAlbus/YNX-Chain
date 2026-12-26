// Bind a picker or external drop to the exact open workspace. Dragging a
// folder, URL, or an item we cannot classify never starts a recursive import.
export function installTransfers({state,workspaceContext,workspaceCurrent,upload,status,bytes}) {
  const $=q=>document.querySelector(q);
  const ui=state.ui;
  const input=$('#upload'), area=$('#workspace'), panel=$('#drop-review');
  const progress=$('#transfer-status'), target=$('#drop-target');
  let flight=null,drag=null,picker=null,selection=null;
  const capture=()=>({context:workspaceContext(),parent:state.parentId,view:state.view});
  const allowed=where=>!!where&&!!where.context.token&&!!where.context.account&&workspaceCurrent(where.context)&&
    state.view==='files'&&where.view==='files'&&where.parent===state.parentId&&!flight&&!$('.shell').inert;
  const folder=()=>state.folderPath.at(-1)?.name||ui.translate('files');
  function reset(){
    drag=null;
    // Keep an open picker bound to its original context until change or cancel.
    selection=null;
    target.hidden=true;
    progress.hidden=true;
    progress.textContent='';
    $('#review-list').replaceChildren();
    $('#review-destination').textContent='';
    if(panel.open)panel.close();
    if(flight&&!workspaceCurrent(flight.context))flight=null;
    input.disabled=!!flight;
    if(!flight)$('.upload').removeAttribute('aria-disabled');
  }
  function valid(files){
    const max=(state.localPreview?8:64)*1024*1024;
    if(files.some(file=>!(file instanceof File)||!file.name||file.webkitRelativePath)){
      status(ui.language('Choose individual files. Folders are not uploaded.','请单独选择文件，无法上传整个文件夹。','請個別選取檔案，無法上傳整個資料夾。'),true);
      return false;
    }
    const over=files.find(file=>file.size>max);
    if(!over)return true;
    const limit=bytes(max);
    status(ui.language('Selection exceeds the per-file limit of '+limit+'. No files sent.',
      '单个文件超过 '+limit+'，本次未发送任何文件。','單一檔案超過 '+limit+'，未傳送任何檔案。'),true);
    return false;
  }
  async function start(where,files){
    if(!allowed(where)||!files.length||!valid(files))return;
    flight=where;
    input.disabled=true;
    $('.upload').setAttribute('aria-disabled','true');
    try {
      await upload(files);
    } finally {
      if(flight===where){
        flight=null;
        input.disabled=false;
        $('.upload').removeAttribute('aria-disabled');
        progress.hidden=true;
        progress.textContent='';
      }
    }
  }
  input.addEventListener('click',event=>{
    picker=capture();
    if(!allowed(picker)){
      event.preventDefault();
      if(!state.token)$('#wallet').focus();
    }
  });
  input.addEventListener('cancel',()=>{picker=null});
  input.onchange=()=>{
    const files=Array.from(input.files),where=picker||capture();
    input.value='';
    picker=null;
    void start(where,files);
  };
  const droppable=event=>Array.from(event.dataTransfer?.types||[]).includes('Files');
  function finishDrag(){drag=null;target.hidden=true}
  function dragOver(event){
    if(!droppable(event))return;
    event.preventDefault();
    if(!drag)drag=capture();
    const canDrop=allowed(drag)&&area.contains(event.target)&&!$('dialog[open]')&&$('#ai-panel').hidden;
    event.dataTransfer.dropEffect=canDrop?'copy':'none';
    target.hidden=!canDrop;
    if(canDrop)target.textContent=ui.language('Add to ','添加到','加入')+' “'+folder()+'”';
  }
  window.addEventListener('dragenter',dragOver);
  window.addEventListener('dragover',dragOver);
  window.addEventListener('dragleave',e=>{if(!e.relatedTarget&&!e.clientX&&!e.clientY)finishDrag()});
  window.addEventListener('dragend',finishDrag);
  window.addEventListener('blur',finishDrag);
  window.addEventListener('drop',event=>{
    if(!droppable(event))return;
    event.preventDefault();
    const where=drag;
    finishDrag();
    if(!allowed(where)||!area.contains(event.target)||$('dialog[open]')||!$('#ai-panel').hidden)return;
    const items=Array.from(event.dataTransfer.items);
    if(!items.length||items.some(item=>item.kind!=='file'||!item.webkitGetAsEntry?.()?.isFile)){
      status(ui.language('Drop individual files only, or use Upload. No files sent.','仅支持拖入单个或多个文件。可用上传按钮选择，尚未发送文件。','只支援拖入檔案，可使用上傳按鈕選取。尚未傳送檔案。'),true);
      return;
    }
    const files=items.map(item=>item.getAsFile());
    if(!valid(files))return;
    selection={where,files};
    $('#review-destination').textContent=ui.language('Destination folder','目标文件夹','目標資料夾')+' · '+folder();
    $('#review-title').textContent=ui.language('Upload selection','确认上传','確認上傳')+' ('+files.length+')';
    $('#review-privacy').textContent=state.localPreview?
      ui.language('Stored on this Mac without client-side encryption. Use test files only.','文件保存在这台 Mac，未做客户端加密。仅使用测试文件。','檔案存在這台 Mac，未做用戶端加密。僅使用測試檔案。'):
      $('#upload-note').textContent;
    $('#review-confirm').textContent=ui.translate('upload');
    $('#review-cancel').textContent=ui.language('Cancel','取消');
    $('#review-list').replaceChildren(...files.map(file=>{
      const row=document.createElement('li');
      row.textContent=file.name+' · '+bytes(file.size);
      return row;
    }));
    panel.showModal();
  });
  panel.addEventListener('close',()=>{
    if(panel.open)return;
    selection=null;
    $('#review-list').replaceChildren();
    $('#review-destination').textContent='';
  });
  $('#review-confirm').onclick=()=>{
    const original=selection;
    selection=null;
    panel.close();
    if(original)void start(original.where,original.files);
  };
  return {reset,progress(file,i,n){
    if(!flight||!workspaceCurrent(flight.context))return;
    progress.hidden=false;
    progress.textContent=ui.language('Uploading','正在上传','上傳中')+' '+i+'/'+n+' · '+file.name;
  }};
}
