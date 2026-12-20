// [구글 이미지에서 찾기]와 작은 그림 알림 시험.
// 제목이 비어 있으면 제목을 묻는 창이 뜨고, 적은 제목이 제목 칸에 들어가며 '제목 악보'로 구글 이미지 새 탭이 열리는지.
// 제목이 있으면 묻지 않고 바로 여는지. 폰 너비에서 단추가 빈 화면 안에 보이는지.
// 작은 그림을 열면 알림 줄이 뜨고 큰 그림을 열면 사라지는지. 구글로 가는 요청은 가로채어 밖으로 나가지 않는다.
//   node pagetest/find.mjs 작은악보.png 큰악보.png [스크린샷 폴더]
import { createRequire } from 'module';
import { serve } from './serve.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const [small, big, shots] = process.argv.slice(2);
if (!small || !big) { console.log('작은 악보와 큰 악보 그림 경로를 주세요'); process.exit(1); }
const site = await serve();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
await ctx.route(/^https:\/\/www\.google\.com\//, r => r.fulfill({ contentType: 'text/html', body: '<title>google</title>' }));
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', e => errs.push(e.message));
const ok = (name, pass, info) => console.log(name, pass ? '통과' : '실패', info === undefined ? '' : JSON.stringify(info));
await page.goto(site.url + 'index.html');
const query = u => new URL(u).searchParams.get('q');

ok('빈 화면에 단추', await page.isVisible('#empty #findBtn'));
if (shots) await page.screenshot({ path: shots + '/find-empty.png' });
// 제목이 비어 있으면 묻는다
await page.click('#findBtn');
ok('제목 묻는 창', await page.isVisible('#findDlg[open]'));
if (shots) await page.screenshot({ path: shots + '/find-dlg.png' });
await page.fill('#findQ', '기쁨의 노래');
let [tab] = await Promise.all([ctx.waitForEvent('page'), page.click('#findDlg .go')]);
ok('제목 악보로 구글 이미지', query(tab.url()) === '기쁨의 노래 악보' && new URL(tab.url()).searchParams.get('udm') === '2', tab.url());
ok('창 닫힘·제목 칸 채움', !(await page.isVisible('#findDlg[open]')) && (await page.inputValue('#titleIn')) === '기쁨의 노래');
ok('붙여넣기 안내', /붙여 넣거나/.test(await page.textContent('#msg')));
await tab.close();
// 빈 제목은 보내지 않는다
await page.fill('#titleIn', '');
await page.click('#findBtn');
await page.click('#findDlg .go');
ok('빈 제목은 그대로 창', await page.isVisible('#findDlg[open]'));
await page.click('#findCancel');
// 제목이 있으면 바로 연다(예배온에서 넘어온 곡 제목도 이 칸에 들어온다)
await page.fill('#titleIn', '주님은 내 삶에');
[tab] = await Promise.all([ctx.waitForEvent('page'), page.click('#findBtn')]);
ok('제목이 있으면 바로', query(tab.url()) === '주님은 내 삶에 악보' && !(await page.isVisible('#findDlg[open]')), tab.url());
await tab.close();

// 작은 그림 알림
await page.setInputFiles('#pick', small);
await page.waitForFunction(() => !document.getElementById('stage').hidden, null, { timeout: 150000 });
ok('작은 그림 알림', await page.isVisible('#smallNote'), await page.textContent('#smallNote'));
if (shots) await page.screenshot({ path: shots + '/find-small.png' });
await page.setInputFiles('#pick', big);
await page.waitForFunction(() => document.getElementById('smallNote').hidden, null, { timeout: 150000 }).catch(() => {});
ok('큰 그림은 알림 없음', !(await page.isVisible('#smallNote')));

// 폰 너비
const phone = await browser.newPage({ viewport: { width: 375, height: 760 }, isMobile: true, hasTouch: true });
await phone.goto(site.url + 'index.html');
const box = await phone.evaluate(() => { const b = document.getElementById('findBtn').getBoundingClientRect(), e = document.getElementById('empty').getBoundingClientRect(); return { b: [b.left, b.right, b.top, b.bottom], e: [e.left, e.right, e.top, e.bottom] }; });
ok('폰에서 단추가 빈 화면 안', box.b[0] >= box.e[0] && box.b[1] <= box.e[1] && box.b[2] >= box.e[2] && box.b[3] <= box.e[3] && box.b[1] > box.b[0], box);
await phone.click('#findBtn');
const dlg = await phone.evaluate(() => { const r = document.getElementById('findDlg').getBoundingClientRect(); return [r.left, r.right, innerWidth]; });
ok('폰에서 창이 화면 안', dlg[0] >= 0 && dlg[1] <= dlg[2], dlg);
if (shots) { await phone.screenshot({ path: shots + '/find-phone-dlg.png' }); await phone.click('#findCancel'); await phone.screenshot({ path: shots + '/find-phone.png' }); }

await browser.close(); site.close();
console.log(errs.length ? '오류:\n' + errs.join('\n') : '오류 없음');
