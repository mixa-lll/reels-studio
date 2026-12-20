// A reel cover drawn by the brand's cover system («Правила: обложки, метки, формы», 26.11.2026) and
// the top-bar spec («ПЛАШКА.md» + top-bar.css, 29.11.2026): one row at the top left — type plate →
// series square «№ 2» → mono line — 90 high at x 64, y 304 (tile 64/64); nothing at the top right (Instagram's
// icon sits in the 200×200 corner); the headline ends no lower than y 1616. 1080×1920; everything
// that matters stays inside the 3:4 grid tile Instagram cuts from the middle (y 240–1680).
import React from 'react';
import {AbsoluteFill, Img} from 'remotion';
import {loadFont as geist} from '@remotion/google-fonts/Geist';
import {loadFont as geistMono} from '@remotion/google-fonts/GeistMono';
import G from './geometry.json';

export type CoverProps = {
  rubric: 'useful' | 'news' | 'memes' | 'beauty';
  /** What stands behind the host: a word, a number, a list or nothing (the photo alone). */
  zone: 'word' | 'number' | 'list' | 'plates' | 'none';
  zoneText?: string;
  items?: string[];
  /** The type label: «Полезное», «Новость · 21 ноября». Memes and beauty have none. */
  label?: string;
  /** A series number rides beside the label: «№ 2». */
  series?: string;
  /** The mono line right after the plates in the same row (the series, the topic or «рилс 31 · …»), lowercase. */
  right?: string;
  /** The headline: up to two lines, thin; the second is highlighted in news. */
  t1: string;
  t2?: string;
  /** Memes: the caption on the tilted plate and where the plate stands. */
  caption?: string;
  memeLayout?: 'top' | 'bottom' | 'cut';
  /** Beauty: the place line, mono. */
  place?: string;
  frame: string;
  person?: string;
};

const F = geist('normal', {weights: ['300', '400', '500', '600', '800'], subsets: ['latin', 'cyrillic']}).fontFamily;
const M = geistMono('normal', {weights: ['400', '500'], subsets: ['latin', 'cyrillic']}).fontFamily;
const RED = '#EE4224', INK = '#151612', SNOW = '#F5F1EA';
const fit = (text: string, base: number, width = 950, k = 0.56) => Math.min(base, Math.floor(width / (Math.max(1, text.length) * k)));

const L = G.label, B = G.bar;
// The plate's height is the row's (G.bar.h) — never by the text.
const Plate: React.FC<{bg: string; ink?: string; ring?: boolean; children: React.ReactNode; icon?: 'bolt' | 'bookmark'}> = ({bg, ink = '#fff', ring, children, icon}) => (
  <div style={{display: 'inline-flex', alignItems: 'center', gap: L.gap, height: B.h, boxSizing: 'border-box', flex: 'none', background: bg, color: ink, fontFamily: F, fontSize: L.font, fontWeight: L.weight, letterSpacing: '-0.01em', lineHeight: 1, padding: `0 ${L.padX}px`, borderRadius: L.radius, whiteSpace: 'nowrap', boxShadow: ring ? 'inset 0 0 0 1.5px rgba(21,22,18,.14)' : undefined}}>
    {icon === 'bolt' && <svg viewBox="0 0 24 24" width={L.icon} height={L.icon} fill={ink} style={{flex: 'none', display: 'block'}}><path d="M13.5 2 4.5 13.5h6L9.5 22l10-12.5h-6.2Z" /></svg>}
    {icon === 'bookmark' && <svg viewBox="0 0 24 24" width={L.icon} height={L.icon} fill={ink} style={{flex: 'none', display: 'block'}}><path d="M6.5 3.5h11a1 1 0 0 1 1 1v16.2l-6.5-4.6-6.5 4.6V4.5a1 1 0 0 1 1-1Z" /></svg>}
    <span>{children}</span>
  </div>
);

const Smile: React.FC = () => (
  <svg viewBox="0 0 24 24" width={G.meme.icon.size} height={G.meme.icon.size} style={{display: 'block'}}>
    <rect x="10.6" y="1" width="2.8" height="5" fill="#fff" /><rect x="3" y="6" width="18" height="15" rx="4" fill="#fff" />
    <circle cx="8.6" cy="11.6" r="1.5" fill={INK} /><circle cx="15.4" cy="11.6" r="1.5" fill={INK} />
    <path d="M7.6 15.2c1.2 1.9 2.8 2.7 4.4 2.7s3.2-.8 4.4-2.7" fill="none" stroke={INK} strokeWidth="1.7" strokeLinecap="round" />
  </svg>
);

// «Выделение как в телефоне» — only news: a half-red field with two handles.
const Highlight: React.FC<{children: React.ReactNode}> = ({children}) => (
  <span style={{position: 'relative', display: 'inline-block', whiteSpace: 'nowrap', background: 'rgba(238,66,36,0.42)', padding: '0 0.05em'}}>
    {children}
    <span style={{position: 'absolute', left: '-0.03em', top: '-0.02em', bottom: 0, width: '0.045em', background: RED}} />
    <span style={{width: '0.16em', height: '0.16em', borderRadius: '50%', background: RED, position: 'absolute', left: '-0.088em', top: '-0.16em'}} />
    <span style={{position: 'absolute', right: '-0.03em', top: 0, bottom: '-0.02em', width: '0.045em', background: RED}} />
    <span style={{width: '0.16em', height: '0.16em', borderRadius: '50%', background: RED, position: 'absolute', right: '-0.088em', bottom: '-0.16em'}} />
  </span>
);

const Photo: React.FC<{src: string; style?: React.CSSProperties}> = ({src, style}) => (
  <Img src={src} style={{position: 'absolute', left: 0, top: 0, width: 1080, height: 1920, objectFit: 'cover', ...style}} />
);

export const CoverDS: React.FC<CoverProps> = (p) => {
  const behind = p.zone !== 'none' && !!p.person && (p.rubric === 'useful' || p.rubric === 'news');
  const hl = p.rubric === 'news';
  const serv = /^наш сервис/i.test(p.label || '');
  return (
    <AbsoluteFill style={{background: INK, fontFamily: F, overflow: 'hidden'}}>
      {behind ? (
        <>
          <Photo src={p.frame} style={{filter: 'brightness(.88)'}} />
          {p.zone === 'word' && <div style={{position: 'absolute', left: 0, top: G.zone.y, width: 1080, textAlign: 'center', fontWeight: 800, letterSpacing: '-0.055em', lineHeight: 0.9, color: '#fff', whiteSpace: 'nowrap'}}>
            {/* «открытие\nсезона»: каждая строка своим кеглем во всю ширину */}
            {(p.zoneText || '').split('\n').map((l, i) => <div key={i} style={{fontSize: fit(l, G.zone.word, 950, 0.66)}}>{l}</div>)}
          </div>}
          {p.zone === 'number' && <div style={{position: 'absolute', left: 0, top: G.zone.y, width: 1080, textAlign: 'center', fontSize: fit(p.zoneText || '', G.zone.number), fontWeight: 300, letterSpacing: '-0.055em', lineHeight: 0.9, color: '#fff', whiteSpace: 'nowrap'}}>{p.zoneText}</div>}
          {p.zone === 'list' && (
            <div style={{position: 'absolute', left: G.zone.list.x, top: G.zone.list.y, width: 860, fontSize: G.zone.list.font, fontWeight: 500, lineHeight: 1.12, letterSpacing: '-0.04em', color: 'rgba(255,255,255,.9)'}}>
              {(p.items || []).slice(0, 4).map((t, i) => <div key={i} style={{opacity: [1, 0.6, 0.35, 0.18][i]}}>{t}</div>)}
            </div>
          )}
          {p.zone === 'plates' && (p.items || []).slice(0, 4).map((t, i) => {
            // факты плоскими плашками вокруг головы, за ведущим: первая красная, остальные белые; слева-справа лесенкой
            const pos = [{left: 64, top: 430}, {right: 64, top: 560}, {right: 64, top: 725}, {left: 64, top: 760}][i];  // голова посередине: слева одна, справа столбиком
            return <div key={i} style={{position: 'absolute', ...pos, maxWidth: i ? 400 : 330, padding: i ? '16px 26px 20px' : '18px 30px 22px', borderRadius: 14, background: i ? SNOW : RED, color: i ? INK : '#fff',
              fontSize: i ? 46 : 56, fontWeight: i ? 600 : 800, letterSpacing: '-0.035em', lineHeight: 1.08, whiteSpace: 'pre-line'}}>{t}</div>;
          })}
          <Img src={p.person!} style={{position: 'absolute', left: 0, top: 0, width: 1080, height: 1920, objectFit: 'cover'}} />  {/* ведущий в своём свете, фон чуть темнее (.88): сильнее — Миша «светится», так же — тёмный */}
          <div style={{position: 'absolute', inset: 0, background: 'linear-gradient(180deg, rgba(21,22,18,0) 42%, rgba(21,22,18,0.92) 100%)'}} />
        </>
      ) : (
        <>
          <Photo src={p.frame} />
          <div style={{position: 'absolute', inset: 0, background: 'linear-gradient(180deg, rgba(21,22,18,0.3), rgba(21,22,18,0) 45%)'}} />
          <div style={{position: 'absolute', inset: 0, background: `linear-gradient(180deg, rgba(21,22,18,0) 55%, rgba(21,22,18,${p.rubric === 'beauty' ? 0.35 : 0.75}) 100%)`}} />
        </>
      )}

      {(p.rubric === 'useful' || p.rubric === 'news') && (
        <>
          {/* A light dim under the row so the mono line reads on a bright photo; the plates are opaque. */}
          {/* Full strength above the tile too, so the full-size reel shows no hard edge at y 240. */}
          {p.right && <div style={{position: 'absolute', left: 0, right: 0, top: 0, height: G.topscrim.y + G.topscrim.h, background: `linear-gradient(180deg, rgba(21,22,18,${G.topscrim.alpha}) ${G.topscrim.y}px, rgba(21,22,18,0))`}} />}
          <div style={{position: 'absolute', left: B.x, top: B.y, height: B.h, maxWidth: B.maxRight - B.x, display: 'flex', alignItems: 'center', gap: G.series.gap, overflow: 'hidden'}}>
            {p.rubric === 'news' ? <Plate bg={RED} icon="bolt">{p.label || 'Новость'}</Plate>
              : serv ? <Plate bg="#fff" ink={RED} ring>{p.label}</Plate>
              : <Plate bg={INK} icon="bookmark">{p.label || 'Полезное'}</Plate>}
            {p.series && <div style={{display: 'inline-flex', alignItems: 'center', height: B.h, boxSizing: 'border-box', flex: 'none', background: '#fff', color: INK, fontSize: L.font, fontWeight: L.weight, letterSpacing: '-0.01em', lineHeight: 1, padding: `0 ${G.series.padX}px`, borderRadius: L.radius, whiteSpace: 'nowrap'}}>{p.series}</div>}
            {p.right && <span style={{marginLeft: G.meta.gap - G.series.gap, fontFamily: M, fontWeight: 400, fontSize: G.meta.font, lineHeight: 1, color: 'rgba(255,255,255,.86)', whiteSpace: 'nowrap', overflow: 'hidden', minWidth: 0}}>{p.right}</span>}
          </div>
          <div style={{position: 'absolute', left: G.title.x, top: G.title.y, fontSize: G.title.font, fontWeight: G.title.weight, color: '#fff', lineHeight: G.title.lineHeight, letterSpacing: `${G.title.tracking}em`}}>
            <div style={{whiteSpace: 'nowrap'}}>{p.t1}</div>
            {p.t2 && (hl ? <Highlight>{p.t2}</Highlight> : <div style={{whiteSpace: 'nowrap'}}>{p.t2}</div>)}
          </div>
        </>
      )}

      {p.rubric === 'memes' && (
        <>
          <div style={{position: 'absolute', left: G.meme.icon.x, top: G.meme.icon.y}}><Smile /></div>
          {p.memeLayout === 'cut' ? (
            <div style={{position: 'absolute', left: 0, top: 0, width: 1080, height: 760, background: '#fff', clipPath: 'polygon(0 0, 1080px 0, 1080px 560px, 0 760px)'}}>
              <div style={{position: 'absolute', left: 64, top: 380, width: 900, fontSize: 62, fontWeight: 500, lineHeight: 1.12, letterSpacing: '-0.035em', color: INK}}>{p.caption}</div>
            </div>
          ) : (
            <div style={{position: 'absolute', left: G.meme.plate.x, top: p.memeLayout === 'bottom' ? G.meme.plate.bottom : G.meme.plate.top, width: G.meme.plate.w, boxSizing: 'border-box', background: '#fff', borderRadius: 20, padding: '44px 48px', transform: `rotate(${p.memeLayout === 'bottom' ? 3 : -3}deg)`, fontSize: 62, fontWeight: 500, lineHeight: 1.12, letterSpacing: '-0.035em', color: INK}}>{p.caption}</div>
          )}
        </>
      )}

      {p.rubric === 'beauty' && p.place && <div style={{position: 'absolute', left: G.place.x, top: G.place.y, fontFamily: M, fontSize: G.place.font, lineHeight: 1.3, color: 'rgba(255,255,255,.86)'}}>{p.place}</div>}
    </AbsoluteFill>
  );
};
