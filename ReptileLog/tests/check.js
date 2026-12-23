// 사용법: node tests/check.js [webapp 폴더]   (playwright 필요, 가상 기록만 사용)
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os');
const { chromium } = require('playwright');
const root = path.resolve(process.argv[2] || path.join(__dirname, '../webapp'));
const KEY = 'reptile-log-v1';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
let override = null; // 배포 교체 흉내
const server = http.createServer((q, s) => {
  let f = new URL(q.url, 'http://x').pathname; if (f === '/') f = '/index.html';
  const p = path.join(root, f);
  if (!p.startsWith(root) || !fs.existsSync(p)) { s.writeHead(404); return s.end(); }
  s.writeHead(200, { 'content-type': types[path.extname(p)] || 'text/plain', 'cache-control': 'max-age=3600' });
  s.end(f === '/index.html' && override ? override : fs.readFileSync(p));
});
const pet = (id, records = [], x = {}) => ({ id, name: id, species: '크레스티드 게코', birth: '2026-01-15', records, ...x });
const rec = (date, weight) => ({ date, weight });
const backup = animals => ({ app: 'reptile-log', version: 1, animals });

(async () => {
  await new Promise(r => server.listen(0, r));
  const url = `http://localhost:${server.address().port}/`;
  const browser = await chromium.launch();
  let bad = 0;
  async function test(name, fn, opt = {}) {
    const ctx = await browser.newContext({ viewport: { width: 320, height: 640 }, serviceWorkers: opt.sw ? 'allow' : 'block', timezoneId: 'Asia/Seoul', locale: 'ko-KR', acceptDownloads: true });
    ctx.setDefaultTimeout(4000);
    const t = { ctx, msgs: [], answer: true, errors: [] };
    // 화면 안 확인창(#dialog)에 t.answer대로 응답하고 내용을 기록한다. 원본의 alert/confirm은 아래 dialog 이벤트로 처리.
    await ctx.exposeFunction('__ask', m => { t.msgs.push(m); return t.answer; });
    await ctx.addInitScript(() => { let busy = false; setInterval(async () => { const d = document.querySelector('dialog[open]'); if (!d || busy) return; busy = true; const yes = await window.__ask(d.querySelector('p').textContent); d.querySelector(yes ? '#dialogYes' : '#dialogNo').click(); busy = false; }, 10); });
    t.open = async seed => {
      const p = await ctx.newPage();
      p.on('dialog', d => { t.msgs.push(d.message()); return t.answer ? d.accept() : d.dismiss(); });
      p.on('pageerror', e => t.errors.push(e.message));
      if (opt.clock) { await p.clock.install({ time: new Date(opt.clock) }); }
      await p.goto(url);
      if (seed !== undefined) { await p.evaluate(([k, v]) => localStorage.setItem(k, v), [KEY, typeof seed === 'string' ? seed : JSON.stringify(seed)]); await p.reload(); }
      return p;
    };
    t.save = async (p, w, date, id) => { if (id) await p.selectOption('#recordAnimal', id); if (date) await p.fill('#measureDate', date); await p.fill('#weight', String(w)); await p.click('#weightForm button[type=submit]'); await p.waitForTimeout(150); };
    t.data = p => p.evaluate(k => JSON.parse(localStorage.getItem(k)), KEY);
    t.imp = async (p, o) => { await p.setInputFiles('#importFile', { name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)) }); await p.waitForTimeout(150); };
    t.edit = async (p, id, date) => { if (!await p.locator(`[data-open="${id}"][aria-expanded=true], .pet.open [data-open="${id}"]`).count()) await p.click(`[data-open="${id}"]`); const b = p.locator(`[data-editrecord="${id}|${date}"]`); if (!await b.isVisible()) await p.click('.pet.open summary'); await b.click(); };
    t.ok = (c, m) => { if (!c) throw Error(m); };
    try { await fn(t); if (t.errors.length) throw Error('페이지 오류: ' + t.errors[0]); console.log('PASS', name); }
    catch (e) { bad++; console.log('FAIL', name, '→', e.message.split('\n')[0]); }
    await ctx.close();
  }
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const failWrites = p => p.evaluate(() => { Storage.prototype.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); }; });

  await test('저장·새로고침·같은 날짜 재입력', async t => {
    const p = await t.open(); await t.save(p, 36.5, '2026-08-01', 'daegali'); await t.save(p, 37.1, '2026-08-01', 'daegali'); await p.reload();
    t.ok(eq((await t.data(p))[0].records, [rec('2026-08-01', 37.1)]), '기록 불일치');
  });
  await test('저장 실패 시 성공으로 표시하지 않고 화면도 되돌림', async t => {
    const p = await t.open([pet('a', [rec('2026-08-01', 30)])]); await failWrites(p); await t.save(p, 40, '2026-08-02');
    t.ok(!t.msgs.some(m => m.includes('저장되었습니다')) && !await p.locator('.toast.show').count(), '실패했는데 저장 성공 메시지');
    t.ok((await p.textContent('#stats')).includes('1건'), '저장 안 된 기록이 화면에 남음');
    t.ok(await p.inputValue('#weight') === '40', '입력값이 지워짐');
  });
  await test('삭제 저장 실패 시 화면 유지', async t => {
    const p = await t.open([pet('a', [rec('2026-08-01', 30)])]); await p.click('[data-open=a]'); await p.click('summary'); await failWrites(p); await p.click('[data-delrecord]'); await p.waitForTimeout(100);
    t.ok((await p.textContent('#stats')).includes('1건'), '삭제된 것처럼 보임');
  });
  await test('손상된 저장 데이터 원본 보존', async t => {
    const broken = '[{"id":"a","records":[{"date":"2026-08-01"'; const p = await t.open(broken); await t.save(p, 20, '2026-08-02');
    t.ok(await p.evaluate(b => Object.values(localStorage).includes(b), broken), '손상 원본이 덮어써짐');
    t.ok((await t.data(p)).some(a => a.records.length === 1), '새 기록 저장 안 됨');
    await p.reload(); t.ok(await p.isVisible('#warning'), '새로고침 후 안내 없음');
  });
  await test('구조가 틀린 배열([null])에도 화면이 열림', async t => { const p = await t.open('[null]'); t.ok(await p.locator('.pet').count() === 3, '화면이 비어 있음'); });
  await test('두 탭 동시 입력', async t => {
    const a = await t.open([pet('a'), pet('b')]), b = await t.open(); await t.save(a, 10, '2026-08-01', 'a'); await t.save(b, 20, '2026-08-01', 'b');
    const d = await t.data(a); t.ok(d[0].records.length === 1 && d[1].records.length === 1, '먼저 저장한 탭의 기록이 사라짐');
    await a.waitForTimeout(100); t.ok((await a.textContent('#stats')).includes('2건'), '다른 탭 화면이 갱신되지 않음');
  });
  await test('다른 탭이 선택 개체를 지우면 입력이 다른 개체로 넘어가지 않음', async t => {
    const a = await t.open([pet('a'), pet('b')]), b = await t.open(); await a.selectOption('#recordAnimal', 'b'); await a.fill('#weight', '33');
    await b.click('[data-open=b]'); await b.click('[data-editanimal=b]'); await b.click('#deleteAnimal'); await a.waitForTimeout(250); await b.waitForTimeout(1); t.ok((await t.data(a)).length === 1, '삭제 안 됨');
    await a.click('#weightForm button[type=submit]'); await a.waitForTimeout(80);
    t.ok((await t.data(a))[0].records.length === 0, '다른 개체에 저장됨');
  });
  await test('수정에서 날짜를 바꾸면 기록이 이동', async t => {
    const p = await t.open([pet('a', [rec('2026-08-01', 30)])]); await t.edit(p, 'a', '2026-08-01'); await t.save(p, 31, '2026-08-03');
    t.ok(eq((await t.data(p))[0].records, [rec('2026-08-03', 31)]), '이전 날짜 기록이 그대로 남음');
  });
  await test('수정 날짜가 다른 기록과 겹칠 때 취소하면 그대로', async t => {
    const s = [rec('2026-08-01', 30), rec('2026-08-03', 35)], p = await t.open([pet('a', s)]); await t.edit(p, 'a', '2026-08-01'); t.answer = false; await t.save(p, 31, '2026-08-03');
    t.ok(eq((await t.data(p))[0].records, s), '확인 없이 덮어씀');
  });
  await test('수정 후 측정일이 오늘로 돌아옴', async t => {
    const p = await t.open([pet('a', [rec('2026-08-01', 30)])]); const day = await p.inputValue('#measureDate'); await t.edit(p, 'a', '2026-08-01'); await t.save(p, 31);
    t.ok(await p.inputValue('#measureDate') === day, '옛 날짜가 남아 다음 입력이 옛 기록을 덮어씀');
  });
  await test('자정을 넘겨 다시 열면 측정일이 새 날짜', async t => {
    const p = await t.open([pet('a')]); await p.clock.setFixedTime(new Date('2026-09-02T08:00:00+09:00'));
    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    t.ok(await p.inputValue('#measureDate') === '2026-09-02', '어제 날짜로 남음: ' + await p.inputValue('#measureDate'));
  }, { clock: '2026-09-01T22:00:00+09:00' });
  await test('백업 → 새 프로필 복원 왕복', async t => {
    const s = [pet('a|1', [rec('2026-08-05', 30.2), rec('2026-08-01', 29.9)]), pet('b')], p = await t.open(s);
    const [d] = await Promise.all([p.waitForEvent('download'), p.click('#export')]); const f = path.join(os.tmpdir(), 'rl-' + process.pid + '.json'); await d.saveAs(f);
    const c2 = await browser.newContext(), q = await c2.newPage(); q.on('dialog', x => x.accept()); await q.goto(url); await q.setInputFiles('#importFile', f); await q.waitForTimeout(200); if (await q.locator('dialog[open]').count()) await q.click('#dialogYes');
    const got = await t.data(q); await c2.close(); fs.unlinkSync(f); t.ok(eq(got, s), '복원 결과 불일치');
  });
  const seed = [pet('a', [rec('2026-08-01', 30), rec('2026-08-09', 32)])];
  for (const [n, o] of Object.entries({
    '중복 ID': backup([pet('x'), pet('x')]), '중복 날짜': backup([pet('x', [rec('2026-08-01', 1), rec('2026-08-01', 2)])]),
    '없는 날짜': backup([pet('x', [rec('2026-02-31', 1)])]), '범위 밖 체중': backup([pet('x', [rec('2026-08-01', 99999)])]),
    '빈 이름': backup([pet('x', [], { name: ' ' })]), '미지원 버전': { ...backup([pet('x')]), version: 2 }, 'JSON 아님': '{oops', 'null 개체': backup([null]),
  })) await test('잘못된 백업 거부: ' + n, async t => { const p = await t.open(seed); await t.imp(p, o); t.ok(eq(await t.data(p), seed), '기존 기록이 교체됨'); t.ok(t.msgs.some(m => m.includes('불러오기 실패')), '안내 없음'); });
  await test('복원 확인창에 마지막 측정일·사라질 기록 표시, 취소 시 유지', async t => {
    const p = await t.open(seed); t.answer = false; await t.imp(p, backup([pet('a', [rec('2026-08-01', 30)])]));
    t.ok(eq(await t.data(p), seed), '취소했는데 변경됨'); const m = t.msgs.join(); t.ok(m.includes('2026-08-01') && m.includes('2026-08-09') && m.includes('1건이 사라'), '비교 정보 없음');
  });
  await test('복원 저장 실패 시 기존 화면 유지', async t => { const p = await t.open(seed); await failWrites(p); await t.imp(p, backup([pet('zz')])); t.ok((await p.textContent('#pets')).includes('a') && !(await p.textContent('#pets')).includes('zz'), '복원된 것처럼 보임'); });
  await test('그래프 가로축이 실제 날짜 간격', async t => {
    const p = await t.open([pet('a', [rec('2026-08-31', 40), rec('2026-08-01', 30), rec('2026-08-02', 31)])]); const x = await p.$$eval('#chart circle', c => c.map(e => +e.getAttribute('cx')));
    t.ok(x[0] < x[1] && (x[2] - x[1]) / (x[1] - x[0]) > 20, '1일과 29일 간격이 같게 그려짐');
  });
  await test('개월수: 생일 전날/당일', async t => { const p = await t.open([pet('a', [], { birth: '2026-06-02' }), pet('b', [], { birth: '2026-06-01' })]); const s = await p.$$eval('.pethead small', e => e.map(x => x.textContent)); t.ok(s[0].includes('2개월') && s[1].includes('3개월'), s.join()); }, { clock: '2026-09-01T12:00:00+09:00' });
  await test('개별 보기 직전 대비, 기록 없음', async t => { const p = await t.open([pet('a', [rec('2026-08-09', 32.4), rec('2026-08-01', 30)]), pet('b')]); await p.selectOption('#graphFilter', 'a'); t.ok((await p.textContent('#stats')).includes('+2.4 g'), '변화량'); await p.selectOption('#graphFilter', 'b'); t.ok((await p.textContent('#chart')).includes('기록하면'), '빈 그래프'); });
  await test('320px에서 가로 넘침 없음', async t => { const p = await t.open(seed); await p.click('#add'); t.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('input[type=date]')].every(e => { const a = e.getBoundingClientRect(), b = e.closest('.panel').getBoundingClientRect(); return a.right <= b.right && a.left >= b.left; })), '넘침'); });
  await test('백업 버튼이 찌그러지지 않음', async t => { const p = await t.open(); t.ok(!await p.isVisible('#importFile'), '숨겨야 할 파일 선택칸이 보임'); t.ok((await p.locator('#export').boundingBox()).height < 60, '버튼이 세로로 늘어남'); });
  const meta = p => p.evaluate(k => JSON.parse(localStorage.getItem(k + '-meta')), KEY);
  await test('메모: 추가·재입력 시 유지·수정으로 지우기·HTML 안전', async t => {
    const p = await t.open([pet('a')]); await p.fill('#note', '<img src=x onerror=alert(1)>'); await p.click('#noteChips button >> nth=0'); await p.click('#noteChips button >> nth=0'); await t.save(p, 30, '2026-08-01');
    const n = '<img src=x onerror=alert(1)>, 탈피'; t.ok((await t.data(p))[0].records[0].note === n, '메모 저장'); t.ok(await p.inputValue('#note') === '', '메모칸이 안 비워짐');
    await t.save(p, 31, '2026-08-01'); t.ok((await t.data(p))[0].records[0].note === n, '재입력 때 메모가 사라짐');
    await t.edit(p, 'a', '2026-08-01'); t.ok(await p.textContent('.recordnote') === n && !await p.locator('.recordnote img').count(), '메모 표시'); t.ok(await p.inputValue('#note') === n, '수정칸');
    await p.fill('#note', ''); await p.click('#weightSubmit'); await p.waitForTimeout(100); t.ok(eq((await t.data(p))[0].records, [rec('2026-08-01', 31)]), '메모가 안 지워짐');
  });
  await test('메모가 든 백업 복원, 잘못된 메모 거부', async t => {
    const p = await t.open([pet('a')]), g = [pet('a', [{ ...rec('2026-08-01', 30), note: '산란' }])]; await t.imp(p, backup(g)); t.ok(eq(await t.data(p), g), '메모 복원');
    await t.imp(p, backup([pet('a', [{ ...rec('2026-08-01', 30), note: 5 }])])); t.ok(eq(await t.data(p), g), '잘못된 메모 허용');
  });
  await test('백업 알림: 처음·저장 확인·10건 변경·2주 경과', async t => {
    const p = await t.open([pet('a', [rec('2026-08-01', 30)])]); const shown = () => p.isVisible('#reminder'); t.ok(await shown(), '백업한 적 없는데 알림 없음');
    t.answer = false; await Promise.all([p.waitForEvent('download'), p.click('#reminderBackup')]); await p.waitForTimeout(150); t.ok(await shown(), '저장 확인 전에 알림이 사라짐');
    t.answer = true; await Promise.all([p.waitForEvent('download'), p.click('#export')]); await p.waitForTimeout(150); t.ok(!await shown() && (await meta(p)).changes === 0, '백업 후에도 알림');
    await t.save(p, 31, '2026-08-02'); t.ok(!await shown(), '1건 변경에 바로 알림');
    const seed = v => p.evaluate(([k, v]) => localStorage.setItem(k + '-meta', JSON.stringify(v)), [KEY, v]);
    await seed({ at: Date.now() - 15 * 864e5, changes: 1 }); await p.reload(); t.ok(await shown() && (await p.textContent('#reminderText')).includes('15일'), '2주 알림 없음');
    await seed({ at: Date.now() - 15 * 864e5, changes: 0 }); await p.reload(); t.ok(!await shown(), '변경이 없는데 알림');
    await seed({ at: Date.now(), changes: 9 }); await p.reload(); t.ok(!await shown(), '9건'); await t.save(p, 32, '2026-08-03'); t.ok(await shown(), '10건 알림 없음'); await p.click('#reminderLater'); t.ok(!await shown(), '나중에'); t.ok((await p.textContent('#stored')).split('마지막 백업').length === 2, '문구 중복');
  });
  await test('공유: 파일 전달·성공 시만 백업 처리·미지원이면 숨김', async t => {
    const a = await t.open([pet('a', [rec('2026-08-01', 30)])]); t.ok(!await a.isVisible('#share'), '미지원인데 표시'); await a.close();
    await t.ctx.addInitScript(() => { window.shareError = 'AbortError'; navigator.canShare = () => true; navigator.share = async d => { window.shared = await d.files[0].text(); if (window.shareError) throw new DOMException('x', window.shareError); }; });
    const p = await t.open(); await p.click('#share'); await p.waitForTimeout(100); t.ok(await meta(p) === null && t.msgs.length === 0, '취소했는데 백업 처리');
    await p.evaluate(() => { window.shareError = 'NotAllowedError'; }); await p.click('#share'); await p.waitForTimeout(100); t.ok(t.msgs.some(m => m.includes('공유하지 못')), '실패 안내 없음');
    await p.evaluate(() => { window.shareError = ''; }); await p.click('#reminderBackup'); await p.waitForTimeout(100); t.ok((await meta(p)).at && !await p.isVisible('#reminder'), '성공이 기록 안 됨');
    t.ok(eq(JSON.parse(await p.evaluate(() => window.shared)), backup(await t.data(p))), '공유 내용');
  });
  await test('되돌리기: 기록 삭제(안내 버튼), 새로고침 후 개체 삭제', async t => {
    const s = [pet('a', [{ ...rec('2026-08-01', 30), note: '급여' }]), pet('b')], p = await t.open(s);
    await p.click('[data-open=a]'); await p.click('summary'); await p.click('[data-delrecord]'); await p.waitForTimeout(100); t.ok((await t.data(p))[0].records.length === 0, '삭제'); await p.click('#toast button'); t.ok(eq(await t.data(p), s), '기록 복구');
    await p.click('[data-editanimal=a]'); await p.click('#deleteAnimal'); await p.waitForTimeout(100); t.ok((await t.data(p)).length === 1, '개체 삭제'); await p.reload(); await p.click('#undoButton'); t.ok(eq(await t.data(p), s), '개체 복구'); t.ok(!await p.isVisible('#undo'), '되돌린 뒤에도 버튼이 남음');
  });
  await test('되돌리기가 새 기록을 덮어쓰지 않음', async t => {
    const p = await t.open([pet('a', [rec('2026-08-01', 30)])]); await p.click('[data-open=a]'); await p.click('summary'); await p.click('[data-delrecord]'); await p.waitForTimeout(100); await t.save(p, 55, '2026-08-01');
    await p.click('#undoButton'); await p.waitForTimeout(100); t.ok(eq((await t.data(p))[0].records, [rec('2026-08-01', 55)]), '덮어씀'); t.ok(t.msgs.some(m => m.includes('되돌릴 수 없')), '안내 없음');
  });
  await test('되돌리기: 백업 불러오기, 이후 변경이 있으면 확인', async t => {
    const p = await t.open(seed); await t.imp(p, backup([pet('z')])); await t.save(p, 9, '2026-08-01'); t.answer = false; await p.click('#undoButton'); await p.waitForTimeout(100); t.ok((await t.data(p))[0].id === 'z', '확인 없이 되돌림');
    t.answer = true; await p.click('#undoButton'); await p.waitForTimeout(100); t.ok(eq(await t.data(p), seed), '복구 안 됨');
  });
  await test('서비스 워커: 다른 앱 캐시 보존·새 배포 반영·오프라인', async t => {
    const p = await t.open(); await p.evaluate(async () => { await navigator.serviceWorker.getRegistration().then(r => r && r.unregister()); await caches.open('other-app'); });
    await p.reload(); await p.evaluate(() => navigator.serviceWorker.ready); await p.waitForTimeout(400);
    const keep = await p.evaluate(() => caches.has('other-app'));
    override = fs.readFileSync(path.join(root, 'index.html'), 'utf8').replace('도마뱀 성장 기록장</p>', '새버전</p>');
    const q = await t.ctx.newPage(); await q.goto(url); const fresh = (await q.textContent('header p')) === '새버전'; override = null;
    await t.ctx.setOffline(true); await q.goto(url + '?from=home'); const off = await q.locator('.pet').count() === 3;
    t.ok(keep, '같은 주소의 다른 앱 캐시를 지움'); t.ok(fresh, 'HTTP 캐시 때문에 구버전이 열림'); t.ok(off, '오프라인 실행 실패');
  }, { sw: true });
  await browser.close(); server.close(); console.log(bad ? `\n${bad}건 실패` : '\n모두 통과'); process.exit(bad ? 1 : 0);
})();
