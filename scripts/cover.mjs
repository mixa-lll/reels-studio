#!/usr/bin/env node
// The reel cover from the command line — the same generator as the studio page and the Telegram button
// (web/cover.mjs → template/src/cover), so every cover has the same places and sizes. Never draw a cover by hand
// (HTML, the reel's own `Cover` still, a copy of the cover code in the reel's project).
//
//   node scripts/cover.mjs <reel dir> <vN> --t <sec> --rubric useful|news|memes|beauty --text '<json>' [--date "7 декабря"] [--plate "Наш сервис"] [--design <id>]
//
// --text is one entry of texts.json: {"t1", "t2", "right", "series", "zone", "zoneAlt", "items", "caption", "place"}.
// Without --design it renders every design and lists them (d1.png …); with --design it also makes that one
// the version's cover: versions/<vN>/cover.png (1080×1920) and cover-3x4.png (what the profile grid shows).
import {join, resolve} from 'node:path';
import * as cover from '../web/cover.mjs';

const [reelArg, v, ...rest] = process.argv.slice(2);
const opt = {};
for (let i = 0; i < rest.length; i += 2) opt[rest[i].replace(/^--/, '')] = rest[i + 1];
if (!reelArg || !/^v\d+$/.test(v || '') || opt.t == null || !opt.rubric || !opt.text) {
  console.error('usage: node scripts/cover.mjs <reel dir> <vN> --t <sec> --rubric useful|news|memes|beauty --text \'<json>\' [--date "7 декабря"] [--plate "…"] [--design <id>]');
  process.exit(1);
}
const reel = resolve(reelArg);
try {
  const text = JSON.parse(opt.text);
  cover.checkText(text, opt.rubric, {plate: opt.plate, date: opt.date});
  const st0 = cover.takeFrame(reel, v, Number(opt.t), 'agent');
  console.log(`frame ${st0.frame.t} s${st0.frame.person ? ' + host cut out' : ' (no mask: «кадр целиком» only)'}`);
  const st = await cover.build(reel, v, {text, rubric: opt.rubric, plate: opt.plate, date: opt.date}, {cache: join(import.meta.dirname, '..', 'data', 'cover-cache')});
  for (const d of st.designs) console.log(`${d.id}\t${d.name}\t${join(reel, 'versions', v, 'cover', d.file)}`);
  if (opt.design) {
    cover.choose(reel, v, opt.design);
    console.log(`cover: ${join(reel, 'versions', v, 'cover.png')} + cover-3x4.png`);
  }
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
