/* 음원(MR)의 빠르기와 첫 박 찾기. 빠르기가 처음부터 끝까지 일정한 음원에 쓴다.
   소리가 새로 나는 세기(온셋)의 줄을 만들고, 그 줄에 고른 간격의 박 격자를 대어 가장 잘 맞는 간격과 자리를 고른다.
   악보의 박 수를 알면 "소리가 나는 길이 ÷ 박 수" 둘레에서만 찾으므로 두 배·절반 빠르기로 잘못 잡지 않는다.
   화면 없이도 돈다(Node에서는 module.exports). */
(function (root) {
  'use strict';
  const N = 1024, HOP = 512;

  // 제자리 FFT(길이는 2의 거듭제곱)
  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let cr = 1, ci = 0;
        for (let k = 0; k < len / 2; k++) {
          const a = i + k, b = a + len / 2;
          const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
          re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
          const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
        }
      }
    }
  }

  // 소리를 2만 Hz 남짓으로 낮춘다(이웃한 표본을 평균)
  function shrink(pcm, rate) {
    const k = Math.max(1, Math.round(rate / 22050));
    if (k === 1) return { x: pcm, rate };
    const x = new Float32Array(Math.floor(pcm.length / k));
    for (let i = 0; i < x.length; i++) { let s = 0; for (let j = 0; j < k; j++) s += pcm[i * k + j]; x[i] = s / k; }
    return { x, rate: rate / k };
  }

  /* 온셋의 줄과 소리 크기의 줄. 한 칸은 HOP 표본.
     온셋: 주파수마다 크기(로그)가 앞 칸보다 커진 만큼을 더한 값에서 둘레 평균을 뺀 것 */
  function envelope(x) {
    const frames = Math.max(0, Math.floor((x.length - N) / HOP) + 1);
    const env = new Float32Array(frames), loud = new Float32Array(frames);
    const win = new Float32Array(N), re = new Float32Array(N), im = new Float32Array(N);
    for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
    let prev = new Float32Array(N / 2), cur = new Float32Array(N / 2);
    for (let f = 0; f < frames; f++) {
      let e = 0;
      for (let i = 0; i < N; i++) { const v = x[f * HOP + i]; re[i] = v * win[i]; im[i] = 0; e += v * v; }
      loud[f] = Math.sqrt(e / N);
      fft(re, im);
      let flux = 0;
      for (let k = 1; k < N / 2; k++) {
        cur[k] = Math.log(1 + 100 * Math.hypot(re[k], im[k]));
        if (f && cur[k] > prev[k]) flux += cur[k] - prev[k];
      }
      env[f] = flux;
      const t = prev; prev = cur; cur = t;
    }
    // 둘레(앞뒤 0.4초쯤) 평균을 빼고 0 아래는 버린다
    const out = new Float32Array(frames), R = 18;
    let sum = 0;
    for (let i = 0; i < Math.min(frames, R); i++) sum += env[i];
    for (let f = 0, a = 0, b = Math.min(frames, R); f < frames; f++) {
      if (f + R < frames && b <= f + R) { sum += env[b++]; }
      if (f - R > a) { sum -= env[a++]; }
      out[f] = Math.max(0, env[f] - sum / (b - a));
    }
    return { env: out, loud };
  }

  // 간격 period(칸)의 박 격자를 대었을 때 가장 잘 맞는 자리와 그 점수
  function comb(env, period, from, to) {
    const PH = 32;
    let best = -1, phase = 0;
    for (let p = 0; p < PH; p++) {
      const off = from + period * p / PH;
      let s = 0, n = 0;
      for (let t = off; t < to - 1; t += period, n++) { const i = Math.floor(t), fr = t - i; s += env[i] * (1 - fr) + env[i + 1] * fr; }
      if (n && s / n > best) { best = s / n; phase = off; }
    }
    return { score: best, phase };
  }

  /* pcm: 한 줄짜리(모노) 표본, rate: 표본율, beats: 악보를 펼친 박 수(모르면 0).
     돌려주는 것: { bpm, start 첫 박의 시각(초), first·last 소리가 나기 시작하고 끝나는 시각, beats 그 사이의 박 수 } 또는 null */
  function analyze(pcm, rate, beats) {
    const { x, rate: r } = shrink(pcm, rate);
    const { env, loud } = envelope(x);
    if (env.length < 200) return null;
    const fps = r / HOP;
    let top = 0;
    for (const v of loud) if (v > top) top = v;
    if (!top) return null;
    let a = 0, b = loud.length - 1;
    while (a < b && loud[a] < 0.03 * top) a++;
    while (b > a && loud[b] < 0.03 * top) b--;
    const first = a / fps, last = (b + 1) / fps;
    // 찾을 범위: 박 수를 알면 그 둘레, 모르면 60~180
    let lo = 60, hi = 180;
    if (beats > 8) { const guess = beats * 60 / (last - first); lo = guess * 0.85; hi = guess * 1.25; }
    let best = null;
    const scan = (from, to, step) => {
      for (let bpm = from; bpm <= to; bpm += step) {
        const c = comb(env, fps * 60 / bpm, a, b);
        if (!best || c.score > best.score) best = { bpm, score: c.score, phase: c.phase };
      }
    };
    scan(lo, hi, 0.25);
    const mid = best.bpm;
    scan(mid - 0.4, mid + 0.4, 0.01);
    // 만든 음원의 빠르기는 거의 정수다. 정수에 아주 가까우면 정수로 본다(짧은 음원일수록 재는 값이 덜 정밀하므로 더 너그럽게)
    if (Math.abs(best.bpm - Math.round(best.bpm)) <= Math.max(0.04, 0.03 * best.bpm / (last - first))) best.bpm = Math.round(best.bpm);
    const T = 60 / best.bpm;
    // 첫 박: 격자의 박 가운데 소리가 시작하는 때에 가장 가까운 것. 격자가 엇박에 걸렸으면 소리가 시작하는 때를 그대로 쓴다
    const ph = best.phase / fps + N / 2 / r;
    let start = ph + Math.round((first - ph) / T) * T;
    if (Math.abs(start - first) > 0.25 * T) start = first;
    return { bpm: Math.round(best.bpm * 100) / 100, start: Math.max(0, Math.round(start * 100) / 100), first, last, beats: Math.round((last - start) / T) };
  }

  const api = { analyze };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SheetBeat = api;
})(typeof window !== 'undefined' ? window : globalThis);
