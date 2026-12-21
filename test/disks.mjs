// Disks and the Bank (bot/disks.mjs) on temp folders: a disk becomes the Bank, a reel is copied and
// checked, «Убрать с Мака» removes only heavy files the copy holds whole, refuses when a file changed
// or the copy is damaged, and «Вернуть с Банка» brings everything back.
//   node test/disks.mjs
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {bankOf, bankPath, bankState, bringBack, copyToBank, disks, makeBank, offload} from '../bot/disks.mjs';

const root = mkdtempSync(join(tmpdir(), 'reels-disks-'));
const volumes = join(root, 'Volumes');
const reel = join(root, 'projects', 'main', 'reels', '05-snow');
const big = (n, b) => Buffer.alloc(n, b);
mkdirSync(join(volumes, 'Банк'), {recursive: true});
mkdirSync(join(volumes, 'Флешка'), {recursive: true});
for (const d of ['sources', 'versions/v2', 'project/src', 'project/public', 'project/node_modules/x']) mkdirSync(join(reel, d), {recursive: true});
writeFileSync(join(reel, 'README.md'), '# 05 Снег\n');
writeFileSync(join(reel, 'sources', 'take1.mp4'), big(3e6, 1));
writeFileSync(join(reel, 'sources', 'note.txt'), 'small');
writeFileSync(join(reel, 'versions', 'v2', 'snow-v2.mp4'), big(2.5e6, 2));
writeFileSync(join(reel, 'versions', 'v2', 'snow-v2.thumb.jpg'), big(30e3, 3));
writeFileSync(join(reel, 'project', 'public', 'music.mp3'), big(2.2e6, 4));
writeFileSync(join(reel, 'project', 'src', 'Root.tsx'), 'export {};\n');
writeFileSync(join(reel, 'project', 'node_modules', 'x', 'big.js'), big(3e6, 5));
const step = (s) => console.log(`✓ ${s}`);
try {
  let list = disks({volumes, home: root});
  assert.deepEqual(list.map((d) => d.name), ['Этот Mac', 'Банк', 'Флешка']);
  assert.equal(bankOf(list), null);
  const mark = makeBank(join(volumes, 'Банк'));
  assert.equal(makeBank(join(volumes, 'Банк')).id, mark.id, 'once a Bank, the same id');
  list = disks({volumes, home: root});
  const bank = bankOf(list);
  assert.equal(bank.name, 'Банк');
  step('диски: Мак и внешние; Банк — по метке на диске');

  await assert.rejects(copyToBank(reel, {disk: list[2], project: 'main'}), /Банк не подключён/);
  const seen = [];
  const c = await copyToBank(reel, {disk: bank, project: 'main', progress: (x) => seen.push(x)});
  const dest = bankPath(bank, 'main', '05-snow');
  assert.ok(existsSync(join(dest, 'sources', 'take1.mp4')) && existsSync(join(dest, 'project', 'src', 'Root.tsx')));
  assert.ok(!existsSync(join(dest, 'project', 'node_modules')), 'node_modules stays behind');
  assert.equal(c.files, 7);
  assert.equal(seen.at(-1).done, seen.at(-1).total);
  let st = bankState(reel, list);
  assert.ok(st.copied && st.connected && !st.changed && !st.offloaded, JSON.stringify(st));
  assert.equal((await copyToBank(reel, {disk: bank, project: 'main'})).copied, 0, 'a second copy sends nothing new');
  step('копия на Банк: все файлы с проверкой sha256, без node_modules; повтор ничего не шлёт');

  writeFileSync(join(reel, 'sources', 'take1.mp4'), big(3e6, 9));
  assert.ok(bankState(reel, list).changed, 'changed after the copy');
  await assert.rejects(offload(reel, {disk: bank, project: 'main'}), /изменился/);
  assert.ok(existsSync(join(reel, 'versions', 'v2', 'snow-v2.mp4')), 'nothing removed when one file fails');
  await copyToBank(reel, {disk: bank, project: 'main'});
  writeFileSync(join(dest, 'versions', 'v2', 'snow-v2.mp4'), big(2.5e6, 7));
  await assert.rejects(offload(reel, {disk: bank, project: 'main'}), /повреждён/);
  await copyToBank(reel, {disk: bank, project: 'main'});
  step('убрать нельзя, если файл изменился после копии или копия на Банке испорчена — ничего не удаляется');

  await assert.rejects(offload(reel, {disk: {...bank, bank: {id: 'other', name: 'Другой'}}, project: 'main'}), /Подключи Банк «Банк»/);
  const o = await offload(reel, {disk: bank, project: 'main'});
  assert.equal(o.files, 3);
  for (const f of ['sources/take1.mp4', 'versions/v2/snow-v2.mp4', 'project/public/music.mp3']) assert.ok(!existsSync(join(reel, f)), f);
  for (const f of ['sources/note.txt', 'versions/v2/snow-v2.thumb.jpg', 'README.md', 'project/src/Root.tsx']) assert.ok(existsSync(join(reel, f)), f);
  st = bankState(reel, list);
  assert.ok(st.offloaded && st.offloaded.files === 3, JSON.stringify(st));
  step('убрать с Мака: только тяжёлые файлы, которые есть на Банке; кадры, тексты и код остаются');

  await copyToBank(reel, {disk: bank, project: 'main'});
  assert.equal(JSON.parse(readFileSync(join(dest, '.bank.json'), 'utf8')).files.length, 7, 'a new copy keeps the files already moved');
  const b = await bringBack(reel, {disk: bank, project: 'main'});
  assert.equal(b.files, 3);
  assert.deepEqual(readFileSync(join(reel, 'sources', 'take1.mp4')), big(3e6, 9));
  assert.equal(bankState(reel, list).offloaded, null);
  assert.equal(bankState(reel, list).changed, false, 'the copy stays fresh');
  step('новая копия помнит убранные файлы; «Вернуть с Банка» возвращает их целыми');
  console.log('\nДиски и Банк работают.');
} finally {
  rmSync(root, {recursive: true, force: true});
}
