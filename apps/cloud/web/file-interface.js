import {t} from './i18n.js';

// Text is assigned only via DOM properties. Icons are fixed paths, never file
// data, MIME strings, owner names, or remotely loaded resources.
const paths = {
  cloud: 'M7 19h11a4.5 4.5 0 0 0 0-9A7 7 0 0 0 4.6 9.1 5.1 5.1 0 0 0 7 19Z M8.5 13l3.5 3 3.5-3 M12 16V9',
  info: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 8v.25 M12 11v5',
  search: 'M16.5 10a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0 M15 15l5.5 5.5',
  upload: 'M12 16V3 M6.5 8.5 12 3l5.5 5.5 M4 15v4a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19v-4',
  download: 'M12 3v13 M6.5 10.5 12 16l5.5-5.5 M4 15v4a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19v-4',
  folder: 'M2.5 6a2 2 0 0 1 2-2H10l2.5 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2Z M3 9h18',
  addFolder: 'M9 20H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h6l2.5 3H20a2 2 0 0 1 2 2v3 M16.5 12v10 M11.5 17h10',
  file: 'M6 2.5h8L20 9v10.5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-15a2 2 0 0 1 2-2Z M14 3v6h5 M8 13h8 M8 17h5',
  recent: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 7v5l3 2',
  star: 'M12 2.5 15 9l6.6.7-4.9 4.9 1.2 6.7-5.9-3.2-5.9 3.2 1.2-6.7-4.9-4.9L9 9Z',
  shared: 'M14 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M2.5 20c1.2-7 13.8-7 15 0 M17 5a3.5 3.5 0 0 1 0 6.5 M18 15c2 1 3 2.5 3.5 5',
  trash: 'M3 6h18 M6 6l1 14a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-14 M9 6V3h6v3 M10 10v7 M14 10v7',
  audit: 'M4 4h16v16H4Z M8 9l1 1 2-2 M14 9h2 M8 15l1 1 2-2 M14 15h2',
  back: 'M20 12H4 M11 5l-7 7 7 7',
  close: 'm6 6 12 12 M18 6 6 18',
  next: 'm9 6 6 6-6 6',
  asc: 'm6 14 6-6 6 6',
  desc: 'm6 10 6 6 6-6',
  restore: 'M4 11a8.5 8.5 0 1 1 1 6 M4 5v6h6 M12 8v5l3 1',
  refresh: 'M20 10a8.2 8.2 0 0 0-15-3 M20 4v6h-6 M4 14a8.2 8.2 0 0 0 15 3 M4 20v-6h6',
};
export function icon(name) {
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  const line=document.createElementNS(svg.namespaceURI,'path');
  for(const [key,value] of Object.entries({viewBox:'0 0 24 24',class:'icon',fill:'none',stroke:'currentColor',
    'stroke-width':'1.7','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true','data-icon':name}))
    svg.setAttribute(key,value);
  line.setAttribute('d',paths[name]);
  svg.append(line);
  return svg;
}

export function installFileInterface({state,load,leaveFolder,enterFolder,render,openDetails,providerCheck}) {
  const $=q=>document.querySelector(q);
  const all=q=>Array.from(document.querySelectorAll(q));
  const locale=()=>document.documentElement.lang;
  const language=(en,cn,tw=cn)=>locale()==='zh-CN'?cn:locale()==='zh-TW'?tw:en;
  const translate=key=>t(locale(),key);
  const files=$('#files'), search=$('#search'), cols=$('.file-columns'), up=$('#folder-up');
  const details=$('#details'), share=$('#share-dialog'), empty=$('#empty');
  const listButtons=()=>all('#files button.file');
  const currentRow=()=>listButtons().find(row=>row.dataset.id===state.current?.id);
  let focusOwner=null,returnTarget=null;
  function restoreList(leave){
    returnTarget={...leave,view:state.view,parent:state.parentId,search:search.value};
  }
  function focusAfterLoad(target){
    if(!target||state.view!==target.view||state.parentId!==target.parent||search.value!==target.search)return;
    const rows=listButtons();
    const exact=rows.find(row=>row.dataset.id===target.id);
    const focus=exact??(target.index===undefined?null:rows[Math.min(target.index,rows.length-1)]);
    $('.list-scroll').scrollTop=target.scroll||0;
    if(focus)focus.focus();
    else $('#workspace').focus({preventScroll:true});
  }
  const addIcon=(node,name)=>{
    node.querySelector(':scope > .icon')?.remove();
    node.prepend(icon(name));
  };
  const iconButton=(node,name,label)=>{
    node.title=label;
    node.setAttribute('aria-label',label);
    node.replaceChildren(icon(name));
  };
  const label=(id,value)=>$(id).textContent=value;
  const fileType=o=>o.kind==='folder'?language('Folder','文件夹','資料夾')
    :o.kind==='doc'?language('Document','文档','文件'):language('File','文件','檔案');
  let sortKey='',direction='asc',loading=false,listProblem=false;
  const sortNames=()=>({
    name:language('Name','名称','名稱'),kind:language('Type','类型','類型'),
    size:language('Size','大小'),updatedAt:language('Modified','修改时间','修改時間'),
  });
  function sortHead() {
    const names=sortNames();
    for(const button of all('[data-sort]')){
      const field=button.dataset.sort;
      button.textContent=names[field];
      const active=field===sortKey;
      const sort=active?(direction==='asc'?language('ascending','升序','遞增'):language('descending','降序','遞減')):'';
      button.title=language('Sort loaded items by ','对已加载的项目排序，按','排序已載入的項目，按')+names[field];
      button.setAttribute('aria-label',[button.title,sort].filter(Boolean).join(' '));
      if(active){button.dataset.direction=direction;button.append(icon(direction))}
      else delete button.dataset.direction;
    }
  }
  function arrange() {
    if(!sortKey||state.view==='audit')return;
    const items=new Map(state.objects.map(o=>[o.id,o]));
    const key=o=>sortKey==='size'?(o.kind==='folder'?-1:o.size)
      :sortKey==='updatedAt'?Date.parse(o.updatedAt):sortKey==='kind'?fileType(o):o.name;
    const collator=new Intl.Collator(locale(),{numeric:true,sensitivity:'base'});
    const rows=Array.from(files.children);
    rows.sort((left,right)=>{
      const a=key(items.get(left.dataset.id)), b=key(items.get(right.dataset.id));
      const order=typeof a==='number'&&typeof b==='number'?a-b:collator.compare(a,b);
      return direction==='asc'?order:-order;
    });
    files.replaceChildren(...rows);
  }
  for(const button of all('[data-sort]'))button.onclick=()=>{
    const key=button.dataset.sort;
    direction=key===sortKey&&direction==='asc'?'desc':'asc';
    sortKey=key;
    sortHead();
    arrange();
    $('.list-scroll').scrollTop=0;
  };
  function pathLabel(view) {
    return translate(view==='shared'?'permissions':view);
  }
  function locationBar() {
    const path=state.folderPath;
    const title=$('#view-title');
    const crumbs=$('#breadcrumb');
    const current=path.at(-1);
    title.textContent=current?.name||pathLabel(state.view);
    title.title=title.textContent;
    search.disabled=state.view==='audit';
    if(locale().startsWith('zh')||locale()==='en'){
      search.placeholder=state.view==='files'?
        language('Search this folder','搜索当前文件夹','搜尋目前資料夾'):translate('search');
      if(search.disabled)search.placeholder=language('Search unavailable in audit','审计视图不支持搜索','稽核檢視不可搜尋');
    }
    $('.search .sr-only').textContent=search.placeholder;
    up.hidden=!path.length;
    crumbs.replaceChildren();
    crumbs.hidden=!path.length;
    if(path.length){
      // The path is navigation history. A result entered from "Recent" may
      // live in a nested folder whose ancestors the caller cannot list.
      const entries=[{name:pathLabel(path[0].returnView||'files')},...path.slice(0,-1)];
      for(const [i,part] of entries.entries()){
        const item=document.createElement('button');
        item.type='button';
        item.textContent=part.name;
        item.title=part.name;
        item.onclick=()=>{state.folderPath.length=i+1;leaveFolder()};
        crumbs.append(item,icon('next'));
      }
    }
    const show=state.view==='files';
    $('.file-actions').hidden=!show;
    $('#upload-note').hidden=!show||!!state.localPreview;
    $('#view-subtitle').textContent=state.view==='shared'&&state.token?
      language('Open a file to view its access settings.','打开文件可查看访问权限。','開啟檔案可查看存取權限。'):'';
  }
  function resultState() {
    const audit=state.view==='audit';
    const count=audit?files.childElementCount:state.objects.length;
    const signedIn=!!state.token;
    // Headers and selectable rows must enter layout together. The separate
    // quota request may still be pending and must not move hit targets.
    cols.hidden=!count||audit;
    files.setAttribute('aria-busy',String(loading));
    empty.hidden=Boolean(count)||listProblem;
    if(empty.hidden)return;
    const copy=loading?[language('Loading…','正在读取…','正在讀取…'),'']
      :!signedIn?[translate('signin'),translate('subtitle')]
      :search.value.trim()&&!audit?[language('No matching files','没有匹配的文件','沒有相符的檔案'),language('Clear the search or try a different name.','请清空搜索框或换一个文件名。','請清空搜尋框或換個檔案名稱。')]
      :state.view!=='files'?[language('Nothing to show','暂无项目','暫無項目'),
        state.view==='starred'?language('Star a file in its details to find it here.','在文件详情中添加星标，文件就会出现在这里。','在檔案詳細資料加上星號即可在這裡找到它。'):'']
      :[translate('empty'),state.localPreview?language('Add a test file up to 8 MiB or create a folder.','上传 8 MiB 以内的测试文件，或新建文件夹。','上傳 8 MiB 以內的測試檔案，或新增資料夾。'):translate('emptyDetail')];
    addIcon(empty,search.value.trim()&&!audit?'search':state.view==='files'?'folder':state.view==='starred'?'star':state.view);
    label('#empty h2',copy[0]);
    label('#empty p',copy[1]);
  }
  function highlight() {
    for(const row of listButtons()){
      if(state.current&&row.dataset.id===state.current.id)row.setAttribute('aria-current','true');
      else row.removeAttribute('aria-current');
    }
  }
  function rows() {
    locationBar();
    resultState();
    if(state.view==='audit')return;
    const date=new Intl.DateTimeFormat(locale(),{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});
    const full=new Intl.DateTimeFormat(locale(),{dateStyle:'long',timeStyle:'short'});
    for(const [i,row] of listButtons().entries()){
      const o=state.objects[i], name=row.querySelector('.file-name'), meta=row.querySelector('.file-meta');
      const value=document.createElement('bdi');
      value.className='label';
      value.textContent=o.name;
      row.title=o.name;
      name.replaceChildren(icon(o.kind==='folder'?'folder':'file'),value);
      if(o.starred){
        name.append(icon('star'));
        row.dataset.starred='true';
      }
      row.querySelector('.file-kind').textContent=fileType(o);
      meta.replaceChildren();
      if(o.kind!=='folder'){
        const ver=document.createElement('small');
        ver.textContent='v'+(o.version||0);
        meta.append(ver);
      }
      const time=document.createElement('time'),timestamp=Date.parse(o.updatedAt);
      if(Number.isFinite(timestamp)){
        time.dateTime=new Date(timestamp).toISOString();
        time.title=full.format(timestamp);
        time.textContent=date.format(timestamp);
      }
      meta.append(time);
      if(o.kind==='folder'&&!o.trashedAt){
        const group=document.createElement('div');
        group.dataset.id=o.id;
        group.className='file-entry';
        const info=document.createElement('button');
        info.type='button';
        info.className='folder-info';
        iconButton(info,'info',language('Folder details for ','文件夹详情，','資料夾詳細資訊，')+o.name);
        info.onclick=()=>{
          if(!row.isConnected||!state.objects.includes(o))return;
          openDetails(o);
          focusOwner=info;
        };
        row.replaceWith(group);
        group.append(row,info);
      }
      const star=o.starred?translate('starred'):'';
      row.setAttribute('aria-label',[o.name,fileType(o),o.kind==='folder'?'':row.querySelector('.file-size').textContent,star,time.title].filter(Boolean).join(', '));
    }
    highlight();
    arrange();
  }
  function summary(page) {
    const n=state.objects.length;
    const count=language(n+' item'+(n===1?'':'s'),n+' 个项目',n+' 個項目');
    const more=page.cursor?language('More available','可加载更多','可載入更多'):'';
    const mode=page.snapshot?language('Snapshot','列表快照','清單快照'):language('Live list may change between pages','实时列表在翻页时可能变化','即時清單在換頁時可能變動');
    return [count,more,mode].filter(Boolean).join(' · ');
  }
  function detailsLabels(o) {
    const folder=o.kind==='folder';
    $('#open-folder').hidden=!folder||!!o.trashedAt;
    $('#open-folder').textContent=language('Open folder','打开文件夹','開啟資料夾');
    addIcon($('#open-folder'),'folder');
    $('#open-folder').onclick=()=>{
      if(state.current===o&&folder&&!o.trashedAt)enterFolder(o);
    };
    $('#download').hidden=folder;
    $('#versions').hidden=folder;
    $('#share').hidden=folder;
    $('#delete').hidden=folder||!o.trashedAt;
    $('#star').hidden=!!o.trashedAt;
    details.toggleAttribute('data-folder',folder);
    label('#download',language('Download','下载','下載'));
    label('#star',o.starred?language('Unstar','取消星标','取消星號'):language('Star','添加星标','加上星號'));
    label('#share',language('Manage access','分享与权限','分享與權限'));
    label('#versions',language('Version history','历史版本','版本記錄'));
    label('#trash',o.trashedAt?language('Restore','还原','還原'):language('Move to trash','移入回收站','移至垃圾桶'));
    $('#trash').toggleAttribute('data-restore',!!o.trashedAt);
    label('#delete',language('Delete permanently','永久删除','永久刪除'));
    for(const [id,name] of [['download','download'],['star','star'],['share','shared'],['versions','recent'],['trash',o.trashedAt?'restore':'trash']])
      addIcon($('#'+id),name);
    const keys=[language('Owner','所有者','擁有者'),language('Version','版本'),language('SHA-256','校验值','校驗值'),
      language('Encryption','加密'),language('Scan','检测','檢查')];
    all('#metadata dt').forEach((node,i)=>node.textContent=keys[i]);
    const fields=all('#metadata dd');
    if(folder){
      const keys=all('#metadata dt');
      keys[1].textContent=language('Revision','修订号','修訂版');
      fields[1].textContent=o.revision||'—';
      for(const i of [2,3,4]){keys[i].hidden=true;fields[i].hidden=true}
      $('#preview').textContent=o.trashedAt?
        language('Restore this folder to access its contents again.','还原此文件夹后可重新访问其中的内容。','還原此資料夾後可重新存取內容。'):
        language('Moving this folder to the trash also hides its contents until restored.','移入回收站会同时隐藏其中的内容，还原后可重新访问。','移至垃圾桶後會隱藏其中的內容，還原後可重新存取。');
    }
    if(fields[3])fields[3].textContent=o.encryption?.clientSide?
      language('Marked encrypted on device. Key custody and encryption are unverified.','标记为设备端加密，尚未验证加密方式和密钥保管。','標示為裝置端加密，尚未驗證加密與金鑰保管。'):
      language('No client-side encryption. The service can read this file.','未在设备上加密，服务端可读取此文件。','未在裝置加密，服務端可讀取此檔案。');
    if(fields[4]&&o.scanStatus==='accepted')fields[4].textContent=language('Accepted','已接收');
    $('#preview').toggleAttribute('data-text',!!(o.mime?.toLowerCase?.().startsWith('text/')||o.kind==='doc'));
  }
  function opened(o) {
    notice.hidden=true;
    focusOwner=null;
    detailsLabels(o);
    highlight();
    details.scrollTop=0;
    $('#detail-name').focus({preventScroll:true});
  }
  function cleared() {
    // Hidden inspection data must not survive a workspace or identity change.
    for(const id of ['#preview','#metadata','#detail-name','#detail-panel','#shared-file','#link-result'])
      $(id).replaceChildren();
    sortKey='';
    focusOwner=null;
    returnTarget=null;
    loading=false;
    listProblem=false;
    sortHead();
    if(!state.token)state.sessionLabels?.();
    resultState();
  }
  function keyboard(e){
    if(e.defaultPrevented||e.isComposing||$('dialog[open]')||!$('#ai-panel').hidden||$('.shell').inert)return;
    const edit=e.target.closest('input,textarea,select,[contenteditable="true"]');
    if(e.key==='Escape'&&!details.hidden&&!edit){
      e.preventDefault();
      $('#details-close').click();
      return;
    }
    if(edit)return;
    if(e.key==='ArrowUp'&&(e.metaKey||e.altKey)&&!up.hidden){
      e.preventDefault();
      leaveFolder();
      return;
    }
    const row=e.target.closest('#files button.file');
    if(!row||e.altKey||e.metaKey||e.ctrlKey)return;
    const rows=listButtons(),i=rows.indexOf(row);
    const next={ArrowDown:rows[i+1],ArrowUp:rows[i-1],Home:rows[0],End:rows.at(-1)}[e.key];
    if(next instanceof HTMLButtonElement){
      e.preventDefault();
      next.focus();
    }
  }
  document.addEventListener('keydown',keyboard);
  $('#refresh').onclick=()=>{clearTimeout(window.searchTimer);load()};
  const languages={'zh-CN':'简体中文','zh-TW':'繁體中文',en:'English',ja:'日本語',ko:'한국어',es:'Español',
    fr:'Français',de:'Deutsch',pt:'Português',ru:'Русский',ar:'العربية',id:'Bahasa Indonesia'};
  for(const option of $('#locale').options){
    const code=option.value;
    option.value=code;
    option.textContent=languages[code]||code;
  }
  function localize() {
    for(const [selector,name] of [['.brand','cloud'],['.search','search'],['.upload','upload'],['#new-folder','addFolder'],
      ['#export-data','download'],['#erase-open','trash']])addIcon($(selector),name);
    for(const button of all('[data-view]'))addIcon(button,({files:'folder',starred:'star'})[button.dataset.view]||button.dataset.view);
    iconButton(up,'back',language('Back to the previous list','返回上一级','返回上一層'));
    iconButton($('#refresh'),'refresh',language('Refresh files','刷新列表','重新整理'));
    iconButton($('#details-close'),'close',language('Close details','关闭详情','關閉詳細資料'));
    label('#load-more',language('Load more files','加载更多','載入更多'));
    label('#export-data',language('Export my data','导出数据','匯出資料'));
    addIcon($('#export-data'),'download');
    label('#usage-label',language('Cloud usage','云盘已用','雲端硬碟已用'));
    label('#limit-label',language('Shared account limit','跨产品共享上限','跨產品共用上限'));
    label('.quota small',language('Other products also use this limit.','此上限包含其他产品的用量。','此上限包含其他產品用量。'));
    label('#upload-note',language('The service can read uploads. Offline copies are stored unencrypted on this device.','服务端可读取文件。离线副本在本机未加密。','服務端可讀取檔案。離線副本在本機未加密。'));
    providerCheck.textContent=language('Check uploads','检查上传','檢查上傳');
    $('#locale').setAttribute('aria-label',language('Language','语言','語言'));
    label('#share-dialog h2',language('Manage access','分享与权限','分享與權限'));
    label('#link-create',language('Create 24-hour view link','创建 24 小时只读链接','建立 24 小時唯讀連結'));
    label('#grant-unavailable summary',language('Grant access unavailable','暂时无法新增授权','目前無法新增授權'));
    label('#receipt-check summary',language('Check an original receipt','核对原操作回执','核對原操作收據'));
    $('.file-columns').setAttribute('aria-label',language('Sort loaded files','对已加载的文件排序','排序已載入的檔案'));
    sortHead();
    locationBar();
    resultState();
    if(state.current&&!details.hidden)detailsLabels(state.current);
  }
  const linkResult=$('#link-result');
  let shareEpoch=0;
  function forgetLink(){
    shareEpoch++;
    linkResult.replaceChildren();
    linkResult.classList.remove('danger');
    label('#shared-file','');
    $('#link-create').disabled=false;
  }
  share.addEventListener('close',()=>{if(!share.open)forgetLink()});
  function openShare(o) {
    forgetLink();
    label('#shared-file',o.name);
    $('#grant-unavailable').open=false;
    $('#receipt-check').open=false;
  }
  function delivery() {
    const expected=shareEpoch;
    const current=()=>share.open&&expected===shareEpoch;
    if(!current())return null;
    $('#link-create').disabled=true;
    return {
      current,
      finish(){
        if(current())$('#link-create').disabled=false;
      },
      copied(){
        if(current())linkResult.textContent=language('Link copied. It expires in 24 hours.','链接已复制，24 小时后失效。','連結已複製，24 小時後失效。');
      },
      fallback(url){
        if(!current())return;
        const field=document.createElement('input');
        field.type='text';
        field.value=url;
        field.readOnly=true;
        field.setAttribute('aria-label',language('Private view link','私密只读链接','私密唯讀連結'));
        field.autocomplete='off';
        field.spellcheck=false;
        field.addEventListener('click',()=>field.select());
        const msg=state.localPreview?
          language('Local link for this running app. Select and copy.','本机链接只在当前应用运行期间可用。选中后复制。','本機連結僅在目前應用程式執行期間可用。選取後複製。'):
          language('Select and copy your private link.','请选择并复制私密链接。','請選取並複製私密連結。');
        linkResult.classList.remove('danger');
        linkResult.replaceChildren(document.createTextNode(msg),field);
        field.focus();
        field.select();
      },
    };
  }
  function message(text,error) {
    if(share.open&&error){
      linkResult.textContent=text;
      linkResult.classList.add('danger');
    }
    if(error&&!details.hidden){
      const notice=$('#detail-error');
      notice.textContent=text;
      notice.hidden=false;
    }
  }
  const notice=document.createElement('div');
  notice.id='detail-error';
  notice.hidden=true;
  notice.className='status danger';
  notice.setAttribute('role','alert');
  $('#preview').before(notice);
  function willClose() {
    const row=currentRow();
    row?.removeAttribute('aria-current');
    const focus=focusOwner?.isConnected?focusOwner:row;
    focusOwner=null;
    return ()=>{if(focus?.isConnected)focus.focus()};
  }
  function busy(on,problem=false,returning=null) {
    loading=on;
    listProblem=problem;
    if(on){
      $('.list-scroll').scrollTop=0;
      $('#status').textContent='';
      notice.hidden=true;
      notice.textContent='';
    }
    resultState();
    if(on){
      const target=returnTarget;
      returnTarget=null;
      focusOwner=null;
      return target;
    }
    if(!problem)focusAfterLoad(returning);
  }
  localize();
  return {language,translate,localize,rows,summary,busy,cleared,opened,willClose,message,openShare,delivery,
    restoreList,
    scrollPosition:()=>$('.list-scroll').scrollTop,
    beforeMutation:()=>({id:state.current?.id,index:listButtons().indexOf(currentRow()),scroll:$('.list-scroll').scrollTop}),
    connected:()=>language('Wallet connected','钱包已连接','錢包已連線'),
    currentView(){
      for(const btn of all('[data-view]')){
        if(btn.dataset.view===state.view)btn.setAttribute('aria-current','page');
        else btn.removeAttribute('aria-current');
      }
    },
    setLocale(){
      localize();
      if(state.view!=='audit')render();
    },
  };
}
