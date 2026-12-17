/* PaddleOCR PP-OCRv5 한글 글자 읽기 모델을 돌리는 ES 모듈. lyrics.js가 웹 워커로 띄우고(화면이 멈추지 않게),
   워커를 띄울 수 없으면 화면 쪽에서 import()로 불러 같은 함수를 부른다.
   글자 자리는 cut.js가 덩이로 찾아 두었으므로 글자 자리 찾기 모델 없이 글자 읽기 모델(rec)만 쓴다.
   실행기는 RTen을 웹어셈블리로 옮긴 것이다(ocr/rusto_rten.js). 출력은 [1, 칸 수 T, 글자표 크기] 확률값이다.
     load(base) → 엔진. base는 ocr/ 폴더의 주소
     read(엔진, shape, data) → { t 읽은 글, c 믿음 정도(0~100), alt }
   워커로 뜨면 메시지로 받는다: { type: 'init', base } → { type: 'ready' } | { type: 'error', message }
                                 { type: 'run', id, shape, data } → { id, t, c, alt } | { id, error } */
const FILES = { js: 'rusto_rten.js', wasm: 'rusto_rten_bg.wasm', rec: 'korean_PP-OCRv5_mobile_rec.rten', dict: 'korean_PP-OCRv5_dict.txt' };
// 받은 모델 파일은 브라우저의 Cache Storage에 둔다(다음부터는 받지 않는다). 모델 파일을 바꾸면 이 이름을 바꾼다
const CACHE = 'akbo-ocr-ppocrv5-ko-1';
const isHangul = ch => /[가-힣]/.test(ch);

async function get(url) {
  let box = null;
  try { box = await caches.open(CACHE); } catch (e) { box = null; }   // https나 localhost가 아니면 없다
  if (box) { const hit = await box.match(url); if (hit) return hit; }
  const r = await fetch(url);
  if (!r.ok) throw new Error(url.split('/').pop() + ': ' + r.status);
  if (box) try { await box.put(url, r.clone()); } catch (e) { /* 저장 공간이 모자라면 저장하지 않는다 */ }
  return r;
}

export async function load(base) {
  const at = f => new URL(f, base).href;
  const [rt, rec, dict] = await Promise.all([
    import(at(FILES.js)).then(async m => { await m.default({ module_or_path: get(at(FILES.wasm)) }); return m; }),
    get(at(FILES.rec)).then(r => r.arrayBuffer()),
    get(at(FILES.dict)).then(r => r.text())
  ]);
  const lines = dict.split(/\r?\n/);
  if (lines[lines.length - 1] === '') lines.pop();
  // 글자표: 0번은 빈칸 표시(CTC blank), 맨 끝은 띄어쓰기
  const chars = ['', ...lines, ' '], hangul = [];
  chars.forEach((ch, i) => { if (/^[가-힣]$/.test(ch)) hangul.push(i); });
  return { net: new rt.RtenModel(new Uint8Array(rec)), chars, hangul };
}

/* CTC 풀기: 칸마다 가장 큰 값을 고르고, 같은 글자가 이어지면 하나로 줄이고, 0번(빈칸 표시)은 버린다.
   { t 읽은 글, c 믿음 정도(글자마다 가장 큰 확률의 평균, 0~100), alt }.
   alt는 한글이 아닌 글자를 그 글자가 나온 칸들에서 가장 그럴듯한 한글로 바꾼 글이다(아무것도 못 읽었으면 빈칸 표시가 가장 약한 칸의 한글).
   작은 한 글자 덩이에서 '그'·'오'·'나'를 영문자·숫자로 읽거나 아예 못 읽는 일이 있어서다. alt.c는 바꾼 글자들의 확률 평균 */
export function read(eng, shape, data) {
  const out = eng.net.run(Uint32Array.from(shape), data);
  const sh = out.shape, p = out.data;
  out.free();
  const T = sh[1], C = sh[2];
  if (C !== eng.chars.length) throw new Error('글자표가 모델과 맞지 않습니다');
  const runs = [];
  for (let t = 0, prev = 0; t < T; t++) {
    const o = t * C;
    let k = 0, m = p[o];
    for (let j = 1; j < C; j++) if (p[o + j] > m) { m = p[o + j]; k = j; }
    if (k && k === prev) { const r = runs[runs.length - 1]; r.t1 = t; if (m > r.c) r.c = m; } else if (k) runs.push({ k, t0: t, t1: t, c: m });
    prev = k;
  }
  // [t0,t1] 칸들에서 확률을 더해 가장 큰 한글
  const best = (t0, t1) => {
    let k = eng.hangul[0], m = -1;
    for (const j of eng.hangul) { let s = 0; for (let t = t0; t <= t1; t++) s += p[t * C + j]; if (s > m) { m = s; k = j; } }
    return { ch: eng.chars[k], c: m / (t1 - t0 + 1) };
  };
  const t = runs.map(r => eng.chars[r.k]).join('');
  const c = runs.length ? 100 * runs.reduce((s, r) => s + r.c, 0) / runs.length : 0;
  let alt = null;
  if (!runs.length) {
    let tb = 0;
    for (let q = 1; q < T; q++) if (p[q * C] < p[tb * C]) tb = q;
    const b = best(tb, tb);
    alt = { t: b.ch, c: 100 * b.c };
  } else if (runs.some(r => !isHangul(eng.chars[r.k]))) {
    let s = '', sum = 0, n = 0;
    for (const r of runs) {
      const ch = eng.chars[r.k];
      if (isHangul(ch) || ch === ' ') { s += ch; continue; }
      const b = best(r.t0, r.t1);
      s += b.ch; sum += b.c; n++;
    }
    alt = { t: s, c: 100 * sum / n };
  }
  return { t, c, alt };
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
      try { self.postMessage(Object.assign({ id: m.id }, read(eng, m.shape, m.data))); } catch (err) { self.postMessage({ id: m.id, error: String(err && err.message || err) }); }
    }
  };
}
