import {diyPresets, lightingDraftKey, renderLightingOptions} from './lighting-presets.js';
import {setupImageZoom} from './image-zoom.js';

const $ = id => document.getElementById(id);
const icons = {
  aperture:'<circle cx="12" cy="12" r="9.4"/><path d="m14 3 5 9m2 2H10m7 6-5-9m-2 10-5-9m-2-2h11M6 4l5 9"/>',
  sliders:'<path d="M4 7h8m5 0h3M4 17h3m5 0h8"/><circle cx="14.5" cy="7" r="2.5"/><circle cx="9.5" cy="17" r="2.5"/>',
  stack:'<path d="m3 8 9-5 9 5-9 5zm0 4 9 5 9-5m-18 4 9 5 9-5"/>',
  history:'<path d="M3 10a9 9 0 1 1 .8 6M3 4v6h6m3-3v5l3 2"/>',
  monitor:'<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M9 21h6m-3-4v4"/>',
  portrait:'<path d="M8 3H4v4m12-4h4v4M4 16v4h4m12-4v4h-4"/><circle cx="12" cy="10" r="3"/><path d="M7 17c2-4 8-4 10 0"/>',
  upload:'<path d="M12 16V3m-5 5 5-5 5 5M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/>',
  spark:'<path d="m11 4 2 5 5 2-5 2-2 5-2-5-5-2 5-2zm8 10 1 2 2 1-2 1-1 2-1-2-2-1 2-1z"/>',
  plus:'<path d="M12 4v16M4 12h16"/>',close:'<path d="m6 6 12 12M18 6 6 18"/>',
  refresh:'<path d="M20 10a8 8 0 0 0-14-4L3 9m0-5v5h5m-4 5a8 8 0 0 0 14 4l3-3m0 5v-5h-5"/>',
  eye:'<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="2.5"/>',
  check:'<path d="m5 12 4 4L19 6"/>'
};
const svg = name => '<svg viewBox="0 0 24 24" aria-hidden="true">'+icons[name]+'</svg>';
document.querySelectorAll('[data-icon]').forEach(el => el.innerHTML = svg(el.dataset.icon));
const esc = str => String(str ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const media = (id, thumb=false) => '/api/media/'+id+(thumb?'?thumb=1':'');
const labels = {workspace:'生成工作台',library:'定版素材库',history:'生成记录'};
const states = {queued:'等待中',analyzing:'识别定版中',running:'生成中',done:'已完成',failed:'失败'};
const pendingStates = new Set(['queued','analyzing','running']);
const filters = {work:{family:'',kind:''},lib:{family:'',kind:'',active:''}};
let templates=[], batches=[], selected=new Set(), face=null, faceUrl='', ready=false, editId=null, submitting=false;
let nonce=crypto.randomUUID(), toastTimer, pollTimer, latestBatch=null;
const page = () => Object.hasOwn(labels,location.hash.slice(1)) ? location.hash.slice(1) : 'workspace';
function toast(message){$('toast').textContent=message;$('toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,4500)}
async function api(path,options={}){
  const res=await fetch('/api/'+path,{...options,headers:{'X-Studio-Request':'1',...options.headers}});
  if(res.status===401) location.replace('/login');
  const data=await res.json().catch(()=>({}));
  if(!res.ok) throw new Error(data.error||'请求失败，请刷新后重试。');
  return data;
}
function route(){
  const name=page(); $('page-name').textContent=labels[name];
  document.querySelectorAll('.page').forEach(el=>el.hidden=el.id!==name);
  document.querySelectorAll('nav a').forEach(el=>{el.classList.toggle('on',el.dataset.tab===name);if(el.dataset.tab===name)el.setAttribute('aria-current','page');else el.removeAttribute('aria-current')});
  if(name==='history') refreshHistory().catch(e=>toast(e.message));
  if(name==='library'&&templates.length) refreshCatalog().catch(e=>toast(e.message));
}
function opts(values,chosen,all){
  return '<option value="">'+all+'</option>'+[...new Set(values)].sort((a,b)=>a.localeCompare(b,'zh-CN')).map(v=>'<option '+(v===chosen?'selected ':'')+'value="'+esc(v)+'">'+esc(v)+'</option>').join('');
}
function visibleTemplates(mode){
  const f=filters[mode];
  return templates.filter(t=>(mode==='lib'||t.active)&&(!f.family||t.family===f.family)&&(!f.kind||t.kind===f.kind)&&(!f.active||String(t.active)===f.active));
}
function renderCatalog(mode){
  const f=filters[mode], pool=templates.filter(t=>mode==='lib'||t.active);
  if(f.family&&!pool.some(t=>t.family===f.family)) f.family='';
  const grouped=pool.filter(t=>!f.family||t.family===f.family);
  if(f.kind&&!grouped.some(t=>t.kind===f.kind)) f.kind='';
  const host=$(mode+'-filters');
  host.innerHTML='<select aria-label="筛选类型" data-filter="family">'+opts(pool.map(t=>t.family),f.family,'全部类型')+'</select><select aria-label="筛选种类" data-filter="kind">'+opts(grouped.map(t=>t.kind),f.kind,'全部种类')+'</select>';
  if(mode==='lib') host.innerHTML+='<select aria-label="筛选状态" data-filter="active"><option value="">全部状态</option><option value="1">已上架</option><option value="0">已下架</option></select>';
  if(mode==='lib') host.lastElementChild.value=f.active;
  host.onchange=e=>{const key=e.target.dataset.filter;f[key]=e.target.value;if(key==='family')f.kind='';renderCatalog(mode)};
  const rows=visibleTemplates(mode);
  $(mode+'-cards').innerHTML=rows.map(t=>card(t,mode)).join('')||'<p class="empty">当前分类暂无定版，可在素材库中导入。</p>';
  if(mode==='work'){
    $('catalog-count').textContent=rows.length+' 套';
    $('select-all').textContent=rows.length&&rows.every(t=>selected.has(t.id))?'取消本页全选':'全选当前结果';
    $('select-all').disabled=!rows.length;
    updateSubmit();
  }
}
function card(t,mode){
  const work=mode==='work', chosen=selected.has(t.id);
  const badge=work?'<span class="tick">'+svg('check')+'</span>':'';
  const photo='<span class="photo"><img loading="lazy" src="'+media(t.asset,true)+'" alt="'+esc(t.title)+'">'+badge+'</span>';
  const meta='<span class="card-meta"><strong>'+esc(t.title)+'</strong><small>'+esc(t.family)+' / '+esc(t.kind)+'</small></span>';
  const action=work?'pick':'preview';
  return '<article class="card '+(work&&chosen?'chosen':'')+'"><button class="'+(work?'choose':'lib-image')+'" data-act="'+action+'" data-id="'+t.id+'" '+(work?'aria-pressed="'+chosen+'"':'')+'>'+photo+meta+'</button>'+(work?'<button class="preview-btn" title="查看原始定版" aria-label="预览 '+esc(t.title)+'" data-act="preview" data-id="'+t.id+'">'+svg('eye')+'</button>':'<div class="manage-foot"><span class="state '+(t.active?'':'off')+'">'+(t.active?'已上架':'已下架')+'</span><button class="linkbtn" data-act="edit" data-id="'+t.id+'">编辑定版</button></div>')+'</article>';
}
function updateSubmit(){
  $('selected-count').textContent=selected.size+' 套';
  $('generate').disabled=!(face&&selected.size&&ready)||submitting;
  $('job-hint').textContent=!ready?'请检查本机 Codex 登录状态':!face?'请先添加人脸照片':!selected.size?'请选择至少一套定版':'将分别生成 '+selected.size+' 张效果图';
}
async function refreshCatalog(){
  templates=await api('templates');
  selected=new Set([...selected].filter(id=>templates.some(t=>t.id===id&&t.active)));
  renderCatalog('work');renderCatalog('lib');
}
const viewer = $('viewer');
const viewImage = $('view-image');
const viewerExpand = viewer.querySelector('[data-zoom-expand]');
const viewerZoom = setupImageZoom($('viewer-preview'));
viewImage.addEventListener('load', () => viewerZoom.setImageSize(viewImage.naturalWidth, viewImage.naturalHeight));

function expandViewer(expanded) {
  viewerZoom.relayout(() => viewer.classList.toggle('zoom-expanded', expanded));
  viewerExpand.textContent = expanded ? '退出全屏' : '全屏看图';
  viewerExpand.setAttribute('aria-expanded', String(expanded));
}

viewerExpand.addEventListener('click', () => expandViewer(!viewer.classList.contains('zoom-expanded')));
viewer.addEventListener('close', () => expandViewer(false));

function view(id,title,meta,item){
  $('view-lighting').href='/web/lighting.html?media='+id;
  $('view-title').textContent=title;$('view-meta').textContent=meta;
  $('view-download').hidden=!item;
  if(item)$('view-download').href='/api/items/'+item+'/download';
  viewerZoom.setImageSize(0, 0, {reset: true});
  viewer.showModal();
  const url = media(id);
  if (viewImage.getAttribute('src') === url && viewImage.complete && viewImage.naturalWidth) {
    viewerZoom.setImageSize(viewImage.naturalWidth, viewImage.naturalHeight);
  } else {
    viewImage.src = url;
  }
}
function uploadFace(file){
  if(!file)return;
  if(!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>20*1024*1024){toast('请选择 20 MB 以内的 JPG、PNG 或 WebP 照片。');return}
  if(faceUrl)URL.revokeObjectURL(faceUrl);
  face=file;nonce=crypto.randomUUID();faceUrl=URL.createObjectURL(file);
  $('face-preview').src=faceUrl;$('face-name').textContent=file.name;
  $('dropzone').hidden=true;$('face-picked').hidden=false;updateSubmit();
}
$('face').onchange=e=>uploadFace(e.target.files[0]);$('change-face').onclick=()=>$('face').click();
const zone=$('dropzone');zone.ondragover=e=>{e.preventDefault();zone.classList.add('over')};zone.ondragleave=()=>zone.classList.remove('over');
zone.ondrop=e=>{e.preventDefault();zone.classList.remove('over');uploadFace(e.dataTransfer.files[0])};
$('select-all').onclick=()=>{const rows=visibleTemplates('work'),all=rows.every(t=>selected.has(t.id));rows.forEach(t=>all?selected.delete(t.id):selected.add(t.id));nonce=crypto.randomUUID();renderCatalog('work')};
$('generate').onclick=async()=>{
  if(submitting||!face||!selected.size)return;submitting=true;updateSubmit();
  const body=new FormData();body.append('nonce',nonce);body.append('face',face);selected.forEach(id=>body.append('templates',id));
  try{const job=await api('batches',{method:'POST',body});latestBatch=job.id;nonce=crypto.randomUUID();location.hash='#history';toast('已提交，生成进度可在此查看。')}
  catch(e){toast(e.message)}finally{submitting=false;updateSubmit()}
};
function datalists(){
  const family=$('family').value.trim();
  const options=values=>[...new Set(values)].map(v=>'<option value="'+esc(v)+'"></option>').join('');
  $('families').innerHTML=options(templates.map(t=>t.family));
  $('kinds').innerHTML=options(templates.filter(t=>!family||t.family===family).map(t=>t.kind));
}
const lookMarker='灯效优先：';
const generationLooks=new Map(diyPresets.map(({id,description})=>[id,description]));
renderLightingOptions($('generation-look'),diyPresets);
const lookNames=['冷白顶光','金色轮廓光','红蓝双色','洋红舞台','青色镭射','荧光绿','青柠与紫','青色球光','暗红房间'];
const loadOriginalLooks=fetch('/web/vendor/openjutsu/looks.json').then(r=>r.json()).then(rows=>{
  rows.forEach(({name,prompt})=>generationLooks.set(name,prompt));
  renderLightingOptions($('generation-look'),rows.map(({name},index)=>({id:name,name:lookNames[index],group:'Openjutsu 舞台灯效'})));
}).catch(()=>{});

function splitLightingNote(note){
  const marker=note.startsWith(lookMarker)?0:note.lastIndexOf('\n'+lookMarker)+1;
  if(marker===0&&!note.startsWith(lookMarker))return {note,look:''};
  const look=note.slice(marker+lookMarker.length).trim();
  return look?{note:note.slice(0,marker).trimEnd(),look}:{note,look:''};
}

function updateCustomLook(){
  const custom=$('generation-look').value==='custom';
  $('custom-look-label').hidden=!custom;
  $('custom-look').required=custom;
}
$('generation-look').onchange=updateCustomLook;

function openEditor(t,draft=''){
  editId=t?.id||null;$('template-form').reset();$('form-error').textContent='';
  $('editor-title').textContent=t?'编辑定版':'导入定版';$('files-label').hidden=!!t;$('files').required=!t;
  $('title-label').hidden=!t;$('tpl-title').required=!!t;$('active-label').hidden=!t;
  $('tpl-title').value=t?.title||'';$('family').value=t?.family||'';$('kind').value=t?.kind||'';
  $('scene-label').hidden=!t;
  $('scene').value=t?.scene||'首次生成时自动读取定版图并保存画面细节。';
  const {note,look}=splitLightingNote(t?.note||'');
  $('note').value=note;$('active').checked=!!t?.active;$('save-template').textContent=t?'保存修改':'导入素材';
  const known=[...generationLooks].find(([,description])=>look===description);
  $('generation-look').value=draft?'custom':(known?.[0]||(look?'custom':''));
  $('custom-look').value=draft||(known?'':look);
  updateCustomLook();
  datalists();$('editor').showModal();
}
function openLightingDraft(){
  const value=sessionStorage.getItem(lightingDraftKey);
  if(!value)return;
  sessionStorage.removeItem(lightingDraftKey);
  const draft=JSON.parse(value);
  const template=templates.find(t=>t.id===draft.template&&t.asset===draft.asset);
  if(template)openEditor(template,draft.description);
  else toast('这套素材的定版已变更，请在当前定版里设置灯效。');
}
$('family').oninput=datalists;$('import').onclick=()=>openEditor();
$('template-form').onsubmit=async e=>{
  e.preventDefault();const save=$('save-template');save.disabled=true;$('form-error').textContent='';
  const values={family:$('family').value.trim(),kind:$('kind').value.trim(),note:$('note').value.trim()};
  try{
    const selection=$('generation-look').value;
    const look=selection==='custom'?$('custom-look').value.trim():generationLooks.get(selection);
    if(selection==='custom'&&!look)throw new Error('请填写自定义灯效。');
    if(look){
      values.note=[values.note,lookMarker+look].filter(Boolean).join('\n');
      if(values.note.length>600)throw new Error('定版要求与灯效合计超过 600 字，请缩短描述。');
    }
    if(editId)await api('templates/'+editId,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({...values,title:$('tpl-title').value.trim(),active:$('active').checked})});
    else{
      const files=[...$('files').files];if(!files.length||files.some(f=>f.size>20*1024*1024))throw new Error('请选择图片，每张最多 20 MB。');
      const body=new FormData();Object.entries(values).forEach(([k,v])=>body.append(k,v));files.forEach(f=>body.append('images',f));await api('templates',{method:'POST',body});
    }
    await refreshCatalog();$('editor').close();toast(editId?'定版已更新':'素材已导入');
  }catch(e){$('form-error').textContent=e.message}finally{save.disabled=false}
};
function renderHistory(){
  $('batches').innerHTML=batches.map(b=>{
    const done=b.items.filter(i=>i.state==='done').length, pending=b.items.some(i=>pendingStates.has(i.state));
    const heading='<div class="batch-head"><div><h2>'+esc(b.title)+'</h2><small>'+esc(b.created.replace('T',' '))+' · 已完成 '+done+' / '+b.items.length+' 张'+(pending?' · 正在处理':'')+'</small></div>'+(done?'<a class="secondary" href="/api/batches/'+b.id+'/download">打包下载（'+done+'）</a>':'')+'</div>';
    const items=b.items.map(i=>{
      const ok=i.state==='done',thumb=ok?i.result:i.asset;
      return '<article class="result"><button class="lib-image" data-act="result" data-id="'+i.id+'"><span class="photo"><img loading="lazy" alt="'+esc(i.title)+'" src="'+media(thumb,true)+'"><span class="state '+i.state+'">'+states[i.state]+'</span></span><span class="card-meta"><strong>'+esc(i.title)+'</strong><small>'+esc(i.family)+' / '+esc(i.kind)+'</small></span></button>'+(i.error?'<p class="reason">'+esc(i.error)+'</p>':'')+'<div class="actions">'+(ok?'<a class="linkbtn" href="/api/items/'+i.id+'/download">下载原图</a>':i.state==='failed'?'<button class="linkbtn" data-act="retry" data-id="'+i.id+'">重新生成</button>':'')+'</div></article>';
    }).join('');
    return '<article class="batch" id="batch-'+b.id+'">'+heading+'<div class="results">'+items+'</div></article>';
  }).join('')||'<p class="empty">暂无生成记录。上传人脸照片并选择定版后，结果会出现在这里。</p>';
}
let historyRequest;
async function refreshHistory(){
  if(historyRequest)return historyRequest;
  historyRequest=(async()=>{
    batches=await api('batches');renderHistory();clearTimeout(pollTimer);
    if(batches.some(b=>b.items.some(i=>pendingStates.has(i.state))))pollTimer=setTimeout(()=>refreshHistory().catch(e=>toast(e.message)),3500);
    if(latestBatch&&page()==='history'){document.getElementById('batch-'+latestBatch)?.scrollIntoView({block:'nearest'});latestBatch=null}
  })();try{await historyRequest}finally{historyRequest=null}
}
function film(){
  const seed=batches.find(b=>b.title==='首轮上镜样片');
  const ids=seed?.items.filter(i=>i.result).map(i=>i.result)||[];
  const frames=ids.length>=3?[ids[1],ids[0],ids[2]]:templates.slice(0,3).map(t=>t.asset);
  $('film').innerHTML=frames.map(id=>'<img alt="" src="'+media(id,true)+'">').join('');
}
document.addEventListener('click',async e=>{
  const close=e.target.closest('[data-close]');if(close){$(close.dataset.close).close();return}
  const btn=e.target.closest('[data-act]');if(!btn)return;
  const id=Number(btn.dataset.id),act=btn.dataset.act,t=templates.find(t=>t.id===id);
  if(act==='pick'){selected.has(id)?selected.delete(id):selected.add(id);nonce=crypto.randomUUID();renderCatalog('work');return}
  if(act==='edit')openEditor(t);
  if(act==='preview')view(t.asset,t.title,'原始定版 · '+t.family+' / '+t.kind);
  if(act==='result'){const i=batches.flatMap(b=>b.items).find(i=>i.id===id);if(i)view(i.result||i.asset,i.title,i.result?'上镜效果':'原始定版 · '+states[i.state],i.result?i.id:null)}
  if(act==='retry'){btn.disabled=true;try{await api('items/'+id+'/retry',{method:'POST'});await refreshHistory()}catch(e){btn.disabled=false;toast(e.message)}}
});
$('refresh').onclick=()=>refreshHistory().catch(e=>toast(e.message));
window.addEventListener('hashchange',route);
async function start(){
  route();
  try{
    const [,,engine]=await Promise.all([refreshCatalog(),refreshHistory(),api('engine')]);
    ready=engine.ready;$('engine').title=engine.message;$('engine').innerHTML='<span></span>'+esc(ready?'Codex 已登录':'引擎待连接');$('engine').classList.toggle('online',ready);updateSubmit();film();
    if(page()==='library'){
      await loadOriginalLooks;
      openLightingDraft();
    }
  }catch(e){$('load-error').hidden=false;$('load-error').textContent=e.message}
}
start();

