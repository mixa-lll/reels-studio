// The five steps of a reel (canvas «Рилс: простой путь», Dark-talk 2–6): Тезисы → Текст → Материал → Правка → Обложка.
// Every step is one frame: the step's panel on the left (folds, its edge drags), what comes out on the right.
// The step's main button is in the header (headNext); talking is in the chat, which knows the step (chat.step).
// Loaded before the page's own script: everything here runs later and uses its helpers ($, esc, svg, post, chatOf…).

const STP = {};
const stp = (id) => (STP[id] ||= {view: {}, tab: {}, files: null, foot: null, pick: null, at: 0});
const STP_W = {theses: 280, text: 350, material: 260, edit: 340, cover: 360};
const STP_ASK = {
  theses: ['Тезисы', 'Поправь тезис'], text: ['Текст', 'Что поменять в тексте'], material: ['Материал', 'Другой кадр?'],
  edit: ['Правка', 'Что поправить'], cover: ['Обложка', 'Надпись выше, другой кадр…'],
};
const DOTS = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>';
const PLAY = (n = 22) => `<svg width="${n}" height="${n}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>`;
const PAUSE = (n = 22) => `<svg width="${n}" height="${n}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M9 6v12M15 6v12"/></svg>`;

// The frame of a step. o: {title, menu: () => entries of «⋯», tabs, tab, onTab, views, view, onView, folded}.
// Redrawing the same step keeps the frame, so the panel's scroll and what plays stay. → {b: panel body, v: show, side}
function stepFrame(id, key, o) {
  const host = $('#reelHost');
  let f = host.querySelector(':scope > .stp');
  if (!f || f.dataset.id !== id || f.dataset.key !== key) {
    try { speechSynthesis.cancel(); } catch {}
    const pref = UI.get('stpf.' + key), fold = pref ? pref === '1' : !!o.folded;
    host.innerHTML = `<div class="stp ${fold ? 'shut' : ''}" data-id="${esc(id)}" data-key="${key}" style="--w: ${Number(UI.get('stpw.' + key)) || STP_W[key]}px">
      <button type="button" class="stp-mini" title="Открыть панель" aria-label="Открыть панель">${svg('panel', 18)}<span></span></button>
      <section class="stp-p" aria-label="Панель шага"><div class="stp-h"><button type="button" class="stp-ib stp-fold" title="Свернуть панель" aria-label="Свернуть панель">${svg('panel', 18)}</button><b></b><span class="stp-sp"></span><button type="button" class="stp-ib q stp-m" title="Ещё" aria-label="Ещё">${DOTS}</button></div>
        <div class="stp-tabs"></div><div class="stp-b"></div>
        ${canEdit() ? `<form class="stp-c"><input type="text" aria-label="Сообщение Claude" placeholder="${esc(STP_ASK[key][1])}"><button type="button" data-mic aria-label="Сказать голосом">${svg('mic', 18)}</button><button type="submit" aria-label="Отправить"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg></button></form>` : ''}</section>
      <div class="stp-g" role="separator" aria-orientation="vertical" aria-label="Тянуть, чтобы поменять ширину" tabindex="0"></div>
      <section class="stp-s" aria-label="Показ"><div class="stp-top"><div class="stp-seg"></div><div class="stp-side"></div></div><div class="stp-v"></div></section></div>`;
    f = host.firstElementChild;
    const setFold = (on) => { f.classList.toggle('shut', on); UI.set('stpf.' + key, on ? '1' : '0'); dispatchEvent(new Event('resize')); };
    $('.stp-fold', f).onclick = () => setFold(true);
    $('.stp-mini', f).onclick = () => setFold(false);
    const grip = $('.stp-g', f), p = $('.stp-p', f);
    const width = (w) => { w = Math.round(Math.min(Math.max(w, 220), Math.max(320, f.clientWidth * 0.6))); f.style.setProperty('--w', w + 'px'); UI.set('stpw.' + key, String(w)); dispatchEvent(new Event('resize')); };
    grip.addEventListener('pointerdown', (e) => {
      e.preventDefault(); grip.setPointerCapture(e.pointerId);
      const x0 = e.clientX, w0 = p.offsetWidth, move = (ev) => width(w0 + ev.clientX - x0);
      grip.addEventListener('pointermove', move);
      grip.addEventListener('lostpointercapture', () => grip.removeEventListener('pointermove', move), {once: true});
    });
    grip.addEventListener('dblclick', () => width(STP_W[key]));
    grip.addEventListener('keydown', (e) => { const d = {ArrowLeft: -20, ArrowRight: 20}[e.key]; if (d) { e.preventDefault(); width(p.offsetWidth + d); } });
    const form = $('.stp-c', f);
    if (form) {
      // The real field of the chat sends it, so what is picked goes along.
      form.onsubmit = (e) => {
        e.preventDefault();
        const inp = $('input', form), ta = $('textarea', chatOf()), t = inp.value.trim();
        if (!t || !ta) return;
        ta.value = t; ta.form.requestSubmit(); inp.value = ''; toast('Отправил — Claude ответит в чате');
      };
      $('[data-mic]', form).onclick = () => $('.cmic', dockBox())?.click();
    }
  }
  $('.stp-h b', f).textContent = $('.stp-mini span', f).textContent = o.title;
  const m = $('.stp-m', f), entries = o.menu;
  m.hidden = !entries;
  m.onclick = entries ? () => { const r = m.getBoundingClientRect(); ctxMenu({clientX: r.left, clientY: r.bottom + 4}, entries()); } : null;
  const seg = (el, list, cur, on) => {
    el.innerHTML = (list || []).map(([k, t]) => `<button type="button" aria-pressed="${k === cur}" data-k="${k}">${esc(t)}</button>`).join('');
    el.querySelectorAll('button').forEach((b) => (b.onclick = () => b.dataset.k !== cur && on(b.dataset.k)));
  };
  seg($('.stp-tabs', f), o.tabs, o.tab, o.onTab);
  seg($('.stp-seg', f), o.views, o.view, o.onView);
  stepChat(key);
  return {f, b: $('.stp-b', f), v: $('.stp-v', f), side: $('.stp-side', f)};
}
// The chat knows the step: a blue chip in its field, a placeholder of the step and a note for Claude.
function stepChat(key, note) {
  const [label, ph] = STP_ASK[key];
  chatOf()?.step?.({key, label, ph, note: note || `(the owner is on the step «${label}» of this reel)`});
}

// The files of a reel, read once and again after a change; `then` runs when they are there.
async function stepFiles(id, fresh) {
  const s = stp(id);
  if (!s.files || fresh) s.files = await api('/api/files?reel=' + encodeURIComponent(id)).then((r) => r.sources || []).catch(() => s.files || []);
  return s.files;
}
// What is filmed or picked for a block: its take, else the footage of one of its shots.
function blockFile(b, files) {
  const by = (n) => n && (files || []).find((f) => f.name === n && f.url);
  return by((b.look || []).find((x) => x.file)?.file) || by((b.takes?.find((t) => t.good) || b.takes?.at(-1))?.file) || null;
}
const shotWords = (b) => { const L = b.look || []; return (L.find((x) => x.kind === 'broll') || L.find((x) => x.kind === 'frame') || L[0])?.what || ''; };
const plate = (b) => (b.look || []).find((x) => x.kind === 'text' || x.kind === 'gfx');
const media = (f, at = 0.5) => f.kind === 'image' ? `<img src="${esc(f.url)}" alt="" loading="lazy">` : `<video src="${esc(f.url)}#t=${at}" preload="metadata" muted playsinline></video>`;
function blockFrame(b, files) {
  const f = blockFile(b, files), g = plate(b);
  return `<span class="fr9">${f ? media(f) : `<span class="fr9-w">${esc(shotWords(b) || b.role || '')}</span>`}${g ? `<span class="fr9-g">${esc(g.what)}</span>` : ''}</span>`;
}
const storyboard = (s, st, files) => `<div class="sbd">${s.blocks.map((b, i) => `<button type="button" class="sbd-i ${st.sel.includes(b.id) ? 'on' : ''}" data-fr="${esc(b.id)}">${blockFrame(b, files)}<b>${i + 1} · ${mmss(b.from)}</b><span>${esc(shotWords(b) || b.role || '')}</span></button>`).join('')}</div>`;

// ---------- the button of the step, in the header ----------
function headNext(id, tab, d) {
  const el = $('.rh2 .rnext');
  if (!el || !d) return;
  const x = ITEMS?.items.find((y) => y.ref?.kind === 'reel' && y.ref.id === id);
  const st = flowState(d, x), key = (FLOW.find(([, , tabs]) => tabs.includes(tab)) || FLOW[0])[0], ed = canEdit(), base = `#/reel/${id}/`;
  const go = (t) => { location.hash = base + t; };
  const setItem = (stage) => x && ['idea', 'material', 'build', 'ready'].indexOf(x.stage) < ['idea', 'material', 'build', 'ready'].indexOf(stage) && x.stage !== 'published' ? post('/api/items/set', {id: x.id, stage}).then(() => { x.stage = stage; }).catch(() => null) : null;
  const pl = (n, a, b, c) => `${n} ${sxPlural(n, a, b, c)}`;
  let n = null, hint = st.why[key];
  if (key === 'theses') {
    const cnt = d.script?.blocks.length || (x?.idea?.flow || []).length;
    hint = cnt ? `${pl(cnt, 'тезис', 'тезиса', 'тезисов')} ${sxPlural(cnt, 'готов', 'готовы', 'готовы')}` : 'скажите тему в чате';
    n = {t: 'К тексту', run: d.script || !ed || d.reel?.version ? () => go('script') : () => {
      sessionStorage.setItem('sxWriting:' + id, '1'); go('script');
      setTimeout(() => chatOf()?.say('Напиши текст этого рилса по смысловым блокам в script.json (шаг «2 · Текст»): крючок — первым блоком, дальше по ходу, в конце призыв. Тезисы — в idea.flow его карточки в items.json, замысел — в README.', 'К тексту'), 300);
    }};
  } else if (key === 'text') {
    const long = d.script?.blocks.findIndex((b) => b.alts?.length);
    if (!d.script) hint = '';
    else if (!d.script.text?.ok) hint = long >= 0 ? `фраза ${long + 1} длинновата` : `${pl(d.script.blocks.length, 'фраза', 'фразы', 'фраз')} · ≈ ${mmss(d.script.total)}`;
    n = {t: 'К материалу', off: !d.script && !d.reel?.version, run: async () => {
      if (ed && d.script && !d.script.text?.ok) { const r = await post('/api/reel/script', {reel: id, op: 'step', step: 'text'}).catch(() => null); if (!r?.script) return toast('Не получилось — попробуйте ещё раз'); d.script = r.script; }
      await setItem('material'); go('materials');
    }};
  } else if (key === 'material') {
    const miss = missingShots(d).length;
    hint = miss ? `${pl(miss, 'кадр', 'кадра', 'кадров')} снимешь потом` : 'материал собран';
    n = d.reel?.version || !ed ? {t: 'К правке', run: () => go('edit')} : {t: 'Собрать', run: async () => {
      await setItem('build'); go('edit');
      const bo = d.basedOn;
      setTimeout(() => bo?.prompt ? chatOf()?.say(bo.prompt, `Собери v1 по образцу ${bo.from.slice(0, 2)}`) : chatOf()?.say('Собери первую версию этого рилса из материала в sources/ и текста из script.json: сначала монтаж, потом графика (REELS.md «Сборка, потом графика»). Чего не хватает — оставь простой заглушкой и скажи, что доснять.', 'Собирай'), 300);
    }};
  } else if (key === 'edit') {
    const open = (d.edits || []).filter((e) => e.state === 'open').length, cut = !!CUT[id]?.changed, build = $('#eBuild');
    if (ed && build && (open || cut)) { n = {t: build.textContent.split(' · ')[0], run: () => $('#eBuild')?.click()}; hint = [open ? pl(open, 'правка', 'правки', 'правок') : '', cut ? 'монтаж изменён' : ''].filter(Boolean).join(' · '); }
    else if (st.done.edit || !ed) { n = {t: 'К обложке', run: () => go('publish')}; hint = 'видео соединено'; }
    else { n = {t: 'Соединить', off: !d.reel?.version, run: () => $('#acceptV') ? $('#acceptV').click() : go('publish')}; hint = d.reel?.version ? 'соберёт готовое видео 1440p' : 'Claude ещё не собрал ролик'; }
  } else {
    const past = ['ready', 'published'].includes(x?.stage);
    n = past || !ed ? {t: x?.stage === 'published' ? 'Вышло' : 'В плане', run: () => { location.hash = '#/plan'; }} : {t: 'Готово, в план', icon: 'check', run: async () => { await setItem('ready'); toast('Рилс готов — стоит в плане'); location.hash = '#/plan'; }};
    hint = [st.done.edit ? 'видео соединено' : 'видео ещё не соединено', st.done.cover ? 'обложка выбрана' : 'обложки нет'].join(', ');
  }
  el.innerHTML = `<button type="button" class="sbtn p" ${n.off ? 'disabled' : ''}>${esc(n.t)}${svg(n.icon || 'arrow', 18)}</button><small>${esc(hint)}</small>`;
  $('button', el).onclick = async (e) => { const b = e.currentTarget; b.disabled = true; try { await n.run(); } finally { b.disabled = false; } };
}

// ---------- Тезисы ----------
// Before the text the theses are the lines of the idea (items.json → idea.flow); with a text they are the names of its blocks.
function stageTheses(id, data) {
  const x = ITEMS?.items.find((y) => y.ref?.kind === 'reel' && y.ref.id === id), s = data.script, st = sxState(id), ed = canEdit();
  if (st.step !== 'theses') { st.sel = []; st.phrase = null; st.edit = null; st.step = 'theses'; }
  const rows = s ? s.blocks.map((b) => ({id: b.id, t: b.role || short(b.text).slice(0, 60)})) : (x?.idea?.flow || []).map((t, i) => ({id: 'f' + i, t}));
  const saveFlow = async (flow) => { if (!x) return; x.idea = {...x.idea, flow}; await post('/api/items/set', {id: x.id, idea: {about: x.idea?.about || '', hook: x.idea?.hook || '', flow}}).catch(() => toast('Не сохранилось')); stageTheses(id, data); };
  const act = async (b) => { const r = await post('/api/reel/script', {reel: id, ...b}).catch(() => null); if (!r?.script) return toast('Не получилось — попробуйте ещё раз'); data.script = r.script; stageTheses(id, data); };
  const flow = () => rows.map((r) => r.t);
  const edit = (rid) => { st.edit = {id: rid}; stageTheses(id, data); };
  const add = (after) => s ? act({op: 'add', role: 'Новый тезис', text: 'Новая фраза', after}).then(() => { const i = data.script.blocks.findIndex((b) => b.id === after); edit(data.script.blocks[i < 0 ? data.script.blocks.length - 1 : i + 1].id); })
    : (() => { const i = rows.findIndex((r) => r.id === after), f = flow(); f.splice(i < 0 ? f.length : i + 1, 0, ''); x.idea = {...x.idea, flow: f}; edit('f' + (i < 0 ? f.length - 1 : i + 1)); })();
  const remove = (rid) => s ? act({op: 'remove', id: rid}) : saveFlow(flow().filter((_, i) => 'f' + i !== rid));
  const menu = (rid) => [{label: 'Править', keys: 'двойной клик', run: () => edit(rid)}, {label: 'Другой вариант', run: () => ask(rid, 'Предложи другой вариант')}, {label: 'Добавить ниже', run: () => add(rid)}, {sep: true}, rows.length > 1 && {label: 'Удалить', danger: true, run: () => remove(rid)}];
  const note = (rid) => { const i = rows.findIndex((r) => r.id === rid); return s ? `(about blocks of script.json: #${i + 1} «${rows[i].t}» id=${rid}; the owner is on the step «Тезисы»: change its "role" and, if the meaning changes, its text)` : `(about thesis #${i + 1} «${rows[i].t}» — line ${i + 1} of idea.flow of this reel's item in items.json)`; };
  const ask = (rid, text) => { const i = rows.findIndex((r) => r.id === rid); chatOf()?.say(`${note(rid)}\n${text}`, `Тезис ${i + 1}: ${text.toLowerCase()}`); };
  const f = stepFrame(id, 'theses', {title: 'Тезисы', menu: ed ? () => [{label: 'Добавить тезис', run: () => add(rows.at(-1)?.id)}, rows.length && {label: 'Разложить заново', run: () => chatOf()?.say('Предложи другой ход этого рилса: 4–6 коротких тезисов.', 'Другой ход')}, s?.canUndo && {label: 'Вернуть как было', run: () => act({op: 'undo'})}] : null});
  const writing = !!chatOf()?.busy?.();
  f.b.innerHTML = rows.map((r, i) => `<div class="sr t ${st.sel.includes(r.id) ? 'on' : ''}" data-id="${esc(r.id)}"><div class="sr-l"><b class="sr-n">${i + 1}</b>${st.edit?.id === r.id ? `<textarea rows="1" maxlength="${s ? 60 : 300}" aria-label="Тезис ${i + 1}">${esc(r.t)}</textarea>` : `<span class="sr-x">${esc(r.t)}</span>`}</div></div>`).join('')
    + (writing ? `<div class="sr t wr"><div class="sr-l"><b class="sr-n">${rows.length + 1}</b><span class="sr-x muted"></span><span class="sr-e">пишу…</span></div></div>` : '')
    + (rows.length || writing ? '' : `<p class="stp-e">Скажи тему в чате — Claude разложит её на 4–6 тезисов.</p>${ed ? `<div class="stp-foot"><button type="button" class="pb" data-a="make">Разложить на тезисы</button><button type="button" class="pb o" data-a="add">Написать самому</button></div>` : ''}`)
    + (x ? `<details class="stp-more" ${st.more ? 'open' : ''}><summary>О чём и крючок</summary><label>О чём<textarea data-i="about" rows="2" ${ed ? '' : 'readonly'} placeholder="Одна-две фразы">${esc(x.idea?.about || '')}</textarea></label><label>Крючок — первые 2 секунды<textarea data-i="hook" rows="2" ${ed ? '' : 'readonly'} placeholder="Фраза или кадр">${esc(x.idea?.hook || '')}</textarea></label></details>` : '');
  $('.stp-more', f.b)?.addEventListener('toggle', (e) => { st.more = e.target.open; });
  f.b.querySelectorAll('[data-i]').forEach((el) => (el.onchange = async () => { x.idea = {...x.idea, [el.dataset.i]: el.value.trim()}; await post('/api/items/set', {id: x.id, idea: {about: x.idea.about || '', hook: x.idea.hook || '', flow: x.idea.flow || []}}).then(() => toast('Сохранено')).catch(() => toast('Не сохранилось')); }));
  $('[data-a="make"]', f.b)?.addEventListener('click', () => chatOf()?.say('Разложи замысел этого рилса на 4–6 коротких тезисов — по строке в idea.flow его карточки в items.json. Текст пока не пиши.', 'Разложить на тезисы'));
  $('[data-a="add"]', f.b)?.addEventListener('click', () => add());
  const save = (rid, v) => { st.edit = null; const r = rows.find((y) => y.id === rid); v = v.trim(); if (!s && !v) return saveFlow(flow().filter((_, i) => 'f' + i !== rid)); if (!v || v === r.t) return stageTheses(id, data); return s ? act({op: 'edit', id: rid, role: v, text: (t => (t === 'Новая фраза' ? v : t))(s.blocks.find((b) => b.id === rid).text)}) : saveFlow(flow().map((t, i) => ('f' + i === rid ? v : t))); };
  rowsWire(f.b, {ed, st, pick: (rid) => pickRow(id, st, rid, () => stageTheses(id, data)), edit, save, cancel: () => { st.edit = null; s ? stageTheses(id, data) : saveFlow(flow().filter(Boolean)); }, menu,
    order: (ids) => s ? act({op: 'order', ids}) : saveFlow(ids.map((rid) => rows.find((r) => r.id === rid).t))});
  const one = st.sel.length === 1 && rows.find((r) => r.id === st.sel[0]);
  chatOf()?.pin?.(one ? {label: `Тезис ${rows.indexOf(one) + 1}`, note: note(one.id), acts: [{label: 'Другой вариант', text: 'Предложи другой вариант'}, {label: 'Короче', text: 'Короче, смысл тот же'}], onClear: () => { st.sel = []; stageTheses(id, data); }} : null);
  const show = (files) => {
    if (s) f.v.innerHTML = storyboard(s, st, files);
    else f.v.innerHTML = rows.length ? `<div class="sbd">${rows.map((r, i) => `<button type="button" class="sbd-i ${st.sel.includes(r.id) ? 'on' : ''}" data-fr="${esc(r.id)}"><span class="fr9"><span class="fr9-w">${esc(short(r.t).slice(0, 70))}</span></span><b>${i + 1}</b></button>`).join('')}</div>` : '';
    f.v.querySelectorAll('[data-fr]').forEach((b) => (b.onclick = () => pickRow(id, st, b.dataset.fr, () => stageTheses(id, data))));
  };
  show(stp(id).files);
  if (s && !stp(id).files) stepFiles(id).then((fl) => f.f.isConnected && show(fl));
  headNext(id, 'idea', data);
}
function pickRow(id, st, rid, redraw) {
  st.phrase = null; st.sel = st.sel[0] === rid ? [] : [rid]; redraw();
  if (innerWidth > 860 && !document.body.classList.contains('dock-off')) $('textarea', chatOf())?.focus();
}
// Rows of a panel: a click picks, a double click edits in place, the number drags, the right button opens the menu.
function rowsWire(box, {ed, st, pick, edit, save, cancel, menu, order, words}) {
  let t = 0;
  box.querySelectorAll('.sr[data-id]').forEach((el) => {
    const rid = el.dataset.id;
    el.addEventListener('click', (e) => { if (e.target.closest('button, textarea') || (words && String(getSelection()).trim())) return; clearTimeout(t); if (e.detail > 1) return; t = setTimeout(() => pick(rid, e.shiftKey), ed ? 180 : 0); });
    if (!ed) return;
    el.addEventListener('dblclick', (e) => { if (e.target.closest('button, textarea')) return; clearTimeout(t); getSelection().removeAllRanges(); edit(rid); });
    el.addEventListener('contextmenu', (e) => { if (e.target.closest('textarea')) return; e.preventDefault(); e.stopPropagation(); ctxMenu(e, menu(rid)); });
  });
  if (!ed) return;
  const ta = box.querySelector('.sr textarea');
  if (ta) {
    const rid = ta.closest('.sr').dataset.id; let done = false;
    const end = (fn) => { if (done) return; done = true; fn(); };
    ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); end(() => save(rid, ta.value)); } if (e.key === 'Escape') { e.stopPropagation(); end(cancel); } });
    ta.addEventListener('blur', () => ta.isConnected && end(() => save(rid, ta.value)));
  }
  box.querySelectorAll('.sr[data-id] .sr-n').forEach((g) => g.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    e.preventDefault();
    const row = g.closest('.sr'), was = [...box.querySelectorAll('.sr[data-id]')].map((c) => c.dataset.id), y0 = e.clientY;
    let on = false;
    const move = (ev) => {
      if (!on && Math.abs(ev.clientY - y0) < 4) return;
      on = true; row.classList.add('drag');
      const rows = [...box.querySelectorAll('.sr[data-id]:not(.drag)')], after = rows.find((c) => { const r = c.getBoundingClientRect(); return ev.clientY < r.top + r.height / 2; });
      if (after) box.insertBefore(row, after); else rows.at(-1)?.after(row);
    };
    const up = () => {
      removeEventListener('pointermove', move); removeEventListener('pointerup', up); row.classList.remove('drag');
      const ids = [...box.querySelectorAll('.sr[data-id]')].map((c) => c.dataset.id);
      if (ids.join() !== was.join()) order(ids);
    };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  }));
}

// ---------- Текст ----------
function stageText(id, data, tab = 'script') {
  if (!data.script) return stageNoText(id, data);
  sessionStorage.removeItem('sxWriting:' + id);
  const s = data.script, st = sxState(id), S = stp(id), ed = canEdit(), open = ed && !s.text?.ok;
  const ids = new Set(s.blocks.map((b) => b.id));
  st.sel = st.sel.filter((x) => ids.has(x));
  if (st.phrase && !ids.has(st.phrase.id)) st.phrase = null;
  const look = tab === 'look';
  if (!['text', 'look'].includes(st.step)) { st.sel = []; st.phrase = null; st.edit = null; }
  st.step = look ? 'look' : 'text';
  const redraw = () => stageText(id, data, reelTab() === 'look' ? 'look' : 'script');
  const act = async (b, msg) => { const r = await post('/api/reel/script', {reel: id, ...b}).catch(() => null); if (!r?.script) return toast('Не получилось — попробуйте ещё раз'); data.script = r.script; if (msg) toast(msg); redraw(); };
  SX[id].act = act;
  // Editing an approved text opens it first: one click instead of a separate «open».
  const edit = async (rid) => { if (s.text?.ok) { const r = await post('/api/reel/script', {reel: id, op: 'step', step: 'text', on: false}).catch(() => null); if (r?.script) data.script = r.script; } st.edit = {id: rid}; st.phrase = null; redraw(); };
  const add = async (after) => { await act({op: 'add', role: '', text: 'Новая фраза', after}); const i = data.script.blocks.findIndex((b) => b.id === after); edit(data.script.blocks[i < 0 ? data.script.blocks.length - 1 : i + 1].id); };
  const say = (rid, text) => { const i = s.blocks.findIndex((b) => b.id === rid), b = s.blocks[i]; chatOf()?.say(`(about blocks of script.json: #${i + 1} «${b.role}» id=${rid})\n${text}`, `Фраза ${i + 1}: ${text.toLowerCase()}`); };
  const menu = (rid) => { const b = s.blocks.find((y) => y.id === rid); return [
    {label: 'Править', keys: 'двойной клик', run: () => edit(rid)}, {label: 'Варианты', run: () => say(rid, 'Дай 2–3 варианта')}, {label: 'Короче', run: () => say(rid, 'Короче, смысл тот же')}, {label: 'Разбить на два', run: () => say(rid, 'Разбей этот блок на два')},
    {sep: true}, open && {label: b.ok ? 'Снять утверждение' : 'Утвердить фразу', run: () => act({op: 'ok', ids: [rid], on: !b.ok})}, {label: 'Добавить ниже', run: () => add(rid)}, {label: 'Снять с суфлёром', run: () => prompter(s, rid, id)},
    s.blocks.length > 1 && {sep: true}, s.blocks.length > 1 && {label: 'Удалить', danger: true, run: () => act({op: 'remove', id: rid}, 'Удалил. Вернуть — в «⋯»')}]; };
  const f = stepFrame(id, 'text', {title: 'Текст',
    menu: () => [{label: 'Суфлёр и запись', run: () => prompter(s, st.sel[0], id)}, ed && {label: 'Добавить фразу', run: () => add(s.blocks.at(-1)?.id)}, ed && s.canUndo && {label: 'Вернуть как было', run: () => act({op: 'undo'}, 'Вернул как было')},
      ed && {sep: true}, ed && s.text?.ok && {label: 'Снять утверждение текста', run: () => act({op: 'step', step: 'text', on: false})}, ed && {label: s.blocks.some((b) => b.look?.length) ? 'Разложить вид заново' : 'Разложить вид по фразам', run: () => askLook()}, {label: 'Скопировать текст', run: () => copyText(s.blocks.map((b) => b.text).join('\n\n'))}],
    views: [['draft', 'Черновой показ'], ['board', 'Раскадровка']], view: look ? 'board' : 'draft', onView: (v) => { location.hash = `#/reel/${id}/${v === 'board' ? 'look' : 'script'}`; }});
  const askLook = () => chatOf()?.say('(step «3 · Вид» of script.json) Разложи вид по всем блокам: что на экране на каждом, на каких словах, из какого шаблона стиля, что нужно доснять.', 'Разложить вид по фразам');
  f.b.innerHTML = s.blocks.map((b, i) => `<div class="sr ${st.sel.includes(b.id) || st.phrase?.id === b.id ? 'on' : ''} ${b.alts?.length ? 'warn' : ''}" data-id="${esc(b.id)}"><div class="sr-l"><b class="sr-n">${i + 1}</b>
      ${st.edit?.id === b.id ? `<textarea rows="1" aria-label="Фраза ${i + 1}">${esc(b.text)}</textarea>` : `<span class="sr-x">${sxMark(b.text, st, b.id)}</span>`}${b.ok && !s.text?.ok ? `<span class="sr-e" title="Фраза утверждена">${svg('check', 14)}</span>` : ''}</div>
      ${(b.alts || []).map((a, j) => `<div class="sr-a"><span>${esc(a.label ? a.label[0].toUpperCase() + a.label.slice(1) : 'Вариант ' + 'АБВГДЕ'[j])}: «${esc(a.text)}»</span>${ed ? `<button type="button" class="pb" data-take="${j}">Взять</button>` : ''}</div>`).join('')}</div>`).join('');
  f.b.querySelectorAll('[data-take]').forEach((b) => (b.onclick = () => act({op: 'take', id: b.closest('[data-id]').dataset.id, alt: +b.dataset.take})));
  rowsWire(f.b, {ed, st, words: true, edit, menu, cancel: () => { st.edit = null; redraw(); }, order: (list) => act({op: 'order', ids: list}),
    save: (rid, v) => { st.edit = null; const b = s.blocks.find((y) => y.id === rid); v = v.trim(); return !v || v === b.text ? redraw() : act({op: 'edit', id: rid, text: v}); },
    pick: (rid, shift) => { if (shift) { st.phrase = null; st.sel = st.sel.includes(rid) ? st.sel.filter((y) => y !== rid) : [...st.sel, rid]; redraw(); } else { S.at = Math.max(0, s.blocks.findIndex((b) => b.id === rid)); pickRow(id, st, rid, redraw); } }});
  f.b.onmouseup = () => {
    const sel = getSelection(), w = String(sel).trim().replace(/\s+/g, ' '), a = sel.anchorNode?.parentElement?.closest('.sr-x'), b = sel.focusNode?.parentElement?.closest('.sr-x');
    if (w.length < 2 || !a || a !== b) return;
    st.phrase = {id: a.closest('[data-id]').dataset.id, words: w}; st.sel = []; sel.removeAllRanges(); redraw();
  };
  sxPin(id, s);
  const show = (files) => {
    if (!look) return draftShow(f.v, id, data, files);
    f.v.innerHTML = storyboard(s, st, files);
    f.v.querySelectorAll('[data-fr]').forEach((b) => (b.onclick = () => pickRow(id, st, b.dataset.fr, redraw)));
  };
  show(S.files);
  if (!S.files) stepFiles(id).then((fl) => f.f.isConnected && $('#reelHost .stp') === f.f && show(fl));
  headNext(id, tab, data);
}

// «Черновой показ»: the reel as it will feel before any montage — footage or the shot in words, the title,
// what is on screen, captions; the browser's voice reads it phrase by phrase, a timer keeps the bar moving.
function draftShow(host, id, data, files) {
  const s = data.script, S = stp(id);
  if (!s?.blocks.length) { host.innerHTML = '<p class="stp-e">Черновой показ появится вместе с текстом.</p>'; return; }
  const running = host.querySelector('.ph9.on');
  if (running && host._sig === JSON.stringify(s.blocks.map((b) => [b.id, b.text])) && host._files === files) return;
  host._stop?.();
  host._sig = JSON.stringify(s.blocks.map((b) => [b.id, b.text])); host._files = files;
  S.at = Math.min(S.at || 0, s.blocks.length - 1);
  host.innerHTML = `<div class="ph9" data-kind="draft"><span class="fr9"></span><span class="ph9-t">${esc(data.reel?.title || '')}</span><span class="ph9-g"></span><span class="ph9-c" aria-live="off"></span>
    <button type="button" class="ph9-p" aria-label="Смотреть">${PLAY(24)}</button><button type="button" class="ph9-b" aria-label="Перемотка по фразам"><i><b></b></i></button></div>`;
  const box = host.firstElementChild, cap = $('.ph9-c', box), bar = $('.ph9-b b', box), btn = $('.ph9-p', box);
  const parts = (t) => { const w = t.split(/\s+/).filter(Boolean), out = []; let cur = ''; for (const x of w) { if (cur && (cur + ' ' + x).length > 26) { out.push(cur); cur = x; } else cur = cur ? cur + ' ' + x : x; } if (cur) out.push(cur); return out.map((x) => x.replace(/[.,—]+$/, '').trim()); };
  let on = false, raf = 0, t0 = 0, timer = 0, shown = -1;
  const frame = (k) => {
    const b = s.blocks[k], g = plate(b);
    if (shown !== k) { box.querySelector('.fr9').outerHTML = blockFrame(b, files); $('.ph9-g', box).textContent = g?.what || ''; shown = k; }
    if (on) box.querySelector('.fr9 video')?.play().catch(() => {});
  };
  const at = (k, q) => { const p = parts(s.blocks[k].text); cap.textContent = p[Math.min(p.length - 1, Math.floor(q * p.length))] || ''; bar.style.width = `${Math.min(100, (100 * (s.blocks[k].from + q * s.blocks[k].sec)) / s.total)}%`; };
  const tick = () => { if (!on || !box.isConnected) return stop(); at(S.at, Math.min(0.999, (performance.now() - t0) / 1000 / s.blocks[S.at].sec)); raf = requestAnimationFrame(tick); };
  const next = () => { clearTimeout(timer); if (!on) return; if (S.at >= s.blocks.length - 1) { stop(); S.at = 0; frame(0); at(0, 0); return; } S.at++; play(); };
  const play = () => {
    const b = s.blocks[S.at]; t0 = performance.now(); frame(S.at);
    const voice = 'speechSynthesis' in window && speechSynthesis.getVoices().length;
    clearTimeout(timer);
    if (voice) {
      const u = new SpeechSynthesisUtterance(b.text), k = S.at, once = () => { if (on && S.at === k) next(); };
      u.lang = /[а-яё]/i.test(b.text) ? 'ru-RU' : 'en-US'; u.onend = once; u.onerror = () => { if (on && S.at === k) timer = setTimeout(once, b.sec * 1000); };
      speechSynthesis.speak(u);
    } else timer = setTimeout(next, b.sec * 1000);
  };
  const stop = () => { if (!on) return; on = false; cancelAnimationFrame(raf); clearTimeout(timer); try { speechSynthesis.cancel(); } catch {} box.classList.remove('on'); btn.innerHTML = PLAY(24); btn.setAttribute('aria-label', 'Смотреть'); box.querySelector('.fr9 video')?.pause(); };
  host._stop = stop;
  const toggle = () => { if (on) return stop(); on = true; box.classList.add('on'); btn.innerHTML = PAUSE(24); btn.setAttribute('aria-label', 'Пауза'); play(); raf = requestAnimationFrame(tick); };
  btn.onclick = toggle;
  box.onclick = (e) => { if (!e.target.closest('button')) toggle(); };
  $('.ph9-b', box).onclick = (e) => { const r = e.currentTarget.getBoundingClientRect(), t = (s.total * (e.clientX - r.left)) / r.width; const was = on; stop(); S.at = Math.max(0, s.blocks.findLastIndex((b) => b.from <= t)); frame(S.at); at(S.at, 0); if (was) toggle(); };
  frame(S.at); at(S.at, 0);
}

// ---------- Материал ----------
// What still has to be filmed: a take of each phrase said to the camera, every cutaway without footage; for
// older reels — the scenes that are not ready.
function missingShots(d) {
  const sc = d?.script;
  if (sc) return sc.blocks.flatMap((b, i) => {
    const L = b.look || [], cut = L.map((x, j) => ({x, j})).filter(({x}) => !x.file && (x.have === 'shoot' || (x.kind === 'broll' && x.have !== 'ready')));
    const said = !b.takes?.length && !L.some((x) => x.kind === 'broll') ? [{id: b.id, take: true, name: L.find((x) => x.kind === 'frame')?.what || 'Ты в кадре', n: i + 1}] : [];
    return [...said, ...cut.map(({x, j}) => ({id: b.id, i: j, name: x.what, n: i + 1}))];
  });
  return (Array.isArray(d?.scenes) ? d.scenes : []).map((x, i) => ({name: x.need || x.name || 'Сцена ' + (i + 1), n: i + 1, st: x.status})).filter((x) => !/готов|есть/i.test(x.st || ''));
}
async function stageMaterial(id, data) {
  const S = stp(id), ed = canEdit(), s = data.script;
  const tab = S.tab.material || 'reel', view = S.view.material || 'shot';
  const redraw = () => stageMaterial(id, data);
  const files = S.files || [], own = files.filter((f) => ['video', 'image'].includes(f.kind)), rest = files.filter((f) => !['video', 'image'].includes(f.kind));
  const phraseOf = (n) => { const i = s ? s.blocks.findIndex((b) => b.takes?.some((t) => t.file === n) || b.look?.some((x) => x.file === n)) : -1; return i < 0 ? null : {n: i + 1, b: s.blocks[i], what: s.blocks[i].look?.find((x) => x.file === n)?.what}; };
  const miss = missingShots(data);
  const f = stepFrame(id, 'material', {title: 'Материал', tabs: [['reel', `Рилса · ${own.length + miss.length}`], ['all', 'Всё Отснятое']], tab, onTab: (t) => { S.tab.material = t; S.pick = null; redraw(); },
    views: [['shot', 'Кадр'], ...(s ? [['draft', 'Черновой показ']] : [])], view, onView: (v) => { S.view.material = v; redraw(); },
    menu: ed ? () => [{label: 'Загрузить файлы', run: () => add()}, s && {label: 'Снять с суфлёром', run: () => prompter(s, null, id)}, s && {label: 'Задание в «Съёмку»', run: task}, {label: 'Шот-лист от Claude', run: () => chatOf()?.say('Составь шот-лист: что снять, как держать телефон, сколько секунд; отметь, что уже есть в материалах. Пришли список коротко.', 'Шот-лист')}] : null});
  const task = async () => { const text = s.blocks.map((b) => b.text.replace(/\s+/g, ' ')).join('\n'); const ok = await post('/api/tasks', {action: 'add', title: `${data.reel.num} · ${data.reel.title}`.slice(0, 120), text, seconds: s.total, lang: /[а-яё]/i.test(text) ? 'ru' : 'en'}).catch(() => null); toast(ok ? 'Задание в «Съёмке»: каждая фраза отдельно' : 'Не получилось создать задание'); };
  const bind = async (m, name) => { if (!m?.id || !name) return; const r = await post('/api/reel/script', {reel: id, ...(m.take ? {op: 'shot', id: m.id, file: name} : {op: 'footage', id: m.id, i: m.i, file: name})}).catch(() => null); if (r?.script) data.script = r.script; };
  const upload = async (list, m) => {
    let last = null;
    for (const [i, x] of [...list].entries()) { try { toast(`Загружаю ${i + 1} из ${list.length}: ${x.name}`); const r = await uploadFile(x, `&reel=${encodeURIComponent(id)}`, (k, n) => n > 1 && toast(`Загружаю ${x.name} · ${Math.round((k / n) * 100)}%`)); last = r?.name || (r?.path || '').split('/').at(-1); } catch (e) { toast(e.message); } }
    if (last && m) await bind(m, last);
    if (last) toast('Загружено');
    await stepFiles(id, true); redraw();
  };
  const local = ['localhost', '127.0.0.1'].includes(location.hostname) && /Mac/.test(navigator.platform);
  const add = async (m) => {
    if (local) { try { const got = await pickLocal(`&reel=${encodeURIComponent(id)}`); if (!got.length) return; if (m) await bind(m, got[0].name); toast(`Добавлено: ${got.length}`); } catch (e) { toast(e.message); } await stepFiles(id, true); return redraw(); }
    const inp = document.createElement('input'); inp.type = 'file'; inp.multiple = !m; inp.onchange = () => inp.files.length && upload(inp.files, m); inp.click();
  };
  const nice = (n) => n.split('/').at(-1).replace(/\.[^.]+$/, '');
  const place = (x) => x.place === 'both' ? `<span class="mg-pl">${svg('disk', 11)}Мас + Банк</span>` : x.place === 'bank' ? `<span class="mg-pl">${svg('disk', 11)}Банк</span>` : x.place ? '<span class="mg-pl m">Мас</span>' : '';
  const cell = (x, cls, sub, name) => `<button type="button" class="mg-i ${cls}" data-f="${esc(x.name)}" ${x.reel ? `data-r="${esc(x.reel)}"` : ''}><span class="fr9">${x.url ? media(x) : `<span class="fr9-w">на Банке</span>`}${place(x)}</span><b>${esc(name || nice(x.name))}</b><small>${esc(sub)}</small></button>`;
  if (tab === 'reel') {
    const sorted = own.map((x) => ({x, p: phraseOf(x.name)})).sort((a, b) => (a.p?.n || 99) - (b.p?.n || 99));
    if (S.pick && !own.some((x) => x.name === S.pick.name) && !S.pick.reel) S.pick = null;
    S.pick ||= sorted.find((y) => y.x.url)?.x || null;
    f.b.innerHTML = `<div class="mg">${sorted.map(({x, p}) => cell(x, S.pick?.name === x.name ? 'on' : '', p ? `фраза ${p.n}` : x.size ? mb(x.size) : 'вернётся с Банка', p?.what)).join('')}${miss.map((m, i) => `<button type="button" class="mg-i miss" data-m="${i}" ${ed ? '' : 'disabled'} title="Добавить кадр"><span class="fr9">${svg('plus', 20)}</span><b>${esc(m.name)}</b><small>${s ? `фраза ${m.n}` : `сцена ${m.n}`}</small></button>`).join('')}</div>
      ${!S.files ? '<p class="stp-e">Смотрю файлы…</p>' : own.length || miss.length ? '' : `<p class="stp-e">Пока пусто. Перетащи сюда видео и фото${ed ? ' — или возьми из Отснятого' : ''}.</p>`}
      ${rest.length ? `<div class="stp-l">Звук и файлы</div>${rest.map((x) => `<a class="gx" href="${x.url || '#'}" ${x.url ? 'target="_blank" rel="noopener"' : ''}><span>${esc(nice(x.name))}</span><small>${x.size ? mb(x.size) : 'на Банке'}</small></a>`).join('')}` : ''}
      ${ed ? `<div class="stp-foot">${miss.some((m) => m.take) ? '<button type="button" class="pb o" data-a="shoot">Сниму сам</button>' : ''}<button type="button" class="pb o" data-a="add">Загрузить</button></div>` : ''}`;
  } else {
    f.b.innerHTML = S.all ? (S.all.length ? `<div class="mg">${S.all.map((x) => cell(x, S.pick?.name === x.name && S.pick?.reel === x.reel ? 'on' : '', x.title)).join('')}</div>` : '<p class="stp-e">В других рилсах пока ничего не снято.</p>') : '<p class="stp-e">Собираю кадры всех рилсов…</p>';
    if (!S.all) api('/api/footage').then((r) => { S.all = r.files.filter((x) => x.reel !== id); if (f.f.isConnected && (S.tab.material || 'reel') === 'all') redraw(); }).catch(() => toast('Не получилось прочитать Отснятое'));
  }
  const fileMenu = (x) => { const p = phraseOf(x.name); return x.reel ? [{label: 'Взять в этот рилс', run: () => take(x)}, {label: 'Открыть рилс', run: () => { location.hash = '#/reel/' + x.reel; }}] : [
    s && {head: 'К фразе'}, s && {row: s.blocks.map((b, i) => ({label: String(i + 1), on: p?.n === i + 1, run: () => toPhrase(x, b)}))}, s && {sep: true},
    x.url && {label: 'Скачать', run: () => { location.href = x.url + '&dl=1'; }}, ed && x.url && {label: 'Удалить', danger: true, run: async () => { if (!confirm(`Удалить ${x.name}?`)) return; await post('/api/files/delete', {reel: id, name: x.name}).catch(() => toast('Не получилось удалить')); S.pick = null; await stepFiles(id, true); redraw(); }}]; };
  const toPhrase = async (x, b) => { const j = (b.look || []).findIndex((y) => ['broll', 'frame'].includes(y.kind) && !y.file); await bind(j >= 0 ? {id: b.id, i: j} : {id: b.id, take: true}, x.name); redraw(); };
  const take = async (x) => { const r = await post('/api/footage/take', {reel: id, from: x.reel, name: x.name}).catch(() => null); if (!r?.name) return toast('Не получилось взять кадр'); const m = miss.find((y) => !y.take); if (m && S.want) await bind(S.want, r.name); S.want = null; toast('Кадр в этом рилсе'); await stepFiles(id, true); S.tab.material = 'reel'; S.pick = S.files.find((y) => y.name === r.name) || null; redraw(); };
  const find = (el) => (el.dataset.r ? S.all : files).find((x) => x.name === el.dataset.f && (!el.dataset.r || x.reel === el.dataset.r));
  f.b.querySelectorAll('[data-f]').forEach((el) => {
    el.onclick = () => { S.pick = find(el); S.view.material = 'shot'; redraw(); };
    el.oncontextmenu = (e) => { e.preventDefault(); e.stopPropagation(); ctxMenu(e, fileMenu(find(el))); };
  });
  f.b.querySelectorAll('[data-m]').forEach((el) => (el.onclick = (e) => { const m = miss[+el.dataset.m]; ctxMenu(e, [{head: short(m.name).slice(0, 40)}, {label: 'Загрузить файл', run: () => add(m.id ? m : null)}, m.take && {label: 'Снять с суфлёром', run: () => prompter(s, m.id, id)}, {label: 'Взять из Отснятого', run: () => { S.want = m.id ? m : null; S.tab.material = 'all'; redraw(); }}, {label: 'Пусть Claude поищет', run: () => chatOf()?.say(`Поищи в материалах всех рилсов проекта кадр «${m.name}»${m.n ? ` (${s ? 'фраза' : 'сцена'} ${m.n})` : ''} и положи его в sources/ этого рилса${m.id && !m.take ? `, в script.json у блока id=${m.id} поставь look[${m.i}].file и have=ready` : ''}. Нет такого — предложи похожие.`, `Найти кадр: ${short(m.name)}`)}]); }));
  $('[data-a="shoot"]', f.b)?.addEventListener('click', () => prompter(s, miss.find((m) => m.take)?.id, id));
  $('[data-a="add"]', f.b)?.addEventListener('click', () => add());
  f.b.ondragover = (e) => { if (!ed || ![...(e.dataTransfer?.types || [])].includes('Files')) return; e.preventDefault(); f.b.classList.add('over'); };
  f.b.ondragleave = (e) => { if (!f.b.contains(e.relatedTarget)) f.b.classList.remove('over'); };
  f.b.ondrop = (e) => { f.b.classList.remove('over'); if (!ed || !e.dataTransfer?.files.length) return; e.preventDefault(); e.stopPropagation(); upload(e.dataTransfer.files); };
  // The show
  if (view === 'draft' && s) draftShow(f.v, id, data, files);
  else { f.v._stop?.(); f.v._sig = null; shotShow(f.v, S.pick, S.pick && (phraseOf(S.pick.name)?.what || nice(S.pick.name)), S.pick?.reel && ed ? () => take(S.pick) : null); }
  if (!S.files) { await stepFiles(id); if (f.f.isConnected && $('#reelHost .stp') === f.f) redraw(); }
  else headNext(id, 'materials', data);
}
// One shot on the phone-size show, with its own play and bar.
function shotShow(host, x, name, take) {
  if (!x) { host.innerHTML = '<p class="stp-e">Выбери кадр слева.</p>'; return; }
  if (host.firstElementChild?.dataset.src === (x.url || x.name)) return;
  const vid = x.kind === 'video' && x.url;
  host.innerHTML = `<div class="ph9" data-src="${esc(x.url || x.name)}"><span class="fr9">${x.url ? (vid ? `<video src="${esc(x.url)}#t=0.1" preload="metadata" playsinline></video>` : media(x)) : '<span class="fr9-w">Файл на Банке. Подключи диск и верни рилс — кадр появится.</span>'}</span>
    <span class="ph9-c">${esc(name || '')}</span>${vid ? `<button type="button" class="ph9-p" aria-label="Смотреть">${PLAY(24)}</button><button type="button" class="ph9-b" aria-label="Перемотка"><i><b></b></i></button>` : ''}${take ? '<button type="button" class="pb p" style="position: absolute; right: 12px; top: 12px">Взять в рилс</button>' : ''}</div>`;
  const box = host.firstElementChild, v = $('video', box);
  if (take) $('.pb', box).onclick = (e) => { e.currentTarget.disabled = true; take(); };
  if (!vid) return;
  const btn = $('.ph9-p', box), bar = $('.ph9-b b', box), toggle = () => (v.paused ? v.play().catch(() => {}) : v.pause());
  btn.onclick = toggle; v.onclick = toggle;
  v.onplay = v.onpause = () => { box.classList.toggle('on', !v.paused); btn.innerHTML = v.paused ? PLAY(24) : PAUSE(24); btn.setAttribute('aria-label', v.paused ? 'Смотреть' : 'Пауза'); };
  v.ontimeupdate = () => { bar.style.width = `${(100 * v.currentTime) / (v.duration || 1)}%`; };
  $('.ph9-b', box).onclick = (e) => { const r = e.currentTarget.getBoundingClientRect(); v.currentTime = ((e.clientX - r.left) / r.width) * (v.duration || 0); };
}

// ---------- Правка ----------
const editView = (id) => stp(id).view.edit || 'video';
// The frame first (renderVersions draws the player into #vers), then the panel from what the version has.
function stageEdit(id, data) {
  const f = stepFrame(id, 'edit', {title: 'Правки', folded: true, views: [['video', 'Видео'], ['tracks', 'Дорожки']], view: editView(id), onView: (v) => { stp(id).view.edit = v; stageEdit(id, REEL_CACHE.get(id)?.data || data); }});
  if (!$('#vers', f.v)) f.v.innerHTML = '<div id="vers" aria-label="Сборка"></div>';
  headNext(id, 'edit', data);
  return renderVersions(id, data);
}
function editPanel(id, data, sel, cur) {
  const f = $('#reelHost > .stp[data-key="edit"]'), el = $('#vers');
  if (!f || !el) return;
  const gfx = sel === cur ? (CUT[id]?.graphics || data.cut?.graphics || []) : [], open = (data.edits || []).filter((e) => e.state === 'open').length;
  const title = gfx.length ? `Графика · ${gfx.length}` : open ? `Правки · ${open}` : 'Правки';
  $('.stp-h b', f).textContent = $('.stp-mini span', f).textContent = title;
  const vrow = $('.vrow', el), side = $('.stp-side', f), b = $('.stp-b', f), edl = $('.edl', el);
  side.replaceChildren(...(vrow ? [vrow] : []));
  const at = (g) => { const t = g.from?.t ?? g.t; return Number.isFinite(t) ? tc(t) : ''; };
  b.innerHTML = gfx.map((g, i) => `<button type="button" class="gx ${CUT[id]?._gfx?.sel === i ? 'on' : ''}" data-g="${i}">${g.url ? `<i style="background-image: url('${esc(g.url)}')"></i>` : ''}<span>${esc(g.label || g.id || 'Графика ' + (i + 1))}</span><small>${at(g)}</small></button>`).join('');
  if (edl) b.append(edl);
  b.querySelectorAll('[data-g]').forEach((x) => (x.onclick = () => {
    const i = +x.dataset.g, on = !x.classList.contains('on'), g = gfx[i], name = g.label || g.id;
    b.querySelectorAll('.gx').forEach((y) => y.classList.toggle('on', on && y === x));
    CUT[id]?._gfxPick?.(on ? i : -1);
    chatOf()?.pin?.(on ? {label: short(name).slice(0, 28), note: `(about the graphics element «${name}» id=${g.id || i} in graphics.json of ${cur.v})`, acts: [{label: 'Крупнее', text: 'Сделай крупнее'}, {label: 'Убрать', text: 'Убери этот элемент'}], onClear: () => { x.classList.remove('on'); CUT[id]?._gfxPick?.(-1); }} : null);
  }));
  if (sel) stepChat('edit', null);
  headNext(id, 'edit', data);
}

// ---------- Обложка ----------
function stageCover(id, data) {
  const pub = data.publish || {}, S = stp(id), ed = canEdit(), cur = data.versions[0];
  const caps = Array.isArray(pub.captions) && pub.captions.length ? pub.captions : [{platform: 'Instagram', text: section(data.readme, 'Подпись').trim() || section(data.readme, 'Caption').trim()}];
  const tab = S.tab.cover || 'cover', view = S.view.cover || 'cover', redraw = () => stageCover(id, data);
  const f = stepFrame(id, 'cover', {title: tab === 'cover' ? 'Обложка' : 'Выкладка', tabs: [['cover', 'Обложка'], ['post', 'Выкладка']], tab, onTab: (t) => { S.tab.cover = t; S.view.cover = t === 'post' ? 'reels' : 'cover'; redraw(); },
    views: [['cover', 'Обложка'], ['grid', 'В сетке'], ['reels', 'Как увидят']], view, onView: (v) => { S.view.cover = v; coverShow(); f2seg(v); }});
  const f2seg = (v) => f.f.querySelectorAll('.stp-seg button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.k === v));
  f.f.querySelectorAll('.stp-seg button').forEach((b) => (b.onclick = () => { S.view.cover = b.dataset.k; f2seg(b.dataset.k); coverShow(); }));
  headNext(id, 'publish', data);
  if (!cur) { f.b.innerHTML = '<p class="stp-e">Обложку выбирают из готового видео. Сначала собери ролик на шаге «Правка».</p>'; f.v.innerHTML = ''; return; }
  const it = ITEMS?.items.find((x) => x.ref?.kind === 'reel' && x.ref.id === id);
  const file = cur.files.find((x) => x.kind === 'cover') || cur.files.find((x) => x.kind === 'thumb'), vid = cur.files.filter((x) => /\.(mp4|mov|webm)$/i.test(x.name)).sort((a, b) => a.size - b.size)[0];
  const q = `reel=${encodeURIComponent(id)}&v=${encodeURIComponent(cur.v)}`;
  const c = S.cov?.v === cur.v ? S.cov : null;
  const picked = () => S.dz && c?.designs.find((d) => d.id === S.dz) || c?.designs.find((d) => d.id === c.chosen);
  const image = () => S.frame?.url || picked()?.url || c?.cover || file?.url || null;
  const coverShow = () => {
    const v = S.view.cover || 'cover', acc = caps[0] || {}, w = Math.max(200, Math.min(322, Math.floor((f.v.clientHeight - 20) / 2.17)));
    const base = {kind: 'reel', media: vid ? {type: 'video', url: vid.url} : null, cover: image(), name: projName(), reel: data.template, grid: (OV?.reels || []).filter((r) => r.id !== id && r.thumb).slice(0, 8).map((r) => ({url: r.thumb, kind: 'reel'})), caption: $('#cap0')?.value ?? acc.text, platform: acc.platform, account: acc.account, profile: igFor(acc)};
    if (v !== 'cover') { f.v.innerHTML = Preview.phone(Preview.frame(v, base), {w, light: Preview.light(v, base)}); return; }
    if (S.scrub) {
      if ($('#cvV', f.v)) return;
      f.v.innerHTML = `<div class="ph9"><span class="fr9"><video id="cvV" src="${esc(c?.source?.url || cur.preview?.video || vid?.url || '')}" muted playsinline preload="auto"></video></span><span style="position: absolute; left: 0; right: 0; top: 12.5%; height: 75%; border: dashed rgba(255,255,255,.6); border-width: 1.5px 0; pointer-events: none" title="Что останется в сетке"></span></div>`;
      scrubWire(); return;
    }
    const u = image();
    f.v.innerHTML = `<div class="ph9"><span class="fr9">${u ? `<img src="${esc(u)}" alt="Обложка">` : '<span class="fr9-w">Обложки ещё нет — выбери кадр слева</span>'}</span></div>`;
  };
  const get = async () => { S.cov = {...(await api('/api/cover?' + q)), v: cur.v}; if (f.f.isConnected) redraw(); };
  if (tab === 'post') {
    const pick = (v, k) => v.files.filter((y) => y.kind === k).sort((a, b) => b.size - a.size)[0];
    const vs = data.versions.filter((v) => pick(v, 'master') || pick(v, 'copy')), d = new Date(Date.now() + 3600e3); d.setMinutes(0, 0, 0);
    const best = vs.find((v) => v.v === data.ready) || vs.find((v) => pick(v, 'master')) || vs[0];
    const when = it?.at ? it.at.slice(0, 16) : new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16);
    f.b.innerHTML = `${caps.map((y, i) => `<div class="stp-l">Подпись · ${esc(y.platform || 'Площадка')} · <span data-len="${i}">${(y.text || '').length}</span></div><div class="cap"><textarea class="f" id="cap${i}" ${ed ? '' : 'readonly'} aria-label="Подпись" placeholder="Подписи ещё нет">${esc(y.text || '')}</textarea></div>`).join('')}
      <div class="stp-foot">${ed ? `<button type="button" class="pb o" data-a="caps">${pub.captions ? 'Переписать' : 'Написать подписи'}</button>` : ''}<button type="button" class="pb o" data-a="copy">Скопировать</button></div>
      ${(pub.checks || []).map((y) => `<div class="stp-row" style="font-size: 13px"><span style="color: ${y.ok ? 'var(--green)' : 'var(--amber)'}; font-weight: 700">${y.ok ? '✓' : '!'}</span><span style="flex: 1">${esc(y.text)}</span></div>`).join('')}
      ${vs.length ? `<div class="stp-l">Файлы</div>${vs.map((v) => { const m = pick(v, 'master'), y = m || pick(v, 'copy'); return `<a class="gx" href="${y.url}&dl=1"><span>${esc(vName(v))}${m ? '' : ' · черновик'}</span><small>${mb(y.size)} ↓</small></a>`; }).join('')}${file ? `<a class="gx" href="${file.url}&dl=1"><span>Обложка</span><small>↓</small></a>` : ''}` : ''}
      ${ed && vs.length ? `<div class="stp-l">Прислать в Телеграм</div><div class="stp-row"><input class="f" type="datetime-local" id="pubAt" value="${esc(when)}" aria-label="Когда">${vs.length > 1 ? `<select class="f" id="pubVer" aria-label="Версия">${vs.map((v) => `<option ${v === best ? 'selected' : ''} value="${esc(v.v)}">${esc(vName(v))}</option>`).join('')}</select>` : ''}<button type="button" class="pb" data-a="plan">Запланировать</button></div>` : ''}
      ${(data.outbox || []).map((o) => `<div class="stp-row" style="font-size: 13px"><span style="flex: 1">${new Date(o.at).toLocaleString('ru', {weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'})}</span><span class="muted">${esc(o.state === 'sent' ? 'отправлено' : o.state === 'error' ? 'не ушло' : 'ждёт')}</span>${ed && o.state !== 'sent' ? `<button type="button" class="pb o" data-cancel="${esc(o.id)}">Отменить</button>` : ''}</div>`).join('')}<div data-ig></div>`;
    const ig = igPublished(it, () => drawStage(id, 'publish')); if (ig) $('[data-ig]', f.b).append(ig);
    f.b.querySelectorAll('.cap textarea').forEach((t, i) => (t.oninput = () => { $(`[data-len="${i}"]`, f.b).textContent = t.value.length; if (!i) coverShow(); }));
    $('[data-a="caps"]', f.b)?.addEventListener('click', () => chatOf()?.say('Напиши подписи к этому рилсу для каждой площадки и проверку перед выкладкой в publish.json.', 'Написать подписи'));
    $('[data-a="copy"]', f.b)?.addEventListener('click', () => copyText($('#cap0').value));
    $('[data-a="plan"]', f.b)?.addEventListener('click', async () => {
      const r = await post('/api/publish', {reel: id, version: $('#pubVer')?.value || best.v, at: new Date($('#pubAt').value).toISOString(), caption: $('#cap0').value, platform: caps[0].platform}).catch(() => null);
      toast(r ? 'Запланировано — бот пришлёт пакет в Телеграм' : 'Не получилось запланировать'); drawStage(id, 'publish');
    });
    f.b.querySelectorAll('[data-cancel]').forEach((b) => (b.onclick = async () => { await post('/api/publish/cancel', {id: b.dataset.cancel}).catch(() => null); drawStage(id, 'publish'); }));
  } else if (!c) {
    f.b.innerHTML = '<p class="stp-e">Смотрю обложку…</p>';
    get().catch(() => { f.b.innerHTML = '<p class="stp-e">Не удалось открыть обложку.</p>'; });
  } else {
    const rub = c.rubric || S.rubric || 'useful';
    const words = (x) => rub === 'memes' ? x.caption || '' : rub === 'beauty' ? x.place || '' : [x.t1, x.t2].filter(Boolean).join(' ');
    const own = c.texts.length ? '' : words(c.text || {});
    f.b.innerHTML = `${c.designs.length ? `<div class="cvs">${c.designs.map((d) => `<button type="button" class="mg-i ${picked()?.id === d.id && !S.scrub ? 'on' : ''}" data-d="${esc(d.id)}"><span class="fr9"><img src="${d.url}" alt=""></span><b>${esc(d.name)}</b>${c.chosen === d.id ? '<small>сейчас обложка</small>' : ''}</button>`).join('')}</div>${ed && S.dz && S.dz !== c.chosen ? '<button type="button" class="pb p" data-a="pick">Сделать обложкой</button>' : ''}` : ''}
      <div class="stp-l">Кадр из видео</div><div class="cvs s" id="cvSug">${(S.sug || []).map((x) => `<button type="button" class="mg-i" data-t="${x.t}"><span class="fr9" style="border-radius: 8px"><img src="${x.url}" alt="Кадр ${tc(x.t)}"></span></button>`).join('') || '<span class="stp-e">ищу резкие кадры…</span>'}</div>
      ${S.scrub ? `<input type="range" class="cv-r" id="cvR" min="0" max="100" step="0.01" value="0" aria-label="Перемотка"><div class="stp-row"><b id="cvT" style="font-variant-numeric: tabular-nums">0:00,00</b><span style="flex: 1"></span><button type="button" class="pb" data-a="prev" aria-label="Кадр назад">←</button><button type="button" class="pb" data-a="next" aria-label="Кадр вперёд">→</button>${ed ? '<button type="button" class="pb p" data-a="frame">Взять кадр</button>' : ''}</div>` : ''}
      <div class="stp-l">Надпись</div>
      ${!c.frame ? '<p class="stp-e">Сначала выбери кадр — потом Claude предложит надписи.</p>' : `${c.texts.slice(0, 4).map((x, i) => `<button type="button" class="gx" data-x="${i}" ${ed ? '' : 'disabled'} title="${esc(x.why || '')}"><span style="white-space: normal">${esc(words(x))}</span></button>`).join('')}
        ${ed ? `<form class="stp-row" data-own><input class="f" style="flex: 1; min-width: 0; min-height: 44px" maxlength="36" placeholder="Своя надпись" value="${esc(own)}" aria-label="Своя надпись"><button class="pb">Собрать</button></form>${c.texts.length ? '' : '<div class="stp-foot"><button type="button" class="pb o" data-a="texts">Предложить 4 надписи</button></div>'}` : ''}`}
      ${!c.rubric && c.rubrics?.length ? `<div class="stp-l">Рубрика</div><select class="f" id="cvRub" style="min-height: 36px; border-radius: 10px">${c.rubrics.map((r) => `<option value="${esc(r.id)}" ${r.id === rub ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select>` : ''}`;
    if (!S.sug) api('/api/cover/suggest?' + q).then((r) => { S.sug = r.suggest || []; if (f.f.isConnected && (S.tab.cover || 'cover') === 'cover') redraw(); }).catch(() => { S.sug = []; });
    const build = async (text) => { f.b.querySelectorAll('button').forEach((b) => (b.disabled = true)); toast('Собираю варианты — около 15 секунд'); try { await post('/api/cover/build', {reel: id, v: cur.v, text, rubric: rub}); S.scrub = false; S.frame = null; S.dz = null; chatOf()?.pin?.(null); } catch (e) { toast(e.status === 409 ? 'Обложка уже собирается' : 'Не собралось: каждая строка надписи — до 18 знаков'); } get(); };
    f.b.querySelectorAll('[data-d]').forEach((b) => (b.onclick = () => { S.dz = b.dataset.d; S.scrub = false; S.frame = null; S.view.cover = S.view.cover === 'reels' ? 'cover' : S.view.cover; redraw(); }));
    f.b.querySelectorAll('[data-t]').forEach((b) => (b.onclick = () => { S.scrub = true; S.st = Number(b.dataset.t); S.view.cover = 'cover'; redraw(); }));
    f.b.querySelectorAll('[data-x]').forEach((b) => (b.onclick = () => build(c.texts[+b.dataset.x])));
    // Two lines of at most 18 characters: the words split where the first line is full.
    $('[data-own]', f.b)?.addEventListener('submit', (e) => { e.preventDefault(); const w = $('input', e.target).value.trim().split(/\s+/).filter(Boolean); if (!w.length) return; let a = ''; while (w.length > 1 && (a + ' ' + w[0]).trim().length <= Math.min(18, Math.ceil((a + ' ' + w.join(' ')).length / 2) + 4)) a = (a + ' ' + w.shift()).trim(); if (!a) a = w.shift(); build({t1: a, t2: w.join(' '), caption: [a, ...w].join(' '), place: [a, ...w].join(' ').slice(0, 18)}); });
    $('[data-a="texts"]', f.b)?.addEventListener('click', () => chatOf()?.say(`${c.frame.note || `(the cover of this reel, version ${cur.v}, frame ${c.frame.t} s)`}\nПредложи четыре текста для обложки.`, 'Предложить 4 надписи'));
    $('[data-a="pick"]', f.b)?.addEventListener('click', async () => { try { await post('/api/cover/pick', {reel: id, v: cur.v, id: S.dz}); } catch { return toast('Не вышло сохранить обложку'); } toast('Обложка готова'); S.dz = null; S.cov = null; REEL_CACHE.delete(id); drawStage(id, 'publish'); });
    $('#cvRub')?.addEventListener('change', (e) => { S.rubric = e.target.value; redraw(); });
    // Claude writes the texts during its turn: look again until they are there.
    clearTimeout(S.poll);
    if (c.frame && !c.texts.length && chatOf()?.busy?.()) S.poll = setTimeout(() => f.f.isConnected && get().catch(() => {}), 4000);
  }
  const scrubWire = () => {
    const v = $('#cvV'), R = $('#cvR'), T = $('#cvT'), fmt = (t) => `${tc(t)},${String(Math.floor((t % 1) * 100)).padStart(2, '0')}`;
    if (!v || !R) return;
    const seek = (t) => { v.pause(); S.st = v.currentTime = Math.max(0, Math.min(v.duration || t, t)); };
    v.onloadedmetadata = () => { R.max = v.duration; seek(S.st ?? c.frame?.t ?? 0); };
    v.ontimeupdate = v.onseeked = () => { T.textContent = fmt(v.currentTime); R.value = v.currentTime; };
    R.oninput = () => seek(Number(R.value));
    $('[data-a="prev"]', f.b).onclick = () => seek(v.currentTime - 1 / 25); $('[data-a="next"]', f.b).onclick = () => seek(v.currentTime + 1 / 25);
    if (v.readyState) v.onloadedmetadata();
    $('[data-a="frame"]', f.b)?.addEventListener('click', async (e) => {
      const b = e.currentTarget; b.disabled = true; b.textContent = 'Вырезаю…';
      let r; try { r = await post('/api/cover/frame', {reel: id, v: cur.v, t: v.currentTime, rubric: c.rubric || S.rubric || 'useful'}); } catch { b.disabled = false; b.textContent = 'Взять кадр'; return toast('Не вышло вырезать кадр'); }
      S.scrub = false; S.frame = {url: r.frame.url}; S.dz = null;
      chatOf()?.pin?.({label: `Кадр ${fmt(r.frame.t)}`, note: r.note, acts: [{label: 'Предложить 4 надписи', text: 'Предложи четыре текста для обложки.'}], onClear: () => {}});
      get();
    });
  };
  if (S.scrub) $('#cvV', f.v)?.closest('.ph9').remove();
  coverShow();
}

// A reel without a text by phrases: Claude is writing it, or it is an older one with scenes or a script in its README.
function stageNoText(id, data) {
  const writing = sessionStorage.getItem('sxWriting:' + id) && !Array.isArray(data.scenes);
  const sc = Array.isArray(data.scenes) ? data.scenes : null, script = section(data.readme, 'Сценарий');
  const f = stepFrame(id, 'text', {title: 'Текст', menu: canEdit() && !writing ? () => [{label: 'Разложить на фразы', run: split}] : null});
  const split = () => { sessionStorage.setItem('sxWriting:' + id, '1'); chatOf()?.say('Разложи текст этого рилса на смысловые блоки в script.json: крючок, каждая мысль, призыв — по 1–3 фразы, как это прозвучит. Идея и сценарий — из README.', 'Разложить на фразы'); stageNoText(id, data); };
  headNext(id, 'script', data);
  if (writing) {
    f.b.innerHTML = [0, 1, 2].map((i) => `<div class="sr ${i ? '' : 'wr'}"><div class="sr-l"><b class="sr-n">${i + 1}</b><span class="sr-x muted">${i ? '…' : 'Claude пишет текст, около минуты'}</span>${i ? '' : '<span class="sr-e">пишу…</span>'}</div></div>`).join('');
    f.v.innerHTML = '<p class="stp-e">Черновой показ появится вместе с текстом.</p>';
    // The phrases show as soon as the file is written, without waiting for the end of Claude's turn.
    if (f.f._poll) return;
    f.f._poll = setInterval(async () => {
      if (!f.f.isConnected || !location.hash.startsWith('#/reel/' + id)) return clearInterval(f.f._poll);
      const d = await getReel(id).catch(() => null);
      if (d?.script && f.f.isConnected) { clearInterval(f.f._poll); drawStage(id, reelTab() || 'script', d); }
    }, 2500);
    return;
  }
  f.b.innerHTML = sc ? sc.map((x, i) => `<div class="sr" data-sc="${i}"><div class="sr-l"><b class="sr-n">${i + 1}</b><span class="sr-x">${esc(x.sound || x.text || x.name || '')}</span></div></div>`).join('')
    : `<p class="stp-e">${script.trim() ? 'Текст этого рилса записан целиком, без разбивки на фразы.' : 'Текста пока нет. Расскажи идею в чате — Claude напишет.'}</p>${canEdit() && script.trim() ? '<div class="stp-foot"><button type="button" class="pb" data-a="split">Разложить на фразы</button></div>' : ''}`;
  $('[data-a="split"]', f.b)?.addEventListener('click', split);
  f.v.innerHTML = sc ? `<div class="sbd">${sc.map((x, i) => `<div class="sbd-i"><span class="fr9"><span class="fr9-w">${esc(short(x.screen || x.name).slice(0, 80))}</span>${x.text ? `<span class="fr9-g">${esc(x.text)}</span>` : ''}</span><b>${i + 1} · ${esc(x.t || '')}</b><span>${esc(x.name || '')}</span></div>`).join('')}</div>`
    : script.trim() ? `<div class="md" style="max-width: 640px; max-height: 100%; overflow-y: auto; align-self: flex-start; padding: 12px 0">${md(script)}</div>` : '';
}
