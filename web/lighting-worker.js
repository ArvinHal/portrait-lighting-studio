import * as ort from './vendor/ort/ort.wasm.min.mjs';

ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = new URL('./vendor/ort/', import.meta.url).href;
const sessions = new Map();
const demo = new URL(location.href).searchParams.has('demo');

async function downloadModelPart(url) {
  const response = await fetch(url, {signal: AbortSignal.timeout(60000)});
  if (!response.ok) throw new Error('深度模型加载失败，请重新选择照片重试。');
  return response;
}

async function downloadDemoModel() {
  const folder = new URL('./vendor/depth-anything/', import.meta.url);
  const {size, chunkSize} = await (await downloadModelPart(new URL('model.json', folder))).json();
  const bytes = new Uint8Array(size);
  const count = Math.ceil(size / chunkSize);
  let loaded = 0;
  for (let start = 0; start < count; start += 4) {
    const batch = Array.from({length: Math.min(4, count - start)}, (_, step) => start + step);
    await Promise.all(batch.map(async index => {
      const response = await downloadModelPart(new URL(`depth-${index}.bin`, folder));
      const part = new Uint8Array(await response.arrayBuffer());
      const offset = index * chunkSize;
      if (part.length !== Math.min(chunkSize, size - offset)) throw new Error('深度模型文件不完整，请刷新后重试。');
      bytes.set(part, offset);
      loaded += part.length;
      self.postMessage({downloaded: loaded / size});
    }));
  }
  return bytes;
}

async function session(name) {
  const models = {depth:'depth-anything/model.onnx', face:'yunet/yunet.onnx'};
  if (!sessions.has(name)) {
    const model = async () => {
      const input = demo && name === 'depth'
        ? await downloadDemoModel()
        : new URL('./vendor/' + models[name], import.meta.url).href;
      return ort.InferenceSession.create(input, {executionProviders:['wasm']});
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
  if (!(hi>lo)) throw new Error('深度估计没有有效起伏，请更换照片。');
  for(let i=0;i<depth.length;i++) depth[i]=Math.min(1,Math.max(0,(depth[i]-lo)/(hi-lo)));
  return surfaceMaps(depth, width, height);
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

async function landmarks(bitmap) {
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
  if(!faces.length) throw new Error('未检测到清晰人脸，请选择单人正脸或轻侧脸素材。');
  // Suppress duplicate predictions, then use the largest face as in FaceChain.
  const distinct=[];
  for(const f of faces.sort((a,b)=>b.score-a.score)){
    if(!distinct.some(g=>Math.abs(f.cx-g.cx)<Math.min(f.w,g.w)*.45 && Math.abs(f.cy-g.cy)<Math.min(f.h,g.h)*.45)) distinct.push(f);
  }
  return distinct.sort((a,b)=>b.w*b.h-a.w*a.h)[0];
}

self.onmessage=async({data:{id,task,bitmap}})=>{
  try {
    const result=task==='depth'?await geometry(bitmap):await landmarks(bitmap);
    self.postMessage({id,result},result.depth?[result.depth.buffer,result.normals.buffer]:[]);
  } catch(error){self.postMessage({id,error:String(error.message||error)});}
  finally{bitmap.close();}
};
