// 오려 쓰기 시험: 악보 그림 하나를 장 그림(PNG)들로 떠 본다
//   node cuttest.cjs 악보.png 결과폴더 [장당 줄] [코드 이름 1/0] [split|stack] [가사 배수] [가사.txt]
// 새로 쓴 가사는 글꼴이 없어 글자마다 자리만 네모로 그린다(글자 모양은 pagetest/slides.mjs로 본다)
const fs = require('fs'); const { PNG } = require('pngjs');
const { load } = require('./dbg.cjs'); const OMR = require('../omr.js'); const Cut = require('../cut.js');
const [, , src, outDir, lines, chords, verses, lyric, lyricFile] = process.argv;
const R = OMR.recognize(load(src));
if (R.error) { console.log(R.error); process.exit(1); }
const model = Cut.read(R._A, OMR, R);
console.log('글자 폭', model.em.toFixed(1), '가사 줄 높이', model.rowH, '마디줄 굵기', model.barW);
model.systems.forEach((s, i) => console.log('단', i + 1, '오선', s.top, s.bottom, '음자리표', s.pre.join('-'), '시작', s.start, '코드', s.hasChords, '가사', JSON.stringify(s.rows),
  '이어 받는 음', s.held.join(','), '글자', s.blobs.map(r => r.map(b => (b.dash ? '-' : b.n)).join('')).join(' / '),
  '마디', model.bars.filter(b => b.sys === i).map(b => (b.lyric ? '' : '(') + b.x0 + '-' + b.x1 + (b.lyric ? '' : ')')).join(' ')));
const text = lyricFile ? fs.readFileSync(lyricFile, 'utf8') : '';
const opt = { lines: +lines || 2, chords: chords === '1', verses: verses || 'split', lyric: +lyric || 1.6, text };
const pl = Cut.plan(model, opt);
console.log('줄', pl.lines.length, '장', pl.slides.length, '배율', pl.scale.toFixed(2));
if (pl.fit) console.log('가사 맞춤', pl.fit.rows.map(r => (r.typed === r.found ? r.typed : r.typed + '≠' + r.found)).join(' '), '남는 가사 줄', pl.fit.extra, '가사 없는 나머지', pl.fit.rest);
pl.lines.forEach((ln, i) => console.log(String(i + 1).padStart(2), ln.barL ? '|' : ' ', ln.segs.map(g => `${g.fixed ? '음자리표' : '단' + (g.sys + 1) + (g.verse > 0 ? '(' + (g.verse + 1) + '절)' : '')} ${g.x0}-${g.x1}`).join(' + '), ln.barR ? '|' : ' ', '너비', ln.width, ln.tokens ? ln.tokens.map(t => (t.sp ? ' ' : '') + t.s).join('') : ''));
fs.mkdirSync(outDir, { recursive: true });
const box = (s, px) => { const w = Math.round(px * 0.9 * [...s].length), h = px, alpha = new Float32Array(w * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x < 3 || y < 3 || x >= w - 3 || y >= h - 3) alpha[y * w + x] = 1; return { alpha, w, h }; };
pl.slides.forEach((sl, i) => {
  const t0 = Date.now(); const rgba = Cut.render(model, pl, i, { chords: opt.chords, glyph: box });
  const p = new PNG({ width: Cut.OUT_W, height: Cut.OUT_H }); p.data = Buffer.from(rgba.buffer);
  fs.writeFileSync(`${outDir}/s${String(i + 1).padStart(2, '0')}.png`, PNG.sync.write(p));
  if (!i) console.log('한 장', Date.now() - t0, 'ms');
});
