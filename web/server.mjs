// Web version of the reels bot: the same agent, REELS.md workflow and project folders,
// with a browser page instead of Telegram. Every reel has its own chat (its own Claude
// session); the project has a general chat and a design-system chat. The agent talks
// through web/send.mjs, which appends events here; this server streams them, the render
// progress and the final reply to the page. No dependencies.
//
// Like the Telegram bot, the agent runs with full permissions: every tool, any command
// (Whisper, masks, Python, downloads). Only editors reach the chats. DENIED keeps it away
// from this server's own files (sessions, passwords, invites).
import {createServer} from 'node:http';
import {spawn, spawnSync} from 'node:child_process';
import {randomBytes, scryptSync, timingSafeEqual} from 'node:crypto';
import {isEditor, normalize} from '../bot/roles.mjs';
import {transcribe} from '../bot/stt.mjs';
import {changeEdits, readEdits} from './edits.mjs';
import {changeScript, readScript, snapshot as scriptSnapshot} from './script.mjs';
import {changeItem, createItems, deleteItem, dropIdea, ideaBank, loadItems, followPlan, needOf, saveItems, syncItems, undropIdea} from './items.mjs';
import {addRef, changeRef, loadRefs, prepRef, refView} from './refs.mjs';
import {copyReel, MODES as COPY_MODES} from './copyreel.mjs';
import * as cover from './cover.mjs';
import {readKit} from './dskit.mjs';
import {fpsOf, joinArgs, snapClips, voiceOf as voiceFileOf} from '../scripts/join.mjs';
import {firstCut, footageOf, takesOf} from '../scripts/takes.mjs';
import {micSync} from '../scripts/micsync.mjs';
import {accountOf, addToken, igDir, listAccounts, match, readProfile, refreshSafe, refreshTokens, setTokenFile, shortcodeOf, shortcodeTime, tokenAccounts, tokenFor, typical, writeProfile} from './instagram.mjs';
import {listPosts, newPost, postDir, postFiles, processPhoto, readPost, renderSlides, savePost, TEMPLATES} from './posts.mjs';
import {appendFileSync, closeSync, copyFileSync, cpSync, createReadStream, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statfsSync, statSync, writeFileSync} from 'node:fs';
import {basename, dirname, extname, join, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {makeApp} from './app.mjs';
import {dropOrphans, previewOf, scrubOf, voiceOf} from './preview.mjs';
import {bestVideo, linkPath, projectPath, readLink, signLink} from './dllink.mjs';
import {access as planAccess} from '../bot/plans.mjs';
import {createSandbox, listSandboxes, removeSandbox} from '../bot/sandbox.mjs';
import {telegramDigest} from '../bot/tgexport.mjs';
import {cloudBytes, cloudConfig, fetchBack, offloadTrash} from '../bot/cloud.mjs';
import {bankOf, bankState, bringBack, copyToBank, disks, makeBank, offload as bankOffload} from '../bot/disks.mjs';
import {deviceName, deviceNode, relayBase} from '../bot/device.mjs';
import * as sync from '../bot/sync.mjs';
import {uptime} from 'node:os';
import {apply as storageApply, dirSize, inTrash, isPacked, outboxVersions, plan as storagePlan, publishedAt, readPolicy, restore as storageRestore, sweep as storageSweep, versionDirs} from '../bot/storage.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const BOT = process.env.REELS_BOT_ROOT || join(HERE, '..');
// The bot's .env carries WEB_KEY, AGENT_BIN and REELS_MEMBERS; on a server it may be
// unreadable for this user, and the values then come from the service's environment.
try { process.loadEnvFile(join(BOT, '.env')); } catch {}
const PROJECTS = join(BOT, 'projects');
// Tests point it at a temp folder (test/branches.mjs): a real studio keeps its chats here.
const DATA = process.env.REELS_WEB_DATA || join(HERE, 'data');
const coverBuilds = new Set(); // reel+version while its cover designs render
const CHATS = join(DATA, 'chats');
// Every running turn gets its own folder for events.jsonl and status.txt (REELS_CHANNEL).
const CHANNELS = join(DATA, 'channels');
// Chats run side by side; one chat runs one turn at a time. Each turn is a Claude process,
// so the cap keeps the subscription and the machine in check.
const MAX_JOBS = Number(process.env.REELS_MAX_JOBS || 3);
const SEND = join(HERE, 'send.mjs');
const PORT = Number(process.env.PORT || 8080);
const KEY = process.env.WEB_KEY;
const PAGE = readFileSync(join(HERE, 'index.html'), 'utf8');
const TYPES = {'.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2'};
// People, invites and the log are shared with the Telegram bot (bot/members.mjs).
const SHARED = process.env.REELS_MEMBERS ? dirname(process.env.REELS_MEMBERS) : join(BOT, 'data', 'shared');
// Scheduled publishing packages; the bot sends them (bot/outbox.mjs).
const OUTBOX = join(SHARED, 'outbox.json');
const DENIED = [`Edit(/${HERE}/**)`, `Read(/${join(HERE, 'data')}/**)`, `Edit(/${SHARED}/**)`, `Read(/${SHARED}/**)`];
const SECTION_STATUS = {'In work': 'work', 'In review': 'review', Done: 'done', Published: 'published'};

if (!KEY || KEY.length < 16) throw new Error('WEB_KEY is not set');
mkdirSync(CHATS, {recursive: true});
// Channels of turns cut short by a restart are left over; no turn survives a restart.
rmSync(CHANNELS, {recursive: true, force: true});
mkdirSync(SHARED, {recursive: true});
// The web turns have their own state: no Telegram chat, so a stray bot/send.mjs call fails.
if (!existsSync(join(DATA, 'state.json'))) writeFileSync(join(DATA, 'state.json'), JSON.stringify({project: 'main'}));
const emptyMcp = join(DATA, 'mcp-none.json');
writeFileSync(emptyMcp, '{"mcpServers":{}}');

const read = (f) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
const readJson = (f, fallback) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return fallback; } };
const writeJson = (f, v) => { writeFileSync(`${f}.tmp`, JSON.stringify(v, null, 2)); renameSync(`${f}.tmp`, f); };
const safe = (s) => typeof s === 'string' && /^[\w-]{1,80}$/.test(s);
const id = () => randomBytes(18).toString('base64url');

// People of a project: real people work in every real project; a test account's people
// (test: true, project: <slug>) only in it. The owner sees every project.
const isTestProject = (p) => !!readJson(join(PROJECTS, p, 'settings.json'), {}).test;
const peopleOf = (a, p) => a.people.filter((x) => x.isOwner || (isTestProject(p) ? x.project === p : !x.project));
const projectSettings = (p) => readJson(join(PROJECTS, p, 'settings.json'), {});

// ---------- projects, reels, ideas ----------

const projectDir = (p) => (safe(p) && existsSync(join(PROJECTS, p)) ? join(PROJECTS, p) : null);
function projects() {
  if (!existsSync(PROJECTS)) return [];
  return readdirSync(PROJECTS).filter((p) => safe(p) && statSync(join(PROJECTS, p)).isDirectory())
    .map((p) => { const st = readJson(join(PROJECTS, p, 'settings.json'), {}); return {slug: p, name: st.test ? `🧪 Тест · ${st.name || 'новый клиент'}` : st.name || (p === 'main' ? 'My Gudauri' : p), test: !!st.test}; });
}
// ideas.md: «## Section» then «### Title» entries with Format:/Hook: lines.
function parseIdeas(p) {
  const out = [];
  let section = '';
  let cur = null;
  for (const line of read(join(PROJECTS, p, 'ideas.md')).split('\n')) {
    const h2 = /^## (.+)/.exec(line);
    if (h2) { section = h2[1].trim(); cur = null; continue; }
    const h3 = /^### (.+)/.exec(line);
    if (h3) { cur = {section, title: h3[1].trim(), lines: []}; out.push(cur); continue; }
    if (cur) cur.lines.push(line);
  }
  return out;
}
const reelNumber = (s) => /^(\d{1,3})\b/.exec(s)?.[1]?.padStart(2, '0');
// The rubric templates' catalog: scene kinds and the templates built from them.
// What a reference can lend a rubric (кусок 15).
const REF_TAKES = ['hook', 'edit', 'plates', 'delivery', 'sound', 'cover'];
const templates = () => readJson(join(BOT, 'template', 'src', 'templates', 'catalog.json'), {kinds: {}, templates: []});

function reels(p) {
  const root = join(PROJECTS, p, 'reels');
  const status = {};
  for (const idea of parseIdeas(p)) {
    const n = reelNumber(idea.title);
    if (n && SECTION_STATUS[idea.section]) status[n] = SECTION_STATUS[idea.section];
  }
  return (existsSync(root) ? readdirSync(root) : []).filter((r) => safe(r) && statSync(join(root, r)).isDirectory()).map((r) => {
    const dir = join(root, r);
    const title = (/^#\s*(.+)/m.exec(read(join(dir, 'README.md')))?.[1] || r).replace(/^\d+\s*/, '').replace(/[«»]/g, '').replace(/\s*\(.*\)\s*$/, '').trim();
    const vs = versionDirs(dir);
    const last = vs.at(-1);
    const thumb = last && readdirSync(join(dir, 'versions', last)).find((f) => /\.(thumb\.jpg|png|jpg)$/i.test(f));
    const best = last && bestVideo(join(dir, 'versions', last));
    // When the owner last worked on it: the reel's own files and the latest version's files, not
    // folder dates (sync's files.json, a player preview or a cleanup change those without any work).
    const own = ['README.md', 'publish.json', 'cut.json', 'cut.applied.json', 'edits.json', 'graphics.json', 'scenes.json', 'script.json', 'ready.json'].map((f) => join(dir, f));
    const made = last ? readdirSync(join(dir, 'versions', last)).filter((f) => !f.startsWith('.') && !/^(ARCHIVED|variant)\.json$|^project-snapshot$/.test(f)).map((f) => join(dir, 'versions', last, f)) : [];
    const touched = [...own, ...made].filter((f) => existsSync(f)).map((f) => statSync(f).mtimeMs);
    if (!touched.length) touched.push(statSync(dir).mtimeMs);
    return {id: r, num: reelNumber(r), title, status: status[reelNumber(r)] || 'none', version: last || null, versions: vs.length,
      thumb: thumb ? mediaUrl(join(dir, 'versions', last, thumb)) : null, updated: Math.max(...touched),
      file: best ? {name: basename(best), size: statSync(best).size, url: mediaUrl(best)} : null};
  }).sort((a, b) => Number(b.num) - Number(a.num));
}
// The whole server disk, as the sidebar meter shows it.
function disk() {
  const s = statfsSync(PROJECTS);
  return {total: s.blocks * s.bsize, free: s.bavail * s.bsize};
}
const reelDir = (p, r) => (projectDir(p) && safe(r) && existsSync(join(PROJECTS, p, 'reels', r)) ? join(PROJECTS, p, 'reels', r) : null);

// The rough cut for the «Нарезка» screen: cut.json, whether it differs from the applied one, and
// the source's light copy and frame strip (web/preview.mjs) to trim on.
function cutView(dir) {
  const cut = readJson(join(dir, 'cut.json'), null);
  if (!cut?.source || !Array.isArray(cut.clips)) return null;
  const src = join(dir, cut.source);
  if (!existsSync(src)) return {...cut, missing: true};
  const pv = previewOf(src, {rotate: Number(cut.rotate) || 0});
  const stamp = (f) => `${mediaUrl(f)}&m=${Math.round(statSync(f).mtimeMs)}`;
  const applied = readJson(join(dir, 'cut.applied.json'), null);
  // Changed = the clips or where their sound joins (jt) differ.
  const sig = (x) => JSON.stringify([(x?.clips || []).map((c) => [c.in, c.out, c.jt || 0]), x?.voice || '', Number(x?.gainDb) || 0]);
  const same = (a, b) => sig(a) === sig(b);
  // Graphics as layers (scripts/layers.mjs): each tied to a moment of the source, so the studio can lay
  // them over the live cut while the render is still the old one.
  const g = readJson(join(dir, 'graphics.json'), null);
  const graphics = Array.isArray(g?.items) ? g.items.filter((x) => x.layer && existsSync(join(dir, x.layer))).map((x) => ({...x, url: stamp(join(dir, x.layer))})) : null;
  const lastV = versionDirs(dir).at(-1), mont = lastV && readJson(join(dir, 'versions', lastV, 'stage.json'), null);
  // The voice the player plays under the cut — the same one «Собрать монтаж» joins (the lavalier, else
  // the camera's sound), with the same gain: what the owner hears while trimming is what gets built.
  const vf = voiceFileOf(dir, cut), vo = voiceOf(vf || src);
  const so = pv?.video ? scrubOf(pv.video) : null;
  const scrub = so ? {sheets: so.sheets.map(stamp), fps: so.fps, per: so.per, cols: so.cols, w: so.w, h: so.h, n: so.n} : null;
  const voice = vo ? {url: stamp(vo.audio), peaks: stamp(vo.peaks), lav: !!vf, gainDb: Number(cut.gainDb) || 0} : null;
  // The lavalier the reel has, chosen or not: the «Звук» tab switches between it and the camera.
  const micFile = cut.voice && cut.voice !== 'camera' ? cut.voice : existsSync(join(dir, 'sources/mic-synced.wav')) ? 'sources/mic-synced.wav' : null;
  const mic = micFile ? {file: micFile, on: !!vf, ...(cut.mic || {})} : null;
  return {...cut, graphics, voice, mic, changed: !same(cut, applied) && !(mont?.stage === 'montage' && same(cut, mont)), preview: pv ? {scrub, video: stamp(pv.video), sprite: pv.sprite ? stamp(pv.sprite) : null, every: pv.every, cols: pv.cols, w: pv.w, h: pv.h, n: pv.n} : null};
}

function versions(p, r) {
  const dir = reelDir(p, r);
  if (!dir) return [];
  const vs = versionDirs(dir);
  return vs.map((v, i) => {
    const vdir = join(dir, 'versions', v);
    const files = readdirSync(vdir).filter((f) => statSync(join(vdir, f)).isFile()).map((f) => {
      const full = join(vdir, f);
      const kind = /^raw/i.test(f) ? 'other' : /\.(mp4|mov|webm)$/i.test(f) ? (/1080p|1440p|master/i.test(f) ? 'master' : 'copy') : /cover\.png$/i.test(f) ? 'cover' : /thumb\.jpg$/i.test(f) ? 'thumb' : 'other';
      return {name: f, kind, size: statSync(full).size, url: mediaUrl(full)};
    });
    const archived = readJson(join(vdir, 'ARCHIVED.json'), null);
    // A variant (RU, EN, short cut…) is a finished parallel version, not a draft: versions/vN/variant.json.
    const variant = readJson(join(vdir, 'variant.json'), null)?.label || null;
    // A montage-only version (the cut joined, no graphics): versions/vN/stage.json {stage: 'montage'}.
    const stage = readJson(join(vdir, 'stage.json'), null)?.stage || null;
    // When the version was made: its own files, not the folder — cleaning a version touches the folder.
    const made = readdirSync(vdir).filter((f) => !/^(ARCHIVED|variant)\.json$|^project-snapshot$/.test(f)).map((f) => statSync(join(vdir, f)).mtimeMs);
    // The player's light copy and frame strip (web/preview.mjs), made in the background.
    dropOrphans(vdir);
    const play = files.filter((f) => /\.(mp4|mov|webm)$/i.test(f.name) && !/^raw/i.test(f.name)).sort((a, b) => a.size - b.size)[0];
    const pv = play && previewOf(join(vdir, play.name));
    const stamp = (f) => `${mediaUrl(f)}&m=${Math.round(statSync(f).mtimeMs)}`;
    const preview = pv ? {video: stamp(pv.video), sprite: pv.sprite ? stamp(pv.sprite) : null, every: pv.every, cols: pv.cols, w: pv.w, h: pv.h, n: pv.n} : null;
    return {v, state: i === vs.length - 1 ? 'current' : archived?.state || (i === vs.length - 2 ? 'previous' : 'old'), files, preview, archived, variant, stage, at: made.length ? Math.min(...made) : statSync(vdir).mtimeMs};
  }).reverse();
}

// Every file of a reel: materials the owner brought (sources/) and what was made (versions/).
function fileInfo(full, base) {
  const st = statSync(full);
  const ext = extname(full).toLowerCase();
  const kind = /\.(mp4|mov|webm|m4v)$/.test(ext) ? 'video' : /\.(png|jpe?g|webp|gif|heic)$/.test(ext) ? 'image' : /\.(mp3|m4a|wav|ogg|aac)$/.test(ext) ? 'audio' : 'file';
  return {name: relative(base, full), size: st.size, at: st.mtimeMs, kind, url: mediaUrl(full)};
}
function listFiles(dir, base = dir, depth = 0) {
  if (!existsSync(dir) || depth > 3) return [];
  return readdirSync(dir).flatMap((f) => {
    if (f.startsWith('.') || f === 'project-snapshot' || f === 'node_modules') return [];
    const full = join(dir, f);
    const st = lstatSync(full);
    if (st.isSymbolicLink()) return [];
    return st.isDirectory() ? listFiles(full, base, depth + 1) : /\.json$/.test(f) ? [] : [fileInfo(full, base)];
  }).sort((a, b) => b.at - a.at);
}
const cleanName = (n) => basename(n || 'file').replace(/[^\w.\-а-яё ]/gi, '_').replace(/^\.+/, '') || 'file';
function uniquePath(dir, name) {
  let path = join(dir, name);
  for (let i = 2; existsSync(path); i++) path = join(dir, name.replace(/(\.[^.]*)?$/, ` (${i})$1`));
  return path;
}
// The browser runs on this very computer (localhost, not the relay or a tunnel, which add x-forwarded-*):
// then a source can be picked from the disk by its path instead of being sent through the browser.
const isLocalReq = (req) => process.platform === 'darwin' && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
  && !Object.keys(req.headers).some((h) => h.startsWith('x-forwarded') || h.startsWith('cf-'))
  && /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || '');
// macOS's own «choose file» window on this computer; resolves to the picked paths ([] if cancelled).
const chooseFiles = (prompt) => new Promise((ok) => {
  const script = `activate\nset fs to choose file with prompt ${JSON.stringify(prompt)} with multiple selections allowed\nset out to ""\nrepeat with f in fs\nset out to out & POSIX path of f & linefeed\nend repeat\nreturn out`;
  const c = spawn('osascript', ['-e', script], {stdio: ['ignore', 'pipe', 'ignore']});
  let out = '';
  c.stdout.on('data', (d) => (out += d));
  c.on('close', () => ok(out.split('\n').map((x) => x.trim()).filter(Boolean)));
});

// ---------- storage policy ----------

const POLICY = join(DATA, 'policy.json');
const policy = () => readPolicy(POLICY);
const statusOf = (p) => { const all = reels(p); return (r) => all.find((x) => x.id === r)?.status; };
const reelItems = (p) => readJson(join(PROJECTS, p, 'items.json'), {}).items || [];
// The rules for one reel (after each version, or the button): bot/storage.mjs.
function retainOpts(p, r, mode = 'rules') {
  const dir = reelDir(p, r);
  const status = statusOf(p)(r);
  const accepted = ['done', 'published'].includes(status) || Boolean(publishedAt(dir, {items: reelItems(p), status}));
  return {policy: policy(), accepted, mode, protect: outboxVersions(OUTBOX, p, r), cloud: Boolean(cloudConfig())};
}
// The bin goes to the cloud right away when R2 is set (bot/cloud.mjs); a failure waits for the next pass.
function offload(p) {
  if (!cloudConfig()) return;
  offloadTrash(join(PROJECTS, p), p).then(({sent, bytes, expired, errors}) => {
    if (sent) console.log(`storage ${p}: ${Math.round(bytes / 1e6)} MB sent to the cloud`);
    if (expired) console.log(`storage ${p}: ${Math.round(expired / 1e6)} MB expired in the cloud`);
    for (const e of errors) console.error('cloud', e);
  }).catch((e) => console.error('cloud', e.message));
}
function retain(p, r, mode) {
  const dir = reelDir(p, r);
  const freed = dir ? storageApply(dir, retainOpts(p, r, mode)) : 0;
  if (freed) offload(p);
  return freed;
}
const reclaimable = (p, r, mode) => { const dir = reelDir(p, r); return dir ? storagePlan(dir, retainOpts(p, r, mode)).reduce((s, x) => s + x.size, 0) : 0; };
// Once a night: the rules over every reel, and packing for reels out for a while.
function nightly() {
  for (const {slug: p} of projects()) {
    // Only reels this computer holds (bot/sync.mjs): another device's reel is cleaned there.
    const busy = (r) => Boolean(jobOf(p, r)) || !heldHere(p, r);
    const {freed, reels: done, emptied} = storageSweep(join(PROJECTS, p), {policy: policy(), statusOf: statusOf(p), busy, outbox: OUTBOX, project: p, cloud: Boolean(cloudConfig())});
    // Reels not opened here for two weeks keep their media only in the cloud.
    if (SYNC && cloudConfig() && sync.isRepo(join(PROJECTS, p))) {
      const gone = sync.evictIdle(join(PROJECTS, p), {busy: (r) => Boolean(jobOf(p, r))});
      if (gone) console.log(`sync ${p}: ${Math.round(gone / 1e6)} MB left only in the cloud`);
    }
    if (freed) console.log(`storage ${p}: ${Math.round(freed / 1e6)} MB to the bin (${done.map((x) => x.reel + (x.packed ? ' packed' : '')).join(', ')})`);
    if (emptied) console.log(`storage ${p}: emptied ${Math.round(emptied / 1e6)} MB from the bin`);
    offload(p);
  }
}

// ---------- disks and the Bank (bot/disks.mjs) ----------
// Copies to the Bank, moves off the Mac and back run one at a time in the background; the page
// reads their progress from /api/storage.
const BANKJOBS = new Map(); // `${p}/${reel}` → {action, total, done, file, error, at, end}
let bankQueue = Promise.resolve();
const BANK_DONE = {copy: 'скопировал на Банк', offload: 'убрал с Мака (копия на Банке)', back: 'вернул с Банка'};
function bankRun(p, r, action, by) {
  const k = `${p}/${r}`;
  const st = {action, total: 0, done: 0, file: null, error: null, at: Date.now(), end: null, waiting: true};
  BANKJOBS.set(k, st);
  bankQueue = bankQueue.then(async () => {
    st.waiting = false;
    const dir = reelDir(p, r);
    const disk = bankOf(disks());
    const progress = (x) => Object.assign(st, x);
    try {
      if (!dir) throw new Error('Рилса нет');
      if (action === 'copy') await copyToBank(dir, {disk, project: p, progress});
      if (action === 'offload') {
        if (jobOf(p, r)) throw new Error('Claude сейчас работает с этим рилсом');
        // The sync lists the files first, so their absence is not taken for a deletion.
        if (SYNC) await sync.manifest(dir);
        await bankOffload(dir, {disk, project: p, progress});
        if (SYNC) sync.markEvicted(dir);
      }
      if (action === 'back') { await bringBack(dir, {disk, project: p, progress}); if (SYNC) sync.unmarkEvictedReel(dir); }
      log(by, `${BANK_DONE[action]}: «${r}»`);
    } catch (e) { st.error = e.message; console.error('bank', r, e.message); }
    st.end = Date.now();
  });
}

const NIGHTLY = join(DATA, 'storage-nightly.txt');
const today = () => new Date().toLocaleDateString('sv');
setInterval(() => {
  if (new Date().getHours() < 3 || read(NIGHTLY).trim() === today()) return;
  writeFileSync(NIGHTLY, today());
  try { nightly(); } catch (e) { console.error('storage', e.message); }
}, 15 * 60e3).unref();

// ---------- devices and sync (bot/sync.mjs, issue #142) ----------
// One owner's computers share a project: its light part through the project's own git repository,
// the media through R2 by hash. A reel is worked on where it is held (files.json.holder).

const NODE = deviceNode();
const NAME = deviceName() || NODE;
const SYNC = Boolean(NODE && process.env.DEVICE_NAME);
const SYNC_STATE = new Map(); // project → {at, error, pulled, pushed, conflicts, running}
const FETCHING = new Map(); // project/reel → {total, done, file, error}
const heldHere = (p, r) => { const dir = reelDir(p, r); return !SYNC || !dir || sync.heldHere(dir, NODE); };
const syncTimers = new Map();
async function syncNow(p) {
  const dir = projectDir(p);
  if (!SYNC || !dir || !sync.isRepo(dir)) return null;
  const st = SYNC_STATE.get(p) || {};
  if (st.running) { st.again = true; return st; }
  st.running = true;
  SYNC_STATE.set(p, st);
  try {
    const r = await sync.syncProject(dir, p, {node: NODE, name: NAME, cfg: cloudConfig(), busy: (reel) => Boolean(jobOf(p, reel))});
    Object.assign(st, {at: Date.now(), error: null, pulled: r.git?.pulled, pushed: r.git?.pushed, handed: r.handed});
    if (r.git?.conflicts?.length) console.log(`sync ${p}: both versions kept for ${r.git.conflicts.join(', ')}`);
    if (r.git?.big?.length) console.log(`sync ${p}: too big for git, left out: ${r.git.big.join(', ')}`);
    if (r.handed.length) console.log(`sync ${p}: handed over ${r.handed.join(', ')}`);
  } catch (e) {
    st.error = e.message;
    st.at = Date.now();
    console.error('sync', p, e.message);
  } finally {
    st.running = false;
    if (st.again) { st.again = false; syncSoon(p); }
  }
  return st;
}
// After an edit or a Claude turn: a few seconds later, so a burst of saves is one commit.
function syncSoon(p, ms = 3000) {
  if (!SYNC) return;
  clearTimeout(syncTimers.get(p));
  syncTimers.set(p, setTimeout(() => syncNow(p), ms).unref());
}
if (SYNC) {
  setTimeout(() => { for (const {slug} of projects()) syncNow(slug); }, 2000).unref();
  setInterval(() => { for (const {slug} of projects()) syncNow(slug); }, 60e3).unref();
}
// A reel opened here: free → held here; its missing media comes down (to watch it, or to work on it).
function fetchReel(p, r) {
  const dir = reelDir(p, r), k = `${p}/${r}`;
  if (!SYNC || !dir || FETCHING.get(k)?.running || !sync.needed(dir, {node: NODE}).length) return;
  const st = {running: true, total: 0, done: 0, file: null, error: null};
  FETCHING.set(k, st);
  sync.fetchMedia(dir, p, cloudConfig(), (x) => Object.assign(st, x), {node: NODE})
    .catch((e) => { st.error = e.message; console.error('sync fetch', k, e.message); })
    .finally(() => { st.running = false; });
}
function holdInfo(p, r) {
  const dir = reelDir(p, r);
  if (!SYNC || !dir) return null;
  const {holder, handoff} = sync.readFiles(dir);
  const st = FETCHING.get(`${p}/${r}`);
  const need = sync.needed(dir, {node: NODE}).reduce((s, f) => s + f.size, 0);
  return {holder, handoff, here: !holder || holder.node === NODE, me: {node: NODE, name: NAME}, missing: need,
    fetching: st && (st.running || st.error) ? {total: st.total, done: st.done, error: st.error} : null, cloud: Boolean(cloudConfig())};
}

// ---------- chats ----------
// One chat per reel, plus «_project» (general) and «_ds» (design system); a new reel
// starts as «new-<time>» and is renamed to its reel folder once the agent creates it.

const chatKey = (k) => typeof k === 'string' && /^(_project|_ds|new-\d+|[\w-]{1,80})$/.test(k);
const chatFile = (p, k, ext) => join(CHATS, p, `${k}.${ext}`);
const record = (p, k, msg) => { mkdirSync(join(CHATS, p), {recursive: true}); appendFileSync(chatFile(p, k, 'jsonl'), JSON.stringify({...msg, at: Date.now()}) + '\n'); };
const history = (p, k) => read(chatFile(p, k, 'jsonl')).split('\n').filter(Boolean).map((l) => JSON.parse(l));
const chatMeta = (p, k) => readJson(chatFile(p, k, 'json'), {});
const setChatMeta = (p, k, v) => { mkdirSync(join(CHATS, p), {recursive: true}); writeJson(chatFile(p, k, 'json'), {...chatMeta(p, k), ...v}); };
// Branches: a reel's copy in another language (RU ⇄ EN) is a branch of the reel's chat, not a new
// chat. It starts from the same Claude session (forked: the memory up to the split is shared) and
// shows the messages before the split as «Общее»; each branch then talks on its own. The root
// chat's meta keeps {label, branches: [keys]}, a branch's {branch: {from, label, upto}}.
const branchRoot = (p, k) => chatMeta(p, k).branch?.from || k;
function family(p, k) {
  const root = branchRoot(p, k), rm = chatMeta(p, root);
  if (!rm.branches?.length) return [];
  return [{key: root, label: rm.label || 'RU'}, ...rm.branches.filter((b) => chatKey(b) && existsSync(chatFile(p, b, 'json'))).map((b) => ({key: b, label: chatMeta(p, b).branch?.label || b}))];
}
function branchOff(p, from, to, label) {
  const root = branchRoot(p, from), rm = chatMeta(p, root);
  const rootLabel = rm.label || (label === 'EN' ? 'RU' : 'EN');
  setChatMeta(p, to, {branch: {from: root, label, upto: history(p, root).length}, ...(rm.session ? {session: rm.session, fork: true} : {})});
  setChatMeta(p, root, {label: rootLabel, branches: [...new Set([...(rm.branches || []), to])]});
}

const onboardingDue = (studio) => {
  const settings = readJson(join(studio, 'settings.json'), {});
  return read(join(studio, 'brief.md')) === read(join(BOT, 'starter', 'brief.md')) || (settings.test && !settings.mode);
};

function preamble(p, k) {
  const studio = join(PROJECTS, p);
  const lines = [
    `You are running as the WEB version of the reels bot: the owner talks to you in a browser page, not in Telegram. Follow AGENTS.md and REELS.md with these differences:`,
    `- Wherever REELS.md says \`node bot/send.mjs\`, run \`node ${SEND}\` instead, with the same options (--status, --text, --keyboard, --ideas, --buttons, --file, --caption, --menu). Never run bot/send.mjs.`,
    `- You have every tool and any shell command, like the Telegram bot: Whisper, person masks, Python, ffmpeg, downloads. Never say a step «can't be done in the web version»; do it here. For footage use REELS.md «Footage toolkit» (scripts/transcribe.mjs, speech.mjs, mask.mjs, captions.mjs). Never touch web/ or data/ of the bot folder (the server's own files) and never restart services.`,
    `- Always answer the owner in Russian, whatever language the files, logs or tools use; keep paths, commands and code as they are.`,
    `- The page shows videos inline, has no file size limit and keeps every version in a side panel, so you do not need to resend old versions. There are no voice messages.`,
    `- Files the owner attaches arrive as \`(attached file → <path>)\`; button taps as in REELS.md.`,
    `- Old versions are archived by the page to save disk: older ones keep only a frame, \`ARCHIVED.json\` and \`project-snapshot/\` (the reel's code at that version). To rebuild one, copy its snapshot back into the reel's \`project/\` with Read/Write and render.`,
    `The active project is \`${relative(BOT, studio)}/\` (\`<project>/\` in REELS.md). The Telegram bot works on the same project, so re-read ideas.md and PLAYBOOK.md before changing them.`,
  ];
  // The project's design system is the law for every plate and caption; a reel's ds/ copied from an older
  // reel may be out of date (18.11.2026: reel 21 came out in Oswald caps with dark shadows).
  if (k !== '_ds' && existsSync(join(studio, 'design-system', 'STYLE.md'))) lines.push(`THE DESIGN SYSTEM of this project is \`${relative(BOT, studio)}/design-system/STYLE.md\` (+ tokens.json, fonts/). Before the graphics stage, and before any render with text on it, read it and make the reel's own \`project/src/ds/\` and every plate, title and caption match it: fonts, weights, case, glow or shadows, colours, sizes. Where the reel's code (often copied from an older reel) disagrees with STYLE.md, STYLE.md wins — fix the code, do not keep the old look. After the render, look at a frame of each kind of plate and compare it with STYLE.md before handing over.`);
  if (k === '_ds') lines.push(`THIS CHAT develops the project's design system for its reels. The result is ONE self-contained HTML page, \`${relative(BOT, studio)}/design-system/index.html\` (inline CSS/JS, Google Fonts allowed, images as relative files next to it): a small landing page with the system's name and idea, color and type tokens, spacing and motion rules, and a library of the components (plates, price receipts, titles, subtitles, phone mockup…) drawn in HTML/CSS as they look in the reels, each with its name, when to use it and its Remotion component name if there is one. Read the brief, PLAYBOOK.md, \`template/src\` and the reels' code to stay true to what is really used. After each change, rewrite the page and tell the owner in one or two lines what changed; the page reloads by itself. Keep \`design-system/tokens.json\` in sync with the tokens on the page.`);
  else if (k === '_project') lines.push('THIS CHAT is the project\'s general chat: ideas, brief, rules, settings, strategy and plan. Reels and posts themselves are made in their own chats; if the owner asks to make one here, say that «+ Новый выпуск» starts it in its own chat.',
    `Strategy and plan follow STRATEGY.md: \`${relative(BOT, studio)}/strategy.json\` (platforms, rubrics, weekly rhythm, events) and \`${relative(BOT, studio)}/plan.json\` (dates and rubrics of reels and posts); the page draws Strategy and the Calendar from them.`,
    `Units of content live in \`${relative(BOT, studio)}/items.json\` (handbook/LEAN.md): one item per format with stage, rubric, at and idea {about, hook, flow}. When the owner asks about an item by its id, edit only that item's idea, format, rubric or at there. Never add or remove items yourself: new ideas go to ideas.md («My ideas», Format:/Hook:/Plot: plus «Date: YYYY-MM-DDTHH:MM», «Rubric: <rubric id>» and «Why: <one phrase: why this idea on this day>»), and the page turns them into proposals.`,
    `A rubric in strategy.json may carry template (an id from template/src/templates/catalog.json), look (what its releases share visually), rules [{text, lock}] (lock = never break) and refs [{id, url, name, file, takes: hook|edit|plates|delivery|sound|cover, note — how it will look in our releases, skip — what we do not copy}] plus refsSummary (your short summary over all refs). When you make or pitch a release of a rubric, follow its template, rules and the refs' takes and notes; never copy music, faces, someone else's text or logo from a ref. The project has a common kit strategy.kit {about, process[{n,name,text}], common[{id,name,what,rules,source,canvas}]} (type, subtitles, person mask, outro, cover, sound: the same in every rubric) and a rubric may carry kit {inherits, moments[{id,name,when,variants[{id,name,what,rules,source,canvas,refs,best}]}], montage[{name,text}]}: the ordered moments a release of that rubric illustrates, each with 1–3 fixed variants (best = preferred). Follow strategy.kit.process in order (montage first, then the list of moments, then a canvas storyboard, the owner picks, only then the build). For every moment take one of its variants and reuse its source component, changing only the numbers and words; never draw a new look for a moment that has a variant; a missing moment or variant is proposed to the owner first and added to the kit only after approval. Common items apply to every release without asking. When asked to study the refs, open each url or file, fill takes, note and skip, and write refsSummary in 2–4 lines.`,
    `Facts and prices live in \`${relative(BOT, studio)}/facts.json\`: {"facts":[{"id":"f-…","text":"what","value":"how much or when","source":"сайт|прайс|сказал <name>|…","kind":"price|date|people|other","at":"YYYY-MM-DD"}]}. When the owner tells you a new price or date, update or add the fact there with today's date and the source; check every caption and slide against these facts and say when one is older than 30 days.`);
  lines.push(`Memory also has \`${relative(BOT, studio)}/memory.json\`: {"answers":[{"q","question","text"}] — the owner's spoken answers to the guiding questions, "questions":[{"id":"q-<random>","text","source","at":"YYYY-MM-DD"}] — what clients ask (add the ones you find in chats, screenshots and comments; they are material for ideas), "sources":[…]}. brief.md is one page in «## » sections: Кто мы, Для кого, Что продаём, Чем отличаемся, Сезон, Площадки, Что работает, Цели на сезон, Чего не обещаем, Чьи аккаунты нравятся — keep these headings when you write it. A design taken from the site goes to design-system/tokens.json: {"site","colors":[{"name","hex","role","use":true}],"fonts":[{"family","weight","role"}],"radii":[px],"logo","photo"}.`);
  // A new project (the starter brief, or a test account not set up yet) is a first visit: the
  // whole onboarding, as the bot runs it, not just an answer to the first message.
  // The web's first launch (handbook/LEAN.md, кусок 11): an organisation, not a questionnaire.
  if (k === '_project' && onboardingDue(studio) && readJson(join(studio, 'settings.json'), {}).started) lines.push(`THIS PROJECT IS NEW and the owner started it from the web's first launch: the organisation's name and links are in settings.json (name, links). Do NOT ask REELS.md section 0's guiding questions. Read the links (WebFetch) and any files in the project, then write in one go: brief.md (what they do, for whom, how they speak); facts.json — prices, dates, places, people, each {"id":"f-<random>","text","value","source","kind":"price|date|people|other","at":"<today>"}; strategy.json by STRATEGY.md — platforms from the links with formats and perWeek, 3–5 rubrics each with name, a stable color, about (one-line formula), format (reel|post|carousel|telegram) and day (1–7), a weekly rhythm, and the voice {about, never, styles}; settings.json mode "solo", plan "video", team null — the owner turns modules on later; and 6–10 ideas for the next two weeks in ideas.md «My ideas» with Format:/Hook:/Plot: plus «Date: YYYY-MM-DDTHH:MM» and «Rubric: <id>». Then reply in 4–6 short lines: what you understood, what you could not find (mark it [нужно уточнить]). Mark a fact you are not sure of with source «проверьте».`);
  else if (k === '_project' && onboardingDue(studio)) lines.push(`THIS PROJECT IS NEW: run REELS.md section 0 (Onboarding) from where it stands, whatever the owner's message is about (a greeting too): start with the guiding questions, material and the Telegram archive link come last (step 1). Ask ONE question per turn with \`--keyboard\` buttons and stop until they answer; the next turn goes on with the next question. You are not done until \`brief.md\` is filled, \`strategy.json\` is written and \`settings.json\` has \`mode\`, \`plan\` and \`team\` (step 5), and the summary (step 6) is shown.`);
  else if (k === '_ideas') {
    const rel = relative(BOT, studio);
    lines.push(`THIS CHAT makes BATCHES OF IDEAS for the page «Идеи» (handbook/IDEAS.md). Before a batch read: ${rel}/brief.md, ${rel}/PLAYBOOK.md, ${rel}/strategy.json (rubrics: id, name, about, share, rules, refs), the WHOLE ${rel}/ideas.md including Cancelled, ${rel}/items.json (what is taken, being made, out), ${rel}/refs/refs.json (the project's references: name, rubric, takes, note, skip; the frames refs/<id>/frame-N.jpg — look at them — and refs/<id>/transcript.txt), ${rel}/memory.json (questions) and ${rel}/facts.json.`,
      `- Each idea goes into ideas.md «My ideas» as «### <title>» (unique, no emoji) with the lines Format:, Hook:, Plot: (1–2 sentences), Rubric: <rubric id from strategy.json>, Batch: <the batch id the owner's message gives>, Source: <where it came from in a few words: «референс <name> · крючок», «вопрос клиентов», «сезон», «PLAYBOOK»…>, Why: <one sentence>, and Similar: <the existing idea or reel it is close to and its state> ONLY when there is a close one.`,
      `- Never re-pitch an idea from ideas.md or a near-duplicate, least of all a Cancelled one: its «Reason:» line says why the owner said no — learn the pattern, not just the title. Numbers and prices only from facts.json; otherwise write «[проверить]».`,
      `- Never touch items.json: the page turns ideas.md into proposals itself. Your chat reply is 2–3 short lines: how many per rubric and what you steered away from.`,
      `- «Поправить пачку»: rewrite this batch's entries in ideas.md in place (same Batch: line); remove the ones you replace. A general rule the owner states («меньше цен») also goes to PLAYBOOK.md.`);
  }
  else if (k.startsWith('idea-')) {
    const item = loadItems(studio).items.find((x) => x.id === k.slice(5));
    lines.push(`THIS CHAT is about ONE idea: item id ${k.slice(5)}${item ? ` «${item.title}»` : ''} in ${relative(BOT, studio)}/items.json. Edit ONLY that item (keep its other fields): title, format, rubric and idea {about, hook (the chosen crochet), hooks: [{text, why}] (variants), flow: [one line per scene, «0–2 с · what happens · on screen»], shoot: [{text, done}] (what to film), facts: [{text, ok}] (ok false = check before filming), why, src, similar}. The page redraws from the file.`,
      `- After each change say in 1–3 lines what changed, as «было → стало». Never invent numbers or prices: take them from facts.json, else add a fact with ok false and «[проверить]».`,
      `- Do not start a reel and do not touch other items or ideas.md here; general rules the owner states go to PLAYBOOK.md.`);
  }
  else if (k.startsWith('new-')) lines.push('THIS CHAT starts a NEW reel. Create its folder with `node scripts/new-reel.mjs <latin-slug>` as soon as the idea is clear, before anything else; the page then moves this chat to that reel. One reel per chat.');
  else if (k.startsWith('post-')) {
    const dir = join(studio, 'posts', k.slice(5));
    const post = readPost(dir);
    lines.push(`THIS CHAT is about post \`${relative(BOT, dir)}/\` only (a ${post.kind === 'carousel' ? 'carousel' : post.kind === 'photo' ? 'post with a photo' : 'text post'}); follow POSTS.md. Everything the page shows lives in its \`post.json\` — edit that file (keep its other fields) and the page redraws. Photos people brought are in \`sources/\`; the page crops them and draws the slides itself.`);
  }
  else lines.push(`THIS CHAT is about reel \`${relative(BOT, join(studio, 'reels', k))}/\` only; read its README.md first. Other reels have their own chats: if the owner asks about another one, tell them to open it on the page.`,
    'The page shows the reel in five steps (Тезисы, Текст, Материал, Правка, Обложка); part of it comes from two optional files in the reel folder; keep them current when the script, materials or captions change. ' +
    '`scenes.json`: [{"t":"0:00","name":"Хук","screen":"what is on screen","text":"text on screen","sound":"…","need":"what material it needs","have":"what file covers it","status":"готово|нужно|переснять"}]. ' +
    '`publish.json`: {"captions":[{"platform":"Instagram RU","account":"@…","text":"caption"}],"checks":[{"ok":true,"text":"…"}]}. ' +
    'The text of the reel is written by meaning blocks in `script.json` (format at the top of web/script.mjs), stage «Идея», its steps «2 · Текст» and «3 · Вид» (step 1 is the idea itself). ' +
    'A block is one thought of 1–3 spoken sentences (hook, each point, the turn, the call): it becomes one take in the prompter, one clip of cut.json and the words graphics hang on. "role" is the thesis of the block in 2–6 words, in the language of the reel («Очередь в 9:20 — 25 минут», «Обойти: Soliko рядом»): the step «Тезисы» lists the roles, so together they must read as the story of the reel. Before there is a text, theses live one per line in idea.flow of this reel\'s item in items.json (the item whose ref.id is this reel). ' +
    'For a new reel whose idea is taken, or when the owner asks to lay out the text, write script.json first (the README «Сценарий» section stays a short summary). ' +
    'A block may carry "takes" (files in sources/ the owner filmed in the studio prompter, one block per take; "good": true is the one they picked): cut from them, the good one first; never remove "takes". ' +
    'Messages starting with «(about blocks …)» or «(about the words «…» of block …)» are about exactly those blocks: change only them, keep the ids, never touch other blocks. A block with "ok": true is approved — leave it unless the message is about it. ' +
    'When asked for variants, put 2–3 in that block\'s "alts" ([{"label":"боль","text":"…"}]) and keep "text" as it is; the page shows them under the block with «Взять». Reordering is moving blocks in the array. Say in 1–2 lines what changed, never «было → стало» walls: the page shows the text itself. ' +
    'Step «3 · Вид» (only after "text":{"ok":true}): for every block fill "look" — what is on screen while it is said: frame (who and how), broll (a cutaway to film: name it so it can go to the shot list), gfx (graphics), text (text on screen), sound; "at" = the exact words of the block it starts on, "tpl" = the template of the project style it uses, "have" = style (exists in the style), ready (the file is there; "file" = its name in sources/), shoot (still to film), new (not in the style yet). Take looks from the project design system first. ' +
    'Later, in «Монтаж» and «Графика», build from it: one clip per block in its order, graphics on the "at" words; if the text changes after «Вид» is approved, update that block\'s look too. ' +
    'Messages starting with a timecode like «0:11 —» are notes about that moment of the current version. ' +
    'Messages starting with «(cover generator, version vN)» come from the cover generator on «Готово» (web/cover.mjs): write the four texts to versions/<vN>/cover/texts.json exactly as the message says (headline lines at most 18 characters — the cover never shrinks a headline), reply in 1–2 lines; the page renders the designs itself. ' +
    'Comments for the next version live in `edits.json` (format in web/edits.mjs): [{"id","stage":"script|scenes|video","t":seconds,"text","quote"?,"scene"?,"shape"?:{"kind":"rect|brush|point|frame",…fractions of the frame},"hint"?:"blur|replace|trim|remove","state":"open|sent|done|note","forV":"v4","by"}]; they come from the page and from the mini app\'s editor. When you have built that version, set each sent comment to "done" and add "result": what you changed, in a few words — the page shows it as «что поменялось». Your own pre-build findings (faces, subtitles, consents) go there as "state":"note" with "by":"Claude".');
  const fam = family(p, k);
  if (fam.length > 1) lines.push(`THIS REEL IS ONE BRANCH OF A PAIR: this chat is branch ${fam.find((b) => b.key === k)?.label}; ${fam.filter((b) => b.key !== k).map((b) => `branch ${b.label} is reel \`${relative(BOT, join(studio, 'reels', b.key))}/\``).join(', ')}. Messages before the split are your shared memory. The branches share cutaways, graphics, music and the cover design; the spoken text, the presenter, the caption and the time are each branch's own. Work only in this reel's folder. When a change you made here is one the other branch shares and should repeat (a cutaway, a plate, music, the cover — not this language's text), end your reply with one line \`↪ <what to repeat, one short Russian sentence>\` (before the ⌨️ line if there is one); the page offers it in the other branch's chat.`);
  return lines.join('\n');
}

const jobs = new Set();
const MONTAGE = new Map();
const AUTOCUT = new Map();
const MICSYNC = new Map();
// Finished turns for the «Сейчас работает» dock (web/index.html): newest first, kept in memory.
const RECENT = [];
const jobOf = (p, k) => [...jobs].find((j) => j.p === p && j.key === k);
const full = () => jobs.size >= MAX_JOBS;
let channelSeq = 0;

function startTurn(p, k, text, send) {
  const meta = chatMeta(p, k);
  const studio = join(PROJECTS, p);
  const reelsBefore = new Set(existsSync(join(studio, 'reels')) ? readdirSync(join(studio, 'reels')) : []);
  // Messages go in on stdin as stream-json (as in bot/agents.mjs): what the owner writes while
  // the turn runs joins it between tool calls; each one is echoed back once Claude took it in.
  const args = ['-p', '--input-format', 'stream-json', '--replay-user-messages', '--output-format', 'stream-json', '--verbose',
    '--dangerously-skip-permissions', '--disallowedTools', DENIED.join(','),
    '--setting-sources', 'project,local', '--strict-mcp-config', '--mcp-config', emptyMcp,
    // A project may be a link to a folder outside the studio (My Gudauri → Рилсы/студия): Claude
    // resolves links, so that real folder must be allowed too or every write there is refused.
    ...(realProject(studio) ? ['--add-dir', realProject(studio)] : []),
    ...(/^[\w-]{8,}$/.test(meta.session || '') ? ['--resume', meta.session, ...(meta.fork ? ['--fork-session'] : [])] : [])];
  const channel = join(CHANNELS, `${Date.now()}-${++channelSeq}`);
  mkdirSync(channel, {recursive: true});
  const EVENTS = join(channel, 'events.jsonl'), STATUS = join(channel, 'status.txt');
  let offset = 0;
  let lastStatus = '';
  let key = k;
  const child = spawn(process.env.AGENT_BIN || 'claude', args, {
    cwd: BOT,
    env: {...process.env, REELS_BOT: '1', REELS_DATA: DATA, REELS_CHANNEL: channel, REELS_PROJECTS: PROJECTS, REELS_STUDIO: studio},
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: true,
  });
  const encode = (t) => `${JSON.stringify({type: 'user', message: {role: 'user', content: t}})}\n`;
  child.stdin.on('error', () => {});
  let open = true, sent = 1, taken = 0, replies = 0;
  child.stdin.write(encode(`${preamble(p, k)}\n\n${text}`));
  // A new-reel chat becomes that reel's chat as soon as its folder appears.
  const rebind = () => {
    if (!key.startsWith('new-') || !existsSync(join(studio, 'reels'))) return;
    const created = readdirSync(join(studio, 'reels')).find((r) => !reelsBefore.has(r) && safe(r));
    if (!created || existsSync(chatFile(p, created, 'jsonl'))) return;
    for (const ext of ['jsonl', 'json']) if (existsSync(chatFile(p, key, ext))) renameSync(chatFile(p, key, ext), chatFile(p, created, ext));
    key = created;
    send({rebind: created});
  };
  const poll = () => {
    const size = existsSync(EVENTS) ? statSync(EVENTS).size : 0;
    if (size > offset) {
      const fd = openSync(EVENTS, 'r');
      const buf = Buffer.alloc(size - offset);
      readSync(fd, buf, 0, buf.length, offset);
      closeSync(fd);
      offset = size;
      for (const line of buf.toString('utf8').split('\n').filter(Boolean)) {
        const msg = toMessage(JSON.parse(line));
        if (msg) { record(p, key, msg); send({msg}); }
      }
    }
    const status = read(STATUS).trim();
    if (status && status !== lastStatus) { lastStatus = status; setChatMeta(p, key, {status}); send({status}); }
    rebind();
  };
  const timer = setInterval(poll, 700);
  let buf = '', result = null, err = '';
  // One reply per result: with messages added on the way there can be several in one turn.
  const reply = (ev) => {
    let out = (ev.result ?? '').trim();
    if (ev.is_error) { const msg = {from: 'bot', kind: 'error', text: out || 'агент завершился с ошибкой'}; record(p, key, msg); send({msg}); replies++; return; }
    if (!out || out === 'NO_REPLY') return;
    // «⌨️ A | B | C» on the last line is the keyboard, as in the bot.
    let keys = [];
    out = out.replace(/\n?\s*⌨️\s*(.+)\s*$/u, (_, k2) => { keys = k2.split('|').map((x) => x.trim()).filter(Boolean); return ''; }).trim();
    // «↪ …» is a change the other branches share: each of them gets it as an offer to repeat.
    out = out.replace(/\n?\s*↪\s*(.+)\s*$/u, (_, t) => {
      const fam = family(p, key), here = fam.find((b) => b.key === key);
      for (const b of fam) if (b.key !== key) record(p, b.key, {from: 'bot', kind: 'offer', id: `${Date.now().toString(36)}-${b.key}`, src: here?.label || key, srcKey: key, text: t.trim()});
      return '';
    }).trim();
    const msg = {from: 'bot', kind: 'text', text: out.replace(/\s*NO_REPLY\s*$/, ''), keys, buttons: []};
    record(p, key, msg); send({msg}); replies++; lastText = out;
  };
  let lastText = '';
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      if (ev.type === 'system' && ev.subtype === 'init') setChatMeta(p, key, {session: ev.session_id, fork: false});
      if (ev.type === 'user' && ev.isReplay) taken++;
      if (ev.type === 'result') {
        result = ev;
        poll();
        reply(ev);
        answered = live.length;
        // All that was written is taken in: let Claude exit. Otherwise it goes on with the rest.
        if (open && taken >= sent) { open = false; child.stdin.end(); }
      }
    }
  });
  child.stderr.on('data', (d) => { err += d; });
  child.on('close', (code) => {
    clearInterval(timer);
    poll();
    open = false;
    if (code && !result && !job.stopped) {
      const msg = {from: 'bot', kind: 'error', text: err.trim().split('\n').pop() || `агент завершился с кодом ${code}`};
      record(p, key, msg); send({msg});
    }
    setChatMeta(p, key, {status: '', updated: Date.now()});
    if (!key.startsWith('_') && !key.startsWith('new-') && !key.startsWith('post-')) {
      const freed = retain(p, key);
      if (freed) send({freed});
    }
    syncSoon(p);
    send({done: true, ms: result?.duration_ms});
    jobs.delete(job);
    RECENT.unshift({p, key, by: job.by, started: job.started, at: Date.now(), ok: !(code && !result) || job.stopped, stopped: job.stopped, text: String(lastText || '').replace(/\s+/g, ' ').slice(0, 160)});
    RECENT.splice(40);
    rmSync(channel, {recursive: true, force: true});
    // Added on the way but not answered when it stopped (or never taken in): those go next.
    const unanswered = job.stopped ? live.length - answered : Math.min(live.length, sent - taken);
    if (unanswered > 0) job.queue.unshift(...live.slice(-unanswered));
    // Messages written while this turn ran (or after «Стоп») go next, in the same session.
    if (job.queue.length) startTurn(p, key, `(Written while you were working on the previous message: a correction or addition to it. Take it into account and carry on.)\n\n${job.queue.join('\n\n')}`, () => {});
  });
  // A message written while the turn runs: straight in while Claude still listens, else next turn.
  const live = [];
  let answered = 0;
  const add = (t) => { if (open && !job.stopped) { sent++; live.push(t); child.stdin.write(encode(t)); return 'live'; } job.queue.push(t); return 'next'; };
  const job = {child, p, queue: [], add, stopped: false, started: Date.now(), by: /^\(from ([^,)\n]+)/.exec(text)?.[1] || '', get key() { return key; }};
  jobs.add(job);
  return job;
}

// ---------- media ----------

// The real folder behind a project that is a link, or null for an ordinary folder.
function realProject(dir) {
  try { const real = realpathSync(dir); return real !== dir ? real : null; } catch { return null; }
}
function mediaPath(p) {
  try {
    const real = realpathSync(p);
    // A project may be a link to a folder elsewhere (My Gudauri → Рилсы/студия).
    const roots = [PROJECTS, ...readdirSync(PROJECTS).map((n) => { try { return realpathSync(join(PROJECTS, n)); } catch { return null; } }).filter(Boolean)];
    return roots.some((r) => real.startsWith(r + '/')) && statSync(real).isFile() ? real : null;
  } catch { return null; }
}
function mediaUrl(p) { return `/media?p=${encodeURIComponent(p)}`; }
// One file with byte ranges, so players and downloads can resume.
function sendFile(req, res, f, extra = {}) {
  const size = statSync(f).size;
  const headers = {'content-type': TYPES[extname(f).toLowerCase()] || 'application/octet-stream', 'accept-ranges': 'bytes', ...extra};
  if (extname(f) === '.html' || extname(f) === '.svg') headers['content-security-policy'] = 'sandbox';
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (range) {
    const start = range[1] ? Number(range[1]) : size - Number(range[2]);
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    res.writeHead(206, {...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1});
    return req.method === 'HEAD' ? res.end() : createReadStream(f, {start, end}).pipe(res);
  }
  res.writeHead(200, {...headers, 'content-length': size});
  return req.method === 'HEAD' ? res.end() : createReadStream(f).pipe(res);
}
function downloadByLink(req, res, url) {
  const page = (code, text) => { res.writeHead(code, {'content-type': 'text/html; charset=utf-8', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex'}); res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Скачать ролик</title><body style="font: 16px/1.5 system-ui, sans-serif; margin: 0; display: grid; place-items: center; min-height: 100vh; padding: 24px; text-align: center">${text}`); };
  const link = readLink(KEY, url.pathname.split('/')[2] || '');
  if (link?.expired) return page(410, 'Срок ссылки вышел. Попросите новую в боте или в студии.');
  // The signed path still has to lie inside the projects folder.
  const f = link && mediaPath(join(PROJECTS, link.rel));
  if (!f) return page(404, 'Такой ссылки нет или файл уже удалён.');
  if (!req.headers.range) log('Ссылка', `скачан файл ${basename(f)}`);
  return sendFile(req, res, f, {'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(basename(f))}`, 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex'});
}
function toMessage(ev) {
  if (ev.type === 'file') {
    const real = mediaPath(ev.path);
    return {from: 'bot', kind: 'file', url: real ? mediaUrl(real) : null, name: basename(ev.path), ext: extname(ev.path).toLowerCase(), caption: ev.caption, buttons: ev.buttons, menu: ev.menu, document: ev.document};
  }
  if (ev.type === 'text') return {from: 'bot', kind: 'text', text: ev.text, keys: ev.keys, buttons: ev.buttons, menu: ev.menu};
  if (ev.type === 'menu') return {from: 'bot', kind: 'menu', menu: ev.menu};
}

// ---------- people, sessions, log ----------

const ACCESS = join(SHARED, 'access.json');
const access = () => { const a = {people: [], invites: [], sessions: [], ...readJson(ACCESS, {})}; a.people = a.people.map(normalize); return a; };
const saveAccess = (a) => writeJson(ACCESS, a);
const LOG = join(SHARED, 'log.jsonl');
const botUsername = () => readJson(join(SHARED, 'bot.json'), {}).username || null;
const log = (who, what) => appendFileSync(LOG, JSON.stringify({at: Date.now(), who, what}) + '\n');

// Instagram (web/instagram.mjs): every 3 hours each connected account of each project is read
// from the official API; «Обновить сейчас» runs the same for one account. Errors stay on the card.
const IG_BUSY = new Set(), IG_LAST = new Map();
setTokenFile(join(DATA, 'instagram-tokens.json'));
function igRefresh(p, a) {
  const key = `${p}/${a}`;
  if (IG_BUSY.has(key)) return;
  IG_BUSY.add(key); IG_LAST.set(key, Date.now());
  refreshSafe(join(PROJECTS, p), a).then(() => log('Claude', `Instagram @${a} обновлён`), (e) => log('Claude', `Instagram @${a} не обновился: ${String(e.message || e).slice(0, 120)}`)).finally(() => IG_BUSY.delete(key));
}
async function igTick() {
  await refreshTokens().catch(() => {});
  const accs = tokenAccounts();
  for (const p of projects().map((x) => x.slug || x)) for (const a of listAccounts(join(PROJECTS, p)).map((x) => x.account)) if (accs.includes(a)) igRefresh(p, a);
}
setInterval(igTick, 3 * 3600e3).unref();
setTimeout(igTick, 60e3).unref();
const telegramOwner = () => readJson(join(BOT, 'data', 'state.json'), {}).ownerName || null;
function device(ua = '') {
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'Устройство';
  const br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'браузер';
  return `${os}, ${br}`;
}
function newSession(personId, req) {
  const a = access();
  const s = {id: id(), person: personId, device: device(req.headers['user-agent']), created: Date.now(), seen: Date.now()};
  a.sessions.push(s);
  saveAccess(a);
  return s.id;
}
function ownerPerson() {
  const a = access();
  let owner = a.people.find((x) => x.isOwner);
  if (!owner) {
    owner = {id: 'owner', name: telegramOwner() || 'Владелец', role: 'editor', isOwner: true, web: true, added: Date.now()};
    a.people.push(owner);
    saveAccess(a);
  }
  return owner;
}
// Role and flags of a new person, from an invite or the invite form.
const personFields = (x) => ({role: x.role === 'editor' ? 'editor' : 'member', onCamera: !!x.onCamera, selfBuild: !!x.selfBuild, web: x.role === 'editor' || x.web === true,
  deputyUntil: /^\d{4}-\d{2}-\d{2}$/.test(x.deputyUntil || '') ? x.deputyUntil : null});
// Six digits to type into the bot by hand, unique among live invites.
const newPin = (a) => { for (;;) { const pin = String(100000 + randomBytes(4).readUInt32BE(0) % 900000); if (!a.invites.some((x) => x.pin === pin && x.expires > Date.now())) return pin; } };
// With one bot for several studios (relay dispatcher) a link carries its studio: «<node>--» in front.
const startOf = (payload) => `${process.env.RELAY_NODE && process.env.TG_RELAY ? `${process.env.RELAY_NODE}--` : ''}${payload}`;
const inviteLinks = (inv) => ({web: inv.web ? `/invite/${inv.code}` : null, telegram: inv.telegram && botUsername() ? `https://t.me/${botUsername()}?start=${startOf(`inv_${inv.code}`)}` : null});
function whoIs(req) {
  // This device's own cookie, else the plain one from before devices (still valid if it is ours).
  const sids = [SID, 'sid'].map((n) => new RegExp(`(?:^|;\\s*)${n}=([^;]+)`).exec(req.headers.cookie || '')?.[1]).filter(Boolean);
  if (!sids.length) return null;
  const a = access();
  const s = a.sessions.find((x) => sids.includes(x.id));
  const sid = s?.id;
  const person = s && a.people.find((x) => x.id === s.person);
  if (!person) return null;
  if (Date.now() - s.seen > 60_000) { s.seen = Date.now(); saveAccess(a); }
  const {pw, ...rest} = person;
  return {...rest, sid, hasPassword: !!pw?.hash};
}
// The bot's chats as sessions: the owner's, and each member's; the bot itself keeps
// the owner's last turn and who it is working for right now.
function telegramSessions(a) {
  const bot = readJson(join(BOT, 'data', 'state.json'), {});
  const busy = bot.pending ? `работает для: ${bot.holder || bot.ownerName || 'владельца'}` : 'свободен';
  const out = [];
  if (bot.ownerId) out.push({kind: 'telegram', id: 'owner', name: bot.ownerName || 'Владелец', device: 'Телеграм-бот', seen: bot.lastTurnAt || 0, note: busy, owner: true});
  for (const x of a.people) if (x.telegram && !x.isOwner) out.push({kind: 'telegram', id: x.id, name: x.name, device: `Телеграм-бот${x.telegram.username ? ' · @' + x.telegram.username : ''}`, seen: x.telegram.seen || x.added || 0, note: bot.holder === x.name && bot.pending ? 'Claude сейчас работает для него' : ''});
  return out;
}
// Several devices behind one address share the browser's cookies: each signs in under its own name.
const SID = process.env.RELAY_NODE ? `sid_${process.env.RELAY_NODE.replace(/[^\w-]/g, '')}` : 'sid';
const cookie = (req, sid) => `${SID}=${sid}; Path=/; HttpOnly;${req.headers['x-forwarded-proto'] === 'https' ? ' Secure;' : ''} SameSite=Lax; Max-Age=31536000`;

// ---------- http ----------

const escHtml = (t) => String(t).replace(/[&<>"]/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
function invitePage(res, code, inner) {
  res.writeHead(code, {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store'});
  res.end(`<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Рилсы · приглашение</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#F6F6F4;color:#141414;font:16px/1.5 -apple-system,system-ui,sans-serif}
main{max-width:380px;padding:32px;background:#fff;border:1px solid #E4E3DF;border-radius:16px;margin:16px}h1{margin:0 0 8px;font-size:22px}p{color:#6B6A66;margin:0 0 20px}
button{width:100%;min-height:48px;border:0;border-radius:12px;background:#D7261A;color:#fff;font:inherit;font-weight:600;cursor:pointer}
@media (prefers-color-scheme:dark){body{background:#161615;color:#EDECE8}main{background:#201F1D;border-color:#33312E}p{color:#9A978F}}</style></head><body><main>${inner}</main></body></html>`);
}

async function rawBody(req) {
  let s = '';
  for await (const chunk of req) s += chunk;
  return s;
}
async function body(req) {
  try { return JSON.parse((await rawBody(req)) || '{}'); } catch { return {}; }
}

// ---------- passwords ----------
// Each person has their own password (scrypt, in access.json as pw: {salt, hash}); the owner sets
// them in «Команда», anyone can change their own. Ten wrong tries from one address lock it for 15 min.
const hashPassword = (pw) => { const salt = randomBytes(16).toString('hex'); return {salt, hash: scryptSync(pw, salt, 32).toString('hex')}; };
const checkPassword = (person, pw) => {
  if (!person?.pw?.hash || !pw) return false;
  const want = Buffer.from(person.pw.hash, 'hex');
  const got = scryptSync(pw, person.pw.salt, 32);
  return got.length === want.length && timingSafeEqual(got, want);
};
const tries = new Map();
const tooMany = (ip) => { const t = tries.get(ip); return !!t && t.n >= 10 && Date.now() - t.at < 15 * 60_000; };
const failed = (ip) => { const t = tries.get(ip); tries.set(ip, t && Date.now() - t.at < 15 * 60_000 ? {n: t.n + 1, at: t.at} : {n: 1, at: Date.now()}); };
function loginPage(res, error = '', who = '') {
  const people = access().people.filter((x) => x.pw?.hash && (isEditor(x) || x.web === true));
  invitePage(res, error ? 401 : 200, people.length
    ? `<h1>Вход в студию</h1><p>Выбери себя и введи свой пароль.</p>${error ? `<p style="color:#D7261A">${escHtml(error)}</p>` : ''}
      <form method="post" action="/login" style="display:flex;flex-direction:column;gap:10px">
        <select name="who" required style="min-height:46px;border-radius:12px;border:1px solid #D9D8D3;padding:0 12px;font:inherit;background:transparent;color:inherit">${people.map((x) => `<option value="${escHtml(x.id)}" ${x.id === who ? 'selected' : ''}>${escHtml(x.name)}</option>`).join('')}</select>
        <input type="password" name="password" required autocomplete="current-password" placeholder="Пароль" style="min-height:46px;border-radius:12px;border:1px solid #D9D8D3;padding:0 12px;font:inherit;background:transparent;color:inherit">
        <button type="submit">Войти</button></form>`
    : '<h1>Нужен вход</h1><p>Пароли ещё никому не заданы. Владелец задаёт их в студии: Настройки › Команда.</p>');
}

const APP_PAGE = join(HERE, 'app.html');
// The mini app's editor hands its comments to the reel's chat, as «Собрать vN» on the page does.
const buildFromApp = (p, r, text, shown, who) => {
  if (jobOf(p, r) || full()) return false;
  record(p, r, {from: 'me', kind: 'text', text: shown, by: who});
  log(who, `собрал из мини-приложения: ${shown}`);
  startTurn(p, r, `(from ${who}, mini app)\n${text}`, () => {});
  return true;
};
const miniApp = makeApp({BOT, PROJECTS, PAGE: () => readFileSync(APP_PAGE, 'utf8'), access, saveAccess, logFile: () => LOG, sandboxPaths: {projects: PROJECTS, access: ACCESS, starter: join(BOT, 'starter'), chats: CHATS, outbox: OUTBOX, log: LOG, botState: join(BOT, 'data', 'state.json')}, reels, log, reelDir, build: buildFromApp, chat: {history, meta: chatMeta}, busy: (p, k) => ({self: !!jobOf(p, k), full: full()})});

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const json = (code, b) => { res.writeHead(code, {'content-type': 'application/json', 'cache-control': 'no-store'}); res.end(JSON.stringify(b)); };
  const go = (to, set) => { res.writeHead(302, {location: to, ...(set ? {'set-cookie': set} : {})}); res.end(); };

  // The owner's key link, or the old key cookie, opens an owner session.
  const oldKey = /(?:^|;\s*)k=([^;]+)/.exec(req.headers.cookie || '')?.[1];
  if (url.searchParams.get('k') === KEY || (oldKey === KEY && !whoIs(req))) {
    const sid = newSession(ownerPerson().id, req);
    log(ownerPerson().name, 'вошёл по ключу владельца');
    return go('/', cookie(req, sid));
  }
  const invite = /^\/invite\/([\w-]{10,})$/.exec(url.pathname)?.[1];
  if (invite) {
    const a = access();
    const inv = a.invites.find((x) => x.code === invite && x.expires > Date.now() && x.web !== false && !x.claimed?.includes('web'));
    // Reopening a used invite in the browser that already signed in with it just opens the studio.
    if (!inv && whoIs(req)) return go('/');
    if (!inv) return invitePage(res, 410, '<h1>Ссылка уже не работает</h1><p>Приглашение использовано или истекло. Если ты уже входил с этого браузера — открой <a href="/">студию</a>. Иначе попроси новое приглашение.</p>');
    // Opening the link only shows a button: link previews in messengers fetch it by
    // themselves, and a GET that signed in would let them use up the invite.
    if (req.method !== 'POST') return invitePage(res, 200, `<h1>Привет, ${escHtml(inv.name)}!</h1><p>Тебя пригласили в студию ${inv.role === 'editor' ? 'редактором' : 'участником'}.</p><form method="post"><button type="submit">Войти</button></form>`);
    let person = a.people.find((x) => x.id === inv.person);
    if (!person) {
      person = {id: id(), name: inv.name, ...personFields(inv), added: Date.now()};
      a.people.push(person);
      inv.person = person.id;
    }
    inv.claimed = [...(inv.claimed ?? []), 'web'];
    // One link per channel: once every channel it was made for is used, it is gone.
    if (!inv.telegram || inv.claimed.includes('telegram')) a.invites = a.invites.filter((x) => x !== inv);
    saveAccess(a);
    log(person.name, 'подключился к веб-версии по приглашению');
    return go('/', cookie(req, newSession(person.id, req)));
  }

  // The reel's five steps (web/steps.js, steps.css), used by index.html.
  if (req.method === 'GET' && ['/steps.js', '/steps.css'].includes(url.pathname)) { res.writeHead(200, {'content-type': `text/${url.pathname.endsWith('js') ? 'javascript' : 'css'}; charset=utf-8`, 'cache-control': 'no-cache'}); return res.end(readFileSync(join(HERE, url.pathname.slice(1)))); }
  if (req.method === 'GET' && url.pathname === '/preview.js') { res.writeHead(200, {'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache'}); return res.end(readFileSync(join(HERE, 'preview.js'))); }
  // The Telegram mini app signs its own requests (web/app.mjs), no session needed.
  if (url.pathname === '/app' || url.pathname.startsWith('/api/app/') || url.pathname.startsWith('/app/take/') || url.pathname === '/app/v') return miniApp(req, res, url);

  // A direct download (web/dllink.mjs): the signed link is the permission, no session needed.
  if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname.startsWith('/d/')) return downloadByLink(req, res, url);

  // Sign-in by password: pick yourself from the list, type your own password. Links (key,
  // invites) still work, but a link opened in Telegram's browser does not follow into Safari.
  if (url.pathname === '/login' && req.method === 'POST') {
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || '';
    if (tooMany(ip)) return loginPage(res, 'Слишком много попыток. Подожди 15 минут.');
    const f = new URLSearchParams(await rawBody(req));
    const person = access().people.find((x) => x.id === f.get('who'));
    if (!person || !checkPassword(person, f.get('password') || '')) { failed(ip); return loginPage(res, 'Неверный пароль.', f.get('who')); }
    log(person.name, 'вошёл по паролю');
    return go('/', cookie(req, newSession(person.id, req)));
  }

  const me = whoIs(req);
  if (!me) {
    if (url.pathname.startsWith('/api/') || url.pathname === '/media') { res.writeHead(401, {'content-type': 'text/plain; charset=utf-8'}); return res.end('Нужен вход'); }
    return loginPage(res);
  }
  if (req.method === 'POST' && url.pathname === '/api/password') {
    const b = await body(req);
    const a = access();
    const target = a.people.find((x) => x.id === (b.id || me.id));
    // Your own password, or anyone's for the owner.
    if (!target || (target.id !== me.id && !me.isOwner)) return json(403, {});
    if (typeof b.password !== 'string' || b.password.length < 6) return json(400, {error: 'Пароль — минимум 6 символов'});
    target.pw = hashPassword(b.password);
    saveAccess(a);
    log(me.name, target.id === me.id ? 'сменил свой пароль' : `задал пароль: ${target.name}`);
    return json(200, {ok: true});
  }
  // owner = the flag; editor = editors and deputies; anyone signed in may read their own things.
  const can = (role) => role === 'owner' ? me.isOwner === true : role === 'editor' ? isEditor(me) : true;
  // Members see only their part (D4): their tasks, sending material, what they sent.
  if (!isEditor(me) && !(url.pathname === '/' || url.pathname === '/api/me' || url.pathname.startsWith('/api/member') || url.pathname === '/media')) return json(403, {error: 'только для редакторов'});
  const dsPath = /^\/ds\/([\w-]+)\/(.+)$/.exec(url.pathname);
  const p = dsPath?.[1] || url.searchParams.get('project') || 'main';
  // A test account's person never reaches a real project, and real people never reach a test one.
  if (url.pathname.startsWith('/api/') && url.pathname !== '/api/me' && !me.isOwner && projectDir(p) && (me.project ? p !== me.project : isTestProject(p))) return json(403, {error: 'нет доступа к этому проекту'});

  // Every saved edit goes to the other computers a few seconds later.
  if (SYNC && req.method === 'POST' && url.pathname.startsWith('/api/')) res.on('finish', () => { if (res.statusCode < 300 && projectDir(p)) syncSoon(p); });

  // This computer among the owner's devices; the list with who is online comes from the relay (/__devices).
  if (req.method === 'GET' && url.pathname === '/api/device') {
    const st = SYNC_STATE.get(p);
    return json(200, {node: NODE, name: NAME, multi: SYNC, local: `http://localhost:${PORT}`, relay: relayBase(),
      sync: SYNC ? {repo: Boolean(projectDir(p) && sync.isRepo(projectDir(p))), at: st?.at || null, error: st?.error || null, running: !!st?.running, conflicts: projectDir(p) ? sync.conflicts(projectDir(p)) : []} : null});
  }
  if (req.method === 'POST' && url.pathname === '/api/sync') {
    if (!can('editor') || !projectDir(p)) return json(400, {});
    const b = await body(req).catch(() => ({}));
    if (b.dismiss) sync.dismissConflict(projectDir(p), String(b.dismiss), {removeCopy: !!b.removeCopy});
    const st = await syncNow(p);
    return json(200, {at: st?.at || null, error: st?.error || null, conflicts: sync.conflicts(projectDir(p))});
  }
  // The reel opened on the page (web/index.html asks for it next to /api/reel): free → held here;
  // its missing media starts coming down; the answer says where it is and how far the download is.
  if (req.method === 'GET' && url.pathname === '/api/reel/hold') {
    const r = url.searchParams.get('reel');
    const dir = reelDir(p, r);
    if (!dir) return json(404, {});
    if (SYNC && isEditor(me)) {
      const before = sync.holderOf(dir);
      sync.open(dir, {node: NODE, name: NAME});
      if (!before && sync.holderOf(dir)) syncSoon(p, 500);
      // Waiting for another computer to hand it over: look every 10 s, not once a minute.
      if (sync.readFiles(dir).handoff?.to === NODE && Date.now() - (SYNC_STATE.get(p)?.at || 0) > 10e3) syncSoon(p, 0);
      fetchReel(p, r);
    }
    return json(200, {hold: holdInfo(p, r)});
  }
  // «Забрать сюда»: asks the holder to hand the reel over; force takes it now (the holder sleeps).
  if (req.method === 'POST' && url.pathname === '/api/reel/hold') {
    if (!can('editor') || !SYNC) return json(400, {});
    const b = await body(req);
    const dir = reelDir(p, b.reel);
    if (!dir) return json(404, {});
    const out = sync.claim(dir, {node: NODE, name: NAME, force: !!b.force});
    log(me.name, `${b.force ? 'забрал' : 'попросил'} «${b.reel}» на ${NAME}`);
    await syncNow(p);
    if (out.held) fetchReel(p, b.reel);
    return json(200, {...out, hold: holdInfo(p, b.reel)});
  }

  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store'});
    return res.end(PAGE);
  }
  if (req.method === 'GET' && url.pathname === '/api/me') {
    const a = access();
    // A test account's person sees only that project; real people do not see test accounts.
    const mine = projects().filter((x) => me.isOwner || (me.project ? x.slug === me.project : !x.test));
    const pp = mine.some((x) => x.slug === p) ? p : mine[0]?.slug || 'main';
    return json(200, {me: {name: me.name, role: isEditor(me) ? 'editor' : 'member', isOwner: !!me.isOwner, deputyUntil: me.deputyUntil || null, onCamera: !!me.onCamera, test: !!me.test, local: isLocalReq(req)},
      team: peopleOf(a, pp).length, projects: mine, project: pp, plan: planAccess(projectSettings(pp)), test: isTestProject(pp),
      modules: projectSettings(pp).modules || {}, bot: botUsername()});
  }
  // Первый запуск (handbook/LEAN.md, кусок 11): the organisation's name and links; Claude then reads
  // them in the project chat and writes the first memory and a draft plan.
  if (req.method === 'POST' && url.pathname === '/api/start') {
    if (!can('editor') || !projectDir(p)) return json(400, {});
    const b = await body(req);
    const f = join(PROJECTS, p, 'settings.json');
    const st = readJson(f, {});
    if (String(b.name || '').trim()) st.name = String(b.name).trim().slice(0, 80);
    st.links = (Array.isArray(b.links) ? b.links : []).map((x) => String(x).trim().slice(0, 300)).filter(Boolean).slice(0, 8);
    st.started = new Date().toISOString();
    writeJson(f, st);
    log(me.name, `первый запуск: ${st.name || p}`);
    return json(200, {settings: st});
  }
  // Модули (handbook/LEAN.md, кусок 12): the base is always on; people, staff, approval and branches
  // are switched on when there is a reason, and only then add their items to the sidebar.
  if (req.method === 'POST' && url.pathname === '/api/modules') {
    if (!can('editor')) return json(403, {});
    const b = await body(req);
    if (!['camera', 'staff', 'approve', 'branches'].includes(b.key) || !projectDir(p)) return json(400, {});
    const f = join(PROJECTS, p, 'settings.json');
    const st = readJson(f, {});
    st.modules = {...st.modules, [b.key]: !!b.on};
    writeJson(f, st);
    log(me.name, `модуль ${b.key}: ${b.on ? 'включён' : 'выключен'}`);
    return json(200, {modules: st.modules});
  }
  // ---------- test accounts (bot/sandbox.mjs): a whole pretend client to try a scenario ----------
  if (url.pathname === '/api/sandbox') {
    if (!can('owner')) return json(403, {});
    const paths = {projects: PROJECTS, access: ACCESS, starter: join(BOT, 'starter'), chats: CHATS, outbox: OUTBOX, log: LOG, botState: join(BOT, 'data', 'state.json')};
    if (req.method === 'POST') {
      const b = await body(req);
      if (b.action === 'create') {
        // Empty, as a first visit: the onboarding in the chat builds the strategy, mode and team.
        const slug = createSandbox(paths);
        log(me.name, 'создал тестовый аккаунт');
        return json(200, {slug, list: listSandboxes(paths)});
      }
      if (b.action === 'link') {
        // A sign-in link for one of the account's people: open it in a private window to see the studio as them.
        const a = access();
        const x = a.people.find((y) => y.id === b.person && y.test && y.project === b.slug);
        if (!x) return json(404, {});
        const inv = {code: id(), name: x.name, role: x.role, expires: Date.now() + 24 * 3600_000, web: true, telegram: false, claimed: [], person: x.id};
        a.invites.push(inv);
        saveAccess(a);
        return json(200, {link: `/invite/${inv.code}`});
      }
      if (b.action === 'delete') {
        const r = removeSandbox(paths, String(b.slug || ''));
        if (!r) return json(404, {});
        log(me.name, `удалил тестовый аккаунт «${r.name}» со всеми данными`);
        return json(200, {removed: r, list: listSandboxes(paths)});
      }
      return json(400, {});
    }
    return json(200, {list: listSandboxes(paths)});
  }
  // ---------- a member's own part (D4 «Веб глазами участника») ----------
  if (url.pathname.startsWith('/api/member')) {
    if (!projectDir(p)) return json(404, {});
    const studio = join(PROJECTS, p);
    const sent = () => {
      const byId = new Map();
      for (const line of read(join(studio, 'inbox', 'authors.jsonl')).split('\n')) { try { const e = JSON.parse(line); byId.set(e.id, {...byId.get(e.id), ...e}); } catch {} }
      return [...byId.values()];
    };
    if (req.method === 'GET' && url.pathname === '/api/member') {
      const tasks = readJson(join(studio, 'host', 'tasks.json'), {tasks: []}).tasks || [];
      const mine = sent().filter((e) => e.who === me.name).sort((x, y) => y.at - x.at).slice(0, 40)
        .map((e) => ({...e, items: (e.items || []).map((i) => ({kind: i.kind, text: i.text, url: i.path ? mediaUrl(join(studio, i.path)) : null}))}));
      return json(200, {tasks: me.onCamera || isEditor(me) ? tasks.filter((t) => t.status !== 'done').slice(0, 10) : [], sent: mine, bot: botUsername()});
    }
    if (req.method === 'POST' && url.pathname === '/api/member/upload') {
      const day = new Date().toISOString().slice(0, 10);
      const dir = join(studio, 'inbox', day);
      mkdirSync(dir, {recursive: true});
      const path = uniquePath(dir, `web-${Date.now()}-${cleanName(url.searchParams.get('name'))}`);
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      writeFileSync(path, Buffer.concat(chunks));
      const ext = extname(path).toLowerCase();
      const kind = ['.mp4', '.mov', '.webm'].includes(ext) ? 'video' : ['.m4a', '.mp3', '.ogg', '.wav'].includes(ext) ? 'voice' : 'photo';
      appendFileSync(join(studio, 'inbox', 'authors.jsonl'), JSON.stringify({id: `web-${Date.now().toString(36)}`, who: me.name, kind: 'files', via: 'web', status: 'sent', text: String(url.searchParams.get('note') || '').slice(0, 500), items: [{kind, path: relative(studio, path)}], at: Date.now()}) + '\n');
      log(me.name, `прислал ${basename(path)}`);
      return json(200, {ok: true});
    }
    return json(404, {});
  }

  if (!projectDir(p)) return json(404, {});
  const studio = join(PROJECTS, p);

  // Instagram accounts of the project (web/instagram.mjs) with the saved pictures as media links,
  // how each post matches the items (by link, else an offer by date and caption) and the sync state.
  if (req.method === 'GET' && url.pathname === '/api/instagram') {
    const items = loadItems(studio).items;
    const pic = (a, f) => (f ? mediaUrl(join(igDir(studio, a), f)) : null);
    return json(200, {accounts: listAccounts(studio).map((x) => {
      const m = match(x, items);
      return {...x, avatar: pic(x.account, x.avatar), typical: typical(x), connected: !!tokenFor(x.account), refreshing: IG_BUSY.has(`${p}/${x.account}`),
        highlights: (x.highlights || []).map((h) => ({title: h.title, url: pic(x.account, h.image)})),
        media: x.media.map((y) => ({...y, thumb: pic(x.account, y.thumb)})),
        linked: m.linked.map((y) => ({code: y.media.code, item: y.item.id})), offers: m.offers.map((y) => ({code: y.media.code, item: y.item.id, title: y.item.title, score: y.score})), loose: m.loose.map((y) => y.code)};
    })});
  }
  // «Обновить сейчас»: one account from the API, at most once in 5 minutes; the page polls /api/instagram.
  if (req.method === 'POST' && url.pathname === '/api/instagram/refresh') {
    if (!can('editor')) return json(403, {});
    const a = accountOf((await body(req)).account);
    if (!readProfile(studio, a) && !tokenFor(a)) return json(404, {});
    if (!tokenFor(a)) return json(400, {error: 'Instagram не подключён'});
    const key = `${p}/${a}`, last = IG_LAST.get(key) || 0;
    if (IG_BUSY.has(key)) return json(200, {refreshing: true});
    if (Date.now() - last < 5 * 60e3) return json(429, {error: 'Обновляли меньше 5 минут назад', wait: Math.ceil((last + 5 * 60e3 - Date.now()) / 1000)});
    igRefresh(p, a);
    return json(200, {refreshing: true});
  }
  // A key pasted by the owner in Подключения: checked with Instagram, kept in the server's token
  // file, never logged or sent back; the account's folder is made here and filled by a refresh.
  if (req.method === 'POST' && url.pathname === '/api/instagram/token') {
    if (!can('owner')) return json(403, {});
    const t = String((await body(req)).token || '');
    if (t.length < 20 || t.length > 1000) return json(400, {error: 'Это не похоже на ключ'});
    try {
      const a = await addToken(t);
      if (!readProfile(studio, a)) writeProfile(studio, a, {account: a, media: [], source: 'api', fetchedAt: new Date().toISOString()});
      IG_LAST.delete(`${p}/${a}`); igRefresh(p, a);
      log(me.name, `Instagram @${a} подключён`);
      return json(200, {account: a});
    } catch (e) { return json(400, {error: String(e.message || e).replace(/access_token=[^&\s]+/g, '').slice(0, 160)}); }
  }
  // A post found in Instagram → its item («Привязать»), or set aside as not made in the studio.
  if (req.method === 'POST' && url.pathname === '/api/instagram/link') {
    if (!can('editor')) return json(403, {});
    const b = await body(req);
    const a = accountOf(b.account), prof = readProfile(studio, a);
    const m = prof?.media.find((x) => x.code === b.code);
    if (!m) return json(404, {});
    if (b.hide !== undefined) {
      writeProfile(studio, a, {...prof, hidden: b.hide ? [...new Set([...(prof.hidden || []), m.code])] : (prof.hidden || []).filter((c) => c !== m.code)});
      return json(200, {ok: true});
    }
    const item = changeItem(studio, String(b.item || ''), {publish: {account: a, url: m.permalink, at: m.timestamp || shortcodeTime(m.code)}}, {by: me.name});
    if (!item) return json(404, {});
    log(me.name, `выпуск «${item.title}» вышел в Instagram @${a}`);
    return json(200, {item});
  }

  // «Сейчас работает»: every turn Claude runs in the projects this person sees, the Telegram
  // bot's, and the ones that ended in the last hour, each with where it is.
  if (req.method === 'GET' && url.pathname === '/api/running') {
    const mine = projects().filter((x) => me.isOwner || (me.project ? x.slug === me.project : !x.test));
    const name = new Map(mine.map((x) => [x.slug, x.name]));
    const titles = new Map();
    const titleOf = (pp, k) => {
      if (k === '_project') return 'Чат проекта';
      if (k === '_ds') return 'Дизайн-система';
      if (k === '_ideas') return 'Идеи';
      if (k.startsWith('new-')) return 'Новый рилс';
      if (!titles.has(pp)) {
        const m = new Map();
        try { for (const r of reels(pp)) m.set(r.id, r.title); } catch {}
        try { for (const x of listPosts(join(PROJECTS, pp), () => null)) m.set('post-' + x.id, x.title); } catch {}
        for (const x of readJson(join(PROJECTS, pp, 'items.json'), {}).items || []) m.set('idea-' + x.id, x.title);
        titles.set(pp, m);
      }
      return titles.get(pp).get(k) || k;
    };
    const one = (j) => ({project: j.p, projectName: name.get(j.p) || j.p, key: j.key, title: titleOf(j.p, j.key), by: j.by || '', started: j.started});
    const bot = readJson(join(BOT, 'data', 'state.json'), {});
    return json(200, {
      running: [...jobs].filter((j) => name.has(j.p)).map((j) => ({...one(j), status: chatMeta(j.p, j.key).status || ''})),
      recent: RECENT.filter((r) => name.has(r.p) && Date.now() - r.at < 3600e3).map((r) => ({...one(r), at: r.at, ok: r.ok, stopped: !!r.stopped, text: r.text})),
      bot: bot.pending ? {for: bot.holder || bot.ownerName || 'владельца', queue: (bot.queue || []).length} : null,
      max: MAX_JOBS,
    });
  }
  if (req.method === 'GET' && url.pathname === '/api/overview') {
    const list = reels(p);
    const ideas = parseIdeas(p).filter((x) => /Owner's ideas|My ideas/.test(x.section));
    const chats = existsSync(join(CHATS, p)) ? readdirSync(join(CHATS, p)).filter((f) => f.endsWith('.jsonl')).map((f) => f.slice(0, -6)) : [];
    const posts = listPosts(studio, mediaUrl);
    const plan = readJson(join(studio, 'plan.json'), {});
    const rubricOf = (key, own) => plan.rubric?.[key] || own || null;
    const tally = {};
    for (const r of list) { const x = rubricOf('reel:' + r.id); if (x) tally[x] = (tally[x] || 0) + 1; }
    for (const x of posts) { const y = rubricOf('post:' + x.id, x.rubric); if (y) tally[y] = (tally[y] || 0) + 1; }
    const rubrics = (readJson(join(studio, 'strategy.json'), {}).rubrics || []).map((r) => ({id: r.id, name: r.name, color: r.color, n: (tally[r.id] || 0) + (tally[r.name] || 0)}));
    // «Входящие»: what people sent through the bot or the member page in the last week.
    const sentLines = read(join(studio, 'inbox', 'authors.jsonl')).split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } });
    const inboxNew = new Set(sentLines.filter((e) => e.who && e.at > Date.now() - 7 * 864e5 && e.status !== 'private').map((e) => e.id)).size;
    return json(200, {inbox: inboxNew, reels: list, posts, rubrics, ideasCount: ideas.length, chats, busy: [...jobs].filter((j) => j.p === p).map((j) => j.key),
      disk: disk()});
  }
  if (req.method === 'GET' && url.pathname === '/api/ideas') {
    return json(200, {ideas: parseIdeas(p).filter((x) => /Owner's ideas|My ideas/.test(x.section)).map((x) => ({
      title: x.title, section: x.section,
      format: x.lines.find((l) => /^Format:/.test(l))?.replace(/^Format:\s*/, '') || '',
      hook: x.lines.find((l) => /^Hook:/.test(l))?.replace(/^Hook:\s*/, '') || '',
      plot: x.lines.find((l) => /^Plot:/.test(l))?.replace(/^Plot:\s*/, '') || '',
    }))});
  }
  // Strategy and plan (STRATEGY.md): what the Strategy tabs and the Calendar draw.
  if (req.method === 'GET' && url.pathname === '/api/plan') {
    const plan = readJson(join(studio, 'plan.json'), {});
    const at = plan.at || {}, rubric = plan.rubric || {};
    const posts = listPosts(studio, mediaUrl);
    const items = [
      ...reels(p).map((r) => ({key: 'reel:' + r.id, kind: 'reel', id: r.id, title: `${r.num} ${r.title}`, status: r.status, thumb: r.thumb})),
      ...posts.map((x) => ({key: 'post:' + x.id, kind: x.kind, id: x.id, title: x.title, status: x.stage, thumb: x.thumb, at: x.at ? new Date(x.at).toISOString() : null, rubric: x.rubric})),
    ].map((x) => ({...x, at: at[x.key] || x.at || null, rubric: rubric[x.key] || x.rubric || null}));
    const strategy = readJson(join(studio, 'strategy.json'), {});
    // The kit (project-level common + each rubric's moments with variants + montage): a still and a clip link per element.
    const kitMedia = (e) => { if (!e?.preview) return; for (const [k, ext] of [['img', 'jpg'], ['clip', 'mp4']]) { const f = join(studio, `${e.preview}.${ext}`); if (existsSync(f)) e[k] = mediaUrl(f); } };
    for (const e of strategy.kit?.common || []) kitMedia(e);
    for (const r of strategy.rubrics || []) {
      for (const m of r.kit?.moments || []) for (const e of m.variants || []) kitMedia(e);
      for (const e of r.kit?.montage || []) kitMedia(e);
    }
    return json(200, {strategy, items, events: plan.events || [], templates: templates().templates, kinds: templates().kinds});
  }
  // Рубрика и ритм (handbook/LEAN.md, кусок 8): a rubric is a simple group — name, color,
  // formula (about), usual format and day; platforms carry a weekly count; days off. Fields the
  // old Strategy screens use (share, rules, series…) stay as they are.
  if (req.method === 'POST' && url.pathname === '/api/strategy/edit') {
    if (!can('editor')) return json(403, {});
    const b = await body(req);
    const f = join(studio, 'strategy.json');
    const st = readJson(f, {});
    const str = (v, n) => String(v ?? '').trim().slice(0, n);
    if (b.rubric) {
      st.rubrics ||= [];
      let r = st.rubrics.find((x) => x.id === b.rubric.id);
      if (!r) {
        const name = str(b.rubric.name, 60);
        if (!name) return json(400, {});
        const id = (name.toLowerCase().replace(/[^a-zа-яё0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 30) || 'r') + '-' + Date.now().toString(36).slice(-3);
        r = {id, name, color: '#737373'};
        st.rubrics.push(r);
      }
      if (b.rubric.remove) st.rubrics = st.rubrics.filter((x) => x !== r);
      for (const [k, n] of [['name', 60], ['about', 200], ['format', 20], ['day', 20], ['look', 300]]) if (b.rubric[k] !== undefined) r[k] = str(b.rubric[k], n);
      if (Number.isFinite(b.rubric.share)) r.share = Math.max(0, Math.min(100, Math.round(b.rubric.share)));
      // Правила рубрики (кусок 15): the whole list at once, each {text, lock}.
      if (Array.isArray(b.rubric.rules)) r.rules = b.rubric.rules.map((x) => ({text: str(x?.text, 240), ...(x?.lock ? {lock: true} : {})})).filter((x) => x.text).slice(0, 30);
      // Референсы рубрики: a link or an uploaded file, what we take from it, how it will be ours.
      const ref = b.rubric.ref;
      if (ref) {
        r.refs ||= [];
        if (ref.add) {
          const url = str(ref.add.url, 500);
          if (!/^(https?:\/\/|\/media\?)/.test(url)) return json(400, {});
          r.refs.unshift({id: 'ref-' + Date.now().toString(36), url, name: str(ref.add.name, 120), file: !!ref.add.file, takes: [], at: new Date().toISOString().slice(0, 10)});
        } else {
          const x = r.refs.find((y) => y.id === ref.id);
          if (!x) return json(404, {});
          if (ref.remove) r.refs = r.refs.filter((y) => y !== x);
          if (Array.isArray(ref.takes)) x.takes = ref.takes.filter((t) => REF_TAKES.includes(t));
          for (const [k, n] of [['name', 120], ['note', 400], ['skip', 300]]) if (ref[k] !== undefined) x[k] = str(ref[k], n);
        }
        r.refs = r.refs.slice(0, 40);
      }
      if (/^#[0-9a-f]{6}$/i.test(b.rubric.color || '')) r.color = b.rubric.color;
      writeJson(f, st);
      log(me.name, `рубрика «${r.name}»${b.rubric.remove ? ' удалена' : ''}`);
      return json(200, {rubric: r});
    }
    if (b.platform) {
      const pl = (st.platforms || []).find((x) => x.id === b.platform.id);
      if (!pl) return json(404, {});
      if (Number.isFinite(b.platform.perWeek)) pl.perWeek = Math.max(0, Math.min(21, Math.round(b.platform.perWeek)));
      writeJson(f, st);
      return json(200, {platform: pl});
    }
    if (Array.isArray(b.daysOff)) {
      st.rhythm ||= {};
      st.rhythm.daysOff = b.daysOff.map(Number).filter((d) => d >= 1 && d <= 7);
      writeJson(f, st);
      return json(200, {});
    }
    return json(400, {});
  }
  // Память › Факты и цены (handbook/LEAN.md, кусок 9): facts.json, each fact with its source and
  // the date it was last confirmed; Claude checks releases against them.
  if (req.method === 'GET' && url.pathname === '/api/facts') return json(200, {facts: readJson(join(studio, 'facts.json'), {facts: []}).facts || []});
  if (req.method === 'POST' && url.pathname === '/api/facts/set') {
    if (!can('editor')) return json(403, {});
    const b = await body(req);
    const f = join(studio, 'facts.json');
    const d = readJson(f, {facts: []});
    d.facts ||= [];
    let x = d.facts.find((y) => y.id === b.id);
    if (b.remove) { d.facts = d.facts.filter((y) => y !== x); writeJson(f, d); return json(200, {}); }
    if (!x) { if (!String(b.text || '').trim()) return json(400, {}); x = {id: 'f-' + randomBytes(4).toString('hex')}; d.facts.push(x); }
    for (const [k, n] of [['text', 160], ['value', 120], ['source', 80]]) if (b[k] !== undefined) x[k] = String(b[k]).trim().slice(0, n);
    if (['price', 'date', 'people', 'other'].includes(b.kind)) x.kind = b.kind;
    x.at = new Date().toISOString().slice(0, 10); x.by = me.name;
    writeJson(f, d);
    log(me.name, `факт «${x.text}»: ${x.value || ''}`);
    return json(200, {fact: x});
  }
  // Память (handbook/LEAN.md, кусок 14): memory.json keeps the owner's spoken answers to the guiding
  // questions, the clients' questions and where memory came from; /api/memory is the overview.
  if (req.method === 'GET' && url.pathname === '/api/memory') {
    const m = readJson(join(studio, 'memory.json'), {});
    const st = readJson(join(studio, 'strategy.json'), {});
    const facts = readJson(join(studio, 'facts.json'), {facts: []}).facts || [];
    const old = facts.filter((x) => !x.at || Date.now() - new Date(x.at) > 30 * 864e5).length;
    const rules = (read(join(studio, 'PLAYBOOK.md')).match(/^\s*[-*] /gm) || []).length + (st.rubrics || []).reduce((n, r) => n + (r.rules || []).length, 0);
    return json(200, {answers: m.answers || [], questions: m.questions || [], sources: m.sources || [], brief: read(join(studio, 'brief.md')),
      facts: {n: facts.length, old, prices: facts.filter((x) => x.kind === 'price').slice(0, 4)}, voice: !!(st.voice?.about || (st.voice?.styles || []).length), rules,
      tokens: readJson(join(studio, 'design-system', 'tokens.json'), null), ds: existsSync(join(studio, 'design-system', 'index.html')),
      links: readJson(join(studio, 'settings.json'), {}).links || []});
  }
  if (req.method === 'POST' && url.pathname === '/api/memory/set') {
    if (!can('editor')) return json(403, {});
    const b = await body(req);
    const f = join(studio, 'memory.json');
    const m = readJson(f, {});
    const at = new Date().toISOString();
    const clip = (t, n) => String(t || '').trim().slice(0, n);
    if (b.answer && clip(b.answer.text, 4000)) {
      m.answers = (m.answers || []).filter((x) => x.q !== b.answer.q);
      m.answers.push({q: clip(b.answer.q, 40), question: clip(b.answer.question, 200), text: clip(b.answer.text, 4000), at, by: me.name});
    }
    if (b.question && clip(b.question.text, 300)) (m.questions ||= []).push({id: 'q-' + randomBytes(4).toString('hex'), text: clip(b.question.text, 300), source: clip(b.question.source, 80) || 'сказал ' + me.name, at: at.slice(0, 10)});
    if (b.removeQuestion) m.questions = (m.questions || []).filter((x) => x.id !== b.removeQuestion);
    if (b.source && clip(b.source.name, 200)) (m.sources ||= []).unshift({kind: clip(b.source.kind, 20), name: clip(b.source.name, 200), at});
    m.sources = (m.sources || []).slice(0, 40);
    writeJson(f, m);
    return json(200, m);
  }
  // A rubric's template (TEMPLATES.md): which of template/src/templates its reels are built by.
  if (req.method === 'POST' && url.pathname === '/api/strategy/template') {
    if (!can('editor')) return json(403, {});
    const b = await body(req);
    const f = join(studio, 'strategy.json');
    const st = readJson(f, {});
    const rub = (st.rubrics || []).find((x) => x.id === b.rubric);
    if (!rub || (b.template !== null && !templates().templates.some((x) => x.id === b.template))) return json(400, {});
    if (b.template) rub.template = b.template; else delete rub.template;
    writeJson(f, st);
    log(me.name, `шаблон рубрики «${rub.name}»: ${b.template || 'без шаблона'}`);
    return json(200, {rubric: rub});
  }
  if (req.method === 'POST' && url.pathname === '/api/plan/set') {
    if (!can('editor')) return json(403, {});
    const {key, at, rubric} = await body(req);
    if (!/^(reel|post):[\w-]{1,80}$/.test(key || '')) return json(400, {});
    const f = join(studio, 'plan.json');
    const plan = readJson(f, {});
    plan.at ||= {}; plan.rubric ||= {};
    if (at !== undefined) { if (at) plan.at[key] = String(at).slice(0, 25); else delete plan.at[key]; }
    if (rubric !== undefined) { if (rubric) plan.rubric[key] = String(rubric).slice(0, 60); else delete plan.rubric[key]; }
    writeJson(f, plan);
    followPlan(studio, key, {at, rubric});
    log(me.name, `поставил ${key} на ${at ?? '—'}`);
    return json(200, {});
  }
  // Units of content (web/items.mjs, handbook/LEAN.md): one item per format, by stage.
  if (req.method === 'GET' && url.pathname === '/api/items') {
    const {data, src} = syncItems(studio);
    const thumbs = {};
    for (const r of reels(p)) thumbs['reel:' + r.id] = r.thumb;
    for (const x of listPosts(studio, mediaUrl)) thumbs['post:' + x.id] = x.thumb;
    // What came out shows its real cover from Instagram (web/instagram.mjs saves every one).
    const igCover = new Map();
    for (const a of listAccounts(studio)) for (const m of a.media) if (m.thumb && existsSync(join(igDir(studio, a.account), m.thumb))) igCover.set(m.code, mediaUrl(join(igDir(studio, a.account), m.thumb)));
    const coverOf = (x) => (x.published || []).map((y) => igCover.get(shortcodeOf(y.url))).find(Boolean);
    const items = data.items.map((x) => ({...x, need: needOf(x, src), thumb: coverOf(x) || (x.ref ? thumbs[`${x.ref.kind}:${x.ref.id}`] || null : null)}));
    const rubrics = (readJson(join(studio, 'strategy.json'), {}).rubrics || []).map((r) => ({id: r.id, name: r.name, color: r.color, about: r.about || '', format: r.format || '', day: r.day || '', share: r.share || 0, template: r.template || null}));
    return json(200, {items, rubrics});
  }
  if (req.method === 'POST' && url.pathname === '/api/items/set') {
    if (!can('editor')) return json(403, {});
    const b = await body(req);
    const item = changeItem(studio, String(b.id || ''), b, {by: me.name});
    if (!item) return json(404, {});
    log(me.name, `выпуск «${item.title}»: ${Object.keys(b).filter((k) => k !== 'id').join(', ')}`);
    return json(200, {item});
  }
  if (req.method === 'POST' && url.pathname === '/api/items/delete') {
    if (!can('editor')) return json(403, {});
    const b = await body(req);
    const r = deleteItem(studio, String(b.id || ''), {by: me.name});
    if (!r) return json(404, {});
    log(me.name, `удалил выпуск «${r.title}»${r.trash ? ' (папка в корзине проекта на 30 дней)' : ''}`);
    return json(200, r);
  }
  if (req.method === 'POST' && url.pathname === '/api/items/new') {
    if (!can('editor')) return json(403, {});
    const b = await body(req);
    const made = createItems(studio, {formats: b.formats, title: b.title, rubric: b.rubric || null, at: b.at || null, idea: b.idea || null, by: me.name});
    if (!made.length) return json(400, {});
    log(me.name, `новые выпуски «${made[0].title}»: ${made.map((x) => x.format).join(', ')}`);
    return json(200, {items: made});
  }
  // Идеи (handbook/IDEAS.md): GET /api/ideas/bank, «Нет» with a reason and «Вернуть».
  if (req.method === 'GET' && url.pathname === '/api/ideas/bank') {
    syncItems(studio);
    return json(200, {bank: ideaBank(studio)});
  }
  if (req.method === 'POST' && url.pathname === '/api/ideas/drop') {
    if (!can('editor')) return json(403, {});
    const b = await body(req);
    const r = dropIdea(studio, String(b.id || ''), String(b.reason || '').trim(), {by: me.name});
    if (!r) return json(404, {});
    log(me.name, `отбросил идею «${r.title}»: ${b.reason || '—'}`);
    return json(200, r);
  }
  if (req.method === 'POST' && url.pathname === '/api/ideas/undrop') {
    if (!can('editor')) return json(403, {});
    const b = await body(req);
    if (!undropIdea(studio, String(b.title || ''))) return json(404, {});
    const {data} = syncItems(studio);
    log(me.name, `вернул идею «${b.title}»`);
    return json(200, {item: data.items.find((x) => x.ref?.kind === 'idea' && x.ref.id === b.title) || null});
  }
  // Референсы проекта (web/refs.mjs): a link or an uploaded file; the server fetches it.
  if (req.method === 'GET' && url.pathname === '/api/refs') {
    const data = loadRefs(studio);
    return json(200, {summary: data.summary || '', list: data.list.map((r) => refView(studio, r, mediaUrl))});
  }
  if (req.method === 'POST' && url.pathname === '/api/refs') {
    if (!can('editor')) return json(403, {});
    const b = await body(req);
    if (b.add) {
      const u = String(b.add.url || '');
      // An uploaded file comes as its /media link; only files inside the projects are taken.
      const file = /^\/media\?p=/.test(u) ? mediaPath(decodeURIComponent(u.slice(9))) : null;
      if (!file && !/^https?:\/\//.test(u)) return json(400, {error: 'нужна ссылка или файл'});
      const {ref} = addRef(studio, {url: file ? null : u, name: b.add.name || (file ? basename(file) : ''), rubric: b.add.rubric, by: me.name});
      prepRef(studio, ref.id, file ? {path: file} : {url: u});
      log(me.name, `добавил референс ${ref.name}`);
      return json(200, {ref});
    }
    const r = changeRef(studio, String(b.id || ''), b);
    if (!r) return json(404, {});
    return json(200, {ref: r});
  }
  // The reels style laid out in «Память › Дизайн» (web/dskit.mjs).
  if (req.method === 'GET' && url.pathname === '/api/ds/kit') {
    return json(200, {kit: readKit(join(studio, 'design-system'), `/ds/${p}/`)});
  }
  if (req.method === 'GET' && url.pathname === '/api/knowledge') {
    const ds = join(studio, 'design-system', 'index.html');
    return json(200, {brief: read(join(studio, 'brief.md')), playbook: read(join(studio, 'PLAYBOOK.md')),
      ds: existsSync(ds) ? {url: `/ds/${p}/index.html?t=${statSync(ds).mtimeMs}`, updated: statSync(ds).mtimeMs} : null});
  }
  // The design-system page and the files next to it, sandboxed: its scripts run, but
  // never as this site.
  if (req.method === 'GET' && dsPath) {
    const f = join(studio, 'design-system', decodeURIComponent(dsPath[2]));
    const real = mediaPath(f);
    // projects/<p> may be a link (on the Mac: to Documents): compare real paths on both sides.
    let dsRoot = join(studio, 'design-system');
    try { dsRoot = realpathSync(dsRoot); } catch {}
    if (!real || !real.startsWith(dsRoot + '/')) return res.writeHead(404).end();
    res.writeHead(200, {'content-type': TYPES[extname(real)] || 'application/octet-stream', 'content-security-policy': 'sandbox allow-scripts', 'cache-control': 'no-store'});
    return createReadStream(real).pipe(res);
  }
  if (req.method === 'GET' && url.pathname === '/api/reel') {
    const r = url.searchParams.get('reel');
    const dir = reelDir(p, r);
    if (!dir) return json(404, {});
    return json(200, {reel: reels(p).find((x) => x.id === r), versions: versions(p, r), readme: read(join(dir, 'README.md')),
      ready: readJson(join(dir, 'ready.json'), {}).v || null, scenes: readJson(join(dir, 'scenes.json'), null), script: readScript(dir), publish: readJson(join(dir, 'publish.json'), null), edits: readEdits(dir), template: readJson(join(dir, 'project', 'src', 'reel.json'), null),
      outbox: readJson(OUTBOX, []).filter((o) => o.project === p && o.reel === r && !o.cancelled).slice(-10),
      storage: {reclaimLatest: reclaimable(p, r, 'latest'), trash: inTrash(dir), packed: isPacked(dir)}, basedOn: readJson(join(dir, 'based-on.json'), null), cut: cutView(dir)});
  }
  // Нарезка (scripts/cut.mjs): the owner trims, moves, splits and deletes the clips of the rough cut;
  // the page saves the whole list, the agent applies it on «Применить нарезку».
  if (req.method === 'POST' && url.pathname === '/api/reel/cut') {
    if (!can('editor')) return json(403, {});
    const b = await body(req);
    const dir = reelDir(p, b.reel), cut = dir && readJson(join(dir, 'cut.json'), null);
    if (!cut) return json(404, {});
    if (!Array.isArray(b.clips) || !b.clips.length || b.clips.length > 600) return json(400, {});
    if (b.clips.some((c) => !(Number(c.in) >= 0 && Number(c.out) > Number(c.in)))) return json(400, {});
    // Revision: a save made over an older cut (another tab, the agent) is refused, not silently lost.
    const rev = Number(cut.rev) || 0;
    if (b.rev != null && Number(b.rev) !== rev) return json(409, {rev, clips: cut.clips});
    // In and out on the frame grid of the source (scripts/join.mjs): the player, «Собрать монтаж»
    // and the final join all cut the same frames.
    const clips = snapClips(b.clips.map((c) => ({in: Number(c.in), out: Number(c.out), ...(c.text ? {text: String(c.text).slice(0, 300)} : {}), ...(Number(c.jt) ? {jt: Number(c.jt)} : {})})), fpsOf(cut));
    writeJson(join(dir, 'cut.json'), {...cut, clips, rev: rev + 1, editedBy: me.name, editedAt: new Date().toISOString()});
    return json(200, {ok: true, rev: rev + 1, clips: clips.map((c) => ({in: c.in, out: c.out, jt: c.jt || 0}))});
  }
  // Takes of every line of the script found in the recording by its words (scripts/takes.mjs), and the
  // words themselves — for the panel under the track: other takes of a clip, words under the trim strip.
  if (req.method === 'GET' && url.pathname === '/api/reel/takes') {
    const dir = reelDir(p, url.searchParams.get('reel')), cut = dir && readJson(join(dir, 'cut.json'), null);
    if (!cut) return json(404, {});
    const vf = voiceFileOf(dir, cut), vo = voiceOf(vf || join(dir, cut.source || ''));
    return json(200, takesOf(dir, vo?.peaks) || {phrases: [], words: []});
  }
  // «Разложить на дубли»: a new recording into its first cut with no agent — the transcript with word
  // times if there is none yet (local Whisper), the takes of every line of the script, the last clean
  // take of each into cut.json. The owner then swaps takes and trims in the studio.
  if (req.method === 'POST' && url.pathname === '/api/reel/cut/auto') {
    if (!can('editor')) return json(403, {});
    const b = await body(req);
    const dir = reelDir(p, b.reel);
    if (!dir) return json(404, {});
    if (existsSync(join(dir, 'cut.json'))) return json(200, {state: 'done', step: 'нарезка уже есть'});
    const key = `${p}/${b.reel}`;
    if (AUTOCUT.get(key)?.state === 'run') return json(200, AUTOCUT.get(key));
    const job = {state: 'run', step: 'готовлю', at: Date.now()};
    AUTOCUT.set(key, job);
    const sh = (args, step) => new Promise((ok, no) => { job.step = step; const c = spawn(args[0], args.slice(1), {cwd: BOT, stdio: ['ignore', 'ignore', 'pipe']}); let err = ''; c.stderr.on('data', (d) => (err = (err + d).slice(-600))); c.on('close', (code) => (code ? no(new Error(`${step}: ${err.trim().split('\n').pop() || code}`)) : ok())); });
    (async () => {
      const source = footageOf(dir);
      if (!source) throw new Error('в «Материалах» нет видео съёмки');
      const wf = join(dir, 'sources', 'words.json'), vf = voiceFileOf(dir, {}) || join(dir, source);
      if (!existsSync(wf)) await sh(['node', 'scripts/transcribe.mjs', vf, '--out', wf], 'расшифровываю запись по словам');
      // The voice's loudness (web/preview.mjs) sharpens the takes' edges; made in the background — wait a little for it.
      job.step = 'ищу дубли каждой фразы';
      let vo = voiceOf(vf);
      for (let i = 0; i < 40 && !vo; i++) { await new Promise((r) => setTimeout(r, 1500)); vo = voiceOf(vf); }
      const {cut, missing} = firstCut(dir, {source, peaksFile: vo?.peaks});
      writeJson(join(dir, 'cut.json'), {...cut, rev: 1, editedBy: me.name, editedAt: new Date().toISOString()});
      Object.assign(job, {state: 'done', step: 'готово', clips: cut.clips.length, missing});
    })().catch((e) => Object.assign(job, {state: 'error', step: String(e.message || e).slice(0, 300)}));
    return json(200, job);
  }
  if (req.method === 'GET' && url.pathname === '/api/reel/cut/auto') {
    return json(200, AUTOCUT.get(`${p}/${url.searchParams.get('reel')}`) || {state: 'none'});
  }
  // The lavalier: an uploaded recording synced to the camera by their sound (scripts/micsync.mjs) — the offset,
  // the clocks' drift — written as sources/<name>-synced.wav on the camera's timeline; the voice becomes it.
  if (req.method === 'POST' && url.pathname === '/api/reel/mic') {
    if (!can('editor')) return json(403, {});
    const b = await body(req);
    const dir = reelDir(p, b.reel), cut = dir && readJson(join(dir, 'cut.json'), null);
    if (!cut?.source) return json(404, {});
    // The uploaded file (its absolute path from /api/upload) or one already in the reel (sources/…, a nudge).
    const src = /^sources\//.test(String(b.file || '')) ? resolve(dir, String(b.file)) : resolve(String(b.file || ''));
    if (!src.startsWith(join(dir, 'sources') + '/') || !existsSync(src) || !/\.(wav|m4a|mp3|aac|flac|aif|aiff|ogg|mp4|mov)$/i.test(src)) return json(400, {});
    const key = `${p}/${b.reel}`;
    if (MICSYNC.get(key)?.state === 'run') return json(200, MICSYNC.get(key));
    const job = {state: 'run', step: 'свожу с камерой по звуку', at: Date.now()};
    MICSYNC.set(key, job);
    const name = basename(src).replace(/\.[^.]+$/, '').replace(/-synced$/, ''), rel = `sources/${name}-synced.wav`;
    (async () => {
      const r = await micSync(join(dir, cut.source), src, join(dir, rel), {nudge: Number(b.nudge) || 0});
      // A lavalier at the mouth and a camera across the room sound different: one window may match weakly
      // (reel 22: 23 %) while the windows along the recording agree on the same offset. Those are the proof.
      if (r.score < 0.25 && (r.windows || 0) < 3) throw new Error(`не похоже на звук этой записи (совпадение ${Math.round(r.score * 100)} %) — тот ли файл?`);
      const now = readJson(join(dir, 'cut.json'), cut);
      writeJson(join(dir, 'cut.json'), {...now, voice: rel, mic: {from: `sources/${basename(src)}`, offset: r.offset, drift: r.drift, score: r.score, nudge: Number(b.nudge) || 0}, rev: (Number(now.rev) || 0) + 1, editedBy: me.name, editedAt: new Date().toISOString()});
      Object.assign(job, {state: 'done', step: 'готово', ...r});
    })().catch((e) => Object.assign(job, {state: 'error', step: String(e.message || e).slice(0, 300)}));
    return json(200, job);
  }
  if (req.method === 'GET' && url.pathname === '/api/reel/mic') {
    return json(200, MICSYNC.get(`${p}/${url.searchParams.get('reel')}`) || {state: 'none'});
  }
  // The voice of the cut: the camera's sound or the lavalier, and its gain — for the player and every join.
  if (req.method === 'POST' && url.pathname === '/api/reel/voice') {
    if (!can('editor')) return json(403, {});
    const b = await body(req);
    const dir = reelDir(p, b.reel), cut = dir && readJson(join(dir, 'cut.json'), null);
    if (!cut) return json(404, {});
    const rev = Number(cut.rev) || 0;
    if (b.rev != null && Number(b.rev) !== rev) return json(409, {rev});
    const next = {...cut};
    if (b.voice === 'camera') next.voice = 'camera';
    else if (typeof b.voice === 'string' && /^sources\/[^/]+\.wav$/.test(b.voice) && existsSync(join(dir, b.voice))) next.voice = b.voice;
    if (b.gainDb != null) next.gainDb = Math.max(-12, Math.min(18, Math.round(Number(b.gainDb) * 2) / 2)) || 0;
    writeJson(join(dir, 'cut.json'), {...next, rev: rev + 1, editedBy: me.name, editedAt: new Date().toISOString()});
    return json(200, {ok: true, rev: rev + 1});
  }
  // «Собрать монтаж»: the cut alone, without the agent and without a render — the clips joined
  // (scripts/cut.mjs cut, words), the graphics' times moved to it (scripts/layers.mjs place) and the
  // joined file made the next version as an mp4. Seconds, not minutes: the owner trims and checks as
  // often as needed; graphics, subtitles and the mask come later, once, from the agent.
  if (req.method === 'POST' && url.pathname === '/api/reel/montage') {
    if (!can('editor')) return json(403, {});
    const b = await body(req);
    const dir = reelDir(p, b.reel);
    if (!dir || !existsSync(join(dir, 'cut.json'))) return json(404, {});
    const key = `${p}/${b.reel}`;
    if (MONTAGE.get(key)?.state === 'run') return json(200, MONTAGE.get(key));
    const vs = versionDirs(dir), v = `v${(Number((vs.at(-1) || 'v0').slice(1)) || 0) + 1}`;
    const last = vs.length ? readdirSync(join(dir, 'versions', vs.at(-1))).find((f) => /-v\d+\.mp4$/.test(f)) : null;
    const base = last ? last.replace(/-v\d+\.mp4$/, '') : basename(dir).replace(/^\d+-/, '');
    const job = {state: 'run', v, step: 'готовлю', at: Date.now()};
    MONTAGE.set(key, job);
    const sh = (args, step) => new Promise((ok, no) => { job.step = step; const c = spawn(args[0], args.slice(1), {cwd: BOT, stdio: ['ignore', 'ignore', 'pipe']}); let err = ''; c.stderr.on('data', (d) => (err = (err + d).slice(-600))); c.on('close', (code) => (code ? no(new Error(`${step}: ${err.trim().split('\n').pop() || code}`)) : ok())); });
    // From the source's light copy (web/preview.mjs, already made for the player): 720p, a few seconds.
    // The full-quality join (scripts/cut.mjs cut → sources/cut.mov) is left to the graphics build.
    const cut = readJson(join(dir, 'cut.json'), {});
    const pv = previewOf(join(dir, cut.source || ''), {rotate: Number(cut.rotate) || 0});
    // All or nothing: the join goes to a temporary file first; only when it is whole are the
    // graphics moved (layers.mjs place) and the version folder made — a failure leaves no half state.
    const tmp = join(dir, `.montage-${v}.mp4`);
    (async () => {
      if (!pv?.video) throw new Error('лёгкая копия исходника ещё готовится — через минуту');
      // The same recipe as the final join (scripts/join.mjs): frames of the source, the lavalier
      // when there is one, 12 ms fades at the joints, gain and a limiter.
      await sh(['ffmpeg', ...joinArgs({reel: dir, cut, video: pv.video, out: tmp, draft: true})], 'склеиваю куски');
      if (existsSync(join(dir, 'graphics.json'))) await sh(['node', 'scripts/layers.mjs', dir, 'place'], 'переношу графику');
      const vdir = join(dir, 'versions', v);
      mkdirSync(vdir, {recursive: true});
      renameSync(tmp, join(vdir, `${base}-${v}.mp4`));
      writeJson(join(vdir, 'stage.json'), {stage: 'montage', by: me.name, at: new Date().toISOString(), rev: cut.rev || 0, ...(cut.voice ? {voice: cut.voice} : {}), ...(cut.gainDb ? {gainDb: cut.gainDb} : {}), clips: cut.clips.map((c) => ({in: c.in, out: c.out, ...(c.jt ? {jt: c.jt} : {})}))});
      Object.assign(job, {state: 'done', step: 'готово'});
    })().catch((e) => { try { rmSync(tmp, {force: true}); } catch {} Object.assign(job, {state: 'error', step: String(e.message || e).slice(0, 300)}); });
    return json(200, job);
  }
  if (req.method === 'GET' && url.pathname === '/api/reel/montage') {
    return json(200, MONTAGE.get(`${p}/${url.searchParams.get('reel')}`) || {state: 'none'});
  }
  // Правки по секундам (Д3): the list of notes for the next version, by voice or text, with a
  // point on the frame; «Собрать vN» hands the open ones to the reel chat (edits.json).
  // Names a version as a variant («RU», «EN», «короткая»), or clears the name.
  if (req.method === 'POST' && url.pathname === '/api/reel/variant') {
    if (!can('editor')) return json(403, {});
    const b = await body(req);
    const dir = reelDir(p, b.reel);
    if (!dir || !/^v\d+$/.test(b.v || '') || !existsSync(join(dir, 'versions', b.v))) return json(404, {});
    const label = String(b.label || '').trim().slice(0, 24);
    const f = join(dir, 'versions', b.v, 'variant.json');
    if (label) writeJson(f, {label, by: me.name, at: Date.now()}); else rmSync(f, {force: true});
    log(me.name, label ? `назвал ${b.v} ролика ${b.reel} вариантом «${label}»` : `снял метку варианта с ${b.v} ролика ${b.reel}`);
    return json(200, {ok: true});
  }
  // Which version goes to «Готово» (кусок 17): one is marked, the newest by default.
  // «Сделать по образцу» (web/copyreel.mjs): a new reel from this one, in the plan with its rubric.
  if (req.method === 'POST' && url.pathname === '/api/reel/copy') {
    if (!can('editor')) return json(403, {});
    const b = await body(req);
    if (!reelDir(p, b.reel) || !COPY_MODES.includes(b.mode)) return json(400, {});
    const made = copyReel(join(PROJECTS, p), b.reel, {mode: b.mode, root: BOT, by: me.name});
    const studioDir = join(PROJECTS, p);
    syncItems(studioDir);
    const data = loadItems(studioDir);
    const srcItem = data.items.find((x) => x.ref?.kind === 'reel' && x.ref.id === b.reel);
    const item = data.items.find((x) => x.ref?.kind === 'reel' && x.ref.id === made.id);
    if (item) {
      Object.assign(item, {title: made.title, rubric: srcItem?.rubric ?? item.rubric, basedOn: {reel: b.reel, mode: b.mode}});
      saveItems(studioDir, data);
      changeItem(studioDir, item.id, {stage: b.mode === 'lang' ? 'build' : b.mode === 'material' ? 'material' : 'idea'}, {by: me.name});
    }
    // Another language is a branch of the same chat: shared memory up to here, then its own talk.
    if (b.mode === 'lang') branchOff(p, b.reel, made.id, /-en$/.test(made.id) ? 'EN' : 'RU');
    log(me.name, `сделал рилс «${made.id}» по образцу «${b.reel}» (${b.mode})`);
    return json(200, made);
  }
  // ---------- cover generator (web/cover.mjs, issue #152): frame → text → design ----------
  if (url.pathname.startsWith('/api/cover')) {
    const post = req.method === 'POST';
    const b = post ? await body(req) : {};
    const r = post ? b.reel : url.searchParams.get('reel'), v = post ? b.v : url.searchParams.get('v');
    const dir = reelDir(p, r);
    if (!dir || !/^v\d+$/.test(v || '') || !existsSync(join(dir, 'versions', v))) return json(404, {});
    if (post && !can('editor')) return json(403, {});
    const studio = join(PROJECTS, p);
    const strat = readJson(join(studio, 'strategy.json'), {});
    const names = {...cover.RUBRIC_NAMES, ...Object.fromEntries((strat.rubrics || []).map((x) => [x.id, x.name]))};
    const rubricOf = (st) => st.rubric || loadItems(studio).items.find((x) => x.ref?.kind === 'reel' && x.ref.id === r)?.rubric || null;
    const cdir = join(dir, 'versions', v, 'cover');
    const stamp = (f) => (existsSync(f) ? `${mediaUrl(f)}&m=${Math.round(statSync(f).mtimeMs)}` : null);
    const view = () => {
      const st = cover.read(dir, v), rubric = rubricOf(st);
      return {v, rubric, rubricName: rubric ? names[rubric] || rubric : null, rubrics: Object.keys(cover.TEXT_FIELDS).filter((x) => x !== 'news').map((id) => ({id, name: names[id] || id})),
        frame: st.frame ? {...st.frame, url: stamp(join(cdir, st.frame.file))} : null, maskable: Boolean(cover.maskOf(dir, v)),
        source: cover.sourceOf(dir, v) ? {url: stamp(cover.sourceOf(dir, v)), clean: cover.isClean(dir, v)} : null,
        texts: cover.texts(dir, v), text: st.text || null, designs: (st.designs || []).map((d) => ({...d, url: stamp(join(cdir, d.file))})), chosen: st.chosen || null,
        cover: stamp(join(dir, 'versions', v, 'cover.png')), building: coverBuilds.has(r + v)};
    };
    if (!post && url.pathname === '/api/cover') return json(200, view());
    if (!post && url.pathname === '/api/cover/suggest') {
      try { return json(200, {suggest: cover.suggest(dir, v).map((x) => ({t: x.t, url: stamp(join(cdir, x.file))}))}); } catch (e) { return json(200, {suggest: [], error: e.message}); }
    }
    if (post && url.pathname === '/api/cover/frame') {
      try {
        const st = cover.takeFrame(dir, v, Number(b.t) || 0, b.by === 'auto' ? 'auto' : 'user');
        if (b.rubric && cover.TEXT_FIELDS[b.rubric]) cover.save(dir, v, {...st, rubric: b.rubric});
        const rubric = b.rubric || rubricOf(st) || 'useful';
        log(me.name, `кадр ${st.frame.t} с — для обложки ${v} ролика ${r}`);
        return json(200, {...view(), note: cover.agentNote(dir, v, st, rubric, String(b.prompt || '').slice(0, 600))});
      } catch (e) { return json(500, {error: e.message}); }
    }
    if (post && url.pathname === '/api/cover/build') {
      const rubric = cover.TEXT_FIELDS[b.rubric] ? b.rubric : rubricOf(cover.read(dir, v)) || 'useful';
      const t = b.text || {};
      const text = {t1: String(t.t1 || '').slice(0, 60), t2: String(t.t2 || '').slice(0, 60), zone: String(t.zone || '').slice(0, 12), zoneAlt: String(t.zoneAlt || '').slice(0, 12), right: String(t.right || '').slice(0, 40), caption: String(t.caption || '').slice(0, 140), place: String(t.place || '').slice(0, 60),
        items: Array.isArray(t.items) ? t.items.map((x) => String(x).slice(0, 24)).slice(0, 4) : []};
      if (coverBuilds.has(r + v)) return json(409, {error: 'обложка уже собирается'});
      coverBuilds.add(r + v);
      try {
        await cover.build(dir, v, {text, rubric}, {cache: join(DATA, 'cover-cache')});
        return json(200, view());
      } catch (e) { return json(500, {error: e.message}); } finally { coverBuilds.delete(r + v); }
    }
    if (post && url.pathname === '/api/cover/pick') {
      try { cover.choose(dir, v, String(b.id || '')); log(me.name, `обложка ${v} ролика ${r}: ${b.id}`); return json(200, view()); } catch (e) { return json(400, {error: e.message}); }
    }
    return json(404, {});
  }
  if (req.method === 'POST' && url.pathname === '/api/reel/ready') {
    if (!can('editor')) return json(403, {});
    const b = await body(req);
    const dir = reelDir(p, b.reel);
    if (!dir || !/^v\d+$/.test(b.v || '') || !existsSync(join(dir, 'versions', b.v))) return json(404, {});
    writeJson(join(dir, 'ready.json'), {v: b.v, by: me.name, at: Date.now()});
    log(me.name, `${b.v} ролика ${b.reel} идёт в «Готово»`);
    return json(200, {ready: b.v});
  }
  // «Написать текст» on an idea: the studio makes the reel folder itself (no agent turn for that), writes the idea
  // into its README and links the item, so the page opens «Сценарий» at once and Claude only writes the text.
  if (req.method === 'POST' && url.pathname === '/api/reel/start') {
    if (!can('editor')) return json(403, {});
    const b = await body(req);
    const item = loadItems(studio).items.find((x) => x.id === String(b.item || ''));
    if (!item || item.format !== 'reel') return json(404, {});
    if (item.ref?.kind === 'reel' && reelDir(p, item.ref.id)) return json(200, {id: item.ref.id, existed: true});
    const RU = {а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya'};
    const slug = [...item.title.toLowerCase()].map((c) => RU[c] ?? c).join('').replace(/[^a-z0-9]+/g, '-').split('-').filter(Boolean).slice(0, 4).join('-').slice(0, 40) || 'reel';
    changeItem(studio, item.id, {take: true, starting: true}, {by: me.name});
    const run = spawnSync(process.execPath, [join(BOT, 'scripts', 'new-reel.mjs'), slug], {cwd: BOT, env: {...process.env, REELS_STUDIO: studio}, encoding: 'utf8'});
    const dir = String(run.stdout || '').trim().split('\n').pop();
    if (run.status !== 0 || !dir || !existsSync(dir)) return json(500, {error: 'Папка рилса не создалась'});
    const id = basename(dir), idea = item.idea || {};
    writeFileSync(join(dir, 'README.md'), [`# ${id.slice(0, 2)} «${item.title}»`, '', 'Status: in work', '', '## Идея', idea.about || item.title,
      ...(idea.hook ? ['', `Крючок: ${idea.hook}`] : []), ...((idea.flow || []).length ? ['', 'Ход:', ...idea.flow.map((l, i) => `${i + 1}. ${l}`)] : []), ''].join('\n'));
    // The empty script keeps the release on «Идея» until its text and look are approved (items.mjs).
    writeFileSync(join(dir, 'script.json'), JSON.stringify({blocks: []}));
    syncItems(studio);
    log(me.name, `завёл рилс ${id} из идеи «${item.title}»`);
    return json(200, {id});
  }
  // «Сценарий» by meaning blocks (web/script.mjs): order, approve, take a variant, approve a step, undo.
  if (req.method === 'POST' && url.pathname === '/api/reel/script') {
    if (!can('editor')) return json(403, {});
    const b = await body(req);
    const dir = reelDir(p, b.reel);
    if (!dir) return json(404, {});
    const s = changeScript(dir, b, me.name);
    if (!s) return json(400, {});
    log(me.name, `сценарий ${b.reel}: ${b.op}${b.step ? ' ' + b.step : ''}`);
    return json(200, {script: s});
  }
  if (req.method === 'POST' && url.pathname === '/api/reel/edits') {
    if (!can('editor')) return json(403, {});
    const b = await body(req);
    const dir = reelDir(p, b.reel);
    if (!dir) return json(404, {});
    const list = changeEdits(dir, b, me.name);
    if (!list) return json(400, {});
    return json(200, {edits: list});
  }
  // «Как увидят» (NX7): which platform views someone has looked at before publishing (publish.json → seen).
  if (req.method === 'POST' && url.pathname === '/api/reel/seen') {
    if (!can('editor')) return json(403, {});
    const b = await body(req);
    const dir = reelDir(p, b.reel);
    if (!dir || typeof b.key !== 'string') return json(404, {});
    const f = join(dir, 'publish.json');
    const pub = readJson(f, {});
    pub.seen = {...pub.seen, [b.key.slice(0, 80)]: {by: me.name, at: Date.now()}};
    writeJson(f, pub);
    return json(200, {seen: pub.seen});
  }
  // Голосовой ввод in a chat box (browsers without live dictation): the recording becomes text and goes.
  if (req.method === 'POST' && url.pathname === '/api/voice') {
    if (!can('editor')) return json(403, {});
    const chunks = [];
    let size = 0;
    for await (const c of req) { size += c.length; if (size > 25 * 1024 * 1024) return json(413, {}); chunks.push(c); }
    mkdirSync(join(DATA, 'voice'), {recursive: true});
    const f = join(DATA, 'voice', `${Date.now()}-${randomBytes(3).toString('hex')}.${/mp4|aac/.test(req.headers['content-type'] || '') ? 'm4a' : 'webm'}`);
    writeFileSync(f, Buffer.concat(chunks));
    const text = await transcribe(f, 'ru').catch(() => null);
    rmSync(f, {force: true});
    return json(200, {text: text || ''});
  }
  // A spoken note: saved next to the reel's materials and turned into text by the bot's local Whisper.
  if (req.method === 'POST' && url.pathname === '/api/reel/voice') {
    if (!can('editor')) return json(403, {});
    const dir = reelDir(p, url.searchParams.get('reel'));
    if (!dir) return json(404, {});
    const chunks = [];
    let size = 0;
    for await (const c of req) { size += c.length; if (size > 20 * 1024 * 1024) return json(413, {}); chunks.push(c); }
    mkdirSync(join(dir, 'sources'), {recursive: true});
    const f = join(dir, 'sources', `voice-${Date.now()}.${/mp4|aac/.test(req.headers['content-type'] || '') ? 'm4a' : 'webm'}`);
    writeFileSync(f, Buffer.concat(chunks));
    const text = await transcribe(f, 'ru').catch(() => null);
    return json(200, {text: text || '', file: basename(f)});
  }
  // ---------- posts (web/posts.mjs) ----------
  if (req.method === 'GET' && url.pathname === '/api/post') {
    const id = url.searchParams.get('post');
    const dir = postDir(studio, id);
    if (!dir) return json(404, {});
    const ls = (d) => (existsSync(d) ? readdirSync(d).filter((f) => statSync(join(d, f)).isFile()).map((f) => ({name: f, url: mediaUrl(join(d, f)), size: statSync(join(d, f)).size})) : []);
    return json(200, {id, post: readPost(dir), sources: ls(join(dir, 'sources')), images: ls(join(dir, 'images')), imagesEn: ls(join(dir, 'images', 'en')),
      base: mediaUrl(dir).replace(/%2F?$/, ''), templates: TEMPLATES, summary: listPosts(studio, mediaUrl).find((x) => x.id === id),
      outbox: readJson(OUTBOX, []).filter((o) => o.project === p && o.post === id && !o.cancelled).slice(-10)});
  }
  if (req.method === 'POST' && url.pathname === '/api/post/new') {
    if (!can('editor')) return json(403, {});
    const {kind, title} = await body(req);
    const id = newPost(studio, {kind, title, by: me.name});
    log(me.name, `начал пост ${id}`);
    return json(200, {id});
  }
  // Fields the page edits by hand: chosen text, slide texts and order, captions, kind.
  if (req.method === 'POST' && url.pathname === '/api/post/save') {
    if (!can('editor')) return json(403, {});
    const {post: id, patch} = await body(req);
    const dir = postDir(studio, id);
    if (!dir || !patch || typeof patch !== 'object') return json(400, {});
    const cur = readPost(dir);
    for (const k of ['kind', 'title', 'chosen', 'texts', 'slides', 'slidesEn', 'slideCount', 'captions', 'after', 'photos', 'published', 'seen']) if (k in patch) cur[k] = patch[k];
    savePost(dir, cur);
    return json(200, {post: cur});
  }
  if (req.method === 'POST' && url.pathname === '/api/post/photo') {
    if (!can('editor')) return json(403, {});
    const {post: id, file, crop, bright} = await body(req);
    const dir = postDir(studio, id);
    const src = dir && mediaPath(join(dir, 'sources', basename(file || '')));
    if (!src) return json(404, {});
    try {
      const out = processPhoto(dir, src, {crop, bright: !!bright});
      const cur = readPost(dir);
      cur.photos = (cur.photos || []).map((x) => ({...x, chosen: false})).filter((x) => x.file !== basename(src));
      cur.photos.unshift({file: basename(src), crop, bright: !!bright, out: relative(dir, out), chosen: true});
      savePost(dir, cur);
      return json(200, {post: cur, url: mediaUrl(out)});
    } catch (e) { return json(500, {error: e.message}); }
  }
  if (req.method === 'POST' && url.pathname === '/api/post/slides') {
    if (!can('editor')) return json(403, {});
    const {post: id, lang} = await body(req);
    const dir = postDir(studio, id);
    if (!dir) return json(404, {});
    try {
      const files = await renderSlides(dir, studio, BOT, lang === 'en' ? 'en' : 'ru');
      log(me.name, `собрал слайды поста ${id}`);
      return json(200, {files: files.map((f) => mediaUrl(f))});
    } catch (e) { return json(500, {error: e.message}); }
  }
  // Publishing = a package (video, cover, caption) the bot sends to Telegram at the chosen time
  // (bot/outbox.mjs); the person then posts it from the phone.
  if (req.method === 'POST' && url.pathname === '/api/publish') {
    if (!can('editor')) return json(403, {});
    const {reel, post, at, caption, platform, lang, version: wantV} = await body(req);
    const when = Date.parse(at);
    if (!Number.isFinite(when)) return json(400, {error: 'нет времени'});
    let files, version = '', what = reel;
    if (post) {
      const pdir = postDir(studio, post);
      files = pdir ? postFiles(pdir, lang) : [];
      what = post;
      if (!pdir) return json(404, {});
    } else {
      const dir = reelDir(p, reel);
      // The version the owner picked (a reel may have RU and EN variants), its master when built.
      const all = dir ? versions(p, reel) : [];
      const cur = all.find((v) => v.v === wantV) || all[0];
      if (!cur) return json(400, {error: 'нет версии'});
      // Telegram takes at most 50 MB from a bot: a bigger master stays on the page («Скачать мастер»).
      const pick = (k) => cur.files.filter((f) => f.kind === k && f.size < 49e6).sort((a, b) => b.size - a.size)[0]?.name;
      files = [pick('master') || pick('copy'), pick('cover')].filter(Boolean).map((f) => join(dir, 'versions', cur.v, f));
      version = cur.v;
    }
    const items = readJson(OUTBOX, []);
    const item = {id: randomBytes(6).toString('hex'), project: p, reel: what, post: post || undefined, version, at: when, platform: String(platform || '').slice(0, 60),
      caption: String(caption || '').slice(0, 4000), files, by: me.name, person: me.id, created: Date.now()};
    items.push(item);
    writeJson(OUTBOX, items.slice(-200));
    log(me.name, `запланировал выкладку ${what} на ${new Date(when).toISOString()}`);
    return json(200, item);
  }
  // A direct link to a reel's file, for sending to someone without an account (web/dllink.mjs).
  if (req.method === 'POST' && url.pathname === '/api/reel/link') {
    if (!can('editor')) return json(403, {});
    const {reel} = await body(req);
    const v = versionDirs(reelDir(p, reel) || '').at(-1);
    const best = v && bestVideo(join(reelDir(p, reel), 'versions', v));
    const rel = best && projectPath(PROJECTS, best);
    if (!rel) return json(404, {});
    const {token, expires} = signLink(KEY, rel);
    return json(200, {path: linkPath(token, best), expires});
  }
  if (req.method === 'POST' && url.pathname === '/api/publish/cancel') {
    if (!can('editor')) return json(403, {});
    const {id} = await body(req);
    const items = readJson(OUTBOX, []);
    const it = items.find((o) => o.id === id && o.project === p && !o.sent);
    if (!it) return json(404, {});
    it.cancelled = Date.now();
    writeJson(OUTBOX, items);
    log(me.name, `отменил выкладку ${it.reel}`);
    return json(200, {});
  }
  if (req.method === 'GET' && url.pathname === '/api/chat') {
    const k = url.searchParams.get('key');
    if (!chatKey(k)) return json(400, {});
    const busy = !!jobOf(p, k);
    const br = chatMeta(p, k).branch;
    const fam = family(p, k);
    return json(200, {messages: history(p, k), busy, status: busy ? chatMeta(p, k).status || '' : '', branches: fam.length > 1 ? fam : null,
      shared: br ? {label: fam.find((b) => b.key === br.from)?.label || '', messages: history(p, br.from).slice(0, br.upto).filter((m) => m.kind !== 'offer' && m.kind !== 'offer-done')} : null});
  }
  if (req.method === 'POST' && url.pathname === '/api/chat') {
    if (!can('editor')) return json(403, {});
    const {key: k, text, shown} = await body(req);
    if (!chatKey(k) || !text?.trim()) return json(400, {});
    // A reel held by another computer is worked on there: Claude does not start on it here.
    if (!heldHere(p, k)) return json(409, {heldBy: sync.holderOf(reelDir(p, k)), error: `Этот выпуск сейчас на ${sync.holderOf(reelDir(p, k))?.name}. Заберите его сюда, чтобы работать здесь.`});
    // Claude is still on this chat: the message waits and goes as the next turn (startTurn).
    const running = jobOf(p, k);
    if (running) {
      const how = running.add(`(from ${me.name}, written while you were working: a correction or addition — take it into account now)\n${text}`);
      record(p, k, {from: 'me', kind: 'text', text: shown || text, by: me.name, queued: true});
      log(me.name, `дописал в чат «${k}», пока Claude работал: ${(shown || text).slice(0, 80)}`);
      return json(202, {queued: how});
    }
    if (full()) return json(429, {max: MAX_JOBS});
    // «↩ Вернуть как было» on the script stage returns what the text was before this turn.
    const rdir = !k.startsWith('_') && !k.startsWith('new-') && !k.startsWith('post-') && reelDir(p, k);
    if (rdir) scriptSnapshot(rdir);
    record(p, k, {from: 'me', kind: 'text', text: shown || text, by: me.name});
    log(me.name, `написал в чат «${k}»: ${(shown || text).slice(0, 80)}`);
    res.writeHead(200, {'content-type': 'text/event-stream', 'cache-control': 'no-store'});
    const send = (ev) => { if (!res.writableEnded) res.write(`data: ${JSON.stringify(ev)}\n\n`); };
    // The turn goes on if the page is closed; the history keeps what it sent.
    const job = startTurn(p, k, `(from ${me.name})\n${text}`, send);
    job.child.on('close', () => setTimeout(() => res.end(), 50));
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/stop') {
    if (!can('editor')) return json(403, {});
    const {key: k} = await body(req).catch(() => ({}));
    // A key stops that chat's turn; without one (older pages) every turn in the project stops.
    for (const j of jobs) if (j.p === p && (!k || j.key === k)) { j.stopped = true; try { process.kill(-j.child.pid, 'SIGTERM'); } catch {} }
    log(me.name, `остановил задачу${k ? ` в «${k}»` : ''}`);
    return json(200, {});
  }
  // «Повторить» / «Не надо» under an offer from the other branch: the card closes for everyone.
  if (req.method === 'POST' && url.pathname === '/api/chat/offer') {
    if (!can('editor')) return json(403, {});
    const {key: k, id, answer} = await body(req);
    if (!chatKey(k) || typeof id !== 'string' || !history(p, k).some((m) => m.kind === 'offer' && m.id === id)) return json(400, {});
    record(p, k, {from: 'me', kind: 'offer-done', id, answer: answer === 'yes' ? 'yes' : 'no', by: me.name});
    return json(200, {});
  }
  if (req.method === 'POST' && url.pathname === '/api/chat/reset') {
    if (!can('editor')) return json(403, {});
    const {key: k} = await body(req);
    if (!chatKey(k) || jobOf(p, k)) return json(400, {});
    // A new chat keeps its place in the pair (the RU · EN switch), not the talk.
    const {label, branches, branch} = chatMeta(p, k);
    for (const ext of ['jsonl', 'json']) rmSync(chatFile(p, k, ext), {force: true});
    if (branches || branch) setChatMeta(p, k, {label, branches, branch: branch && {...branch, upto: 0}});
    return json(200, {});
  }
  // A source from this computer's disk, no upload (only when the browser is on it): macOS's file
  // window, then an APFS clone into the same place an upload goes — instant, takes no extra space.
  if (req.method === 'POST' && url.pathname === '/api/pick') {
    if (!can('editor') || !isLocalReq(req)) return json(403, {});
    const reel = url.searchParams.get('reel');
    const rdir = (reel && reelDir(p, reel)) || postDir(studio, url.searchParams.get('post'));
    const dir = rdir ? join(rdir, 'sources') : join(studio, 'inbox', new Date().toISOString().slice(0, 10));
    const files = [];
    for (const src of await chooseFiles(rdir ? 'Исходники — в материалы' : 'Файлы для студии')) {
      if (!existsSync(src) || !statSync(src).isFile()) continue;
      mkdirSync(dir, {recursive: true});
      const path = uniquePath(dir, rdir ? cleanName(src) : `web-${Date.now()}-${cleanName(src)}`);
      // cp -c clones (Node's FICLONE copies in full on macOS); another disk — a plain copy.
      try { if (spawnSync('cp', ['-c', src, path]).status !== 0) copyFileSync(src, path); } catch (e) { return json(500, {error: `${basename(src)}: ${e.code === 'ENOSPC' ? 'на диске нет места' : e.message}`, files}); }
      mkdirSync(join(studio, 'inbox'), {recursive: true});
      appendFileSync(join(studio, 'inbox', 'history.md'), `- ${new Date().toISOString()} (web, ${me.name}${rdir ? `, reel ${reel}` : ''}, from disk ${src}) ${path}\n`);
      log(me.name, `взял с диска ${basename(path)}${rdir ? ` в рилс ${reel}` : ''}`);
      files.push({path, name: basename(path), url: mediaUrl(path), size: statSync(path).size});
    }
    return json(200, {files});
  }
  // Raw upload: the body is the file, ?name= its name. With ?reel= it goes to that reel's
  // materials (sources/), otherwise to the project's inbox, as in the bot.
  if (req.method === 'POST' && url.pathname === '/api/upload') {
    if (!can('editor')) return json(403, {});
    const reel = url.searchParams.get('reel');
    const pdir = postDir(studio, url.searchParams.get('post'));
    const rdir = (reel && reelDir(p, reel)) || pdir;
    const dir = rdir ? join(rdir, 'sources') : join(studio, 'inbox', new Date().toISOString().slice(0, 10));
    mkdirSync(dir, {recursive: true});
    // Big files come in parts (Cloudflare takes ≤100 MB per request): part i of n, one uid per file.
    const parts = Number(url.searchParams.get('parts') || 1), part = Number(url.searchParams.get('part') || 0), uid = url.searchParams.get('uid') || '';
    if (parts > 1 && (!/^[a-z0-9]{8,40}$/.test(uid) || !(part >= 0 && part < parts) || parts > 400)) return json(400, {});
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    let buf = Buffer.concat(chunks);
    if (parts > 1) {
      const tmp = join(dir, `.upload-${uid}`);
      if (part === 0) writeFileSync(tmp, buf); else if (existsSync(tmp)) appendFileSync(tmp, buf); else return json(409, {});
      if (part < parts - 1) return json(200, {part});
      buf = /\.zip$/i.test(url.searchParams.get('name') || '') ? readFileSync(tmp) : null;
    }
    const path = uniquePath(dir, rdir ? cleanName(url.searchParams.get('name')) : `web-${Date.now()}-${cleanName(url.searchParams.get('name'))}`);
    if (parts > 1) renameSync(join(dir, `.upload-${uid}`), path); else writeFileSync(path, buf);
    // A Telegram export (.zip): Claude can't unpack it, so the posts (posts.md) and photos go next to it.
    let digest = null;
    if (/\.zip$/i.test(path)) {
      let d = null;
      try { d = telegramDigest(buf); } catch {}
      if (d) {
        const out = path.replace(/\.zip$/i, '-telegram');
        mkdirSync(join(out, 'photos'), {recursive: true});
        for (const ph of d.photos) { const data = ph.read(); if (data && !ph.path.includes('..')) writeFileSync(join(out, 'photos', basename(ph.path)), data); }
        writeFileSync(join(out, 'posts.md'), d.md);
        digest = {path: join(out, 'posts.md'), name: d.name || '', count: d.count, photos: d.photos.length};
      }
    }
    mkdirSync(join(studio, 'inbox'), {recursive: true});
    appendFileSync(join(studio, 'inbox', 'history.md'), `- ${new Date().toISOString()} (web, ${me.name}${rdir ? `, reel ${reel}` : ''}) ${path}\n`);
    log(me.name, `загрузил ${basename(path)}${rdir ? ` в рилс ${reel}` : ''}`);
    return json(200, {path, name: basename(path), url: mediaUrl(path), digest});
  }
  // Inbox → variants (Д2): an author's material becomes a post whose chat writes 2–3 variants.
  if (req.method === 'POST' && url.pathname === '/api/authors/variants') {
    if (!can('editor')) return json(403, {});
    const {id: eid, skip} = await body(req);
    const byId = new Map();
    for (const line of read(join(studio, 'inbox', 'authors.jsonl')).split('\n')) { try { const e = JSON.parse(line); byId.set(e.id, {...byId.get(e.id), ...e}); } catch {} }
    const e = byId.get(eid);
    if (!e) return json(404, {});
    const mark = (fields) => appendFileSync(join(studio, 'inbox', 'authors.jsonl'), JSON.stringify({id: eid, ...fields}) + '\n');
    if (skip) { mark({status: 'skip'}); return json(200, {}); }
    if (e.post && postDir(studio, e.post)) return json(200, {id: e.post, existed: true});
    const photos = (e.items || []).filter((i) => i.kind === 'photo' && i.path && existsSync(join(studio, i.path)));
    const pid = newPost(studio, {kind: photos.length ? 'photo' : 'text', title: (e.note || `От ${e.who || 'участника'}`).slice(0, 80), by: me.name});
    const dir = postDir(studio, pid);
    for (const i of photos) copyFileSync(join(studio, i.path), join(dir, 'sources', basename(i.path)));
    mark({status: 'used', post: pid});
    log(me.name, `сделал пост ${pid} из материала ${e.who || ''}`);
    return json(200, {id: pid, photos: photos.length});
  }
  // Задания людям (Д2): the editor's side of the mini app's tasks (projects/<p>/host/tasks.json).
  if (url.pathname === '/api/tasks') {
    if (!can('editor')) return json(403, {});
    const f = join(studio, 'host', 'tasks.json');
    const t = readJson(f, {tasks: []});
    if (req.method === 'GET') return json(200, {tasks: t.tasks || [], week: t.week, due: t.due, people: access().people.map((x) => ({id: x.id, name: x.name, role: x.role, onCamera: !!x.onCamera}))});
    const b = await body(req);
    const x = (t.tasks || []).find((y) => y.id === b.id);
    if (b.action === 'add' && b.title?.trim() && b.text?.trim()) {
      mkdirSync(join(studio, 'host'), {recursive: true});
      delete t.seeded;
      t.tasks = [...(t.tasks || []), {id: randomBytes(9).toString('base64url'), status: 'todo', title: b.title.trim().slice(0, 120), text: b.text.trim().slice(0, 2000),
        seconds: Math.min(90, Math.max(5, Number(b.seconds) || 20)), place: String(b.place || '').slice(0, 80), lang: b.lang === 'en' ? 'en' : 'ru', to: b.to || null, kind: 'shoot_self', by: me.name, created: Date.now()}];
    } else if (b.action === 'redo' && x) { x.status = 'redo'; x.note = String(b.note || '').slice(0, 300); }
    else if (b.action === 'remove' && x) t.tasks = t.tasks.filter((y) => y !== x);
    else return json(400, {});
    writeJson(f, t);
    log(me.name, `задания людям: ${b.action} ${b.title || x?.title || ''}`);
    return json(200, {tasks: t.tasks});
  }
  // What authors sent through the bot (bot/author.mjs): one line per update, merged by id.
  if (req.method === 'GET' && url.pathname === '/api/authors') {
    const byId = new Map();
    for (const line of read(join(studio, 'inbox', 'authors.jsonl')).split('\n')) {
      try { const e = JSON.parse(line); byId.set(e.id, {...byId.get(e.id), ...e}); } catch {}
    }
    const list = [...byId.values()].sort((x, y) => y.at - x.at).slice(0, 100)
      .map((e) => ({...e, items: (e.items || []).map((i) => ({...i, url: i.path ? mediaUrl(join(studio, i.path)) : null}))}));
    return json(200, {authors: list});
  }
  if (req.method === 'GET' && url.pathname === '/api/files') {
    const reel = url.searchParams.get('reel');
    if (reel) {
      const dir = reelDir(p, reel);
      if (!dir) return json(404, {});
      // Where each file lies: this Mac, the Bank, or both; a file moved off to the Bank is listed without a url.
      const st = readJson(join(dir, 'storage.json'), {}), sources = listFiles(join(dir, 'sources'));
      for (const f of sources) f.place = st.bank && f.at <= st.bank.at ? 'both' : 'mac';
      const away = (st.offloaded?.files || []).filter((x) => x.startsWith('sources/') && !existsSync(join(dir, x)))
        .map((x) => ({name: x.slice(8), kind: /\.(mp4|mov|webm|m4v)$/i.test(x) ? 'video' : /\.(png|jpe?g|webp|gif|heic)$/i.test(x) ? 'image' : 'file', place: 'bank', url: null}));
      return json(200, {sources: [...sources, ...away], results: listFiles(join(dir, 'versions'))});
    }
    return json(200, {inbox: listFiles(join(studio, 'inbox')).filter((f) => f.name !== 'history.md')});
  }
  // «Всё Отснятое»: the videos and photos of every reel of the project, newest first; «взять» clones one into this reel.
  if (req.method === 'GET' && url.pathname === '/api/footage') {
    const all = reels(p).flatMap((r) => listFiles(join(studio, 'reels', r.id, 'sources')).filter((f) => ['video', 'image'].includes(f.kind)).map((f) => ({...f, reel: r.id, title: r.title})));
    return json(200, {files: all.sort((a, b) => b.at - a.at).slice(0, 400), total: all.length});
  }
  if (req.method === 'POST' && url.pathname === '/api/footage/take') {
    if (!can('editor')) return json(403, {});
    const {reel, from, name} = await body(req);
    const dir = reelDir(p, reel), src = reelDir(p, from);
    const f = src && existsSync(join(src, 'sources')) && mediaPath(join(src, 'sources', name || ''));
    if (!dir || !f || !f.startsWith(realpathSync(join(src, 'sources')) + '/')) return json(404, {});
    mkdirSync(join(dir, 'sources'), {recursive: true});
    const to = uniquePath(join(dir, 'sources'), cleanName(f));
    // cp -c clones on this disk: the footage in two reels takes the space of one.
    try { if (spawnSync('cp', ['-c', f, to]).status !== 0) copyFileSync(f, to); } catch (e) { return json(500, {error: e.code === 'ENOSPC' ? 'на диске нет места' : e.message}); }
    log(me.name, `взял ${basename(to)} из рилса ${from} в рилс ${reel}`);
    return json(200, {name: basename(to), url: mediaUrl(to)});
  }
  if (req.method === 'POST' && url.pathname === '/api/files/delete') {
    if (!can('editor')) return json(403, {});
    const {reel, name} = await body(req);
    const dir = reelDir(p, reel);
    const f = dir && mediaPath(join(dir, 'sources', name || ''));
    // mediaPath gives the real path; the project may be a link (My Gudauri → Документы/…/студия).
    if (!f || !f.startsWith(realpathSync(join(dir, 'sources')) + '/')) return json(404, {});
    rmSync(f);
    log(me.name, `удалил материал ${basename(f)} из рилса ${reel}`);
    return json(200, {});
  }
  if (req.method === 'GET' && url.pathname === '/api/storage') {
    const dl = disks();
    const list = reels(p).map((r) => {
      const dir = join(studio, 'reels', r.id);
      const job = BANKJOBS.get(`${p}/${r.id}`);
      return {id: r.id, title: r.title, num: r.num, versions: dirSize(join(dir, 'versions')), sources: dirSize(join(dir, 'sources')) + dirSize(join(dir, 'project')),
        reclaim: reclaimable(p, r.id), reclaimLatest: reclaimable(p, r.id, 'latest'), trash: inTrash(dir), packed: isPacked(dir),
        updated: r.updated, thumb: r.thumb, bank: bankState(dir, dl), job: job && (!job.end || Date.now() - job.end < 60e3) ? job : null};
    }).sort((a, b) => b.versions + b.sources - a.versions - a.sources);
    return json(200, {reels: list, inbox: dirSize(join(studio, 'inbox')), total: dirSize(realpathSync(studio)), reclaim: list.reduce((n, r) => n + r.reclaim, 0), trash: list.reduce((n, r) => n + r.trash, 0), policy: policy(), cloud: cloudConfig() ? {bytes: cloudBytes(studio)} : null,
      disks: dl.map(({name, total, free, mac, bank}) => ({name, total, free, mac: !!mac, bank: !!bank}))});
  }
  // A disk becomes the Bank: a marker file at its root (bot/disks.mjs).
  if (req.method === 'POST' && url.pathname === '/api/disks/bank') {
    if (!can('owner')) return json(403, {});
    const {name} = await body(req);
    const d = disks().find((x) => x.name === name && !x.mac);
    if (!d) return json(404, {});
    if (bankOf(disks()) && !d.bank) return json(409, {error: 'Банк уже есть — другой диск'});
    try { makeBank(d.path); } catch (e) { return json(500, {error: `Не получилось записать на диск: ${e.message}`}); }
    log(me.name, `сделал диск «${name}» Банком`);
    return json(200, {});
  }
  // «На Банк», «Убрать с Мака», «Вернуть с Банка»; «На Банк» без рилса — все, у которых нет свежей копии.
  if (req.method === 'POST' && url.pathname === '/api/bank') {
    if (!can('owner')) return json(403, {});
    const {reel, action} = await body(req);
    if (!['copy', 'offload', 'back'].includes(action)) return json(400, {});
    const dl = disks();
    if (!bankOf(dl)) return json(409, {error: 'Подключи Банк'});
    const busyNow = (r) => { const j = BANKJOBS.get(`${p}/${r}`); return j && !j.end; };
    if (!reel && action === 'copy') {
      const todo = reels(p).map((r) => r.id).filter((r) => { const b = bankState(join(studio, 'reels', r), dl); return !busyNow(r) && heldHere(p, r) && (!b.copied || b.changed); });
      for (const r of todo) bankRun(p, r, 'copy', me.name);
      return json(202, {queued: todo.length});
    }
    if (!reelDir(p, reel)) return json(404, {});
    if (busyNow(reel)) return json(409, {error: 'С этим рилсом уже идёт копирование'});
    if (action === 'offload' && !heldHere(p, reel)) return json(409, {error: 'Рилс сейчас на другом компьютере'});
    bankRun(p, reel, action, me.name);
    return json(202, {queued: 1});
  }
  if (req.method === 'POST' && url.pathname === '/api/policy') {
    if (!can('owner')) return json(403, {});
    const b = await body(req);
    const next = {...policy()};
    for (const k of ['keepPrevious', 'archiveOlder', 'finalOnly']) if (typeof b[k] === 'boolean') next[k] = b[k];
    if (Number.isInteger(b.packAfterDays) && b.packAfterDays >= 0 && b.packAfterDays <= 365) next.packAfterDays = b.packAfterDays;
    writeJson(POLICY, next);
    log(me.name, 'поменял правила хранения');
    return json(200, next);
  }
  if (req.method === 'POST' && url.pathname === '/api/reel/restore') {
    if (!can('owner')) return json(403, {});
    const {reel} = await body(req);
    const dir = reelDir(p, reel);
    if (!dir) return json(404, {});
    try { await fetchBack(dir); } catch (e) { return json(502, {error: `Облако не ответило: ${e.message}`}); }
    const n = storageRestore(dir);
    log(me.name, `вернул из корзины ${n} файл(а) рилса «${reel}»`);
    return json(200, {restored: n});
  }
  if (req.method === 'POST' && url.pathname === '/api/free') {
    if (!can('owner')) return json(403, {});
    const {reel, mode} = await body(req);
    const list = reel ? [reel] : reels(p).map((r) => r.id);
    let freed = 0;
    for (const r of list) if (!jobOf(p, r)) freed += retain(p, r, reel && mode === 'latest' ? 'latest' : 'rules');
    log(me.name, `освободил место${reel ? ` в «${reel}»` : ''}: ${Math.round(freed / 1e6)} МБ`);
    return json(200, {freed});
  }
  // ---------- team (D1–D3): editors manage people; owner flag and owners only by an owner ----------
  if (req.method === 'GET' && url.pathname === '/api/access') {
    if (!can('editor')) return json(403, {});
    const a = access();
    const tg = telegramSessions(a);
    return json(200, {
      people: peopleOf(a, p).map(({pw, ...x}) => ({...x, hasPassword: !!pw?.hash, editorNow: isEditor(x),
        devices: a.sessions.filter((s) => s.person === x.id).map((s) => ({id: s.id, device: s.device, created: s.created, seen: s.seen, mine: s.id === me.sid})),
        bot: x.isOwner ? tg.find((t) => t.owner) || null : x.telegram ? {username: x.telegram.username, seen: x.telegram.seen || x.added} : null})),
      invites: a.invites.filter((x) => x.expires > Date.now()).map((x) => ({...x, link: inviteLinks(x)})),
      bot: botUsername(), me: me.id,
      // Only the owner sees the bot's owner link, and only while the bot has no owner yet.
      ownerLink: me.isOwner && botUsername() && process.env.OWNER_CODE && !readJson(join(BOT, 'data', 'state.json'), {}).ownerId ? `https://t.me/${botUsername()}?start=${startOf(process.env.OWNER_CODE)}` : null,
      log: read(LOG).split('\n').filter(Boolean).slice(-40).map((l) => JSON.parse(l)).reverse(),
    });
  }
  if (req.method === 'POST' && url.pathname === '/api/access') {
    if (!can('editor')) return json(403, {});
    const b = await body(req);
    const a = access();
    const target = a.people.find((y) => y.id === b.id);
    const mayTouch = (x) => x && x.id !== me.id && (!x.isOwner || me.isOwner);
    if (b.action === 'invite' && b.name?.trim() && ['editor', 'member'].includes(b.role)) {
      const inv = {code: id(), pin: newPin(a), name: b.name.trim().slice(0, 60), note: String(b.note || '').slice(0, 80), ...personFields(b), expires: Date.now() + 7 * 864e5, claimed: []};
      inv.telegram = !!botUsername();
      inv.web = inv.role === 'editor' || b.web === true || !inv.telegram;
      a.invites.push(inv);
      log(me.name, `пригласил ${inv.name} (${inv.role === 'editor' ? 'редактор' : 'участник'}${inv.web ? ', бот + веб' : ', бот'})`);
      saveAccess(a);
      return json(200, {invite: {...inv, link: inviteLinks(inv)}});
    }
    // A fresh sign-in link for someone already in the team (new phone, lost sign-in).
    if (b.action === 'relink' && target && (mayTouch(target) || target.id === me.id)) {
      const inv = {code: id(), pin: newPin(a), name: target.name, person: target.id, role: target.role, expires: Date.now() + 7 * 864e5, claimed: [], telegram: !!botUsername(), web: isEditor(target) || target.web === true};
      a.invites.push(inv);
      saveAccess(a);
      return json(200, {invite: {...inv, link: inviteLinks(inv)}});
    }
    if (b.action === 'cancel') a.invites = a.invites.filter((x) => x.code !== b.code);
    if (b.action === 'update' && target && (mayTouch(target) || (target.id === me.id && !('isOwner' in b)))) {
      if (['editor', 'member'].includes(b.role) && !(target.isOwner && b.role === 'member')) target.role = b.role;
      if ('onCamera' in b) target.onCamera = !!b.onCamera;
      if ('selfBuild' in b) target.selfBuild = !!b.selfBuild;
      if ('web' in b) target.web = !!b.web;
      if ('deputyUntil' in b) target.deputyUntil = /^\d{4}-\d{2}-\d{2}$/.test(b.deputyUntil || '') ? b.deputyUntil : null;
      if (Array.isArray(b.groups)) target.groups = b.groups.map((g) => String(g).slice(0, 40)).filter(Boolean).slice(0, 12);
      if ('isOwner' in b && me.isOwner && target.role === 'editor') target.isOwner = !!b.isOwner;
      if (!target.web && !isEditor(target)) a.sessions = a.sessions.filter((s) => s.person !== target.id);
      log(me.name, `поменял доступ: ${target.name}`);
    }
    if (b.action === 'remove' && mayTouch(target)) {
      a.people = a.people.filter((y) => y !== target); a.sessions = a.sessions.filter((s) => s.person !== target.id); a.invites = a.invites.filter((i) => i.person !== target.id);
      log(me.name, `убрал ${target.name}`);
    }
    if (b.action === 'end-telegram' && mayTouch(target) && target.telegram) { log(me.name, `отключил бот у ${target.name}`); delete target.telegram; }
    if (b.action === 'end') { const s0 = a.sessions.find((s) => s.id === b.session); const owner = s0 && a.people.find((x) => x.id === s0.person); if (s0 && s0.id !== me.sid && (owner?.id === me.id || mayTouch(owner))) a.sessions = a.sessions.filter((s) => s !== s0); }
    if (b.action === 'end-others') a.sessions = a.sessions.filter((s) => s.person !== me.id || s.id === me.sid);
    saveAccess(a);
    return json(200, {});
  }
  if (req.method === 'GET' && url.pathname === '/media') {
    const f = mediaPath(url.searchParams.get('p') || '');
    if (f && !isEditor(me) && !f.includes('/inbox/')) return res.writeHead(403).end();
    if (!f) return res.writeHead(404).end();
    if (url.searchParams.has('dl')) log(me.name, `скачал ${basename(f)}`);
    // A preview link carries its file's time (&m=), so the browser may keep it.
    const keep = url.searchParams.has('m') ? {'cache-control': 'private, max-age=604800, immutable'} : {};
    return sendFile(req, res, f, url.searchParams.has('dl') ? {'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(basename(f))}`} : keep);
  }
  res.writeHead(404).end();
}).listen(PORT, '127.0.0.1', () => {
  console.log(`reels web on 127.0.0.1:${PORT}${SYNC ? ` as ${NAME} (${NODE})` : ''}`);
  openOnBoot();
});

// On this computer's start the studio opens its address with ?device=<node>: this browser then
// opens this computer's studio (relay/worker.js keeps the choice in a cookie). Once per boot.
function openOnBoot() {
  const base = process.env.STUDIO_URL || relayBase();
  if (!SYNC || !base || process.env.DEVICE_OPEN === '0' || process.platform !== 'darwin') return;
  const stamp = join(DATA, 'device-opened.txt');
  const boot = Date.now() - uptime() * 1000;
  if (Number(read(stamp)) > boot) return;
  writeFileSync(stamp, String(Date.now()));
  spawn('open', [`${base}/?device=${encodeURIComponent(NODE)}`], {stdio: 'ignore', detached: true}).unref();
}
