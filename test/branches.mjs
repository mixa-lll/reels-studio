// Branches of a reel's chat (web/server.mjs, «Пара RU ⇄ EN» on the canvas) against the real web
// server and the fake agent: a copy in another language becomes a branch of the reel's chat, starts
// from its Claude session forked, sees the talk before the split as shared, and a shared change made
// in one branch comes to the other as an offer.
//   node test/branches.mjs
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const KEY = 'test-key-0123456789abcdef', PORT = 8098, ORIGIN = `http://127.0.0.1:${PORT}`;
const root = mkdtempSync(join(tmpdir(), 'reels-branches-'));
const reel = join(root, 'projects', 'main', 'reels', '05-snow');
for (const d of ['sources', 'versions', 'project/src']) mkdirSync(join(reel, d), {recursive: true});
writeFileSync(join(reel, 'README.md'), '# 05 Снег\n');
writeFileSync(join(reel, 'project', 'src', 'Root.tsx'), 'export {};\n');
mkdirSync(join(root, 'shared'), {recursive: true});
const ARGS = join(root, 'agent-args.jsonl');
const bin = join(root, 'fake-claude');
writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${join(ROOT, 'test', 'fake-agent.mjs')}" "$@"\n`, {mode: 0o755});
const step = (s) => console.log(`✓ ${s}`);

const server = spawn(process.execPath, ['web/server.mjs'], {cwd: ROOT, stdio: 'ignore', env: {...process.env, WEB_KEY: KEY, PORT: String(PORT), REELS_BOT_ROOT: root,
  REELS_MEMBERS: join(root, 'shared', 'access.json'), AGENT_BIN: bin, FAKE_AGENT_ARGS: ARGS, REELS_WEB_DATA: join(root, 'web-data')}});
try {
  let cookie = '';
  for (let i = 0; i < 50 && !cookie; i++) {
    try { cookie = (await fetch(`${ORIGIN}/?k=${KEY}`, {redirect: 'manual'})).headers.get('set-cookie')?.split(';')[0] || ''; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  assert.ok(cookie, 'signed in');
  const api = async (path, body) => {
    const r = await fetch(`${ORIGIN}${path}${path.includes('?') ? '&' : '?'}project=main`, body ? {method: 'POST', headers: {cookie, 'content-type': 'application/json'}, body: JSON.stringify(body)} : {headers: {cookie}});
    const text = await r.text();
    assert.ok(r.ok, `${path} → ${r.status} ${text.slice(0, 200)}`);
    return text.startsWith('{') ? JSON.parse(text) : text;
  };
  const chat = (key) => api(`/api/chat?key=${key}`);
  const args = () => readFileSync(ARGS, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

  await api('/api/chat', {key: '05-snow', text: 'Сделай рилс про снег'});
  assert.equal((await chat('05-snow')).messages.length, 2);
  assert.equal((await chat('05-snow')).branches, null);
  step('рилс без пары: одна ветка, переключателя нет');

  const made = await api('/api/reel/copy', {reel: '05-snow', mode: 'lang'});
  assert.match(made.id, /-en$/);
  const en = await chat(made.id);
  assert.deepEqual(en.branches, [{key: '05-snow', label: 'RU'}, {key: made.id, label: 'EN'}]);
  assert.equal(en.shared.label, 'RU');
  assert.equal(en.shared.messages.length, 2);
  assert.equal(en.messages.length, 0);
  assert.deepEqual((await chat('05-snow')).branches, en.branches);
  step('EN-копия — ветка чата RU: переключатель RU · EN, общее до развилки — 2 сообщения');

  await api('/api/chat', {key: made.id, text: 'В EN цены в долларах'});
  let a = args().at(-1);
  assert.ok(a.includes('--resume') && a[a.indexOf('--resume') + 1] === 'fake-session' && a.includes('--fork-session'), JSON.stringify(a));
  await api('/api/chat', {key: made.id, text: 'Ещё короче'});
  a = args().at(-1);
  assert.ok(a.includes('--resume') && !a.includes('--fork-session'), JSON.stringify(a));
  assert.equal((await chat('05-snow')).messages.length, 2, 'RU does not see EN talk');
  step('первый ход EN продолжает память RU отдельной сессией (--fork-session), дальше — своей');

  await api('/api/chat', {key: '05-snow', text: 'shared change: перебивка на 0:08'});
  const ru = await chat('05-snow');
  assert.ok(!ru.messages.at(-1).text.includes('↪ Поменяли'), 'the ↪ line is cut from the reply');
  let offers = (await chat(made.id)).messages.filter((m) => m.kind === 'offer');
  assert.equal(offers.length, 1);
  assert.equal(offers[0].src, 'RU');
  assert.equal(offers[0].text, 'Поменяли перебивку на 0:08');
  assert.equal((await chat('05-snow')).messages.filter((m) => m.kind === 'offer').length, 0);
  step('общая правка в RU приходит в EN карточкой «из ветки RU», в RU строки «↪» нет');

  await api('/api/chat/offer', {key: made.id, id: offers[0].id, answer: 'no'});
  assert.equal((await chat(made.id)).messages.filter((m) => m.kind === 'offer-done' && m.id === offers[0].id).length, 1);
  const bad = await fetch(`${ORIGIN}/api/chat/offer?project=main`, {method: 'POST', headers: {cookie, 'content-type': 'application/json'}, body: JSON.stringify({key: made.id, id: 'nope', answer: 'yes'})});
  assert.equal(bad.status, 400);
  step('«Не надо» закрывает карточку; чужой id не принимается');

  await api('/api/chat/reset', {key: '05-snow'});
  assert.deepEqual((await chat('05-snow')).branches, en.branches);
  assert.equal((await chat('05-snow')).messages.length, 0);
  step('«Новый чат» в RU стирает разговор, но пара остаётся');
  console.log('\nВетки чата работают.');
} finally {
  server.kill();
  rmSync(root, {recursive: true, force: true});
}
