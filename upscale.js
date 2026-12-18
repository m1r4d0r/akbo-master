/* 작은 악보 그림을 2배로 키우는 ES 모듈(waifu2x CUNet art noise1 2배 모델, nunif의 ONNX판).
   오선 간격이 좁은 웹 악보 그림은 음표 머리·오선·빔이 번져 한 덩어리가 되므로, 읽기 전에 선화용 모델로 키운다.
   실행기는 가사 읽기와 같은 RTen 웹어셈블리(ocr/rusto_rten.js)이고, ONNX 파일을 그대로 읽는다.
   slides.js가 웹 워커로 띄우고, 워커를 띄울 수 없으면 화면 쪽에서 import()로 불러 같은 함수를 부른다.
     load(base) → 엔진. base는 ocr/ 폴더의 주소
     upscale(엔진, w, h, rgba, onProgress) → 2배 크기의 RGBA(Uint8ClampedArray)
   워커로 뜨면 메시지로 받는다: { type: 'init', base } → { type: 'ready' } | { type: 'error', message }
                                 { type: 'run', w, h, data } → { type: 'progress', i, n } …, { type: 'done', data } | { type: 'error', message } */
const FILES = { js: 'rusto_rten.js', wasm: 'rusto_rten_bg.wasm', model: 'waifu2x_cunet_art_noise1_scale2x.onnx' };
// 받은 모델 파일은 브라우저의 Cache Storage에 둔다. 모델 파일을 바꾸면 이 이름을 바꾼다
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

export async function load(base) {
  const at = f => new URL(f, base).href;
  const [rt, bytes] = await Promise.all([
    import(at(FILES.js)).then(async m => { await m.default({ module_or_path: get(at(FILES.wasm)) }); return m; }),
    get(at(FILES.model)).then(r => r.arrayBuffer())
  ]);
  return { net: new rt.RtenModel(new Uint8Array(bytes)) };
}

export function upscale(eng, w, h, rgba, onProgress) {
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
    const r = eng.net.run(Uint32Array.from([1, 3, H, W]), x);
    const sh = r.shape, y = r.data;
    r.free();
    const OW = sh[3], OH = sh[2];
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
      try { eng = await load(m.base); self.postMessage({ type: 'ready' }); } catch (err) { self.postMessage({ type: 'error', message: String(err && err.message || err) }); }
      return;
    }
    if (m.type === 'run') {
      try {
        const data = upscale(eng, m.w, m.h, m.data, (i, n) => self.postMessage({ type: 'progress', i, n }));
        self.postMessage({ type: 'done', data }, [data.buffer]);
      } catch (err) { self.postMessage({ type: 'error', message: String(err && err.message || err) }); }
    }
  };
}
