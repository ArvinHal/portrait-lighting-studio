import {init, setAssets, draw} from './vendor/photo/renderer.js';
import {diyPresets, lightingDraftKey, renderLightingOptions} from './lighting-presets.js';
import {setupImageZoom} from './image-zoom.js';

const el=id=>document.getElementById(id);
const demo=document.documentElement.dataset.mode==='demo';
const roles={key:'主光',fill:'补光',rim:'轮廓光'};
const fixtures={'Octabox (Soft)':'八角柔光箱','Beauty Dish (Silver)':'银色美人碟','Fresnel Spotlight':'菲涅尔聚光灯','Hard Snoot':'束光筒','Stripbox':'条形柔光箱','Direct Flash':'直射闪光'};
const scenes={rembrandt_classic:'伦勃朗侧光',high_fashion_beauty:'棚拍美人光',golden_hour_window:'暖窗侧光',cinematic_film_noir:'暗调侧光',direct_on_camera_flash:'正面闪光'};
const ranges={azimuth:['水平方位',-180,180,1,'°'],elevation:['仰角',-90,90,1,'°'],distance:['相对距离',.4,2.4,.02,''],intensity:['强度',0,3,.01,''],kelvin:['色温',2000,10000,50,' K']};
const gels = {'中性白':'#ffffff','金琥珀':'#ffc567','珊瑚粉':'#ff96a8','洋红':'#ff73ce','紫罗兰':'#b590ff','钴蓝':'#7498ff','冰青':'#65e5ff','青绿':'#80ffc3'};
const presets=Object.fromEntries(diyPresets.map(({id,rig})=>[id,rig]));
const sources=new Map(), pending=new Map();
const workerUrl=new URL('./lighting-worker.js',import.meta.url);
if(demo){
  workerUrl.searchParams.set('demo','1');
  const version=new URL(import.meta.url).searchParams.get('v');
  if(version)workerUrl.searchParams.set('v',version);
}
const worker=new Worker(workerUrl,{type:'module'});
let serial=0, role='key', rig, profiles, base, demoSource, workerFailure, busy=false, ready=false;
const rad=degrees=>degrees*Math.PI/180;
const canvas=(w,h)=>Object.assign(document.createElement('canvas'),{width:w,height:h});
const notify=(msg,error=false)=>{el('progress').textContent=msg;el('progress').classList.toggle('error',error)};
const current=()=>demo?demoSource:sources.get(Number(el('sources').value));
const key=()=>demo?'portrait-studio.demo.rigs.v1':'portrait-studio.rigs.v1.'+current().asset;
const previewPanel = el('lighting-preview');
const previewDialog = el('lighting-preview-dialog');
const expandPreview = previewPanel.querySelector('[data-zoom-expand]');
const previewZoom = setupImageZoom(previewPanel);
previewZoom.setImageSize(0, 0);

function setExpandedPreview(expanded) {
  expandPreview.textContent = expanded ? '退出全屏' : '全屏看图';
  expandPreview.setAttribute('aria-expanded', String(expanded));
}

expandPreview.addEventListener('click', () => {
  previewZoom.relayout(() => {
    if (previewDialog.open) previewDialog.close();
    else {
      previewDialog.append(previewPanel);
      previewDialog.showModal();
      setExpandedPreview(true);
      expandPreview.focus();
    }
  });
});

previewDialog.addEventListener('close', () => {
  previewZoom.relayout(() => el('lighting-preview-anchor').append(previewPanel));
  setExpandedPreview(false);
  expandPreview.focus();
});
async function json(url){const r=await fetch(url);if(!demo&&r.status===401)location.replace('/login');if(!r.ok)throw Error('素材读取失败 '+r.status);return r.json()}
function saved(){return JSON.parse(localStorage.getItem(key())||'[]')}
worker.onmessage=({data})=>{
  if(busy&&data.modelRetrying){
    notify('网络较慢，正在重试模型下载，已下载部分会保留。');
    return;
  }
  if(busy&&typeof data.downloaded==='number'){
    notify(data.downloaded<1?`正在加载深度模型 · ${Math.floor(100*data.downloaded)}%`:'模型已加载，正在分析照片…');
    return;
  }
  const job=pending.get(data.id);
  if(!job)return;
  pending.delete(data.id);
  if(data.error)job.reject(Error(data.error));else job.resolve(data.result);
};
worker.onerror=event=>{
  workerFailure=Error(event.message||'模型运行出错，请刷新后重试。');
  for(const job of pending.values())job.reject(workerFailure);
  pending.clear();
};
async function infer(task,image){
  if(workerFailure)throw workerFailure;
  const id=++serial, bitmap=await createImageBitmap(image);
  return new Promise((resolve,reject)=>{pending.set(id,{resolve,reject});worker.postMessage({id,task,bitmap},[bitmap])});
}
function setBusy(value){
  busy=value;
  for(const id of ['sources','fit-face','reset-face','demo-photo','retry-demo'])el(id).disabled=value;
  for(const id of ['settings','rig','save','download','export-rig','import-rig'])el(id).disabled=value||!ready;
  el('apply-generation').disabled=value||!ready||!current()?.template;
}
async function run(action){
  if(busy)return;
  setBusy(true);
  try{await action()}catch(e){notify('处理失败：'+e.message,true)}finally{setBusy(false)}
}
function loadRigs(){
  el('rig').replaceChildren();
  renderLightingOptions(el('rig'), [
    ...Object.entries(scenes).map(([id,name])=>({id,name,group:'经典棚拍'})),
    ...diyPresets,
    ...saved().map(({name})=>({id:'saved:'+name,name,group:'我的方案'})),
  ]);
  const last=localStorage.getItem(key()+'.default');
  if(last && [...el('rig').options].some(o=>o.value===last))el('rig').value=last;
}
function downloadBlob(blob,name){
  const a=document.createElement('a');a.download=name;a.href=URL.createObjectURL(blob);a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000);
}
function validateRig(spec){
  if(!spec||!Number.isFinite(spec.source_mix)||spec.source_mix<0||spec.source_mix>1)throw Error('原图光混合比例无效。');
  if(spec.lookDescription!==undefined&&(typeof spec.lookDescription!=='string'||spec.lookDescription.length>180)){
    throw Error('灯效描述须在 180 字以内。');
  }
  for(const slot of Object.keys(roles)){
    const lamp=spec[slot];
    if(!lamp||typeof lamp.enabled!=='boolean'||!Object.hasOwn(profiles,lamp.modifier))throw Error('灯具参数无效。');
    if(lamp.color!==undefined && (typeof lamp.color!=='string'||!/^#[\da-f]{6}$/i.test(lamp.color))) {
      throw Error('自选灯色须使用六位十六进制颜色。');
    }
    for(const [field,[,min,max]] of Object.entries(ranges)){
      if(!Number.isFinite(lamp[field])||lamp[field]<min||lamp[field]>max)throw Error('灯位参数超出范围。');
    }
  }
  return spec;
}
function readRig(spec,legacy){
  const result=structuredClone(spec);
  if(legacy)result.source_mix=0;
  delete result.ambient_intensity;
  for(const k of Object.keys(roles))if(result[k])result[k].distance??=1.1;
  return validateRig(result);
}
function applyRig(){
  const value=el('rig').value;
  const spec=value.startsWith('saved:')?saved().find(i=>i.name===value.slice(6))?.rig:presets[value];
  if(!spec)return;
  rig=readRig(spec,spec.source_mix===undefined);
  rig.lookDescription=diyPresets.find(p=>p.id===value)?.description||rig.lookDescription||'';
  el('scheme-name').value=value.startsWith('saved:')?value.slice(6):'';
  panel();render();
}
async function prepare(image){
  const maps=await infer('depth',image);
  el('output').width=image.width;el('output').height=image.height;
  await setAssets({original_png_url:image,depth_png_url:{bytes:maps.depth,width:maps.width,height:maps.height},
    normals_png_url:{bytes:maps.normals,width:maps.width,height:maps.height}});
  ready=true;render();
}
async function loadSource(url='/api/media/'+current().id, decoded){
  ready=false;
  el('retry-demo').hidden=true;
  el('reset-face').hidden=true;el('fit-face').value='';
  el('output').width=1;el('output').height=1;
  previewZoom.setImageSize(0, 0);
  notify(demo?'正在分析照片。首次分析需加载约 99 MB 的深度模型…':'正在本机估计深度和表面方向…');
  const original=el('original');
  original.src=url;
  if(!decoded)await original.decode();
  const img=decoded||original;
  const scale=Math.min(1,3072/Math.max(img.naturalWidth,img.naturalHeight));
  base=canvas(Math.max(1,Math.round(img.naturalWidth*scale)),Math.max(1,Math.round(img.naturalHeight*scale)));
  base.getContext('2d').drawImage(img,0,0,base.width,base.height);
  previewZoom.setImageSize(base.width, base.height);
  loadRigs();applyRig();
  try {
    await prepare(base);
  } catch(error) {
    if(demo)el('retry-demo').hidden=false;
    throw error;
  }
  notify('原光估算完成，可调灯或下载 · '+base.width+' × '+base.height+' px');
}
async function loadDemoPhoto(file){
  if(!/\.(?:jpe?g|png|webp)$/i.test(file.name)||file.size>20*1024*1024){
    throw Error('请选择 20 MB 以内的 JPG、PNG 或 WebP 照片。');
  }
  const url=URL.createObjectURL(file);
  try{
    const image=new Image();
    image.src=url;
    try{await image.decode()}catch{throw Error('无法读取这张照片，请重新选择。')}
    if(image.naturalWidth*image.naturalHeight>36_000_000)throw Error('照片超过 3600 万像素，请缩小后重试。');
    if(demoSource)URL.revokeObjectURL(demoSource.url);
    demoSource={url,title:file.name.replace(/\.[^.]+$/,'')||'布光效果'};
    await loadSource(url,image);
  }finally{
    if(demoSource?.url!==url)URL.revokeObjectURL(url);
  }
}
function colorChannels(hex) {
  return [1,3,5].map(index=>{
    const channel=parseInt(hex.slice(index,index+2),16)/255;
    return channel<=.04045?channel/12.92:((channel+.055)/1.055)**2.4;
  });
}
function lightingState(){
  const lights=Object.keys(roles).map(k=>{
    const lamp=rig[k],a=rad(lamp.azimuth),e=rad(lamp.elevation);
    const vector=[Math.sin(a)*Math.cos(e),-Math.sin(e),Math.cos(a)*Math.cos(e)];
    const target=[.5,.34,.64],d=lamp.distance*.80;
    const profile=profiles[lamp.modifier];
    return {type:'spotlight',enabled:lamp.enabled,position:target.map((v,i)=>v+d*vector[i]),
      direction:vector.map(n=>-n),color:lamp.color?colorChannels(lamp.color):[1,1,1],
      color_temperature:lamp.color?null:lamp.kelvin,
      intensity:lamp.intensity*2.4,falloff:profile.falloff_exponent*.5,cone_angle:rad(profile.beam_angle_deg/2),
      softness:profile.edge_softness,wrap:profile.wrap_factor,affects:'all'};
  });
  return {ambient:0,sourceMix:rig.source_mix,lights,shadowStyle:'off',debugView:'render'};
}
function render(){if(ready&&rig)draw(lightingState());if(rig)radar()}
function point(lamp){
  const radius=lamp.distance/2.4;
  return [250+Math.sin(rad(lamp.azimuth))*radius*218,100+Math.cos(rad(lamp.azimuth))*radius*79];
}
function radar(){
  const ctx=el('radar').getContext('2d');
  ctx.clearRect(0,0,500,204);ctx.strokeStyle='#bed0c0';ctx.lineWidth=1.4;
  ctx.beginPath();ctx.ellipse(250,100,218,79,0,0,Math.PI*2);ctx.stroke();
  ctx.font='17px sans-serif';ctx.fillStyle='#425c50';ctx.fillText('人物',231,103);ctx.fillText('机位',231,198);
  for(const [k,label] of Object.entries(roles)){
    const [x,y]=point(rig[k]);ctx.strokeStyle=rig[k].enabled?'#468a74':'#a7b4a9';ctx.beginPath();ctx.moveTo(250,110);ctx.lineTo(x,y);ctx.stroke();
    ctx.beginPath();ctx.arc(x,y,k===role?9:6,0,Math.PI*2);ctx.fillStyle=rig[k].enabled?'#12695c':'#95a499';ctx.fill();ctx.fillText(label,Math.min(x+10,438),Math.max(18,y-5));
  }
}
function panel(){
  const lamp=rig[role];
  for(const button of el('slots').children)button.setAttribute('aria-pressed',String(button.dataset.role===role));
  el('enabled').checked=lamp.enabled;el('modifier').value=lamp.modifier;
  el('color-mode').value=lamp.color?'rgb':'kelvin';
  el('gel-controls').hidden=!lamp.color;
  el('lamp-color').value=lamp.color||'#ffffff';
  el('color-value').textContent=lamp.color?.toUpperCase()||'';
  el('l-kelvin').closest('label').hidden=!!lamp.color;
  for(const chip of el('gel-swatches').children){
    chip.setAttribute('aria-pressed',String(chip.dataset.color===lamp.color?.toLowerCase()));
  }
  const ambient=Math.round(rig.source_mix*100);
  el('ambient').value=ambient;
  el('ambient-value').textContent=ambient+'%';
  el('rig-description').textContent=rig.lookDescription||'';
  for(const [id,spec] of Object.entries(ranges)){
    el('l-'+id).value=lamp[id];el('v-'+id).textContent=Number(lamp[id].toFixed(2))+spec[4];
  }
  radar();
}
function lightingChanged(){
  rig.lookDescription='';
  panel();
  render();
}
function controls(){
  for(const [k,label] of Object.entries(roles)){
    const b=document.createElement('button');b.textContent=label;b.dataset.role=k;
    b.onclick=()=>{role=k;panel()};el('slots').append(b);
  }
  for(const [label,color] of Object.entries(gels)){
    const chip=document.createElement('button');
    chip.type='button';
    chip.dataset.color=color;
    chip.title=label;
    chip.setAttribute('aria-label',label);
    chip.style.setProperty('--gel',color);
    chip.onclick=()=>{rig[role].color=color;lightingChanged()};
    el('gel-swatches').append(chip);
  }
  for(const name of Object.keys(profiles))el('modifier').add(new Option(fixtures[name]||name,name));
  for(const [id,[label,min,max,step]] of Object.entries(ranges)){
    const row=document.createElement('label');row.className='range';row.textContent=label;
    const output=document.createElement('output');output.id='v-'+id;
    const slider=document.createElement('input');Object.assign(slider,{type:'range',id:'l-'+id,min,max,step});
    slider.oninput=()=>{rig[role][id]=slider.valueAsNumber;lightingChanged()};row.append(output,slider);el('sliders').append(row);
  }
  el('enabled').onchange=e=>{rig[role].enabled=e.target.checked;lightingChanged()};
  el('modifier').onchange=e=>{rig[role].modifier=e.target.value;lightingChanged()};
  el('color-mode').onchange=e=>{
    if(e.target.value==='rgb')rig[role].color=el('lamp-color').value;
    else delete rig[role].color;
    lightingChanged();
  };
  el('lamp-color').oninput=e=>{rig[role].color=e.target.value;lightingChanged()};
  el('ambient').oninput=e=>{rig.source_mix=e.target.valueAsNumber/100;lightingChanged()};
  const chart=el('radar');
  const xy=e=>{const r=chart.getBoundingClientRect();return [(e.clientX-r.left)*500/r.width,(e.clientY-r.top)*204/r.height]};
  chart.onpointerdown=e=>{
    if(busy||!ready)return;
    const [x,y]=xy(e);
    role=Object.keys(roles).reduce((best,k)=>{const [a,b]=point(rig[k]),[c,d]=point(rig[best]);return Math.hypot(a-x,b-y)<Math.hypot(c-x,d-y)?k:best},role);
    panel();chart.setPointerCapture(e.pointerId);
  };
  chart.onpointermove=e=>{
    if(!chart.hasPointerCapture(e.pointerId)||busy)return;
    const [x,y]=xy(e),dx=(x-250)/218,dy=(y-100)/79;
    rig[role].azimuth=Math.round(Math.atan2(dx,dy)*180/Math.PI);
    rig[role].distance=Math.max(.4,Math.min(2.4,2.4*Math.hypot(dx,dy)));lightingChanged();
  };
}

function generationDescription() {
  const lines=Object.entries(roles).flatMap(([slot,label])=>{
    const lamp=rig[slot];
    if(!lamp.enabled||lamp.intensity===0)return [];
    const angle=Math.abs(lamp.azimuth);
    const side=angle>=175?'正后方':angle<=5?'正前方':lamp.azimuth<0?'画面左侧':'画面右侧';
    const color=lamp.color?'RGB '+lamp.color:lamp.kelvin+' K';
    return [`${label}用${fixtures[lamp.modifier]||lamp.modifier}，${side}（方位 ${lamp.azimuth}°，仰角 ${lamp.elevation}°），${color}，相对距离 ${lamp.distance.toFixed(2)}，强度 ${lamp.intensity.toFixed(2)}。`];
  });
  if(rig.source_mix===1)return '使用定版原图的照明、阴影和反光，保留原机位和人物动作。';
  const description=lines.length?[rig.lookDescription,...lines].filter(Boolean).join(''):'三灯全关，布光结果为全黑。';
  const mix=rig.source_mix?`再以 ${Math.round(rig.source_mix*100)}% 比例混回原图照明。`:'';
  return '减弱参考图中大范围的原光，按启用的灯重新布光。保留本人的五官、妆色、发丝与皮肤纹理。'+description+mix+'保留原机位和人物动作。';
}

// FaceChain's crop_and_paste geometry: estimate the least-squares similarity
// between five paired landmarks. Canvas uses the equivalent 2x3 affine matrix.
function fitTransform(src,dst){
  const mean=pts=>pts.reduce(([x,y],[u,v])=>[x+u/5,y+v/5],[0,0]);
  const [sx,sy]=mean(src),[tx,ty]=mean(dst);
  let dot=0,cross=0,norm=0;
  src.forEach(([x,y],i)=>{const u=dst[i][0]-tx,v=dst[i][1]-ty;x-=sx;y-=sy;dot+=x*u+y*v;cross+=x*v-y*u;norm+=x*x+y*y});
  if(norm<1)throw Error('五官关键点不足。');
  const a=dot/norm,b=cross/norm;return [a,b,-b,a,tx-a*sx+b*sy,ty-b*sx-a*sy];
}
async function fitFace(file){
  if(!file||!base||!ready)return;
  if(file.size>20*1024*1024)throw Error('请选择 20 MB 以内的单人照片。');
  notify('正在检测两张图的五官并对齐…');
  const source=await createImageBitmap(file);
  try{
    const from=await infer('face',source),to=await infer('face',base);
    const composite=canvas(base.width,base.height),ctx=composite.getContext('2d');
    ctx.setTransform(...fitTransform(from.points,to.points));ctx.drawImage(source,0,0);ctx.resetTransform();
    ctx.globalCompositeOperation='destination-in';
    ctx.translate(to.cx,to.cy+to.h*.02);ctx.scale(to.w*.51,to.h*.55);
    const mask=ctx.createRadialGradient(0,0,.68,0,0,1);
    mask.addColorStop(0,'white');mask.addColorStop(1,'transparent');
    ctx.fillStyle=mask;ctx.fillRect(-2*base.width,-2*base.height,4*base.width,4*base.height);
    ctx.resetTransform();ctx.globalCompositeOperation='destination-over';ctx.drawImage(base,0,0);
    await prepare(composite);el('reset-face').hidden=false;notify('已完成本地五点试贴，可继续调灯。');
  }finally{source.close();el('fit-face').value=''}
}
async function loadStudioSources(){
  const [catalog,history]=await Promise.all([json('/api/templates'),json('/api/batches')]);
  const templatesByAsset=new Map(catalog.map(t=>[t.asset,t.id]));
  function add(group,id,asset,title){
    if(sources.has(id))return;sources.set(id,{id,asset,title,template:templatesByAsset.get(asset)});group.append(new Option(title,id));
  }
  const results=document.createElement('optgroup');results.label='生成记录';
  history.forEach(batch=>batch.items.filter(i=>i.state==='done'&&i.result).forEach(i=>add(results,i.result,i.asset,i.title+' · 批次 '+batch.id)));
  const templates=document.createElement('optgroup');templates.label='原始定版';
  catalog.forEach(t=>add(templates,t.asset,t.asset,t.title));el('sources').append(results,templates);
  if(!sources.size)throw Error('请先在素材库导入定版。');
  const mid=Number(new URLSearchParams(location.search).get('media'));
  if(sources.has(mid))el('sources').value=mid;
  el('sources').onchange=()=>run(loadSource);
  el('apply-generation').onclick=()=>{
    const {asset,template}=current();
    sessionStorage.setItem(lightingDraftKey,JSON.stringify({asset,template,description:generationDescription()}));
    location.assign('/#library');
  };
  el('fit-face').onchange=e=>run(()=>fitFace(e.target.files[0]));
  el('reset-face').onclick=()=>run(async()=>{await prepare(base);el('reset-face').hidden=true;notify('已恢复输入画面，可继续调灯。')});
}
async function start(){
  await Promise.all([
    json('./vendor/studiolight/modifiers.json').then(mods=>{profiles=mods}),
    ...Object.keys(scenes).map(async name=>{presets[name]=await json('./vendor/studiolight/'+name+'.json')}),
    ...(demo?[]:[import('./access.js'),loadStudioSources()]),
  ]);
  await init(el('output'));controls();
  el('rig').onchange=applyRig;
  el('save').onclick=()=>{
    const name=el('scheme-name').value.trim();
    if(!name)return notify('请先填写方案名称。',true);
    try{const list=saved().filter(s=>s.name!==name);list.push({name,rig});localStorage.setItem(key(),JSON.stringify(list));
      localStorage.setItem(key()+'.default','saved:'+name);loadRigs();notify('已保存方案「'+name+'」。');
    }catch(e){notify('保存失败：'+e.message,true)}
  };
  el('export-rig').onclick=()=>{
    const name=el('scheme-name').value.trim()||el('rig').selectedOptions[0]?.textContent||'自定义';
    downloadBlob(new Blob([JSON.stringify({version:2,name,rig},null,2)],{type:'application/json'}),name+'.json');
  };
  el('import-rig').onclick=()=>el('rig-file').click();
  el('rig-file').onchange=async e=>{
    try{
      const file=e.target.files[0];if(!file)return;if(file.size>64000)throw Error('方案文件过大。');
      const data=JSON.parse(await file.text());
      if(![1,2].includes(data.version)||!data.rig||typeof data.name!=='string'||!data.name.trim()||data.name.length>40)throw Error('方案格式无效。');
      rig=readRig(data.rig,data.version===1);el('scheme-name').value=data.name;el('rig').selectedIndex=-1;panel();render();notify('已导入方案，可保存。');
    }catch(e){notify('导入失败：'+e.message,true)}finally{el('rig-file').value=''}
  };
  el('download').onclick=()=>{
    const title=current().title+'-'+(el('scheme-name').value||el('rig').selectedOptions[0]?.textContent||'自定义');
    el('output').toBlob(blob=>{if(!blob)return notify('导出失败',true);
      downloadBlob(blob,title+'.png')},'image/png');
  };
  if(demo){
    el('retry-demo').onclick=()=>run(()=>loadSource(demoSource.url));
    el('save').textContent='保存到此浏览器';
    el('demo-photo').onchange=event=>{
      const input=event.currentTarget, file=input.files[0];
      input.value='';
      if(file)run(()=>loadDemoPhoto(file));
    };
    setBusy(false);
    notify('选择一张照片开始调光。');
  }else await run(loadSource);
}
start().catch(e=>notify('无法启动灯光调试：'+e.message,true));
