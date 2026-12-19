// 다시 그리기의 음 고치기: 원본 위 점을 끌고, ↑↓ 키로 옮기고, 두 번 눌러 되돌린다. 장 그림이 바뀌는지 본다
//   node pagetest/notes.mjs 악보.png [그림 저장 폴더]
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
import { serve } from './serve.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const [img, dir] = process.argv.slice(2);
const site = await serve(), b = await chromium.launch(), page = await b.newPage({ viewport: { width: 1400, height: 1000 } });
const errs = []; page.on('pageerror', e => errs.push(e.message));
await page.goto(site.url + 'index.html');
await page.setInputFiles('#pick', img);
await page.waitForFunction(() => document.getElementById('lyricIn').value.length > 0, null, { timeout: 150000 });
await page.waitForTimeout(500);
const dots0 = await page.locator('.m-nt').count();
await page.click('#tgSetup'); await page.click('#tgEngrave'); await page.keyboard.press('Escape'); await page.waitForTimeout(1500);
const dots = await page.locator('.m-nt').count();
// 한 화면 작업대: 엔진이 읽은 음은 '다시 그리기'와 상관없이 원본 위에 점으로 보인다
console.log('점', dots0 > 0 && dots === dots0 ? '통과' : '실패', `오려 붙일 때 ${dots0}, 다시 그릴 때 ${dots}개, 빨강 ${await page.locator('.m-nt.bad').count()}`);
// 장 그림의 잉크 지문
const sig = () => page.evaluate(() => { let h = 0; for (const c of document.querySelectorAll('#out .slide canvas')) { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 3; i < d.length; i += 97) h = (h * 31 + d[i]) >>> 0; } return h; });
const settle = () => page.waitForFunction(() => !document.getElementById('save').disabled, null, { timeout: 30000 }).then(() => page.waitForTimeout(1200));
const s0 = await sig();
const dot = page.locator('.m-nt').nth(3), box = await dot.boundingBox(), id = await dot.getAttribute('data-id');
const top = async () => page.evaluate(id => document.querySelector(`.m-nt[data-id="${id}"]`).getBoundingClientRect().top, id);
const t0 = await top();
// 위로 두 음(반 칸 × 2 = 한 칸)만큼 끈다
const stepPx = box.height / 1.1 / 2;
await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
await page.mouse.down();
for (let k = 1; k <= 6; k++) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - k * stepPx * 2 / 6);
await page.mouse.up();
await settle();
const t1 = await top(), s1 = await sig(), ed1 = await page.locator('.m-nt.ed').count();
console.log('끌기', ed1 === 1 && Math.abs((t0 - t1) - 2 * stepPx) < stepPx * 0.6 && s1 !== s0 ? '통과' : '실패', JSON.stringify({ 올라감: +(t0 - t1).toFixed(1), 한음: +stepPx.toFixed(1), 고친음: ed1 }));
if (dir) await page.locator('#out .slide').first().screenshot({ path: path.join(dir, 'notes_after.png') });
await page.keyboard.press('ArrowDown'); await settle();
const t2 = await top();
console.log('↓ 키', Math.abs((t2 - t1) - stepPx) < stepPx * 0.6 ? '통과' : '실패', +(t2 - t1).toFixed(1));
await page.locator(`.m-nt[data-id="${id}"]`).dblclick(); await settle();
const t3 = await top(), s3 = await sig();
console.log('되돌리기', Math.abs(t3 - t0) < 1 && (await page.locator('.m-nt.ed').count()) === 0 && s3 === s0 ? '통과' : '실패', JSON.stringify([t0, t3, s0 === s3]));
// 확대 창: 점을 누르면 뜬다
await page.locator(`.m-nt[data-id="${id}"]`).click(); await page.waitForTimeout(300);
const lensOn = await page.locator('#lens').isVisible(), info0 = await page.textContent('#lens .lens-info');
console.log('확대 창', lensOn && /마디/.test(info0) ? '통과' : '실패', info0);
if (dir) await page.locator('.sheet').screenshot({ path: path.join(dir, 'notes_sheet.png') });
// 길이 키(8), 점(.), 지우기(Delete), 되돌리기(Ctrl+Z), 초기화
await page.keyboard.press('Digit8'); await settle();
const info1 = await page.textContent('#lens .lens-info');
await page.keyboard.press('Period'); await settle();
const info2 = await page.textContent('#lens .lens-info');
console.log('길이·점 키', /8분음표/.test(info1) && /점8분음표/.test(info2) ? '통과' : '실패', info1.split(' · ')[2], '→', info2.split(' · ')[2]);
await page.keyboard.press('Delete'); await settle();
const delOn = await page.locator(`.m-nt.del[data-id="${id}"]`).count();
await page.keyboard.press('Control+KeyZ'); await settle();
const delOff = await page.locator(`.m-nt.del[data-id="${id}"]`).count();
console.log('지우기·되돌리기', delOn === 1 && delOff === 0 ? '통과' : '실패');
const resetOn = await page.isEnabled('#engReset');
await page.click('#engReset'); await settle();
const s4 = await sig();
console.log('초기화', resetOn && !(await page.isEnabled('#engReset')) && (await page.locator('.m-nt.ed').count()) === 0 && s4 === s0 ? '통과' : '실패');
// ←→ 키로 다음 음
const before = await page.getAttribute('.m-nt.on', 'data-id');
await page.keyboard.press('ArrowRight'); await page.waitForTimeout(200);
console.log('→ 키', (await page.getAttribute('.m-nt.on', 'data-id')) !== before ? '통과' : '실패');
// 다시 그린 장의 음을 누르면 그 음이 골라지고 장 위에 고리가 생긴다
{
  // 고른 점의 장 위 고리 자리를 누른다
  const ring = await page.locator('#out .e-sel').first().boundingBox();
  await page.keyboard.press('ArrowRight'); await page.waitForTimeout(300);
  const before2 = await page.getAttribute('.m-nt.on', 'data-id');
  await page.mouse.click(ring.x + ring.width / 2, ring.y + ring.height / 2); await page.waitForTimeout(400);
  const after2 = await page.getAttribute('.m-nt.on', 'data-id');
  console.log('장 위 음 누르기', ring && after2 && after2 !== before2 && (await page.locator('#out .e-sel').count()) > 0 ? '통과' : '실패', before2, '→', after2);
}
// 붉은 칸을 누르면 그 마디의 첫 음을 고른다
{
  const box = page.locator('#out .bad').first();
  if (await box.count()) {
    await box.scrollIntoViewIfNeeded(); await page.waitForTimeout(300);
    const n = await box.getAttribute('data-n'), r = await box.boundingBox();
    await page.mouse.click(r.x + r.width / 2, r.y + 4); await page.waitForTimeout(400);
    const info = await page.textContent('#lens .lens-info');
    console.log('붉은 칸 누르기', info.startsWith(n + '째 마디') ? '통과' : '실패', n, info.split(' · ')[0]);
  }
}
await page.keyboard.press('Escape'); await page.waitForTimeout(200);
console.log('Esc', !(await page.locator('#lens').isVisible()) ? '통과' : '실패');
await page.click('#tgSetup'); await page.click('#tgEngrave'); await page.keyboard.press('Escape'); await page.waitForTimeout(1200);
const dotsCut = await page.locator('.m-nt').count();
await page.click('#tgDots'); await page.waitForTimeout(300);
const dotsOff = await page.locator('.m-nt').count();
await page.click('#tgDots'); await page.waitForTimeout(300);
console.log('음표 점 끄기', dotsCut > 0 && dotsOff === 0 && (await page.locator('.m-nt').count()) === dotsCut ? '통과' : '실패', `${dotsCut} → ${dotsOff}`);
console.log(errs.length ? '오류 ' + errs.join(' / ') : '오류 없음');
await b.close(); site.close && site.close(); process.exit(0);
