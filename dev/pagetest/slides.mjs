// 오려 쓰기 화면 시험: 악보 그림을 넣어 장이 만들어지고 PPTX가 내려받아지는지 본다
//   node pagetest/slides.mjs 악보.png [받은 pptx를 둘 자리]
import { createRequire } from 'module';
import fs from 'fs';
import { serve } from './serve.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const img = process.argv[2], outFile = process.argv[3] || 'slides-test.pptx';
if (!img) { console.log('악보 그림 경로를 주세요'); process.exit(1); }
const site = await serve();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const errs = [];
for (const [name, w, h] of [['wide', 1280, 860], ['phone', 390, 800]]) {
  const page = await browser.newPage({ viewport: { width: w, height: h }, acceptDownloads: true });
  page.on('console', m => { if (m.type() === 'error' && !/fonts\.googleapis|ERR_/.test(m.text())) errs.push(name + ': ' + m.text()); });
  page.on('pageerror', e => errs.push(name + ' pageerror: ' + e.message));
  await page.goto(site.url + 'index.html?debug');
  await page.setInputFiles('#pick', img);
  await page.waitForFunction(() => document.querySelectorAll('#out .slide').length > 0, null, { timeout: 60000 });
  const info = async () => page.evaluate(() => ({
    slides: document.querySelectorAll('#out .slide').length,
    spans: document.querySelectorAll('.m-ln').length,
    lost: document.querySelectorAll('.gut .lost').length,
    count: document.getElementById('count').textContent,
    msg: document.getElementById('msg').textContent,
    overflowX: document.documentElement.scrollWidth > innerWidth
  }));
  console.log(name, JSON.stringify(await info()));
  if (name === 'wide') {
    // 가사를 다 읽어 대본이 채워진 뒤에 장당 줄 수를 바꾸고 제목을 넣는다
    await page.waitForFunction(() => document.getElementById('lyricIn').value.length > 0, null, { timeout: 150000 });
    await page.waitForTimeout(800);
    console.log('  대본', JSON.stringify(await info()));
    await page.click('#tgSetup');
    await page.click('#lUp');
    await page.waitForTimeout(600);
    console.log('  장당 3줄', JSON.stringify(await info()));
    await page.click('#lDn');
    await page.keyboard.press('Escape');
    console.log('  읽은 제목', JSON.stringify(await page.inputValue('#titleIn')));
    await page.fill('#titleIn', '시험 제목');
    await page.waitForTimeout(600);
    // 슬라이더: 위아래는 줄 덩어리를 그만큼 옮기고(제목이 있는 첫 장은 제목 자리 아래에 머문다), 오선은 악보만 줄인다
    const set = async (id, v) => { await page.evaluate(([id, v]) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); }, [id, v]); await page.waitForTimeout(900); };
    const box = i => page.evaluate(i => { const c = document.querySelectorAll('#out .slide canvas')[i]; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let t = -1, b = -1; for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x += 2) if (d[(y * c.width + x) * 4 + 3] > 128) { if (t < 0) t = y; b = y; break; } return [t, b]; }, i);
    const firstLine = () => page.evaluate(() => { const c = document.querySelectorAll('#out .slide canvas')[0]; const d = c.getContext('2d').getImageData(0, 196, c.width, c.height - 196).data; for (let y = 0; y < c.height - 196; y++) for (let x = 0; x < c.width; x += 2) if (d[(y * c.width + x) * 4 + 3] > 128) return y + 196; return -1; });
    const b0 = await box(1);
    await set('yIn', 60);
    const b1 = await box(1);
    await set('yIn', -200);
    const b2 = await box(1), f2 = await firstLine();
    console.log('  위아래', b1[0] - b0[0] === 60 && b1[1] - b0[1] === 60 && b2[0] < b0[0] && b2[0] >= 0 && f2 >= 196 ? '통과' : '실패', JSON.stringify([b0, b1, b2, f2]));
    await set('yIn', 0);
    // 오선 크기는 가사에 견준 음표의 크기: 70%면 오선 간격이 줄고, 130%면 는다(가사 글자 크기는 거의 그대로)
    const spNow = () => page.evaluate(() => { const p = self.__akbo.plan; return p.engraved ? [p.sp, p.sp * p.F] : [p.scale || 0, 0]; });
    const s0 = await spNow();
    await set('sIn', 70);
    const s1 = await spNow(), i3 = await info();
    await set('sIn', 130);
    const s2 = await spNow();
    console.log('  오선 70%·130%', i3.lost === 0 && s1[0] < s0[0] && s2[0] > s0[0] ? '통과' : '실패', JSON.stringify([s0, s1, s2].map(v => v.map(x => Math.round(x * 10) / 10))));
    await set('sIn', 100);
    // 검은 바탕을 고르면 악보의 획이 흰색으로 바뀐다(획의 화소 수는 그대로)
    const tone = () => page.evaluate(() => { const c = document.querySelectorAll('#out .slide canvas')[1]; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let k = 0, w = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 250) { if (d[i] < 40) k++; else if (d[i] > 215) w++; } return [k, w]; });
    const t0 = await tone();
    await page.click('#tgSetup');
    await page.click('.swatches button[data-bg="#000000"]');
    await page.waitForTimeout(900);
    const t1 = await tone();
    await page.click('.swatches button[data-bg="#ffffff"]');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(900);
    const t2 = await tone();
    console.log('  검은 바탕', Math.abs(t1[1] - t0[0]) < 0.02 * t0[0] && Math.abs(t1[0] - t0[1]) < 0.02 * t0[1] && t2[0] === t0[0] ? '통과' : '실패', JSON.stringify([t0, t1, t2]));
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 120000 }), page.click('#tgOut').then(() => page.click('#save'))]);
    await dl.saveAs(outFile);
    console.log('  받은 파일', dl.suggestedFilename() === '시험 제목.pptx' ? '통과' : '실패', dl.suggestedFilename(), fs.statSync(outFile).size, '바이트');
    // PNG 받기: 여러 장이면 ZIP 한 개에 장마다 1920×1080 PNG
    const [dz] = await Promise.all([page.waitForEvent('download', { timeout: 120000 }), page.click('#tgOut').then(() => page.click('#savePng'))]);
    const zipFile = outFile.replace(/\.pptx$/, '') + '-png.zip';
    await dz.saveAs(zipFile);
    const z = fs.readFileSync(zipFile), names = [], sizes = [];
    for (let o = 0; o + 30 < z.length && z.readUInt32LE(o) === 0x04034b50;) {
      const n = z.readUInt16LE(o + 26), len = z.readUInt32LE(o + 18), at = o + 30 + n;
      names.push(z.toString('utf8', o + 30, at));
      sizes.push(z.readUInt32BE(at + 16) + '×' + z.readUInt32BE(at + 20) + (z[at + 25] === 6 ? ' 투명' : ' 불투명'));
      o = at + len;
    }
    const slides = await page.locator('#out .slide').count();
    console.log('  PNG 받기', dz.suggestedFilename(), names.length === slides && names[0] === '시험 제목 01.png' && sizes.every(v => v === '1920×1080 투명') ? '통과' : '실패', `${names.length}장`, names[0], sizes[0], await page.evaluate(() => document.getElementById('msg').textContent));
    // 첫 장에 제목 획이 있는지(제목 자리의 불투명 화소 수)
    const ink = await page.evaluate(() => { const c = document.querySelector('#out .slide canvas'); const d = c.getContext('2d').getImageData(0, 0, c.width, 170).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 128) n++; return n; });
    console.log('  제목 자리 화소', ink);
  }
  if (name === 'phone') {
    // 좁은 화면: 장 꾸미기는 톱니를 누르면 열리고 다시 누르면 닫힌다. 열린 칸은 화면 안에 든다
    const seen = () => page.evaluate(() => { const r = document.getElementById('setup').getBoundingClientRect(); return [!document.getElementById('setup').hidden, Math.round(document.getElementById('sIn').getBoundingClientRect().width), Math.round(r.left), Math.round(r.right - innerWidth)]; });
    const a = await seen();
    await page.click('#tgSetup');
    const b = await seen();
    await page.click('#tgSetup');
    const c = await seen();
    console.log('  장 꾸미기', !a[0] && b[0] && b[1] > 120 && b[2] >= 0 && b[3] <= 0 && !c[0] ? '통과' : '실패', JSON.stringify([a, b, c]));
  }
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `slides-${name}.png`, fullPage: name === 'phone' });
  await page.close();
}
await browser.close(); site.close();
console.log(errs.length ? '오류:\n' + errs.join('\n') : '오류 없음');
