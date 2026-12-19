// 악보 칸 도구 칸 시험: 음표·쉼표 끼워 넣기, 쉼표로·음표로, 넣은 음 지우기와 되돌리기, 이음줄 잇기·풀기, 다시 그린 장과 재생에 들어가는지
//   node pagetest/insert.mjs 악보.png [결과폴더]
import { createRequire } from 'module';
import fs from 'fs';
import { serve } from './serve.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const [, , img, outDir] = process.argv;
if (!img) { console.log('악보 그림을 주세요'); process.exit(1); }
if (outDir) fs.mkdirSync(outDir, { recursive: true });
const site = await serve();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errs = [];
page.on('pageerror', e => errs.push(e.message + ' ' + (e.stack || '').split('\n')[1]));
page.on('console', m => { if (m.type() === 'error' && !/fonts\.googleapis|ERR_/.test(m.text())) errs.push(m.text()); });
const say = (name, ok, note) => console.log(name, ok ? '통과' : '실패', note || '');
const wait = ms => page.waitForTimeout(ms);
await page.goto(site.url + 'index.html?debug');
await page.setInputFiles('#pick', img);
await page.waitForFunction(() => document.getElementById('lyricIn').value.length > 0, null, { timeout: 150000 });
await wait(1200);

// 지금 상태: 점 수, 고른 음, 창의 글, 읽는 차례의 음(지운 음 빼고), 재생 길이(박)
const state = () => page.evaluate(() => {
  const st = self.__akbo, hs = SheetEngrave.heads(st.score).filter(h => !h.del);
  const sel = hs.find(h => h.id === st.nsel);
  const order = []; let last = null; for (const h of hs) { if (h.ev !== last) order.push(h); last = h.ev; }
  return {
    dots: document.querySelectorAll('.m-nt').length, sel: sel ? { id: sel.id, ev: sel.ev, rest: sel.rest, added: sel.added, tie: sel.tie, s: sel.s } : null,
    info: document.querySelector('.lens-info').textContent, lens: !document.getElementById('lens').hidden,
    idx: sel ? order.findIndex(h => h.ev === sel.ev) : -1, n: order.length, beats: order.reduce((a, h) => a + h.d, 0),
    slurBtn: document.querySelector('[data-op="slur"]').textContent, restBtn: document.querySelector('[data-op="rest"]').textContent
  };
});
const op = async name => { await page.click(`#lens [data-op="${name}"]`); await wait(500); };

// 고를 음: 셋째 단쯤의 쉼표 아닌 음
const pickId = await page.evaluate(() => { const hs = SheetEngrave.heads(self.__akbo.score).filter(h => !h.rest && !h.del); return hs[Math.floor(hs.length / 3)].id; });
await page.locator(`.m-nt[data-id="${pickId}"]`).scrollIntoViewIfNeeded();
await page.click(`.m-nt[data-id="${pickId}"]`);
await wait(400);
const s0 = await state();
say('음 고르기', s0.lens && s0.sel && s0.sel.id === pickId, s0.info);

// 1. 뒤에 넣기: 점이 하나 늘고, 넣은 음이 고른 음 바로 뒤에 같은 높이로 서고, 그 음이 골라진다
await op('insAfter');
const s1 = await state();
say('뒤에 넣기', s1.dots === s0.dots + 1 && s1.sel && s1.sel.added && s1.idx === s0.idx + 1 && s1.sel.s === s0.sel.s && /넣은 음/.test(s1.info), `점 ${s0.dots} → ${s1.dots}, 차례 ${s0.idx} → ${s1.idx}, ${s1.info}`);
// 넣은 음도 높이를 바꿀 수 있다
await page.keyboard.press('ArrowUp'); await wait(400);
const s1b = await state();
say('넣은 음 높이', s1b.sel && s1b.sel.added && s1b.sel.s === s0.sel.s + 1, `${s0.sel.s} → ${s1b.sel && s1b.sel.s}`);

// 2. 앞에 넣기(넣은 음 앞에)
await op('insBefore');
const s2 = await state();
say('앞에 넣기', s2.dots === s1.dots + 1 && s2.sel.added && s2.idx === s1.idx, `점 ${s2.dots}, 차례 ${s2.idx}`);

// 3. 쉼표 넣기, 쉼표를 음표로
await op('insRest');
const s3 = await state();
say('쉼표 넣기', s3.sel.rest && s3.sel.added && s3.restBtn === '음표로' && s3.beats > s2.beats, `${s3.info}`);
await op('rest');
const s3b = await state();
say('쉼표를 음표로', s3b.sel && !s3b.sel.rest && s3b.restBtn === '쉼표로', s3b.info);

// 4. 넣은 음 지우기 → 없어짐, 되돌리기(Ctrl+Z) → 다시 생김
const before = s3b.dots;
await op('del');
const s4 = await state();
await page.keyboard.press('Control+z'); await wait(500);
const s4b = await state();
say('넣은 음 지우기·되돌리기', s4.dots === before - 1 && s4b.dots === before, `${before} → ${s4.dots} → ${s4b.dots}`);
// 처음 읽은 음을 쉼표로 바꾸고 되돌리기
await page.click(`.m-nt[data-id="${pickId}"]`); await wait(300);
await page.keyboard.press('KeyR'); await wait(500);
const s5 = await state();
await op('revert');
const s5b = await state();
say('읽은 음을 쉼표로·되돌리기', s5.sel && s5.sel.rest && s5.sel.ev === s0.sel.ev && s5b.sel && !s5b.sel.rest && s5b.sel.s === s0.sel.s, `${s5.info} / ${s5b.info}`);

// 5. 이음줄: 고른 음에서 '이음줄' → 셋째 뒤 음을 누르면 그 사이가 묶인다. 다시 누르면 풀린다
const target = await page.evaluate(id => {
  const hs = SheetEngrave.heads(self.__akbo.score).filter(h => !h.del), order = []; let last = null;
  for (const h of hs) { if (h.ev !== last) order.push(h); last = h.ev; }
  const i = order.findIndex(h => h.id === id);
  // 높이가 다른 음 셋 뒤(쉼표는 건너뛴다)
  for (let j = i + 3; j < order.length; j++) if (!order[j].rest) return order[j].id;
  return null;
}, s5b.sel.id);
await page.click('#lens [data-op="slur"]'); await wait(200);
const armed = await page.textContent('#lens [data-op="slur"]');
await page.locator(`.m-nt[data-id="${target}"]`).scrollIntoViewIfNeeded();
await page.click(`.m-nt[data-id="${target}"]`, { force: true }); await wait(600);
const s6 = await state();
const tied = await page.evaluate(([a, b]) => {
  const hs = SheetEngrave.heads(self.__akbo.score).filter(h => !h.del), order = []; let last = null;
  for (const h of hs) { if (h.ev !== last) order.push(h); last = h.ev; }
  const i = order.findIndex(h => h.id === a), j = order.findIndex(h => h.id === b);
  return order.slice(i, j).filter(h => !h.rest).every(h => h.tie);
}, [s5b.sel.id, target]);
// 묶은 뒤에는 끝 음이 골라져 있다. 첫 음을 고르면 창에 '이음줄 풀기'가 보인다
await page.click(`.m-nt[data-id="${s5b.sel.id}"]`, { force: true }); await wait(400);
const s6b = await state();
say('이음줄 잇기', armed.startsWith('끝 음') && tied && s6.sel && s6.sel.id === target && s6b.slurBtn === '이음줄 풀기' && /이음줄/.test(s6b.info), `${armed} → 끝 음 고름, 첫 음 ${s6b.slurBtn}, ${s6b.info}`);
await op('slur');
const s7 = await state();
say('이음줄 풀기', s7.slurBtn === '이음줄', s7.info);
await page.keyboard.press('Control+z'); await wait(500);

// 6. 다시 그린 장에 넣은 음이 그려지고, 재생 길이에 들어간다
await page.click('#tgSetup'); await page.click('#tgEngrave'); await page.keyboard.press('Escape');
await page.waitForFunction(() => !document.getElementById('save').disabled, null, { timeout: 30000 }); await wait(1500);
const drawn = await page.evaluate(() => { const st = self.__akbo, ids = new Set(); for (const p of st.list) for (const z of SheetEngrave.spots(st.score, st.plan, p)) ids.add(z.id); return [...st.edits.keys()].filter(k => k.startsWith('n')).map(k => [...ids].some(id => id.startsWith(k + ':'))); });
say('다시 그린 장에 넣은 음', drawn.length >= 3 && drawn.filter(Boolean).length >= 2, JSON.stringify(drawn));
if (outDir) await page.screenshot({ path: `${outDir}/insert.png` });

say('오류', !errs.length, errs.join(' | '));
await browser.close(); site.close();
