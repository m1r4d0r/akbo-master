// 악보 칸 고치기 시험: 빈 곳 오른쪽 클릭으로 음표·쉼표 넣기, 고치는 창(막·32분음표·쉼표로·지우기·되돌리기),
// Shift를 누른 채 두 음을 눌러 이음줄·붙임줄 잇기와 풀기, 다시 그린 장에 넣은 음이 들어가는지, 화면 장 크게 보기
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

// 읽는 차례의 음(지운 음 빼고, 겹음은 하나로)
const order = () => page.evaluate(() => {
  const hs = SheetEngrave.heads(self.__akbo.score).filter(h => !h.del), out = []; let last = null;
  for (const h of hs) { if (h.ev !== last) out.push({ id: h.id, ev: h.ev, s: h.s, rest: h.rest, tie: h.tie, added: !!h.added, d: h.d, x: h.x, y: h.y, top: h.top, sp: h.sp }); last = h.ev; }
  return out;
});
// 원본 좌표 → 화면 좌표
const toScreen = (x, y) => page.evaluate(([x, y]) => { const r = document.getElementById('stage').getBoundingClientRect(), m = self.__akbo.model; return { x: r.left + x / m.W * r.width, y: r.top + y / m.H * r.height }; }, [x, y]);
const dot = id => page.locator(`.m-nt[data-id="${id}"]`);

// 넣을 자리: 셋째쯤 단에서 이웃한 두 음 사이(넣은 두 점이 겹치지 않게 네 칸 이상 벌어진 곳)
const L0 = await order();
let k = Math.floor(L0.length / 3);
while (k < L0.length - 1 && (L0[k].rest || L0[k + 1].rest || L0[k].top !== L0[k + 1].top || L0[k + 1].x - L0[k].x < 4 * L0[k].sp)) k++;
const A = L0[k], B = L0[k + 1];
await dot(A.id).scrollIntoViewIfNeeded(); await wait(200);

// 1. 빈 곳 오른쪽 클릭 → 넣기 메뉴 → 8분음표: A 바로 뒤에 들어가고, 높이는 누른 자리(A보다 한 칸 위)
const p1 = await toScreen((A.x + B.x) / 2, A.y - A.sp);
await page.mouse.click(p1.x, p1.y, { button: 'right' }); await wait(300);
const menuOn = await page.locator('#insMenu').isVisible(), caret = await page.locator('.ins-caret').count(), title = await page.textContent('#insMenu .fb-title');
await page.click('#insMenu [data-ins="n"][data-d="0.5"]'); await wait(600);
const L1 = await order(), i1 = L1.findIndex(q => q.ev === A.ev), n1 = L1[i1 + 1];
say('오른쪽 클릭으로 음표 넣기', menuOn && caret === 1 && L1.length === L0.length + 1 && n1.added && n1.d === 0.5 && n1.s === A.s + 2 && !(await page.locator('#insMenu').isVisible()), `${title} / 차례 ${i1 + 1}, 높이 ${A.s} → ${n1.s}, 길이 ${n1.d}`);

// 2. 쉼표 넣기(4분)
const p2 = await toScreen((A.x + B.x) / 2 + 0.4 * A.sp, A.y);
await page.mouse.click(p2.x, p2.y, { button: 'right' }); await wait(300);
await page.click('#insMenu [data-ins="r"][data-d="1"]'); await wait(600);
const L2 = await order();
say('오른쪽 클릭으로 쉼표 넣기', L2.length === L1.length + 1 && L2.some(q => q.added && q.rest && q.d === 1), `음 ${L1.length} → ${L2.length}`);

// 3. 넣은 음을 누르면 고치는 창이 뜨고 뒤를 막이 덮는다. 32분음표, 쉼표로, 지우기·되돌리기
await dot(n1.id).click({ force: true }); await wait(300);
const lensOn = await page.locator('#lens').isVisible(), scrimOn = await page.locator('#scrim').isVisible();
const noArrows = (await page.locator('#lens [data-op="prev"], #lens [data-op="next"]').count()) === 0;
await page.click('#lens [data-dur="0.125"]'); await wait(400);
const info32 = await page.textContent('#lens .lens-info');
say('고치는 창·막·32분음표', lensOn && scrimOn && noArrows && /32분음표/.test(info32) && /넣은 음/.test(info32), info32);
await page.click('#lens [data-op="rest"]'); await wait(400);
const infoR = await page.textContent('#lens .lens-info'), restBtn = await page.textContent('#lens [data-op="rest"]');
say('쉼표로', /쉼표/.test(infoR) && restBtn === '음표로', infoR);
const c0 = (await order()).length;
await page.click('#lens [data-op="del"]'); await wait(400);
const c1 = (await order()).length;
await page.keyboard.press('Control+z'); await wait(500);
const c2 = (await order()).length;
say('넣은 음 지우기·되돌리기', c1 === c0 - 1 && c2 === c0, `${c0} → ${c1} → ${c2}`);
// 막을 누르면 창이 닫힌다
await page.mouse.click(10, 450); await wait(300);
say('막 누르면 닫힘', !(await page.locator('#lens').isVisible()) && !(await page.locator('#scrim').isVisible()));

// 4. 두 음 잇기: Shift를 누른 채 A와 그 뒤 셋째 음을 누르면 잇기 막대가 뜬다 → 이음줄로 잇기 → 다시 골라 풀기
const L3 = await order(), ia = L3.findIndex(q => q.ev === A.ev);
let jb = ia + 3; while (jb < L3.length && L3[jb].rest) jb++;
const C = L3[jb];
await page.keyboard.down('Shift');
await dot(A.id).click({ force: true }); await wait(150);
await dot(C.id).click({ force: true }); await wait(300);
await page.keyboard.up('Shift');
const barOn = await page.locator('#linkBar').isVisible(), tieDis = await page.isDisabled('#linkBar [data-link="tie"]'), slurEn = await page.isEnabled('#linkBar [data-link="slur"]'), lensOff = !(await page.locator('#lens').isVisible());
await page.click('#linkBar [data-link="slur"]'); await wait(500);
const L4 = await order(), tiedAll = L4.slice(ia, jb).filter(q => !q.rest).every(q => q.tie);
say('Shift 두 음 → 이음줄', barOn && tieDis && slurEn && lensOff && tiedAll && !(await page.locator('#linkBar').isVisible()), `${jb - ia + 1}음`);
await page.keyboard.down('Shift');
await dot(A.id).click({ force: true }); await wait(150);
await dot(C.id).click({ force: true }); await wait(300);
await page.keyboard.up('Shift');
const offEn = await page.isEnabled('#linkBar [data-link="off"]');
await page.click('#linkBar [data-link="off"]'); await wait(500);
const L5 = await order();
say('잇기 풀기', offEn && L5.slice(ia, jb).every(q => !q.tie), '');
// 같은 높이 이웃 두 음이면 붙임줄
const pair = L5.findIndex((q, i) => i > ia && !q.rest && L5[i + 1] && !L5[i + 1].rest && L5[i + 1].s === q.s && !q.tie && q.top === L5[i + 1].top);
if (pair >= 0) {
  await dot(L5[pair].id).scrollIntoViewIfNeeded();
  await page.keyboard.down('Shift');
  await dot(L5[pair].id).click({ force: true }); await wait(150);
  await dot(L5[pair + 1].id).click({ force: true }); await wait(300);
  await page.keyboard.up('Shift');
  const tieEn = await page.isEnabled('#linkBar [data-link="tie"]'), slurDis = await page.isDisabled('#linkBar [data-link="slur"]');
  await page.click('#linkBar [data-link="tie"]'); await wait(500);
  const L6 = await order();
  say('같은 높이 두 음 → 붙임줄', tieEn && slurDis && L6.find(q => q.ev === L5[pair].ev).tie, '');
}

// 마디 첫머리(마디줄과 첫 음 사이)를 오른쪽 클릭해 넣은 쉼표는 그 마디의 첫 음이 된다(앞 마디 끝이 아니라)
{
  const t = await page.evaluate(() => {
    const sc = self.__akbo.score;
    for (const b of sc.src) { const f = b.all.find(e => !e.del); if (f && b.top != null && f.x - b.x0 > 2.5 * (b.bottom - b.top) / 4) return { id: b.n, x: (b.x0 + f.x) / 2, y: b.top + (b.bottom - b.top) / 2, first: f.id }; }
    return null;
  });
  if (t) {
    const p = await toScreen(t.x, t.y);
    await page.evaluate(([x, y]) => { const el = document.elementFromPoint(x, y); if (el) el.scrollIntoView({ block: 'center' }); }, [p.x, p.y]);
    const q = await toScreen(t.x, t.y);
    await page.mouse.click(q.x, q.y, { button: 'right' }); await wait(300);
    await page.click('#insMenu [data-ins="r"][data-d="1"]'); await wait(600);
    const first = await page.evaluate(n => { const b = self.__akbo.score.src.find(b => b.n === n); const f = b.all.find(e => !e.del); return { added: !!f.added, rest: f.rest }; }, t.id);
    say('마디 첫머리에 넣기', first.added && first.rest, `${t.id}째 마디`);
  }
}

// 5. 다시 그린 장에 넣은 음이 그려지고, 화면 장을 누르면 크게 보인다
const drawn = await page.evaluate(() => { const st = self.__akbo, ids = new Set(); for (const p of st.list) for (const z of SheetEngrave.spots(st.score, st.plan, p)) ids.add(z.id); return [...st.edits.keys()].filter(k => k.startsWith('n')).map(k => [...ids].some(id => id.startsWith(k + ':'))); });
say('다시 그린 장에 넣은 음', drawn.length >= 2 && drawn.every(Boolean), JSON.stringify(drawn));
await page.locator('#out .slide .pic').first().click({ position: { x: 6, y: 6 } }); await wait(300);
const zoomOn = await page.locator('#zoom').isVisible() && await page.locator('#scrim').isVisible();
if (outDir) await page.screenshot({ path: `${outDir}/zoom.png` });
await page.keyboard.press('Escape'); await wait(200);
say('화면 장 크게 보기', zoomOn && !(await page.locator('#zoom').isVisible()));
if (outDir) {
  await dot(A.id).scrollIntoViewIfNeeded();
  await dot(A.id).click({ force: true }); await wait(300);
  await page.screenshot({ path: `${outDir}/lens.png` });
}

say('오류', !errs.length, errs.join(' | '));
await browser.close(); site.close();
