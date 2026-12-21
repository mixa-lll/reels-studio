// Disks for reels (canvas «Рилс: простой путь», board «Хранилище»): this Mac, plus external disks,
// one of which the owner makes the Bank — the backup of every reel.
//
// - A disk becomes the Bank by a small marker file at its root (.reels-bank.json with an id), so it
//   is recognised whatever it is called and wherever it is mounted.
// - «На Банк» copies the whole reel (code, texts, sources, versions; not node_modules) to
//   <disk>/Рилсы/<project>/<reel>/ and checks every file by sha256 against the original. The list
//   with hashes stays next to the copy (.bank.json); the reel's storage.json remembers the copy.
// - «Убрать с Мака» only after such a copy, with the Bank connected, and only files the copy has
//   with the same hash (checked again on both sides right before): the heavy files of sources/,
//   versions/ and project/public/ (2 MB and more; frames, texts and code stay). Removed files are
//   listed in storage.json.offloaded; «Вернуть с Банка» brings them back the same way.

import {createHash, randomUUID} from 'node:crypto';
import {createReadStream, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statfsSync, statSync, writeFileSync} from 'node:fs';
import {copyFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {basename, dirname, join, sep} from 'node:path';

export const MARK = '.reels-bank.json';
export const BANK_LIST = '.bank.json';
export const HEAVY = ['sources', 'versions', join('project', 'public')];
// Files under this size stay on the Mac when a reel is moved to the Bank: frames, json, snapshots.
export const SMALL = 2 * 1024 * 1024;
const SKIP = new Set(['node_modules', '.remotion', '.DS_Store', '.trash']);

const readJson = (f, fallback) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return fallback; } };
const writeJson = (f, v) => { mkdirSync(dirname(f), {recursive: true}); writeFileSync(f, JSON.stringify(v, null, 2) + '\n'); };
const meta = (reelDir) => readJson(join(reelDir, 'storage.json'), {});
const setMeta = (reelDir, patch) => writeJson(join(reelDir, 'storage.json'), {...meta(reelDir), ...patch});
const toPosix = (p) => p.split(sep).join('/');

export const hashFile = (f) => new Promise((ok, fail) => {
  const h = createHash('sha256');
  createReadStream(f).on('error', fail).on('data', (d) => h.update(d)).on('end', () => ok(h.digest('hex')));
});

function space(path) {
  try { const s = statfsSync(path); return {total: s.blocks * s.bsize, free: s.bavail * s.bsize}; } catch { return {total: 0, free: 0}; }
}

/** This Mac and the external disks: [{name, path, total, free, mac?, bank?: {id, name}}]. */
export function disks({volumes = process.env.REELS_VOLUMES || '/Volumes', home = homedir()} = {}) {
  const out = [{name: 'Этот Mac', path: home, mac: true, ...space(home)}];
  let root = null;
  try { root = statSync('/').dev; } catch {}
  let names = [];
  try { names = readdirSync(volumes); } catch {}
  for (const name of names) {
    const path = join(volumes, name);
    if (name.startsWith('.') || name === 'Recovery' || name.startsWith('com.apple')) continue;
    try {
      const st = lstatSync(path);
      // «Macintosh HD» is a link to /; another volume of the system disk is no backup.
      if (st.isSymbolicLink() || !st.isDirectory() || (volumes === '/Volumes' && st.dev === root)) continue;
    } catch { continue; }
    const mark = readJson(join(path, MARK), null);
    out.push({name, path, ...space(path), ...(mark?.id ? {bank: {id: mark.id, name}} : {})});
  }
  return out;
}

export const bankOf = (list) => list.find((d) => d.bank) || null;

/** Makes this disk the Bank (or returns its marker if it already is). */
export function makeBank(path) {
  const f = join(path, MARK);
  const had = readJson(f, null);
  if (had?.id) return had;
  const mark = {id: randomUUID(), made: Date.now(), what: 'Банк Reels Studio: копии рилсов в папке «Рилсы»'};
  writeJson(f, mark);
  return mark;
}

export const bankPath = (disk, project, reel) => join(disk.path, 'Рилсы', project, reel);

// Every file of the reel worth keeping: {rel (posix), size, mtime}.
function files(reelDir, rel = '') {
  const out = [];
  let names = [];
  try { names = readdirSync(join(reelDir, rel)); } catch { return out; }
  for (const n of names) {
    if (SKIP.has(n) || n.endsWith('.part')) continue;
    const r = rel ? join(rel, n) : n;
    let st;
    try { st = lstatSync(join(reelDir, r)); } catch { continue; }
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) out.push(...files(reelDir, r));
    else out.push({rel: toPosix(r), size: st.size, mtime: Math.floor(st.mtimeMs)});
  }
  return out;
}
const isHeavy = (rel) => HEAVY.some((h) => rel.startsWith(toPosix(h) + '/'));

/** What the reel has on the Bank and the Mac, for the page. connected: the Bank of the copy is plugged in. */
export function bankState(reelDir, list = disks()) {
  const m = meta(reelDir);
  const b = m.bank || null;
  const bank = b && list.find((d) => d.bank?.id === b.id);
  // Changed since the copy: a file newer than it, or one the copy does not have.
  const changed = Boolean(b) && files(reelDir).some((f) => f.mtime > b.at && f.rel !== 'storage.json' && f.rel !== 'files.json');
  // Moved off the Mac and not back yet (opening the reel may bring files back from the cloud).
  const away = (m.offloaded?.files || []).filter((rel) => !existsSync(join(reelDir, rel)));
  return {copied: Boolean(b), at: b?.at || null, bytes: b?.bytes || 0, disk: b?.disk || null, connected: Boolean(bank), changed,
    offloaded: away.length ? {at: m.offloaded.at, bytes: m.offloaded.bytes, files: away.length} : null};
}

// Copies one file into place through a temporary name, then checks its hash.
async function put(src, to, hash) {
  mkdirSync(dirname(to), {recursive: true});
  const tmp = `${to}.bank.part`;
  try {
    await copyFile(src, tmp);
    if ((await hashFile(tmp)) !== hash) throw new Error(`${basename(to)}: копия не совпала с оригиналом`);
    renameSync(tmp, to);
  } finally { rmSync(tmp, {force: true}); }
}

/** Copies the reel to the Bank and checks every file. progress({total, done, file}). Returns {bytes, files, copied}. */
export async function copyToBank(reelDir, {disk, project, progress = () => {}}) {
  if (!disk?.bank) throw new Error('Банк не подключён');
  const dest = bankPath(disk, project, basename(reelDir));
  const list = files(reelDir).filter((f) => f.rel !== 'storage.json');
  const total = list.reduce((s, f) => s + f.size, 0);
  const lack = list.filter((f) => { try { return statSync(join(dest, f.rel)).size !== f.size; } catch { return true; } }).reduce((s, f) => s + f.size, 0);
  if (lack > space(disk.path).free) throw new Error(`На Банке не хватает места: нужно ещё ${Math.ceil(lack / 1e9)} ГБ`);
  const at = Date.now();
  const out = [];
  let done = 0, copied = 0;
  progress({total, done, file: null});
  for (const f of list) {
    progress({total, done, file: f.rel});
    const src = join(reelDir, f.rel), to = join(dest, f.rel);
    const hash = await hashFile(src);
    let same = false;
    try { same = statSync(to).size === f.size && (await hashFile(to)) === hash; } catch {}
    if (!same) { await put(src, to, hash); copied += f.size; }
    out.push({path: f.rel, size: f.size, hash});
    done += f.size;
  }
  // Files already moved off the Mac stay in the list: their copy is on the Bank, not here.
  const away = new Set(meta(reelDir).offloaded?.files || []);
  const here = new Set(out.map((f) => f.path));
  for (const f of readJson(join(dest, BANK_LIST), {files: []}).files) if (away.has(f.path) && !here.has(f.path) && existsSync(join(dest, f.path))) out.push(f);
  writeJson(join(dest, BANK_LIST), {reel: basename(reelDir), project, at, files: out});
  setMeta(reelDir, {bank: {id: disk.bank.id, disk: disk.name, path: `Рилсы/${project}/${basename(reelDir)}`, at, bytes: total, files: out.length}});
  progress({total, done, file: null});
  return {bytes: total, files: out.length, copied};
}

// The copy's list, checked to belong to this reel and this Bank.
function copyList(reelDir, disk, project) {
  const b = meta(reelDir).bank;
  if (!b) throw new Error('Копии на Банке ещё нет');
  if (!disk?.bank || disk.bank.id !== b.id) throw new Error(`Подключи Банк «${b.disk}» — копия на нём`);
  const dest = bankPath(disk, project, basename(reelDir));
  const list = readJson(join(dest, BANK_LIST), null);
  if (!list?.files) throw new Error('На Банке нет списка файлов копии — скопируй рилс заново');
  return {dest, byPath: new Map(list.files.map((f) => [f.path, f]))};
}

/** «Убрать с Мака»: the heavy files that the Bank holds, checked again on both sides. Returns {bytes, files}. */
export async function offload(reelDir, {disk, project, progress = () => {}}) {
  const {dest, byPath} = copyList(reelDir, disk, project);
  const heavy = files(reelDir).filter((f) => isHeavy(f.rel) && f.size >= SMALL);
  const total = heavy.reduce((s, f) => s + f.size, 0);
  let done = 0;
  progress({total, done, file: null});
  // Check everything first: nothing leaves the Mac unless every file is safe on the Bank.
  for (const f of heavy) {
    progress({total, done, file: f.rel});
    const c = byPath.get(f.rel);
    if (!c || c.size !== f.size) throw new Error(`«${f.rel}» нет в копии или он изменился — сначала скопируй на Банк заново`);
    if ((await hashFile(join(reelDir, f.rel))) !== c.hash) throw new Error(`«${f.rel}» изменился после копии — сначала скопируй на Банк заново`);
    let there = null;
    try { there = await hashFile(join(dest, f.rel)); } catch {}
    if (there !== c.hash) throw new Error(`«${f.rel}» на Банке повреждён или пропал — скопируй рилс заново`);
    done += f.size;
  }
  for (const f of heavy) rmSync(join(reelDir, f.rel), {force: true});
  const was = meta(reelDir).offloaded;
  const gone = [...new Set([...(was?.files || []), ...heavy.map((f) => f.rel)])];
  const bytes = gone.reduce((s, rel) => s + (byPath.get(rel)?.size || 0), 0);
  setMeta(reelDir, {offloaded: {at: Date.now(), bytes, files: gone}});
  progress({total, done, file: null});
  return {bytes: heavy.reduce((s, f) => s + f.size, 0), files: heavy.length};
}

/** «Вернуть с Банка»: what «Убрать с Мака» removed comes back, each file checked. Returns {bytes, files}. */
export async function bringBack(reelDir, {disk, project, progress = () => {}}) {
  const m = meta(reelDir);
  if (!m.offloaded) return {bytes: 0, files: 0};
  const {dest, byPath} = copyList(reelDir, disk, project);
  const list = m.offloaded.files.map((rel) => byPath.get(rel)).filter(Boolean);
  // Files that come back are the copy itself: if nothing else changed since it, it stays fresh.
  const fresh = !files(reelDir).some((f) => f.mtime > m.bank.at && f.rel !== 'storage.json' && f.rel !== 'files.json');
  const total = list.reduce((s, f) => s + f.size, 0);
  let done = 0;
  progress({total, done, file: null});
  for (const f of list) {
    progress({total, done, file: f.path});
    const to = join(reelDir, f.path);
    let here = false;
    try { here = statSync(to).size === f.size && (await hashFile(to)) === f.hash; } catch {}
    if (!here) await put(join(dest, f.path), to, f.hash);
    done += f.size;
  }
  const {offloaded, ...rest} = meta(reelDir);
  writeJson(join(reelDir, 'storage.json'), fresh ? {...rest, bank: {...rest.bank, at: Date.now()}} : rest);
  progress({total, done, file: null});
  return {bytes: total, files: list.length};
}

