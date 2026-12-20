// 사용법 그림용 예제 악보(직접 지은 가락과 가사): node demo.mjs 나올.png
import createVerovioModule from 'verovio/wasm';
import { VerovioToolkit } from 'verovio/esm';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const out = process.argv[2];
// [음이름옥타브, 길이(4=4분, 8=8분, 2=2분), 가사] / 'r' 쉼표
const bars = [
  [['g4',4,'주'],['b4',4,'님'],['d5',4,'의'],['d5',4,'빛']],
  [['e5',8,'이'],['d5',8,'비'],['b4',4,'치'],['d5',2,'네']],
  [['c5',4,'기'],['c5',4,'쁨'],['b4',4,'의'],['a4',4,'노']],
  [['b4',8,'래'],['a4',8,'부'],['g4',4,'르'],['a4',2,'네']],
  [['g4',4,'온'],['b4',4,'땅'],['d5',4,'이'],['g5',4,'함']],
  [['f5',8,'께'],['e5',8,'찬'],['d5',4,'양'],['d5',4,'해'],['r',4]],
  [['e5',4,'영'],['d5',4,'원'],['b4',4,'히'],['g4',4,'주']],
  [['a4',8,'를'],['b4',8,'높'],['a4',4,'이'],['g4',2,'리']],
];
let id = 0;
const note = ([p, d, s]) => {
  if (p === 'r') return `<rest dur="${d}"/>`;
  const pn = p[0], oct = p.slice(1);
  const acc = pn === 'f' ? ' accid.ges="s"' : '';
  return `<note xml:id="n${id++}" pname="${pn}" oct="${oct}" dur="${d}"${acc}><verse n="1"><syl>${s}</syl></verse></note>`;
};
const layer = evs => { let o = '', i = 0; while (i < evs.length) { if (evs[i][1] === 8 && evs[i + 1] && evs[i + 1][1] === 8) { o += `<beam>${note(evs[i])}${note(evs[i + 1])}</beam>`; i += 2; } else o += note(evs[i++]); } return o; };
const body = bars.map((b, i) => `${i === 4 ? '<sb/>' : ''}<measure n="${i + 1}"${i === bars.length - 1 ? ' right="end"' : ''}><staff n="1"><layer n="1">${layer(b)}</layer></staff></measure>`).join('');
const mei = `<?xml version="1.0" encoding="UTF-8"?><mei xmlns="http://www.music-encoding.org/ns/mei" meiversion="5.0"><meiHead><fileDesc><titleStmt><title>t</title></titleStmt><pubStmt/></fileDesc></meiHead><music><body><mdiv><score><scoreDef meter.count="4" meter.unit="4" key.sig="1s"><staffGrp><staffDef n="1" lines="5" clef.shape="G" clef.line="2"/></staffGrp></scoreDef><section>${body}</section></score></mdiv></body></music></mei>`;
const tk = new VerovioToolkit(await createVerovioModule());
tk.setOptions({ font: 'Leipzig', scale: 55, pageWidth: 2200, pageHeight: 60000, adjustPageHeight: true, header: 'none', footer: 'none', breaks: 'encoded', pageMarginLeft: 80, pageMarginRight: 80, pageMarginTop: 40, pageMarginBottom: 60, spacingSystem: 14, lyricSize: 4.5, minLastJustification: 0 });
if (!tk.loadData(mei)) throw new Error('MEI');
const svg = tk.renderToSVG(1);
const b = await chromium.launch(); const p = await b.newPage();
await p.setContent(`<body style="margin:0;background:#fff"><div id="w" style="display:inline-block;background:#fff;padding-top:30px"><h1 style="margin:0;text-align:center;font:700 34px 'Malgun Gothic',sans-serif">기쁨의 노래</h1><p style="margin:4px 60px 0 0;text-align:right;font:16px 'Malgun Gothic',sans-serif">예제 악보 · 악보 마스터</p>${svg}</div></body>`);
await (await p.$('#w')).screenshot({ path: out });
await b.close();
