// ocrbench.mjs --out 보고서들로 한 장짜리 결과 페이지(HTML)를 만든다
//   node ocrreport.mjs 합성.json 악보.json 결과.html
import fs from 'fs';
const [synFile, scoreFile, outFile] = process.argv.slice(2);
const syn = JSON.parse(fs.readFileSync(synFile, 'utf8'));
const sc = JSON.parse(fs.readFileSync(scoreFile, 'utf8'));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = x => (x == null ? '-' : (100 * x).toFixed(1) + '%');
const NAMES = { T: 'Tesseract', P: 'PaddleOCR 한 번 읽기', Pbest: 'PaddleOCR + 고침(기본값)' };
const ORDER = ['T', 'P', 'Pbest'].filter(k => syn.variants[k]);
const num = s => parseFloat(String(s));

// 합성: 방법마다 지표
const B = syn.blobs, isKo = b => !b.latin && !/^\d$/.test(b.truth);
const stat = k => {
  const v = syn.variants[k], ko = B.map((b, i) => [b, v.read[i]]).filter(([b]) => isKo(b));
  const ok = l => l.filter(([b, r]) => r[0] === b.truth).length / l.length;
  return {
    all: ok(ko), one: ok(ko.filter(([b]) => [...b.truth].length === 1)), many: ok(ko.filter(([b]) => [...b.truth].length > 1)),
    chars: num(v.row['글자']) / 100, flag: num(v.row['틀린것 표시']) / 100, falseFlag: num(v.row['맞은것 표시']) / 100,
    verse: num(v.row['절번호']) / 100, en: num(v.row['영어']) / 100, ms: v.ms, byH: v.byH, byFont: v.byFont
  };
};
const S = Object.fromEntries(ORDER.map(k => [k, stat(k)]));
const nKo = B.filter(isKo).length;
const scoreAcc = k => sc.variants[k] && sc.variants[k].acc;

// 막대 묶음(같은 눈금 0~100%)
const bars = (title, get, lo = 0) => `<figure class="sm"><figcaption>${esc(title)}</figcaption>${ORDER.map(k => {
  const x = get(k);
  return `<div class="bar ${k}"><span class="nm">${esc(NAMES[k])}</span><span class="tr"><i style="width:${Math.max(0, (x - lo) / (1 - lo) * 100).toFixed(1)}%"></i></span><b>${pct(x)}</b></div>`;
}).join('')}</figure>`;

// 자주 틀린 것: 방법마다 상위 오류와 그 덩이 그림 두 장까지
const confusions = (k, top) => {
  const v = syn.variants[k], m = new Map();
  B.forEach((b, i) => { if (!isKo(b)) return; const t = v.read[i][0]; if (t === b.truth) return; const key = `${b.truth}→${t || '(못 읽음)'}`; if (!m.has(key)) m.set(key, []); m.get(key).push(i); });
  return [...m].sort((a, b) => b[1].length - a[1].length).slice(0, top).map(([key, ids]) => {
    const [a, b] = key.split('→');
    return `<li><span class="pair"><span>${esc(a)}</span><em>→</em><mark>${esc(b)}</mark></span><span class="n">${ids.length}</span><span class="pics">${ids.filter(i => syn.images[i]).slice(0, 3).map(i => `<img alt="${esc(a)}" src="${syn.images[i]}">`).join('')}</span></li>`;
  }).join('');
};

// 실제 악보: 덩이마다 그림과 세 방법의 읽기
const sk = ORDER.filter(k => sc.variants[k] && sc.variants[k].rows);
const rowsHtml = sc.images.map((sys, si) => sys.map((row, ri) => {
  if (!row.length) return '';
  const cells = row.map((img, bi) => {
    const reads = sk.map(k => sc.variants[k].rows[si][ri][bi]);
    const same = reads.every(r => r[0] === reads[0][0]);
    return `<div class="blob${same ? '' : ' diff'}"><img alt="" src="${img}">${sk.map((k, q) => `<span class="rd ${k}${reads[q][1] ? ' u' : ''}">${esc(reads[q][0] || '·')}</span>`).join('')}</div>`;
  }).join('');
  return `<div class="line"><div class="lh">${si + 1}단${sc.images[si].length > 1 ? ' ' + (ri + 1) + '줄' : ''}${sc.truth && sc.truth[si] ? `<span>${esc(sc.truth[si])}</span>` : ''}</div><div class="blobs">${cells}</div></div>`;
}).join('')).join('');
const diffN = sc.images.flat(2).filter((_, i) => { const f = k => sc.variants[k].rows.flat(2)[i][0]; return f('T') !== f(sk[sk.length - 1]); }).length;
const tot = sc.images.flat(2).length;

const best = S.Pbest || S.P;
const html = `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>가사 글자 인식 비교</title>
<meta name="claude:search" content="악보 가사 글자 인식(OCR) 엔진 두 가지, Tesseract와 PaddleOCR PP-OCRv5 한글 모델을 견준 결과 페이지. 합성 가사 덩이의 정확도를 막대로 견주고, 실제 스캔 악보의 덩이마다 두 엔진이 읽은 글자를 그림과 나란히 보이며, 자주 틀리는 글자를 그림과 함께 모았다. 벤치마크 보고서, 정확도 비교표.">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Red+Hat+Display:wght@700&family=Red+Hat+Text:wght@400;600&family=Noto+Sans+KR:wght@400;700&display=swap">
<style>
:root{color-scheme:light dark;--bg:light-dark(#ffffff,#070f26);--ink:light-dark(#0b1f4b,#e8ecf6);--soft:light-dark(#5a6788,#9aa6c4);--line:light-dark(#dfe4ee,#1f2c52);--panel:light-dark(#f4f6fa,#0d1a3d);--band:#0b1f4b;--acc:#e0115f;--t:light-dark(#9aa6c4,#56628a);--p:light-dark(#5b7bd6,#7d97e6);--best:#e0115f}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 "Red Hat Text","Noto Sans KR",system-ui,sans-serif;overflow-x:clip}
h1,h2{font-family:"Red Hat Display","Noto Sans KR",system-ui,sans-serif;font-weight:700;line-height:1.1;margin:0}
h1{font-size:clamp(28px,4.4vw,48px);max-width:22em}
h2{font-size:clamp(22px,2.6vw,30px);margin-bottom:6px}
p{max-width:68ch;margin:8px 0}
.band{padding-block:clamp(28px,4vw,56px);padding-left:max(5vw,16px);padding-right:max(5vw,16px)}
.band>*{max-width:1240px;margin-inline:auto}
header.band{background:var(--band);color:#fff}
header .sub{color:#c7d0ea;margin-top:12px}
.kpis{display:flex;flex-wrap:wrap;gap:12px 36px;margin-top:26px}
.kpi b{display:block;font:700 clamp(30px,4vw,44px)/1 "Red Hat Display",sans-serif}
.kpi b small{font-size:.5em;color:#c7d0ea;font-weight:400}
.kpi span{color:#c7d0ea;font-size:14px}
.kpi.hot b{color:#ff5c93}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));gap:18px;margin-top:22px}
.sm{margin:0;background:var(--panel);border-radius:10px;padding:16px}
.sm figcaption{font-weight:600;margin-bottom:10px}
.bar{display:grid;grid-template-columns:minmax(0,9.5em) minmax(0,1fr) 4.2em;align-items:center;gap:8px;font-size:14px;margin:6px 0}
.bar .nm{color:var(--soft)}
.tr{height:14px;background:var(--line);border-radius:7px;overflow:hidden}
.tr i{display:block;height:100%;border-radius:7px}
.T i{background:var(--t)}.P i{background:var(--p)}.Pbest i{background:var(--best)}
.bar b{text-align:end;font-variant-numeric:tabular-nums}
.bar.Pbest b{color:var(--acc)}
.note{color:var(--soft);font-size:14px}
.score{display:grid;grid-template-columns:minmax(0,300px) minmax(0,1fr);gap:24px;margin-top:20px;align-items:start}
.score>img{width:100%;border:1px solid var(--line);border-radius:6px;background:#fff}
.legend{display:flex;flex-wrap:wrap;gap:6px 16px;font-size:14px;margin:10px 0}
.legend span{display:inline-flex;align-items:center;gap:6px}
.legend i{width:12px;height:12px;border-radius:3px;display:inline-block}
.line{border-top:1px solid var(--line);padding:10px 0}
.lh{font-weight:600;font-size:14px;margin-bottom:6px}
.lh span{font-weight:400;color:var(--soft);margin-left:10px}
.blobs{display:flex;flex-wrap:wrap;gap:8px}
.blob{display:flex;flex-direction:column;align-items:flex-start;gap:2px;padding:6px;border-radius:8px;background:var(--panel);border:2px solid transparent}
.blob.diff{border-color:var(--acc)}
.blob img{height:40px;max-width:100%;background:#fff;border-radius:3px}
.rd{font-size:14px;line-height:1.3;padding-left:8px;border-left:4px solid;font-family:"Noto Sans KR",sans-serif}
.rd.T{border-color:var(--t)}.rd.P{border-color:var(--p)}.rd.Pbest{border-color:var(--best)}
.rd.u{text-decoration:underline wavy var(--acc);text-underline-offset:3px}
.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr));gap:28px;margin-top:16px}
ol.conf{list-style:none;padding:0;margin:8px 0 0}
.conf li{display:grid;grid-template-columns:6.5em 2.4em minmax(0,1fr);gap:10px;align-items:center;padding:6px 0;border-top:1px solid var(--line)}
.pair{font:600 18px "Noto Sans KR",sans-serif}
.pair em{font-style:normal;color:var(--soft);margin:0 4px}
.pair mark{background:none;color:var(--acc)}
.conf .n{color:var(--soft);font-variant-numeric:tabular-nums;font-size:14px}
.pics{display:flex;flex-wrap:wrap;gap:4px}
.pics img{height:34px;background:#fff;border-radius:3px}
pre{overflow-x:auto;background:var(--panel);padding:12px 14px;border-radius:8px;font-size:14px}
table{border-collapse:collapse;width:100%;font-size:14px}
th,td{text-align:start;padding:6px 8px;border-bottom:1px solid var(--line)}
td.num,th.num{text-align:end;font-variant-numeric:tabular-nums}
.scroll{overflow-x:auto}
@media(max-width:700px){.score{grid-template-columns:minmax(0,1fr)}.score>img{max-width:320px}}
</style>
</head>
<body>
<header class="band"><div>
<h1>PaddleOCR가 가사 글자를 Tesseract보다 더 많이 맞힌다: 통째로 맞은 덩이 ${pct(S.T.all)} → ${pct(best.all)}</h1>
<p class="sub">악보 마스터의 가사 읽기(lyrics.js) 엔진 비교 · 합성 가사 덩이 ${nKo.toLocaleString()}개(한글 글꼴 ${syn.fonts.length}종 × 글자 높이 ${syn.heights.join('·')}px × 낱말 ${syn.words}개)와 스캔 악보 한 장 · ${esc(syn.date)}</p>
<div class="kpis">
<div class="kpi hot"><b>${pct(best.all)}</b><span>합성 덩이 통째로 맞음(Tesseract ${pct(S.T.all)})</span></div>
<div class="kpi hot"><b>${pct(best.one)}</b><span>한 글자 덩이(Tesseract ${pct(S.T.one)})</span></div>
<div class="kpi"><b>${pct(scoreAcc('Pbest') ?? scoreAcc('P'))}</b><span>스캔 악보 글자 정확도(Tesseract ${pct(scoreAcc('T'))})</span></div>
<div class="kpi"><b>${best.ms.toFixed(0)}<small>ms</small></b><span>덩이 하나 읽는 시간(Tesseract ${S.T.ms.toFixed(0)}ms)</span></div>
</div>
</div></header>

<section class="band"><div>
<h2>어느 덩이에서나 PaddleOCR가 앞선다</h2>
<p class="note">같은 덩이를 세 방법으로 읽어, 읽은 글이 정답과 똑같은 비율. 기본값은 PaddleOCR에 두 가지를 더한 것이다: 한글 줄에서 영문자·숫자로 읽은 글자를 다음으로 그럴듯한 한글로 바꾸고, 모델 입력 너비를 160으로 줄여 시간을 절반으로 줄였다.</p>
<div class="grid">
${bars('통째로 맞음', k => S[k].all)}
${bars('한 글자 덩이', k => S[k].one)}
${bars('여러 글자 덩이', k => S[k].many)}
${bars('스캔 악보 글자 정확도', k => scoreAcc(k) ?? 0)}
</div>
</div></section>

<section class="band" style="background:var(--panel)"><div>
<h2>작은 글자일수록 차이가 크다</h2>
<div class="grid">
${syn.heights.map((h, j) => bars(`글자 높이 ${h}px · 통째로`, k => S[k].byH[j][1])).join('')}
</div>
<div class="scroll" style="margin-top:22px"><table>
<thead><tr><th>방법</th><th class="num">글자 정확도</th><th class="num">틀린 덩이에 밑줄</th><th class="num">맞은 덩이에 밑줄</th><th class="num">절 번호</th><th class="num">영어 가사</th><th class="num">덩이당 ms</th></tr></thead>
<tbody>${ORDER.map(k => `<tr><td>${esc(NAMES[k])}</td><td class="num">${pct(S[k].chars)}</td><td class="num">${pct(S[k].flag)}</td><td class="num">${pct(S[k].falseFlag)}</td><td class="num">${pct(S[k].verse)}</td><td class="num">${pct(S[k].en)}</td><td class="num">${S[k].ms.toFixed(1)}</td></tr>`).join('')}</tbody>
</table></div>
<p class="note">밑줄은 화면에서 '틀렸을 수 있다'고 표시하는 덩이다. 기본값은 믿음 정도 90 아래를 표시해 틀린 덩이를 더 많이 잡는 대신, 맞은 덩이에도 조금 더 긋는다.</p>
</div></section>

<section class="band"><div>
<h2>스캔 악보 한 장: ${esc(sc.name.replace(/\.\w+$/, ''))}</h2>
<p>악보 엔진이 찾은 가사 덩이 ${tot}개를 세 방법으로 읽었다. 둘이 다르게 읽은 덩이 ${diffN}개는 빨간 테로 묶었다. 줄 이름 옆 회색 글은 사람이 적은 정답이다.</p>
<div class="legend">${sk.map(k => `<span><i style="background:var(--${k === 'T' ? 't' : k === 'P' ? 'p' : 'best'})"></i>${esc(NAMES[k])}</span>`).join('')}<span><u style="text-decoration:underline wavy var(--acc)">물결 밑줄</u> 틀렸을 수 있다고 표시함</span></div>
<div class="score"><img alt="견준 스캔 악보" src="${sc.picture}"><div>${rowsHtml}</div></div>
</div></section>

<section class="band" style="background:var(--panel)"><div>
<h2>남은 오류는 드문 글자를 흔한 글자로 읽는 것</h2>
<p>쉼→쉽, 볕→별, 앎→앞처럼 한글끼리 헷갈리는 것이 대부분이다. 영문자·숫자로 읽던 오류(나→4, 그→2)는 기본값의 고침으로 대부분 없어졌다.</p>
<div class="cols">
<div><h3>PaddleOCR + 고침(기본값)</h3><ol class="conf">${confusions(ORDER[ORDER.length - 1], 16)}</ol></div>
<div><h3>Tesseract</h3><ol class="conf">${confusions('T', 16)}</ol></div>
</div>
</div></section>

<section class="band"><div>
<h2>다시 돌리기</h2>
<p>dev 폴더에서. 합성 덩이는 이 컴퓨터에 깔린 한글 글꼴로 그리고, 흐림 0.6px과 잡음을 넣는다. 글자 자리는 악보 엔진과 같은 덩이 상자를 쓰고, 읽기는 lyrics.js의 SheetLyrics.read를 그대로 부른다.</p>
<pre>node ocrbench.mjs --only T,P,Pbest --out 합성.json
node ocrbench.mjs --score 악보.png --truth 정답.txt --only T,P,Pbest --out 악보.json
node ocrreport.mjs 합성.json 악보.json 결과.html</pre>
</div></section>
</body>
</html>
`;
fs.writeFileSync(outFile, html);
console.log(outFile, (html.length / 1024).toFixed(0) + 'KB', 'data URI', (html.match(/src="data:/g) || []).length);
