// Estimate low-frequency illumination only. Fit a single exposure (in stops)
// across the photograph; RGB values and high-frequency detail stay in the
// original texture. Class means keep differences between materials out of the fit.
const linear = Float64Array.from({length:256}, (_, i) => {
  const value = i/255;
  return value <= .04045 ? value/12.92 : ((value+.055)/1.055)**2.4;
});

export function estimateExposure(bitmap, width, height, depth, normals) {
  const ctx = new OffscreenCanvas(width,height).getContext('2d',{willReadFrequently:true});
  ctx.drawImage(bitmap,0,0,width,height);
  const pixels = ctx.getImageData(0,0,width,height).data;
  const groups = new Map(), samples = [];
  const center = new Float64Array(4);
  for (let p=0; p<depth.length; p+=2) {
    const i=4*p, r=pixels[i], g=pixels[i+1], b=pixels[i+2];
    const brightness=.2126*r+.7152*g+.0722*b;
    if (pixels[i+3]<250 || brightness<22 || Math.max(r,g,b)>244) continue;
    const group=[Math.round(7*(r-g)/(brightness+9)),Math.round(7*(b-g)/(brightness+9)),
      Math.round(2*depth[p])].join(',');
    if (!groups.has(group)) groups.set(group,new Float64Array(6));
    const mean=groups.get(group);
    const logY=Math.log2(.2126*linear[r]+.7152*linear[g]+.0722*linear[b]);
    const values=[2*((p%width+.5)/width)-1,2*((Math.floor(p/width)+.5)/height)-1,
      normals[i]/127.5-1,normals[i+1]/127.5-1,logY];
    for (let k=0; k<5; k++) mean[k]+=values[k];
    for (let k=0; k<4; k++) center[k]+=values[k];
    mean[5]++;
    samples.push({values,mean});
  }
  for (const mean of groups.values()) for (let k=0; k<5; k++) mean[k]/=mean[5];
  for (let k=0; k<4; k++) center[k]/=Math.max(samples.length,1);

  const matrix=Array.from({length:4},()=>new Float64Array(5));
  for (const {values,mean} of samples) {
    if (mean[5]<20) continue;
    const delta=values.map((v,k)=>v-mean[k]);
    const weight=1/Math.max(1,Math.abs(delta[4])/.95);
    for (let row=0; row<4; row++) for (let col=0; col<5; col++)
      matrix[row][col]+=weight*delta[row]*delta[col];
  }
  // Regularize the angular terms more strongly: one photograph cannot tell
  // whether an eye socket or a fold really was in the shadow of a fixture.
  for (let k=0; k<4; k++) matrix[k][k]+=1+samples.length*(k<2?.018:.07);
  for (let k=0; k<4; k++) {
    const pivot=matrix[k][k];
    for (let j=k; j<5; j++) matrix[k][j]/=pivot;
    for (let row=0; row<4; row++) if (row!==k) {
      const factor=matrix[row][k];
      for (let j=k; j<5; j++) matrix[row][j]-=factor*matrix[k][j];
    }
  }
  const slopes=matrix.map(row=>row[4]);
  const exposure=new Float32Array(depth.length);
  for (let p=0; p<exposure.length; p++) {
    const x=2*((p%width+.5)/width)-1, y=2*((Math.floor(p/width)+.5)/height)-1;
    const nx=normals[4*p]/127.5-1, ny=normals[4*p+1]/127.5-1;
    const stops=slopes[0]*(x-center[0])+slopes[1]*(y-center[1])
      +slopes[2]*(nx-center[2])+slopes[3]*(ny-center[3]);
    exposure[p]=.85*Math.tanh(stops/.85);
  }
  return exposure;
}
