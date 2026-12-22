// site-sections: the pure helpers (kind guess, ids, numbering, path rewriting). No browser here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { kindFor, sectionId, pageSlug, nextNumber, wordCount, absolutize, prefixed, listOf, mergeSections, notesFor, isSettled, unionText, pickStills, orderStills, pngPixels, isFlat, framesAlike, threeOf, onceOnly } from '../site-sections.mjs';
import { tmpDir, rm } from './helpers.mjs';

test('kindFor: the first section is the hero, a footer is a footer, appended pages have no hero', () => {
  assert.equal(kindFor({ n: 1, heading: 'Anything', tag: 'section' }), 'hero');
  assert.equal(kindFor({ n: 5, heading: 'Contact', tag: 'footer' }), 'footer');
  assert.equal(kindFor({ n: 9, heading: 'Our work', tag: 'section', allowHero: false }), 'proof');
  assert.equal(kindFor({ n: 9, heading: 'Welcome', tag: 'section', allowHero: false }), 'other');
});

test('kindFor: quotes, steps, prices, logos, problem, features', () => {
  assert.equal(kindFor({ n: 4, heading: 'What our clients say', counts: { quotes: 3 } }), 'testimonials');
  assert.equal(kindFor({ n: 4, heading: 'Loved by founders', counts: {} }), 'testimonials');
  assert.equal(kindFor({ n: 3, heading: 'How it works', counts: { steps: 3 } }), 'process');
  assert.equal(kindFor({ n: 3, heading: 'Three easy things', counts: { steps: 4 } }), 'process');
  assert.equal(kindFor({ n: 5, heading: 'Simple plans', text: '$29 per month $99 per month', counts: { prices: 2 } }), 'pricing');
  assert.equal(kindFor({ n: 2, heading: 'Trusted by teams', text: 'a b c', counts: { logos: 6 } }), 'logos');
  assert.equal(kindFor({ n: 3, heading: "You're solving the right problem the wrong way.", counts: {} }), 'problem');
  assert.equal(kindFor({ n: 3, heading: 'Introducing Sprout', counts: {} }), 'solution');
  assert.equal(kindFor({ n: 4, heading: 'Pick your entry point', counts: { cards: 4 } }), 'features');
  assert.equal(kindFor({ n: 6, heading: 'Frequently asked questions', counts: {} }), 'faq');
  assert.equal(kindFor({ n: 7, heading: 'Stop planning. Start building.', text: 'Start my project', counts: { last: true, buttons: 1 } }), 'cta');
  assert.equal(kindFor({ n: 7, heading: 'Misc', text: 'x', counts: {} }), 'other');
});

test('sectionId: slug from the id attribute, else the heading, else the kind; page slug for appended pages', () => {
  assert.equal(sectionId(3, { idAttr: 'how-it-works', heading: 'Steps', kind: 'process' }), 's3-how-it-works');
  assert.equal(sectionId(3, { idAttr: 'section-3a9f2c', heading: 'The speed is the system!', kind: 'process' }), 's3-the-speed-is-the-system');
  assert.equal(sectionId(4, { heading: '', kind: 'cta' }), 's4-cta');
  assert.equal(sectionId(9, { heading: 'Case studies', kind: 'proof', pageSlug: 'work' }), 's9-work-case-studies');
  assert.equal(pageSlug('/work/'), 'work');
  assert.equal(pageSlug('/about/team'), 'about-team');
  assert.equal(pageSlug('/'), '');
});

test('append numbering: new sections continue after the ones in the index', () => {
  assert.equal(nextNumber([]), 1);
  assert.equal(nextNumber([{ n: 1 }, { n: 2 }, { n: 8 }]), 9);
});

test('paths: absolutized for the project, prefixed for brand.json, merged under brand.json sections', () => {
  const list = [{ id: 's1-a', text_file: 'sections/s1-a/text.md', shot: 'sections/s1-a/shot.png', source_dir: 'sections/s1-a', images: ['sections/s1-a/assets/x.png'] }];
  assert.equal(absolutize(list, '/b/refs')[0].shot, '/b/refs/sections/s1-a/shot.png');
  assert.deepEqual(absolutize(list, '/b/refs')[0].images, ['/b/refs/sections/s1-a/assets/x.png']);
  assert.equal(prefixed(list, 'refs/')[0].source_dir, 'refs/sections/s1-a');
  assert.deepEqual(listOf({ sections: list }), list);
  assert.deepEqual(listOf(list), list);
  assert.equal(wordCount('# Title here\n\n- one two\nthree'), 5);
  const d = tmpDir('sections-merge');
  try {
    const f = path.join(d, 'brand.json');
    assert.equal(mergeSections(f, list), false);
    fs.writeFileSync(f, JSON.stringify({ name: 'X' }));
    assert.equal(mergeSections(f, list), true);
    assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { name: 'X', sections: list });
  } finally { rm(d); }
  assert.match(notesFor({ id: 's1-a', kind: 'hero', heading: 'Hi', size: [1440, 900], ground: '#fff', words: 4, images: [], cards: 0, motion: ['kf-x'], page: '/' }, { fonts: ['Inter 400'] }), /hero section.*1440 x 900.*`kf-x`/);
});

test('isSettled: the last readings must all be the same', () => {
  assert.equal(isSettled(['85', '90', '90']), false);
  assert.equal(isSettled(['85', '90', '90', '90']), true);
  assert.equal(isSettled(['a', 'a']), false);
});

test('unionText: each line once, in first-seen order', () => {
  assert.equal(unionText(['# Head\nbody', '# Head\nbody\nBook a demo', '']), '# Head\nbody\nBook a demo');
});

test('pickStills: only positions where the scene fills the view; spread; representative first', () => {
  const probes = [0.05, 0.2, 0.4, 0.6, 0.9].map((f) => ({ f, cover: f === 0.6 ? 0.2 : 1 }));
  const st = pickStills(probes);
  assert.equal(st[0], 0.4);
  assert.ok(!st.includes(0.6) && st.length === 3);
  assert.deepEqual(pickStills([{ f: 0.3, cover: 0.1 }]), []);
});

test('orderStills: most readable words first; all equal -> the latest; the rest by position', () => {
  assert.deepEqual(orderStills([{ f: 0.4, legible: 3 }, { f: 0.005, legible: 34 }, { f: 0.25, legible: 0 }]), [1, 2, 0]);
  assert.equal(orderStills([{ f: 0.4, legible: 13 }, { f: 0.9, legible: 13 }, { f: 0.2, legible: 13 }])[0], 1);
});

test('notesFor: an unsettled section says so', () => {
  const e = { id: 's1-x', kind: 'other', heading: '', words: 1, images: [], cards: 0, motion: [], size: [1440, 900], unsettled: true };
  assert.match(notesFor(e), /Unsettled/);
});

/** A small RGB PNG; `paint(x, y)` -> [r, g, b]; every row uses the given PNG filter (0 none, 2 up). */
function png(width, height, paint, filter = 0) {
  const chunk = (type, d) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length); return Buffer.concat([len, Buffer.from(type), d, Buffer.alloc(4)]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 2;
  const px = [];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) px.push(...paint(x, y));
  const row = width * 3, raw = [];
  for (let y = 0; y < height; y++) { raw.push(filter); for (let x = 0; x < row; x++) raw.push((px[y * row + x] - (filter === 2 && y ? px[(y - 1) * row + x] : 0)) & 255); }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.from(raw))), chunk('IEND', Buffer.alloc(0))]);
}
const ground = [23, 22, 21], ink = [232, 219, 160];

test('pngPixels and isFlat: one colour (with grain) is flat; a line of words or a picture is not', () => {
  const img = pngPixels(png(4, 3, (x, y) => [x * 10, y * 20, 7], 2));
  assert.deepEqual([img.width, img.height, img.channels], [4, 3, 3]);
  assert.deepEqual([...img.data.subarray(img.data.length - 3)], [30, 40, 7]);
  assert.equal(isFlat(pngPixels(png(200, 120, () => ground))), true);
  assert.equal(isFlat(pngPixels(png(200, 120, (x, y) => ground.map((v) => v + ((x * 7 + y * 13) % 9) - 4)))), true);
  assert.equal(isFlat(pngPixels(png(200, 120, (x, y) => (y >= 55 && y < 62 && x >= 70 && x < 130 && x % 2 ? ink : ground)))), false);
  assert.equal(isFlat(pngPixels(png(200, 120, (x) => (x > 100 ? ink : ground)))), false);
});

test('framesAlike: the same or nearly so; a moved picture or another size is not', () => {
  const at = (from) => pngPixels(png(200, 120, (x, y) => (x >= from && x < from + 40 && y < 60 ? ink : ground)));
  assert.equal(framesAlike(at(20), at(20)), true);
  assert.equal(framesAlike(at(20), at(60)), false);
  assert.equal(framesAlike(null, at(20)), false);
  assert.equal(framesAlike(at(20), pngPixels(png(10, 10, () => ground))), false);
});

test('threeOf: start, middle and end', () => {
  assert.deepEqual(threeOf([1, 2, 3, 4, 5, 6, 7]), [1, 4, 7]);
  assert.deepEqual(threeOf([1, 2]), [1, 2]);
  assert.deepEqual(threeOf([]), []);
  assert.equal(onceOnly('pretty ambitious pretty ambitious'), 'pretty ambitious');
  assert.equal(onceOnly('very very good'), 'very very good');
});

test('notesFor: a blank shot says so', () => {
  assert.match(notesFor({ id: 's1-x', kind: 'hero', words: 1, images: [], cards: 0, motion: [], size: [1440, 900], blank: true }), /Blank: shot\.png/);
});
