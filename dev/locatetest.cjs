// 시험: 가사 대본의 줄을 악보에서 찾는 일(cut.js의 locate)이 얼마나 맞는지 잰다.
//   node locatetest.cjs [읽은 글자 폴더] [ocr|none] [drop=0.3] [wrong=0.3] [order=shuffle] [script=merged|loose] [seed=1] [quiet=1]
//   악보 그림은 cases/ 아래, 읽은 글자(덩이마다 text)는 그 폴더의 ocr_<이름>.json
const fs = require('fs');
const { load } = require('./dbg.cjs'); const OMR = require('../omr.js'); const Cut = require('../cut.js');
const dir = process.argv[2] || '/tmp', mode = process.argv[3] || 'ocr';
// 견디는 정도를 보려는 조건: drop(읽은 글자 가운데 이만큼을 못 읽은 것으로), wrong(이만큼을 엉뚱한 글자로), order(대본의 줄 차례: asis, shuffle), script(대본 종류: base, merged, loose)
const arg = Object.fromEntries(process.argv.slice(4).map(a => a.split('=')));
const drop = +(arg.drop || 0), wrong = +(arg.wrong || 0);
let seed = +(arg.seed || 7);
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
// 시험 자료(대본, 악보마다 정답 가사 줄)는 cases/locate.json에 둔다. 곡의 가사가 들어 있어 저장소에는 올리지 않는다
const DATA = JSON.parse(fs.readFileSync(__dirname + '/cases/locate.json', 'utf8'));
const SCRIPT = DATA.script, CONTEXT = DATA.context, SHEETS = DATA.sheets;
// 정답: 줄이 정답 가사의 어디에 있는지(여러 군데면 모두). 단을 넘는 줄은 다음 단의 가사 줄로 이어진다
function answers(rows, text, ctx) {
  const out = [], live = rows.map((r, s) => (r.length ? s : -1)).filter(s => s >= 0);
  rows.forEach((sysRows, s) => sysRows.forEach((str, r) => {
    const next = live.find(q => q > s), conts = [null].concat(next === undefined ? [] : rows[next].map((t, r2) => ({ s: next, r: r2, t })));
    for (const c of conts) {
      const all = str + (c ? c.t : '');
      for (let i = all.indexOf(text); i >= 0 && i < str.length; i = all.indexOf(text, i + 1)) {
        const j = i + text.length - 1;
        if (c ? j < str.length : j >= str.length) continue;
        const before = all.slice(0, i), after = all.slice(j + 1) + (c ? '' : '|');
        if (ctx && ctx.after && !(after.startsWith(ctx.after) || (!c && j === str.length - 1 && next !== undefined && rows[next].some(t => t.startsWith(ctx.after))))) continue;
        if (ctx && ctx.before && !(before.endsWith(ctx.before) || (i === 0 && str === text))) continue;
        if (ctx && ctx.notAfter && new RegExp('^(' + ctx.notAfter + ')').test(after)) continue;
        out.push({ from: { sys: s, row: r, i, of: str.length }, to: c && j >= str.length ? { sys: c.s, row: c.r, i: j - str.length, of: c.t.length } : { sys: s, row: r, i: j, of: str.length } });
      }
    }
  }));
  return out;
}
const same = (got, want) => got.sys === want.sys && got.row === want.row && Math.abs(got.i * want.of / got.of - want.i) <= 1.5;

// merged: 두 줄씩 합쳐 적은 대본, loose: 악보와 조금 다르게 적은 대본(조사를 넣거나 한 글자가 다름. 정답은 looseKey의 줄로 찾는다)
const MERGED = DATA.merged, LOOSE = DATA.loose;
const lines = arg.script === 'merged' ? MERGED : arg.script === 'loose' ? LOOSE : SCRIPT.slice();
const order = lines.map((_, i) => i);
if (arg.order === 'shuffle') for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
let total = 0, good = 0, lost = 0;
for (const [name, sh] of Object.entries(SHEETS)) {
  const R = OMR.recognize(load(__dirname + '/cases/' + sh.img)), m = Cut.read(R._A, OMR, R);
  if (mode === 'ocr') {
    const ocr = JSON.parse(fs.readFileSync(`${dir}/ocr_${name}.json`, 'utf8'));
    m.systems.forEach((s, si) => s.blobs.forEach((row, ri) => row.forEach((b, k) => {
      b.text = [...((ocr[si][ri][k] || {}).text || '')].map(c => { const r = rnd(); return r < drop ? '□' : r < drop + wrong ? String.fromCharCode(0xac00 + Math.floor(rnd() * 11172)) : c; }).join('');
    })));
  } else m.systems.forEach(s => s.blobs.forEach(row => row.forEach(b => { b.text = ''; })));      // 글자를 하나도 못 읽은 경우
  const tracks = Cut.tracksOf(m), res = [];
  const pos = z => ({ sys: tracks[z.k].sys, row: tracks[z.k].row, i: z.i, of: tracks[z.k].slots.length });
  Cut.locate(tracks, order.map(i => ({ text: [...lines[i].replace(/\s+/g, '')], pin: null }))).forEach((f, k) => { res[order[k]] = f ? { ok: true, q: f.q, from: pos(f.A), to: pos(f.B) } : { ok: false, q: 0 }; });
  const miss = [];
  let ok = 0, n = 0, read = 0, chars = 0;
  for (const t of tracks) for (const s of t.slots) { chars++; if (s.ch) read++; }
  lines.forEach((raw, k) => {
    const text = raw.replace(/\s+/g, ''), got = res[k];
    const key = arg.script === 'loose' ? DATA.looseKey[k] : text;
    const want = answers(sh.rows, key, arg.script || arg.order ? null : CONTEXT[k]);
    n++;
    const right = want.length ? got.ok && want.some(w => same(got.from, w.from) && same(got.to, w.to)) : !got.ok;
    if (right) ok++;
    else if (!got.ok) lost++;
    if (!right) miss.push(`   ✗ ${k + 1} ${raw}: ` + (got.ok ? `단${got.from.sys + 1}/${got.from.row} ${got.from.i}~${got.to.sys !== got.from.sys ? '단' + (got.to.sys + 1) + ' ' : ''}${got.to.i} (맞은 정도 ${got.q.toFixed(2)})` : `못 찾음(${got.q.toFixed(2)})`)
      + ' | 정답 ' + (want.length ? want.map(w => `단${w.from.sys + 1}/${w.from.row} ${w.from.i}~${w.to.i}`).join(', ') : '악보에 없음'));
  });
  total += n; good += ok;
  console.log(`${name}: ${ok}/${n} 줄 맞음 (글자 자리 ${chars}개 가운데 읽은 것 ${read}개)`);
  if (!arg.quiet) for (const l of miss) console.log(l);
}
console.log(`합계 ${good}/${total} (못 찾음 ${lost}, 엉뚱한 자리 ${total - good - lost})`);
