/* 작은 악보 그림을 2배로 키우는 ES 모듈(waifu2x CUNet art noise1 2배 모델, nunif의 ONNX판).
   오선 간격이 좁은 웹 악보 그림은 음표 머리·오선·빔이 번져 한 덩어리가 되므로, 읽기 전에 선화용 모델로 키운다.
   실행기는 둘이다. 브라우저가 그래픽 카드(WebGPU)를 내주면 onnxruntime-web의 WebGPU판(ocr/ort/, 처음 한 번 29MB)으로 돌리고
   (이 PC의 Edge에서 600×600 조각이 0.2초), 아니면 가사 읽기와 같은 RTen 웹어셈블리(ocr/rusto_rten.js)로 CPU에서 돌린다(같은 조각이 14초).
   slides.js가 웹 워커로 띄우고, 워커를 띄울 수 없으면 쓰지 않는다.
     load(base, { gpu }) → 엔진 { kind: 'gpu' | 'cpu', run }. base는 ocr/ 폴더의 주소. gpu: false면 CPU로만
     upscale(엔진, w, h, rgba, onProgress) → Promise<2배 크기의 RGBA(Uint8ClampedArray)>
   워커로 뜨면 메시지로 받는다: { type: 'init', base, gpu } → { type: 'ready', kind } | { type: 'error', message }
                                 { type: 'run', w, h, data } → { type: 'progress', i, n } …, { type: 'done', data } | { type: 'error', message } */
const FILES = { js: 'rusto_rten.js', wasm: 'rusto_rten_bg.wasm', model: 'waifu2x_cunet_art_noise1_scale2x.onnx', ort: 'ort/ort.webgpu.min.mjs', ortWasm: 'ort/ort-wasm-simd-threaded.asyncify.wasm' };
// 받은 파일은 브라우저의 Cache Storage에 둔다. 파일을 바꾸면 이 이름을 바꾼다
const CACHE = 'akbo-sr-waifu2x-cunet-1';
// 모델은 입력 둘레 18화소를 먹는다(출력 = 입력 × 2 − 72). 그림을 조각(TILE)으로 나눠 둘레를 붙여 돌린다
// 모델 안에 조각 전체의 평균을 보는 층(SE)이 있어 조각마다 결과가 조금씩 다르다. 그래서 조각은 크고 고르게 나눈다
const OFF = 18, TILE = 640;

async function get(url) {
  let box = null;
  try { box = await caches.open(CACHE); } catch (e) { box = null; }
  if (box) { const hit = await box.match(url); if (hit) return hit; }
  const r = await fetch(url);
  if (!r.ok) throw new Error(url.split('/').pop() + ': ' + r.status);
  if (box) try { await box.put(url, r.clone()); } catch (e) { /* 저장 공간이 모자라면 저장하지 않는다 */ }
  return r;
}

// WebGPU: 그래픽 카드를 내주지 않거나 실행기를 받지 못하면 실패로 끝난다(그때는 CPU로)
async function loadGpu(at, model) {
  const gpu = typeof navigator !== 'undefined' && navigator.gpu;
  const ad = gpu && await gpu.requestAdapter();
  if (!ad) throw new Error('WebGPU 없음');
  const ort = await import(at(FILES.ort));
  ort.env.wasm.wasmPaths = at('ort/');
  ort.env.wasm.numThreads = 1;
  ort.env.logLevel = 'error';   // 일부 연산을 CPU에 맡긴다는 경고는 알리지 않는다
  ort.env.wasm.wasmBinary = await get(at(FILES.ortWasm)).then(r => r.arrayBuffer());
  const s = await ort.InferenceSession.create(new Uint8Array(model), { executionProviders: ['webgpu'], logSeverityLevel: 3 });
  return {
    kind: 'gpu',
    run: async (shape, x) => {
      const out = await s.run({ x: new ort.Tensor('float32', x, shape) });
      const y = out.y, data = y.getData ? await y.getData() : y.data;
      return { shape: y.dims, data };
    }
  };
}

async function loadCpu(at, model) {
  const rt = await import(at(FILES.js));
  await rt.default({ module_or_path: get(at(FILES.wasm)) });
  const net = new rt.RtenModel(new Uint8Array(model));
  return {
    kind: 'cpu',
    run: async (shape, x) => { const r = net.run(Uint32Array.from(shape), x), out = { shape: Array.from(r.shape), data: r.data }; r.free(); return out; }
  };
}

export async function load(base, opt) {
  const at = f => new URL(f, base).href;
  const model = await get(at(FILES.model)).then(r => r.arrayBuffer());
  if (!opt || opt.gpu !== false) { try { return await loadGpu(at, model); } catch (e) { /* CPU로 */ } }
  return loadCpu(at, model);
}

export async function upscale(eng, w, h, rgba, onProgress) {
  const out = new Uint8ClampedArray(w * 2 * h * 2 * 4);
  const nx = Math.ceil(w / TILE), ny = Math.ceil(h / TILE), n = nx * ny;
  const sx4 = Math.ceil(w / nx / 4) * 4, sy4 = Math.ceil(h / ny / 4) * 4;   // 고르게 나눈 조각 크기(4의 배수)
  // 투명한 곳은 흰 종이로 본다
  const px = (x, y, c) => { const i = (y * w + x) * 4, a = rgba[i + 3] / 255; return (rgba[i + c] * a + 255 * (1 - a)) / 255; };
  let k = 0;
  for (let ty = 0; ty < ny; ty++) for (let tx = 0; tx < nx; tx++) {
    const x0 = tx * sx4, y0 = ty * sy4, tw = Math.min(sx4, w - x0), th = Math.min(sy4, h - y0);
    if (tw <= 0 || th <= 0) continue;
    // 조각 둘레 OFF만큼 이웃 화소를 붙이고(그림 밖은 가장자리를 늘여), 가로세로를 4의 배수로 맞춘다
    const W = Math.ceil((tw + 2 * OFF) / 4) * 4, H = Math.ceil((th + 2 * OFF) / 4) * 4;
    const x = new Float32Array(3 * W * H);
    for (let j = 0; j < H; j++) {
      const sy = Math.min(h - 1, Math.max(0, y0 + j - OFF));
      for (let i = 0; i < W; i++) {
        const sx = Math.min(w - 1, Math.max(0, x0 + i - OFF));
        for (let c = 0; c < 3; c++) x[c * W * H + j * W + i] = px(sx, sy, c);
      }
    }
    const r = await eng.run([1, 3, H, W], x);
    const OW = r.shape[3], OH = r.shape[2], y = r.data;
    // 출력의 (0,0)이 조각의 (0,0) 자리다(2·OFF − 36 = 0)
    for (let j = 0; j < th * 2; j++) for (let i = 0; i < tw * 2; i++) {
      const q = j * OW + i, d = ((y0 * 2 + j) * w * 2 + x0 * 2 + i) * 4;
      for (let c = 0; c < 3; c++) out[d + c] = y[c * OW * OH + q] * 255;   // Uint8ClampedArray가 반올림하고 0~255로 자른다
      out[d + 3] = 255;
    }
    if (onProgress) onProgress(++k, n);
  }
  return out;
}

// 워커로 떴을 때
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  let eng = null;
  self.onmessage = async e => {
    const m = e.data;
    if (m.type === 'init') {
      try { eng = await load(m.base, { gpu: m.gpu }); self.postMessage({ type: 'ready', kind: eng.kind }); } catch (err) { self.postMessage({ type: 'error', message: String(err && err.message || err) }); }
      return;
    }
    if (m.type === 'run') {
      try {
        const data = await upscale(eng, m.w, m.h, m.data, (i, n) => self.postMessage({ type: 'progress', i, n }));
        self.postMessage({ type: 'done', data }, [data.buffer]);
      } catch (err) { self.postMessage({ type: 'error', message: String(err && err.message || err) }); }
    }
  };
}
