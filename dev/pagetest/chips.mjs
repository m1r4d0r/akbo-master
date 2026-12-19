// 악보 미리 듣기 화면 시험(원본 · 계이름 글자 칸 · 고리 · 끼워 넣기): 악보 그림을 읽혀 놓고 본다
//   node pagetest/chips.mjs 악보.png
import { createRequire } from 'module';
import { serve } from './serve.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const img = process.argv[2];
if (!img) { console.log('악보 그림 경로를 주세요'); process.exit(1); }
const site = await serve();
const browser = await chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}), args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errs = [];
page.on('pageerror', e => errs.push(e.message));
page.on('console', m => { if (m.type() === 'error' && !/fonts\.googleapis|ERR_|favicon/.test(m.text())) errs.push(m.text()); });
await page.goto(site.url + 'listen.html');
await page.setInputFiles('#pick', img);
await page.waitForSelector('.strip', { timeout: 60000 });
await page.waitForTimeout(400);

let bad = 0;
const check = (name, ok, note) => { if (!ok) bad++; console.log(`${name} ${ok ? '통과' : '실패'}${note == null ? '' : ' ' + note}`); };
const text = () => page.evaluate(() => document.getElementById('src').value);
const chips = () => page.evaluate(() => [...document.querySelectorAll('.tk')].map(i => i.value));
const ring = id => page.evaluate(id => { const r = document.getElementById(id); return !r.hidden && r.classList.contains('open'); }, id);
const undo = async () => { await page.click('.undo >> visible=true'); await page.waitForTimeout(150); };
const first = await text();

// 줄의 짜임: 단마다 원본 · 악보 · 계이름
const rows = await page.evaluate(() => ({ rows: document.querySelectorAll('.pair').length, strips: document.querySelectorAll('.strip').length, chips: document.querySelectorAll('.tk').length, notes: document.querySelectorAll('.nt').length, leg: [...document.querySelector('.pleg').children].map(e => e.textContent).join('/') }));
check('원본과 줄 머리말', rows.strips === rows.rows && rows.chips === rows.notes && rows.leg === '원본/악보/계이름', JSON.stringify(rows));
await page.click('#tgSrc'); await page.waitForTimeout(200);
check('원본 끄기', await page.evaluate(() => document.querySelectorAll('.strip').length === 0 && document.querySelectorAll('.tk').length > 0));
await page.click('#tgSrc'); await page.waitForTimeout(200);

// 계이름 ↔ 다장조
const a0 = await chips();
await page.click('.plab'); await page.waitForTimeout(200);
const a1 = await chips(), fifths = /조표/.test(first);
check('다장조로 읽기', (await page.evaluate(() => document.querySelector('.plab').textContent)) === '다장조' && (fifths ? a1.join() !== a0.join() : a1.join() === a0.join()));
await page.click('.plab'); await page.waitForTimeout(200);
check('계이름으로 돌아옴', (await chips()).join() === a0.join());

// 글자 칸: 고쳐 적기, 비워서 지우기
const k = a0.findIndex(v => v !== '쉼');
await page.locator('.tk').nth(k).click(); await page.keyboard.type(a0[k] === '레' ? '미' : '레'); await page.keyboard.press('Enter'); await page.waitForTimeout(250);
check('글자 고치기', (await chips())[k] === (a0[k] === '레' ? '미' : '레') && (await chips()).length === a0.length);
await undo();
await page.locator('.tk').nth(k).click(); await page.keyboard.press('Backspace'); await page.keyboard.press('Enter'); await page.waitForTimeout(250);
check('글자를 비워 지우기', (await chips()).length === a0.length - 1);
await undo();
check('되돌리기', (await text()) === first);

// 고리: 펴고 접기, 길이, 초기화, 지우기
const note = page.locator('.nt').nth(k);
await page.keyboard.press('Escape');   // 되돌리기가 고른 음까지 되살리므로 먼저 푼다
await note.click(); await page.waitForTimeout(400);
check('음을 누르면 고리가 뜸', await ring('ring'));
await note.click(); await page.waitForTimeout(400);
check('한 번 더 누르면 접힘', !(await ring('ring')));
await note.click(); await page.waitForTimeout(400);
await page.click('#ring button[data-dur="4"]'); await page.waitForTimeout(150);
const t1 = await text();
check('고리로 길이 바꾸기', t1 !== first && !(await page.evaluate(() => document.getElementById('eReset').classList.contains('off'))));
await page.click('#eReset'); await page.waitForTimeout(150);
check('초기화', (await text()) === first);
await page.click('#eDel'); await page.waitForTimeout(200);
check('고리의 지우기', (await chips()).length === a0.length - 1);
await undo(); await undo(); await undo();
check('되돌리기(세 번)', (await text()) === first);

// 끌기: 처음 누르는 음은 끌어도 그대로, 고른 음은 바뀐다
await page.keyboard.press('Escape'); await page.waitForTimeout(250);
const hb = await page.locator('.nt').nth(k).locator('.hd').first().boundingBox();
await page.mouse.move(hb.x + 5, hb.y + 4); await page.mouse.down(); await page.mouse.move(hb.x + 5, hb.y - 22, { steps: 4 }); await page.mouse.up(); await page.waitForTimeout(150);
check('처음 누른 음은 끌어도 그대로', (await text()) === first);
const hb2 = await page.locator('.nt').nth(k).locator('.hd').first().boundingBox();
await page.mouse.move(hb2.x + 5, hb2.y + 4); await page.mouse.down(); await page.mouse.move(hb2.x + 5, hb2.y - 8, { steps: 3 }); await page.mouse.up(); await page.waitForTimeout(150);
check('고른 음은 끌어 높이를 바꿈', (await text()) !== first);
await undo();

// 음표 사이의 막대 → 음표 · 쉼표 · 마디줄
const zone = page.locator('.ins[data-k="1"]').first();
const open = async () => { const zb = await zone.locator('.iz').boundingBox(); await page.mouse.move(zb.x + 5, zb.y + 30); await page.mouse.down(); await page.mouse.up(); await page.waitForTimeout(350); };
await open();
check('막대를 누르면 고르는 고리가 뜸', await ring('insRing'));
await page.click('#iNote'); await page.waitForTimeout(450);
check('음표 넣기', (await chips()).length === a0.length + 1 && await ring('ring'));
await undo();
await open(); await page.click('#iRest'); await page.waitForTimeout(400);
check('쉼표 넣기', (await chips()).filter(v => v === '쉼').length === a0.filter(v => v === '쉼').length + 1);
await undo();
const bars = () => page.evaluate(() => document.querySelectorAll('.bhit').length);
const bars0 = await bars();
await open(); await page.click('#iBar'); await page.waitForTimeout(400);
check('마디줄 넣기', (await bars()) === bars0 + 1);
await undo();
await open(); await page.keyboard.press('Escape'); await page.waitForTimeout(300);
check('Esc로 닫기', !(await ring('insRing')) && (await text()) === first);

// 글자 줄의 빈 곳에 / 를 적어 마디 나누기
const row = page.locator('.tkrow').first(), rb = await row.boundingBox();
const xs = await page.evaluate(() => [...document.querySelector('.tkrow').querySelectorAll('.tk')].map(i => parseFloat(i.style.left)));
await page.mouse.click(rb.x + (xs[0] + xs[1]) / 2, rb.y + 12); await page.keyboard.type('/'); await page.keyboard.press('Enter'); await page.waitForTimeout(300);
check('/ 로 마디 나누기', (await bars()) === bars0 + 1);
await undo();

// 고른 음부터 재생, 재생 중에 다른 음으로
const far = Math.min(a0.length - 3, 12);
await page.locator('.nt').nth(far).click(); await page.waitForTimeout(150);
await page.click('#play'); await page.waitForTimeout(450);
const on = await page.evaluate(() => [...document.querySelectorAll('.nt.on')].map(e => +e.dataset.n));
check('고른 음부터 재생', on.length > 0 && on[0] >= far && on[0] <= far + 2, JSON.stringify(on));
await page.click('#play');
check('끝에 원래대로', (await text()) === first);

await browser.close(); site.close();
console.log(errs.length ? '오류:\n' + errs.join('\n') : '오류 없음');
if (bad || errs.length) process.exit(1);
