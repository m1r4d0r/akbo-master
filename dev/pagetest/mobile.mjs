// 폰·태블릿 화면 시험: 폰(390×844, 손가락)에서는 위 띠가 한 줄, 탭으로 칸을 하나씩 보고, 떠 있는 칸은 아래에서 올라오며,
// 점 위에서 손가락으로 굴려도 화면이 움직이고 점을 톡 누르면 고치는 창이 뜬다. 태블릿(768×1024, 1024×768)은 두 칸이다
//   node pagetest/mobile.mjs 악보.png 결과폴더
import { createRequire } from 'module';
import fs from 'fs';
import { serve } from './serve.mjs';
const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const [, , img, outDir] = process.argv;
if (!img || !outDir) { console.log('악보 그림과 결과 폴더를 주세요'); process.exit(1); }
fs.mkdirSync(outDir, { recursive: true });
const site = await serve();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const say = (name, ok, note) => console.log(name, ok ? '통과' : '실패', note || '');
const errs = [];

// 1. 폰
{
  const ctx = await browser.newContext({ ...devices['iPhone 13'], deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  page.on('pageerror', e => errs.push(e.message));
  const wait = ms => page.waitForTimeout(ms);
  const shot = n => page.screenshot({ path: `${outDir}/${n}.png` });
  await page.goto(site.url + 'index.html');
  await shot('p0-empty');
  await page.setInputFiles('#pick', img);
  await page.waitForFunction(() => document.getElementById('lyricIn').value.length > 0, null, { timeout: 150000 });
  await page.waitForFunction(() => !document.getElementById('save').disabled, null, { timeout: 60000 });
  await wait(1500);
  const lay = await page.evaluate(() => {
    const r = id => document.getElementById(id).getBoundingClientRect();
    const head = document.querySelector('.top').getBoundingClientRect(), foot = document.querySelector('.foot').getBoundingClientRect(), sheet = document.querySelector('.sheet').getBoundingClientRect();
    return { head: Math.round(head.height), foot: Math.round(foot.height), sheet: Math.round(sheet.height), vh: innerHeight, over: document.documentElement.scrollWidth - innerWidth, lyric: getComputedStyle(document.querySelector('.lyric')).display, tabs: getComputedStyle(document.getElementById('tabs')).display, tabOut: document.getElementById('tabOut').textContent };
  });
  say('폰: 한 줄 위 띠·탭·악보 칸', lay.head <= 64 && lay.foot <= 80 && lay.sheet > lay.vh * 0.45 && lay.over <= 0 && lay.lyric === 'none' && lay.tabs === 'flex' && +lay.tabOut > 0, JSON.stringify(lay));
  await shot('p1-sheet');
  // 점 위에서 손가락으로 위로 굴리기: 화면이 굴러가고 창은 뜨지 않는다
  const dot = await page.locator('.m-nt').nth(40).boundingBox();
  const body = await page.evaluate(() => document.querySelector('.sheet-body').scrollTop);
  const cdp = await ctx.newCDPSession(page);
  const tp = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  const x = dot.x + dot.width / 2, y = dot.y + dot.height / 2;
  await tp('touchStart', x, y);
  for (let k = 1; k <= 8; k++) { await tp('touchMove', x, y - k * 25); await wait(16); }
  await tp('touchEnd'); await wait(600);
  const scrolled = await page.evaluate(() => [document.querySelector('.sheet-body').scrollTop, !document.getElementById('lens').hidden]);
  say('폰: 점 위에서 굴리기', scrolled[0] > body + 50 && !scrolled[1], JSON.stringify([body, scrolled]));
  // 점 톡 누르기: 아래에서 고치는 창이 올라온다
  const d2 = await page.locator('.m-nt:not(.rest)').nth(42).boundingBox();
  await page.touchscreen.tap(d2.x + d2.width / 2, d2.y + d2.height / 2); await wait(500);
  const lens = await page.evaluate(() => { const l = document.getElementById('lens'), r = l.getBoundingClientRect(); return { open: !l.hidden, bottom: Math.round(innerHeight - r.bottom), w: Math.round(r.width), info: l.querySelector('.lens-info').textContent }; });
  say('폰: 점 누르면 아래 판으로 고치는 창', lens.open && lens.bottom === 0 && lens.w === 390, JSON.stringify(lens));
  await shot('p2-lens');
  await page.locator('#lens [data-op="up"]').tap(); await wait(300);
  await page.locator('#lens [data-op="close"]').tap(); await wait(300);
  // 탭: 가사 · 화면 장
  await page.locator('#tabs [data-tab="lyric"]').tap(); await wait(300);
  const t1 = await page.evaluate(() => [getComputedStyle(document.querySelector('.lyric')).display, getComputedStyle(document.querySelector('.sheet')).display, Math.round(document.querySelector('.lyric').getBoundingClientRect().height)]);
  await shot('p3-lyric');
  await page.locator('#tabs [data-tab="out"]').tap(); await wait(400);
  const t2 = await page.evaluate(() => [getComputedStyle(document.querySelector('.out-col')).display, document.querySelector('#out .slide').getBoundingClientRect().width]);
  await shot('p4-out');
  say('폰: 탭', t1[0] !== 'none' && t1[1] === 'none' && t1[2] > 300 && t2[0] !== 'none' && t2[1] > 300, JSON.stringify([t1, t2]));
  // 재생 막대: 빠르기 요약을 누르면 펼쳐진다
  await page.locator('#tune').tap(); await wait(200);
  await page.locator('#tUp').tap(); await wait(100);
  const tune = await page.evaluate(() => [document.getElementById('player').classList.contains('more'), getComputedStyle(document.querySelector('.grp.tune')).display, document.getElementById('tuneSum').textContent]);
  await shot('p5-tune');
  await page.locator('#tune').tap(); await wait(200);
  say('폰: 빠르기 펼치기', tune[0] && tune[1] === 'flex' && tune[2] === '♩84', JSON.stringify(tune));
  // 떠 있는 칸: 아래에서 올라오는 판
  await page.locator('#tgSetup').tap(); await wait(300);
  const pop = await page.evaluate(() => { const r = document.getElementById('setup').getBoundingClientRect(); return [Math.round(innerHeight - r.bottom), Math.round(r.width)]; });
  await shot('p6-setup');
  await page.locator('#setup [data-close]').tap(); await wait(200);
  await page.locator('#tgOut').tap(); await wait(300);
  await shot('p7-export');
  const menu = await page.evaluate(() => { const r = document.getElementById('outMenu').getBoundingClientRect(); return [Math.round(innerHeight - r.bottom), Math.round(r.width)]; });
  say('폰: 아래 판(꾸미기·내보내기)', pop[0] === 0 && pop[1] === 390 && menu[0] === 0, JSON.stringify([pop, menu]));
  await page.keyboard.press('Escape');
  await ctx.close();
}

// 2. 태블릿 세로·가로
for (const [w, h, n] of [[768, 1024, 't1-portrait'], [1024, 768, 't2-landscape']]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: true, isMobile: false });
  const page = await ctx.newPage();
  page.on('pageerror', e => errs.push(e.message));
  await page.goto(site.url + 'index.html');
  await page.setInputFiles('#pick', img);
  await page.waitForFunction(() => document.getElementById('lyricIn').value.length > 0, null, { timeout: 150000 });
  await page.waitForFunction(() => !document.getElementById('save').disabled, null, { timeout: 60000 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${outDir}/${n}.png` });
  const lay = await page.evaluate(() => {
    const vis = s => getComputedStyle(document.querySelector(s)).display !== 'none';
    const foot = document.querySelector('.foot').getBoundingClientRect();
    return { sheet: vis('.sheet'), lyric: vis('.lyric'), out: vis('.out-col'), tabs: vis('#tabs'), foot: Math.round(foot.height), over: document.documentElement.scrollWidth - innerWidth, pageH: document.documentElement.scrollHeight - innerHeight };
  });
  say(`태블릿 ${w}×${h}: 세 칸이 한 화면에`, lay.sheet && lay.lyric && lay.out && !lay.tabs && lay.foot <= 80 && lay.over <= 0 && lay.pageH <= 0, JSON.stringify(lay));
  await ctx.close();
}
say('오류', !errs.length, errs.join(' | '));
await browser.close();
site.close && site.close();
process.exit(0);
