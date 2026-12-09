import * as ort from './vendor/ort/ort.wasm.min.mjs';
import {estimateExposure} from './material-estimate.js';

ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = new URL('./vendor/ort/', import.meta.url).href;
const sessions = new Map();
const demo = new URL(location.href).searchParams.has('demo');
const modelCacheName = 'portrait-lighting-depth-v2';
const stallTimeout = 30000;
let depthDownload;

// Time out a stalled connection, even in the middle of a response. A slow
// connection that continues to deliver bytes gets the full time it needs.
async function fetchModelBytes(url, capacity, reload) {
  const controller = new AbortController();
  let timer;
  function resetTimer() {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), stallTimeout);
  }
  resetTimer();
  try {
    const response = await fetch(url, {signal: controller.signal, cache: reload ? 'reload' : 'default'});
    if (!response.ok || !response.body) throw Error('模型下载请求失败');
    const reader = response.body.getReader();
    const bytes = new Uint8Array(capacity);
    let length = 0;
    resetTimer();
    for (;;) {
      const {done, value} = await reader.read();
      if (done) return bytes.subarray(0, length);
      if (length + value.length > capacity) throw Error('模型文件长度超出预期');
      bytes.set(value, length);
      length += value.length;
      resetTimer();
    }
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

async function retryModel(read, onRetry) {
  for (const delay of [0, 600, 1800]) {
    if (delay) {
      onRetry();
      await new Promise(resolve => setTimeout(resolve, delay));
    }
    try {
      return await read(delay > 0);
    } catch (error) {
      if (delay === 1800) throw error;
    }
  }
}

async function getModelPart(cache, url, length, onRetry) {
  try {
    const cached = await cache?.match(url);
    if (cached) {
      const bytes = new Uint8Array(await cached.arrayBuffer());
      if (bytes.length === length) return bytes;
    }
  } catch {} // Use the network if browser storage is unavailable.
  const bytes = await retryModel(async reload => {
    const part = await fetchModelBytes(url, length, reload);
    if (part.length !== length) throw Error('模型分段不完整');
    return part;
  }, onRetry);
  try {
    await cache?.put(url, new Response(bytes));
  } catch {} // Storage quota should never prevent relighting.
  return bytes;
}

async function downloadDemoModel() {
  const folder = new URL('./vendor/depth-anything/parts-v2/', import.meta.url);
  const onRetry = () => self.postMessage({modelRetrying:true});
  try {
    if (!depthDownload) {
      const manifest = await retryModel(async reload => {
        const bytes = await fetchModelBytes(new URL('model.json', folder), 4096, reload);
        return JSON.parse(new TextDecoder().decode(bytes));
      }, onRetry);
      const {size, chunkSize, sha256} = manifest;
      if (!Number.isSafeInteger(size) || !Number.isSafeInteger(chunkSize)
          || chunkSize < 1 || size < chunkSize || !/^[a-f0-9]{64}$/.test(sha256)) {
        throw Error('深度模型清单格式异常');
      }
      depthDownload = {...manifest, bytes:new Uint8Array(size), completed:new Set(), loaded:0};
    }
    const download = depthDownload;
    const {size, chunkSize, sha256, bytes, completed} = download;
    const count = Math.ceil(size / chunkSize);
    let cache;
    try {cache = await self.caches?.open(modelCacheName);} catch {}
    let next = 0;
    let failure;
    const progress = () => self.postMessage({downloaded:download.loaded / size});
    progress();
    async function downloadParts() {
      while (next < count && !failure) {
        const index = next++;
        if (completed.has(index)) continue;
        const url = new URL(`depth-${index}.bin`, folder);
        url.searchParams.set('model', sha256);
        const offset = index * chunkSize;
        try {
          const part = await getModelPart(cache, url, Math.min(chunkSize, size - offset), onRetry);
          bytes.set(part, offset);
          completed.add(index);
          download.loaded += part.length;
          progress();
        } catch (error) {
          failure ??= error;
        }
      }
    }
    // Let in-flight parts finish before permitting a manual retry.
    await Promise.all(Array.from({length:4}, downloadParts));
    if (failure) throw failure;
    return bytes;
  } catch (error) {
    console.warn('深度模型下载失败', error);
    throw Error('深度模型下载中断。请检查网络后点「重试处理」，已下载部分会继续使用。');
  }
}

async function session(name) {
  const models = {depth:'depth-anything/model.onnx', face:'yunet/yunet.onnx'};
  if (!sessions.has(name)) {
    const model = async () => {
      const input = demo && name === 'depth'
        ? await downloadDemoModel()
        : new URL('./vendor/' + models[name], import.meta.url).href;
      const inference = await ort.InferenceSession.create(input, {executionProviders:['wasm']});
      if (demo && name === 'depth') depthDownload = undefined;
      return inference;
    };
    sessions.set(name, model().catch(error => { sessions.delete(name); throw error; }));
  }
  return sessions.get(name);
}

// Letterbox fixed-size models; keep image aspect and multiples of 14 for DPT.
function prepare(bitmap, w, h, rgb) {
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d', {willReadFrequently:true});
  const scale = Math.min(w / bitmap.width, h / bitmap.height);
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const x = Math.floor((w - width) / 2), y = Math.floor((h - height) / 2);
  ctx.fillStyle = rgb ? '#777' : '#000';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bitmap, x, y, width, height);
  const pixels = ctx.getImageData(0, 0, w, h).data;
  const data = new Float32Array(3 * w * h);
  const mean = [.485,.456,.406], std = [.229,.224,.225];
  for (let p = 0; p < w * h; p++) {
    for (let c = 0; c < 3; c++) {
      data[c*w*h+p] = rgb ? (pixels[4*p+c]/255-mean[c])/std[c] : pixels[4*p+2-c];
    }
  }
  return {tensor:new ort.Tensor('float32', data, [1,3,h,w]), x,y,width,height,scale};
}

async function geometry(bitmap) {
  const model = await session('depth');
  const shape = model.inputMetadata[0].shape;
  const scale = 518 / Math.max(bitmap.width,bitmap.height);
  const dim = n => Math.max(28, Math.round(n*scale/14)*14);
  const w = typeof shape[3]==='number' ? shape[3] : dim(bitmap.width);
  const h = typeof shape[2]==='number' ? shape[2] : dim(bitmap.height);
  const prep = prepare(bitmap, w, h, true);
  const output = await model.run({[model.inputNames[0]]:prep.tensor});
  const prediction = output[model.outputNames[0]];
  const [oh,ow] = prediction.dims.slice(-2);
  const width = Math.max(1,Math.round(prep.width/w*ow));
  const height = Math.max(1,Math.round(prep.height/h*oh));
  const x0=Math.min(ow-width, Math.round(prep.x/w*ow)), y0=Math.min(oh-height,Math.round(prep.y/h*oh));
  const depth = new Float32Array(width*height);
  for (let y=0; y<height; y++) {
    const at=(y+y0)*ow+x0;
    depth.set(prediction.data.subarray(at,at+width), y*width);
  }
  const sorted = depth.slice().sort();
  const lo=sorted[Math.floor(sorted.length*.01)], hi=sorted[Math.floor(sorted.length*.99)];
  if(hi>lo){
    for(let i=0;i<depth.length;i++) depth[i]=Math.min(1,Math.max(0,(depth[i]-lo)/(hi-lo)));
  }else depth.fill(.5);
  const maps=surfaceMaps(depth.slice(),width,height);
  const exposure=estimateExposure(bitmap,width,height,depth,maps.normals);
  const radius=Math.max(2,Math.round(Math.max(width,height)*.018));
  blurField(exposure,width,height,gaussianKernel(radius),new Float32Array(depth.length));
  for (let p=0; p<depth.length; p++) maps.depth[4*p+1]=128+120*exposure[p];
  // Landmark guidance affects only how the new lamps reach the cheeks.
  try {
    refineFaceNormals(maps,await detectFaces(bitmap),bitmap.width,bitmap.height);
  } catch(error) {
    console.warn('面部曲率细化不可用，本图继续使用深度法线。',error);
  }
  return maps;
}

// A monocular depth discontinuity has no usable surface normal. Estimate slopes
// only from locally coherent samples, then interpolate through the missing ones.
// The filter acts on lighting geometry in model space; the photo stays full size.
function gaussianKernel(radius) {
  const sigma = radius / 2;
  const kernel = Float32Array.from({length: 2 * radius + 1}, (_, i) =>
    Math.exp(-.5 * ((i - radius) / sigma) ** 2));
  const sum = kernel.reduce((a, b) => a + b, 0);
  return kernel.map(value => value / sum);
}

function blurField(input, width, height, kernel, scratch) {
  const radius = (kernel.length - 1) / 2;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let k = -radius; k <= radius; k++) {
        sum += kernel[k + radius] * input[row + Math.max(0, Math.min(width - 1, x + k))];
      }
      scratch[row + x] = sum;
    }
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let k = -radius; k <= radius; k++) {
        sum += kernel[k + radius] * scratch[Math.max(0, Math.min(height - 1, y + k)) * width + x];
      }
      input[y * width + x] = sum;
    }
  }
}

function surfaceMaps(depth, width, height) {
  const count = depth.length;
  const slopeX = new Float32Array(count), slopeY = new Float32Array(count);
  const support = new Float32Array(count);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const above = Math.max(0, y - 1) * width, below = Math.min(height - 1, y + 1) * width;
    for (let x = 0; x < width; x++) {
      const i = row + x, center = depth[i];
      const left = depth[row + Math.max(0, x - 1)], right = depth[row + Math.min(width - 1, x + 1)];
      const top = depth[above + x], bottom = depth[below + x];
      const jump = Math.max(Math.abs(center - left), Math.abs(center - right),
        Math.abs(center - top), Math.abs(center - bottom));
      const weight = 1 / (1 + (jump / .010) ** 4);
      support[i] = weight;
      slopeX[i] = weight * (left - right) * width * .23;
      slopeY[i] = weight * (top - bottom) * height * .23;
    }
  }

  // Use the same footprint and weights in numerator and denominator. Damping
  // the normal to frontal at each rejected pixel would trace an extra outline.
  const radius = Math.max(2, Math.round(Math.max(width, height) * .021));
  const kernel = gaussianKernel(radius), scratch = new Float32Array(count);
  for (const field of [slopeX, slopeY, support, depth]) {
    blurField(field, width, height, kernel, scratch);
  }

  const dmap = new Uint8ClampedArray(4 * count), normals = new Uint8ClampedArray(4 * count);
  for (let i = 0; i < count; i++) {
    const weight = Math.max(.05, support[i]);
    const nx = slopeX[i] / weight, ny = slopeY[i] / weight;
    const length = Math.hypot(nx, ny, 1);
    const at = 4 * i;
    // Relative depth has no metric scale. Keep the broad relief near the
    // fixture target (z=.64 in lightingState) for beam shape and falloff.
    const lampDepth = .64 + .16 * (depth[i] - .64);
    dmap[at] = dmap[at + 1] = dmap[at + 2] = lampDepth * 255;
    dmap[at + 3] = 255;
    normals[at] = (nx / length + 1) * 127.5;
    normals[at + 1] = (ny / length + 1) * 127.5;
    normals[at + 2] = (1 / length + 1) * 127.5;
    normals[at + 3] = 255;
  }
  return {width, height, depth: dmap, normals};
}

// Blend a smooth face relief inside the detected face only. Use the actual
// eye line, nose and mouth to orient it, and retain depth-derived detail.
function refineFaceNormals({normals,width,height},faces,photoW,photoH) {
  for(const face of faces){
    const [a,b,nose,lipA,lipB]=face.points;
    const eyeSpan=Math.hypot(b[0]-a[0],b[1]-a[1]);
    if(eyeSpan<6 || eyeSpan<face.w*.17)continue;
    const ux=(b[0]-a[0])/eyeSpan,uy=(b[1]-a[1])/eyeSpan;
    const eyeX=(a[0]+b[0])/2,eyeY=(a[1]+b[1])/2;
    const belowEyes=(x,y)=>(-uy*(x-eyeX)+ux*(y-eyeY))/eyeSpan;
    const mouthY=belowEyes((lipA[0]+lipB[0])/2,(lipA[1]+lipB[1])/2);
    if(mouthY<.45 || mouthY>1.8)continue;
    const noseX=(ux*(nose[0]-eyeX)+uy*(nose[1]-eyeY))/eyeSpan;
    const left=Math.max(0,Math.floor((face.cx-face.w*.75)*width/photoW));
    const right=Math.min(width,Math.ceil((face.cx+face.w*.75)*width/photoW));
    const top=Math.max(0,Math.floor((face.cy-face.h*.7)*height/photoH));
    const bottom=Math.min(height,Math.ceil((face.cy+face.h*.7)*height/photoH));
    for(let row=top;row<bottom;row++)for(let col=left;col<right;col++){
      const px=(col+.5)*photoW/width,py=(row+.5)*photoH/height;
      const x=((px-eyeX)*ux+(py-eyeY)*uy)/eyeSpan, y=belowEyes(px,py);
      const fx=(x-noseX*.22)/1.03, fy=(y-mouthY*.20)/(mouthY*1.35);
      const r=Math.hypot(fx,fy);
      if(r>=1)continue;
      const fade=Math.min(1,(1-r)/.24);
      const blend=.34*fade*fade*(3-2*fade);
      const sx=fx*1.18+noseX*.48;
      const sy=fy*.75;
      const at=4*(row*width+col), nz=Math.max(.15,normals[at+2]/127.5-1);
      const nx=(1-blend)*(normals[at]/127.5-1)/nz+blend*(ux*sx-uy*sy);
      const ny=(1-blend)*(normals[at+1]/127.5-1)/nz+blend*(uy*sx+ux*sy);
      const len=Math.hypot(nx,ny,1);
      normals[at]=(1+nx/len)*127.5;
      normals[at+1]=(1+ny/len)*127.5;
      normals[at+2]=(1+1/len)*127.5;
    }
  }
}

async function detectFaces(bitmap) {
  const model=await session('face');
  const size=640, prep=prepare(bitmap,size,size,false);
  const outputs=await model.run({[model.inputNames[0]]:prep.tensor}), faces=[];
  for(const stride of [8,16,32]){
    const cls=outputs['cls_'+stride].data, obj=outputs['obj_'+stride].data;
    const box=outputs['bbox_'+stride].data, kps=outputs['kps_'+stride].data;
    for(let i=0;i<cls.length;i++){
      const score=Math.sqrt(Math.max(0,cls[i])*Math.max(0,obj[i]));
      if(score<.72) continue;
      const col=i%(size/stride),row=Math.floor(i/(size/stride));
      const px=v=>(v*stride-prep.x)/prep.scale,py=v=>(v*stride-prep.y)/prep.scale;
      const cx=px(col+box[4*i]),cy=py(row+box[4*i+1]);
      const w=Math.exp(box[4*i+2])*stride/prep.scale,h=Math.exp(box[4*i+3])*stride/prep.scale;
      const points=Array.from({length:5},(_,k)=>[px(col+kps[10*i+2*k]),py(row+kps[10*i+2*k+1])]);
      faces.push({score,cx,cy,w,h,points});
    }
  }
  // Suppress duplicate predictions, then use the largest face as in FaceChain.
  const distinct=[];
  for(const f of faces.sort((a,b)=>b.score-a.score)){
    if(!distinct.some(g=>Math.abs(f.cx-g.cx)<Math.min(f.w,g.w)*.45 && Math.abs(f.cy-g.cy)<Math.min(f.h,g.h)*.45)) distinct.push(f);
  }
  return distinct.sort((a,b)=>b.w*b.h-a.w*a.h);
}

async function landmarks(bitmap){
  const [face]=await detectFaces(bitmap);
  if(!face)throw new Error('未检测到清晰人脸，请选择单人正脸或轻侧脸素材。');
  return face;
}

self.onmessage=async({data:{id,task,bitmap}})=>{
  try {
    const result=task==='depth'?await geometry(bitmap):await landmarks(bitmap);
    self.postMessage({id,result},result.depth?[result.depth.buffer,result.normals.buffer]:[]);
  } catch(error){self.postMessage({id,error:String(error.message||error)});}
  finally{bitmap.close();}
};
