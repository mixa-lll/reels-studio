// Units of content (handbook/LEAN.md): every reel, post, carousel or Telegram text is one
// item of one format that goes idea → material → build → ready → published. The list lives
// in projects/<p>/items.json and points at the reel and post folders, which stay as they are:
// the bot and the agent keep using them, ideas.md and plan.json. syncItems() reads those
// sources, adds what is new and moves each item's stage forward when the files say so.
import {existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, utimesSync, writeFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {listPosts} from './posts.mjs';
import {logEvent} from './events.mjs';

export const STAGES = ['idea', 'material', 'build', 'ready', 'published'];
export const FORMATS = ['reel', 'post', 'carousel', 'telegram', 'story'];
const POST_FORMAT = {photo: 'post', carousel: 'carousel', text: 'telegram'};
const SECTION = {'In work': 'work', 'In review': 'review', Done: 'done', Published: 'published'};
const IDEA_SECTIONS = /^(Owner's ideas|My ideas)$/;

const read = (f) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
const readJson = (f, fallback) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return fallback; } };
const writeJson = (f, v) => { writeFileSync(`${f}.tmp`, JSON.stringify(v, null, 2)); renameSync(`${f}.tmp`, f); };
const rank = (s) => STAGES.indexOf(s);
export const newId = (prefix = 'i') => `${prefix}-${randomBytes(4).toString('hex')}`;

/** ideas.md: «## Section» then «### Title» entries with Format:/Hook:/Plot: lines. */
export function parseIdeas(studio) {
  const out = [];
  let section = '', cur = null;
  for (const line of read(join(studio, 'ideas.md')).split('\n')) {
    const h2 = /^## (.+)/.exec(line);
    if (h2) { section = h2[1].trim(); cur = null; continue; }
    const h3 = /^### (.+)/.exec(line);
    if (h3) { cur = {section, title: h3[1].trim(), lines: []}; out.push(cur); continue; }
    if (cur) cur.lines.push(line);
  }
  return out;
}
const field = (idea, name) => idea.lines.find((l) => l.startsWith(name + ':'))?.slice(name.length + 1).trim() || '';
const reelNumber = (s) => /^(\d{1,3})\b/.exec(s)?.[1]?.padStart(2, '0');

/** A pitch's format from its «Format:» line; reels unless it says otherwise. */
export function guessFormat(text) {
  const t = String(text).toLowerCase();
  if (/карусел|carousel/.test(t)) return 'carousel';
  if (/телеграм|telegram/.test(t)) return 'telegram';
  if (/истори|stor(y|ies)/.test(t)) return 'story';
  if (/\bпост|фото-пост|photo post/.test(t)) return 'post';
  return 'reel';
}

/** What the reel and post folders and ideas.md say, without the web's thumbs. */
export function readSources(studio) {
  const ideas = parseIdeas(studio);
  const status = {};
  for (const i of ideas) { const n = reelNumber(i.title); if (n && SECTION[i.section]) status[n] = SECTION[i.section]; }
  const root = join(studio, 'reels');
  const reels = (existsSync(root) ? readdirSync(root) : []).filter((r) => /^[\w-]{1,80}$/.test(r) && statSync(join(root, r)).isDirectory()).map((r) => {
    const dir = join(root, r);
    const vd = join(dir, 'versions');
    const versions = existsSync(vd) ? readdirSync(vd).filter((v) => /^v\d+$/.test(v)).length : 0;
    const title = (/^#\s*(.+)/m.exec(read(join(dir, 'README.md')))?.[1] || r).replace(/^\d+[\s—–-]*/, '').replace(/[«»]/g, '').replace(/\s*\(.*\)\s*$/, '').trim();
    const scenes = readJson(join(dir, 'scenes.json'), []);
    // script.json without an approved «Вид»: the reel is still on «Идея» (text and look are its steps).
    const script = readJson(join(dir, 'script.json'), null);
    return {id: r, title, status: status[reelNumber(r)] || 'none', versions, need: Array.isArray(scenes) ? scenes : [], writing: !!script && !script.look?.ok};
  });
  const posts = listPosts(studio, () => null).map((x) => {
    const post = readJson(join(studio, 'posts', x.id, 'post.json'), {});
    const sources = existsSync(join(studio, 'posts', x.id, 'sources')) ? readdirSync(join(studio, 'posts', x.id, 'sources')).length : 0;
    return {...x, sources, hasPhotos: (post.photos || []).length > 0};
  });
  const pitches = ideas.filter((i) => IDEA_SECTIONS.test(i.section));
  return {reels, posts, pitches, plan: readJson(join(studio, 'plan.json'), {})};
}

/** The stage the files show; null when they say nothing (a bare idea). */
export function derivedStage(item, src) {
  const ref = item.ref;
  if (ref?.kind === 'reel') {
    const r = src.reels.find((x) => x.id === ref.id);
    if (!r) return null;
    if (r.status === 'published') return 'published';
    if (r.status === 'done') return 'ready';
    return r.versions ? 'build' : r.writing ? null : 'material';
  }
  if (ref?.kind === 'post') {
    const x = src.posts.find((y) => y.id === ref.id);
    if (!x) return null;
    if (x.stage === 'done') return 'published';
    if (x.stage === 'publish') return 'ready';
    if (x.kind === 'photo' && !x.sources && !x.hasPhotos) return 'material';
    return 'build';
  }
  return null;
}

/** The checklist «что снять»: the reel's scenes with what they need, else the item's own. */
export function needOf(item, src) {
  if (item.ref?.kind === 'reel') {
    const r = src.reels.find((x) => x.id === item.ref.id);
    const list = (r?.need || []).filter((s) => s.need).map((s) => ({text: s.need, have: s.have || '', done: s.status === 'готово', scene: s.name || ''}));
    if (list.length) return list;
  }
  return item.need || [];
}

export const itemsFile = (studio) => join(studio, 'items.json');
export const loadItems = (studio) => readJson(itemsFile(studio), {v: 1, items: []});
export const saveItems = (studio, data) => writeJson(itemsFile(studio), data);

/**
 * Brings items.json up to date with the folders: an item per reel and post, Claude's pitches
 * as proposals, stages moved forward. Returns {data, changed, added}; writes unless dry.
 * The first run keeps a copy of plan.json as plan.json.bak.
 */
export function syncItems(studio, {dry = false, now = Date.now()} = {}) {
  const first = !existsSync(itemsFile(studio));
  const data = loadItems(studio);
  data.items ||= [];
  const src = readSources(studio);
  const at = src.plan.at || {}, rubric = src.plan.rubric || {};
  let changed = first;
  const added = [];
  const byRef = (kind, id) => data.items.find((x) => x.ref?.kind === kind && x.ref.id === id);
  const add = (item) => { data.items.push(item); added.push(item); changed = true; };

  for (const r of src.reels) {
    if (byRef('reel', r.id)) continue;
    // A reel started from an idea in the last hours becomes that idea's folder.
    const waiting = data.items.filter((x) => x.starting && now - x.starting < 6 * 3600e3 && x.format === 'reel' && x.ref?.kind !== 'reel').sort((a, b) => b.starting - a.starting)[0];
    if (waiting) { waiting.ref = {kind: 'reel', id: r.id}; delete waiting.starting; delete waiting.proposed; changed = true; continue; }
    add({id: newId(), format: 'reel', title: r.title, stage: 'idea', rubric: rubric['reel:' + r.id] || null, at: at['reel:' + r.id] || null, ref: {kind: 'reel', id: r.id}, created: now});
  }
  for (const x of src.posts) {
    if (byRef('post', x.id)) continue;
    const key = 'post:' + x.id;
    add({id: newId(), format: POST_FORMAT[x.kind] || 'post', title: x.title, stage: 'idea', rubric: rubric[key] || x.rubric || null,
      at: at[key] || (x.at ? new Date(x.at).toISOString().slice(0, 16) : null), ref: {kind: 'post', id: x.id}, created: now});
  }
  // Claude's and the owner's pitches in ideas.md: proposals without a date until someone takes them.
  const titles = new Set(src.pitches.map((i) => i.title));
  // «Расписать идеи»: Claude adds Date: and Rubric: lines to its pitches; they fill a proposal
  // until someone sets its own date or rubric.
  const pitchAt = (i) => (/^\d{4}-\d\d-\d\d(T\d\d:\d\d)?$/.test(field(i, 'Date')) ? field(i, 'Date') : null);
  for (const i of src.pitches) {
    const had = byRef('idea', i.title);
    if (had) {
      if (had.proposed && !had.batch && field(i, 'Batch')) { had.batch = field(i, 'Batch'); changed = true; }
      if (had.proposed && had.idea && !had.idea.src && field(i, 'Source')) { had.idea.src = field(i, 'Source'); changed = true; }
      if (had.proposed && had.idea && !had.idea.similar && field(i, 'Similar')) { had.idea.similar = field(i, 'Similar'); changed = true; }
      if (had.proposed && !had.at && pitchAt(i)) { had.at = pitchAt(i); changed = true; }
      if (had.proposed && !had.rubric && field(i, 'Rubric')) { had.rubric = field(i, 'Rubric'); changed = true; }
      if (had.proposed && had.idea && !had.idea.why && field(i, 'Why')) { had.idea.why = field(i, 'Why'); changed = true; }
      continue;
    }
    add({id: newId(), format: guessFormat(field(i, 'Format')), title: i.title.replace(/^\p{Extended_Pictographic}️?\s*/u, ''), stage: 'idea', rubric: field(i, 'Rubric') || null, at: pitchAt(i),
      ref: {kind: 'idea', id: i.title}, proposed: true, by: i.section === "Owner's ideas" ? 'owner' : 'Claude',
      // «Накидать» (web/index.html, vIdeas): a batch of pitches carries Batch:, Source: and Similar: lines.
      ...(field(i, 'Batch') ? {batch: field(i, 'Batch')} : {}),
      idea: {about: field(i, 'Plot'), hook: field(i, 'Hook').replace(/^[«"]|[»"]$/g, ''), flow: [],
        ...(field(i, 'Why') ? {why: field(i, 'Why')} : {}), ...(field(i, 'Source') ? {src: field(i, 'Source')} : {}), ...(field(i, 'Similar') ? {similar: field(i, 'Similar')} : {})}, created: now});
  }
  // A pitch that left ideas.md before anyone took it (made into a reel, cancelled) goes away.
  const before = data.items.length;
  data.items = data.items.filter((x) => !(x.proposed && x.ref?.kind === 'idea' && !titles.has(x.ref.id)));
  if (data.items.length !== before) changed = true;

  for (const item of data.items) {
    const d = derivedStage(item, src);
    const gone = item.ref?.kind === 'reel' ? !src.reels.some((x) => x.id === item.ref.id) : item.ref?.kind === 'post' && d === null;
    if (!!item.missing !== gone) { if (gone) item.missing = true; else delete item.missing; changed = true; }
    if (!d) continue;
    // «Вернуть в сборку» holds until a new version appears.
    if (item.hold) {
      const r = item.ref.kind === 'reel' ? src.reels.find((x) => x.id === item.ref.id) : null;
      if (r && r.versions > item.hold.versions) { delete item.hold; changed = true; } else continue;
    }
    if (rank(d) > rank(item.stage)) {
      if (!dry && !first) logEvent(studio, {type: 'stage', item: item.id, from: item.stage, to: d, by: 'files'}, now);
      item.stage = d; item.stageAt = now; changed = true;
    }
  }
  if (changed && !dry) {
    if (first && existsSync(join(studio, 'plan.json')) && !existsSync(join(studio, 'plan.json.bak'))) writeFileSync(join(studio, 'plan.json.bak'), read(join(studio, 'plan.json')));
    saveItems(studio, data);
    // The first run brings the whole history in: that is not news.
    if (!first) for (const x of added) if (!x.proposed) logEvent(studio, {type: 'new', item: x.id, format: x.format, by: 'files'}, now);
  }
  return {data, changed, added, src};
}

/** The plan.json key of an item that has a folder: the bot and the agent still read plan.json. */
export const planKey = (item) => (item.ref?.kind === 'reel' || item.ref?.kind === 'post' ? `${item.ref.kind}:${item.ref.id}` : null);

/**
 * Applies the fields a person may change. A stage set back by hand is held until the files
 * move past it (a new version of the reel). Returns the item or null.
 */
export function changeItem(studio, id, b, {by, now = Date.now()} = {}) {
  const data = loadItems(studio);
  const item = data.items.find((x) => x.id === id);
  if (!item) return null;
  if (typeof b.title === 'string' && b.title.trim()) item.title = b.title.trim().slice(0, 140);
  if (b.format !== undefined && FORMATS.includes(b.format) && !item.ref?.kind?.match(/reel|post/)) item.format = b.format;
  if (b.rubric !== undefined) item.rubric = b.rubric ? String(b.rubric).slice(0, 60) : null;
  // Выходы (STRATEGY.md «Выходы по аккаунтам»): the item on each account, [{platform, at}].
  // item.at stays the first of them, so everything that reads one date keeps working.
  if (Array.isArray(b.out)) {
    const seen = new Set();
    item.out = b.out.map((o) => ({platform: String(o?.platform || '').slice(0, 40), at: o?.at ? String(o.at).slice(0, 16) : null}))
      .filter((o) => o.platform && /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(o.at || '') && !seen.has(o.platform) && seen.add(o.platform)).slice(0, 10);
    if (!item.out.length) delete item.out;
    item.at = item.out ? item.out.map((o) => o.at).sort()[0] : null;
  } else if (b.at !== undefined) {
    const next = b.at ? String(b.at).slice(0, 25) : null;
    // A new date for the whole item moves every account's date by the same number of days.
    if (!next) delete item.out;
    else if (item.out?.length && item.at) {
      const shift = Date.parse(next.slice(0, 10)) - Date.parse(item.at.slice(0, 10));
      item.out = item.out.map((o) => ({...o, at: new Date(Date.parse(o.at.slice(0, 10)) + shift).toISOString().slice(0, 10) + o.at.slice(10)}));
    }
    item.at = next;
  }
  // Twins: the same release in another language, with its own folder; the Plan draws them as one.
  // `twin` is the other item's id (both get one shared id) or null to unlink this one.
  if (b.twin !== undefined) {
    const old = item.twin;
    const other = b.twin ? data.items.find((x) => x.id === String(b.twin) && x !== item) : null;
    if (other) { const t = other.twin || item.twin || newId('t'); other.twin = t; item.twin = t; }
    else if (!b.twin) delete item.twin;
    // A twin left alone is no twin.
    if (old && old !== item.twin) { const left = data.items.filter((x) => x.twin === old); if (left.length === 1) delete left[0].twin; }
  }
  if (b.group !== undefined) item.group = b.group ? String(b.group).slice(0, 40) : undefined;
  if (Array.isArray(b.platforms)) item.platforms = b.platforms.map(String).slice(0, 10);
  if (b.idea && typeof b.idea === 'object') item.idea = {...item.idea, ...ideaFields(b.idea, item.idea || {})};
  if (Array.isArray(b.need) && item.ref?.kind !== 'reel') item.need = b.need.map((n) => ({text: String(n.text || '').slice(0, 200), have: String(n.have || '').slice(0, 200), done: !!n.done})).slice(0, 30);
  if (b.take) { delete item.proposed; item.takenBy = by; }
  // «Вернуть» right after «Взять» in a batch: still only an idea, so it can be a proposal again.
  if (b.untake && item.ref?.kind === 'idea' && item.stage === 'idea' && !item.at) { item.proposed = true; delete item.takenBy; }
  // Where it came out (web/instagram.mjs links a post to its item): [{account, url, at}], one per link.
  if (b.publish?.url && /^https:\/\/(www\.)?instagram\.com\//.test(b.publish.url)) {
    const pub = {account: String(b.publish.account || '').replace(/^@/, '').slice(0, 40), url: String(b.publish.url).slice(0, 200), at: b.publish.at ? String(b.publish.at).slice(0, 30) : null};
    item.published = [...(item.published || []).filter((x) => x.url !== pub.url), pub];
    if (b.stage === undefined) b = {...b, stage: 'published'};
  }
  if (typeof b.unpublish === 'string') item.published = (item.published || []).filter((x) => x.url !== b.unpublish);
  if (b.starting) item.starting = now;
  // Links an idea to the post folder made for it (reels link themselves in syncItems).
  if (b.link?.kind === 'post' && /^[\w-]{1,80}$/.test(b.link.id || '') && existsSync(join(studio, 'posts', b.link.id))) {
    // A sync may have added the fresh folder on its own a moment ago: that copy goes.
    data.items = data.items.filter((x) => !(x !== item && x.ref?.kind === 'post' && x.ref.id === b.link.id && now - (x.created || 0) < 5 * 60e3));
    if (!data.items.some((x) => x.ref?.kind === 'post' && x.ref.id === b.link.id)) { item.ref = {kind: 'post', id: b.link.id}; delete item.proposed; }
  }
  if (b.stage !== undefined && STAGES.includes(b.stage) && b.stage !== item.stage) {
    logEvent(studio, {type: 'stage', item: item.id, from: item.stage, to: b.stage, by}, now);
    if (rank(b.stage) < rank(item.stage) && item.ref?.kind === 'reel') {
      const vd = join(studio, 'reels', item.ref.id, 'versions');
      item.hold = {stage: b.stage, versions: existsSync(vd) ? readdirSync(vd).filter((v) => /^v\d+$/.test(v)).length : 0};
    }
    item.stage = b.stage; item.stageAt = now;
  }
  item.updated = now; item.updatedBy = by;
  saveItems(studio, data);
  mirrorPlan(studio, item);
  return item;
}

/**
 * The idea card's fields (the open idea, web/index.html vItem): what a person may write.
 * Claude writes the same shape straight into items.json.
 * hooks: crochet variants [{text, why}], hookAt: the chosen one; shoot: [{text, done}];
 * facts: [{text, ok}] — ok false = still to check; why, src (where it came from), similar.
 */
function ideaFields(v, old) {
  const s = (x, n) => String(x ?? '').slice(0, n);
  const out = {
    about: s(v.about ?? old.about, 2000), hook: s(v.hook ?? old.hook, 300),
    flow: (Array.isArray(v.flow) ? v.flow : old.flow || []).map((x) => s(x, 300)).slice(0, 12),
  };
  if (Array.isArray(v.hooks)) out.hooks = v.hooks.map((h) => ({text: s(h?.text ?? h, 300), why: s(h?.why, 200)})).filter((h) => h.text).slice(0, 8);
  if (Array.isArray(v.shoot)) out.shoot = v.shoot.map((x) => ({text: s(x?.text ?? x, 300), done: !!x?.done})).filter((x) => x.text).slice(0, 20);
  if (Array.isArray(v.facts)) out.facts = v.facts.map((x) => ({text: s(x?.text ?? x, 300), ok: !!x?.ok})).filter((x) => x.text).slice(0, 20);
  for (const [k, n] of [['why', 400], ['src', 300], ['similar', 300]]) if (v[k] !== undefined) out[k] = s(v[k], n);
  return out;
}

// ---------- ideas.md: a pitch moved between sections ----------

/** ideas.md as sections of lines, so one «### Title» block can move without touching the rest. */
function splitIdeas(text) {
  const head = [], sections = [];
  for (const line of text.split('\n')) {
    const h2 = /^## (.+)/.exec(line);
    if (h2) { sections.push({name: h2[1].trim(), line, blocks: [], pre: []}); continue; }
    const cur = sections.at(-1);
    if (!cur) { head.push(line); continue; }
    if (/^### /.test(line)) { cur.blocks.push({title: line.slice(4).trim(), lines: [line]}); continue; }
    if (cur.blocks.length) cur.blocks.at(-1).lines.push(line); else cur.pre.push(line);
  }
  return {head, sections};
}
const joinIdeas = ({head, sections}) => [...head, ...sections.flatMap((x) => [x.line, ...x.pre, ...x.blocks.flatMap((b) => b.lines)])].join('\n');

/**
 * Moves the pitch «### title» from one of `from` sections to the section `to` (made at the end
 * if missing). A reason becomes a «Reason:» line; moving back drops it. Returns false if absent.
 */
export function moveIdea(studio, title, {from, to, reason}) {
  const f = join(studio, 'ideas.md');
  const doc = splitIdeas(read(f));
  let block = null;
  for (const sec of doc.sections.filter((x) => from.test(x.name))) {
    const i = sec.blocks.findIndex((b) => b.title === title);
    if (i >= 0) { [block] = sec.blocks.splice(i, 1); break; }
  }
  if (!block) return false;
  // Trailing blank lines stay with the section they were in; the block keeps one.
  while (block.lines.length > 1 && !block.lines.at(-1).trim()) block.lines.pop();
  block.lines = block.lines.filter((l) => !/^Reason:/.test(l));
  if (reason) block.lines.push(`Reason: ${String(reason).slice(0, 200)}`);
  block.lines.push('');
  let dest = doc.sections.find((x) => x.name === to);
  if (!dest) { dest = {name: to, line: `## ${to}`, blocks: [], pre: ['']}; doc.sections.push(dest); }
  dest.blocks.unshift(block);
  writeFileSync(f, joinIdeas(doc));
  return true;
}

/** «Нет» in a batch: the pitch goes to Cancelled with the reason, the proposal goes away. */
export function dropIdea(studio, id, reason, {by, now = Date.now()} = {}) {
  const data = loadItems(studio);
  const item = data.items.find((x) => x.id === id);
  if (!item || item.ref?.kind !== 'idea') return null;
  if (!moveIdea(studio, item.ref.id, {from: IDEA_SECTIONS, to: 'Cancelled', reason: reason || 'без причины'})) return null;
  data.items = data.items.filter((x) => x !== item);
  saveItems(studio, data);
  logEvent(studio, {type: 'drop', item: id, reason, by}, now);
  return {title: item.ref.id, batch: item.batch || null};
}

/**
 * «Удалить» (right click in Выпуски and the Plan): the item goes, its reel or post folder moves to
 * the project's bin (.trash, emptied after 30 days — bot/storage.mjs), a pitch goes to Cancelled.
 * Returns {title, trash} or null.
 */
export function deleteItem(studio, id, {by, now = Date.now()} = {}) {
  const data = loadItems(studio);
  const item = data.items.find((x) => x.id === id);
  if (!item) return null;
  let trash = null;
  if (item.ref?.kind === 'reel' || item.ref?.kind === 'post') {
    const dir = join(studio, item.ref.kind + 's', item.ref.id);
    if (existsSync(dir)) {
      const bin = join(studio, '.trash');
      mkdirSync(bin, {recursive: true});
      const label = `удалён ${item.ref.kind === 'reel' ? 'рилс' : 'пост'} ${item.ref.id} ${new Date(now).toISOString().slice(0, 10)}`;
      let to = join(bin, label);
      for (let i = 2; existsSync(to); i++) to = join(bin, `${label} ${i}`);
      renameSync(dir, to);
      utimesSync(to, new Date(now), new Date(now));
      trash = label;
    }
    const f = join(studio, 'plan.json');
    if (existsSync(f)) {
      const plan = readJson(f, {}), key = planKey(item);
      for (const k of ['at', 'rubric', 'out']) if (plan[k]) delete plan[k][key];
      writeJson(f, plan);
    }
  } else if (item.ref?.kind === 'idea') moveIdea(studio, item.ref.id, {from: /.*/, to: 'Cancelled', reason: 'удалено'});
  const twin = item.twin;
  data.items = data.items.filter((x) => x !== item);
  if (twin) { const left = data.items.filter((x) => x.twin === twin); if (left.length === 1) delete left[0].twin; }
  saveItems(studio, data);
  logEvent(studio, {type: 'delete', item: id, title: item.title, trash, by}, now);
  return {title: item.title, trash};
}

/** «Вернуть»: the pitch goes back to My ideas; the next sync makes it a proposal again. */
export function undropIdea(studio, title) {
  return moveIdea(studio, title, {from: /^Cancelled$/, to: 'My ideas'});
}

/** Every pitch in ideas.md with its section and lines, for «Банк идей». */
export function ideaBank(studio) {
  return parseIdeas(studio).map((i) => ({
    section: i.section, title: i.title,
    format: guessFormat(field(i, 'Format')), hook: field(i, 'Hook').replace(/^[«"]|[»"]$/g, ''), plot: field(i, 'Plot'),
    rubric: field(i, 'Rubric') || null, batch: field(i, 'Batch') || null, src: field(i, 'Source') || null, reason: field(i, 'Reason') || null,
  }));
}

/** New items, one per format; several formats share a group (one material → several items). */
export function createItems(studio, {formats, title, rubric = null, at = null, idea = null, by, now = Date.now()}) {
  const list = (Array.isArray(formats) ? formats : [formats]).filter((f) => FORMATS.includes(f));
  if (!list.length || !String(title || '').trim()) return [];
  const data = loadItems(studio);
  const group = list.length > 1 ? newId('g') : undefined;
  const made = list.map((format) => ({id: newId(), format, title: String(title).trim().slice(0, 140), stage: 'idea', rubric, at, group,
    idea: idea ? {about: String(idea.about || '').slice(0, 2000), hook: String(idea.hook || '').slice(0, 300), flow: (idea.flow || []).map(String).slice(0, 12)} : undefined,
    by, created: now}));
  data.items.push(...made);
  saveItems(studio, data);
  for (const x of made) logEvent(studio, {type: 'new', item: x.id, format: x.format, by}, now);
  return made;
}

/** Keeps plan.json's date and rubric in step for items that have a folder. */
export function mirrorPlan(studio, item) {
  const key = planKey(item);
  if (!key) return;
  const f = join(studio, 'plan.json');
  const plan = readJson(f, {});
  plan.at ||= {}; plan.rubric ||= {};
  if (item.at) plan.at[key] = item.at; else delete plan.at[key];
  if (item.out?.length) (plan.out ||= {})[key] = item.out; else if (plan.out) delete plan.out[key];
  if (item.rubric) plan.rubric[key] = item.rubric; else delete plan.rubric[key];
  writeJson(f, plan);
}

/** The other way round: /api/plan/set changed plan.json, the item follows. */
export function followPlan(studio, key, {at, rubric}) {
  const [kind, id] = key.split(':');
  const data = loadItems(studio);
  const item = data.items.find((x) => x.ref?.kind === kind && x.ref.id === id);
  if (!item) return;
  if (at !== undefined) item.at = at || null;
  if (rubric !== undefined) item.rubric = rubric || null;
  saveItems(studio, data);
}
