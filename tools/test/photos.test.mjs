// Offline: the answers below are written from the documented shapes of the Wikidata and Commons APIs.
import assert from 'node:assert/strict';
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { ROOT, readJson, toJson } from '../lib.mjs';
import { check } from '../check.mjs';
import { client, cropBox, fetchPhotos, licenceOf, plainText } from '../photos.mjs';

const item = (id) => ({ rank: 'normal', mainsnak: { datavalue: { value: { id } } } });
const cricketer = (id, name, file) => ({
  id, labels: { en: { value: name } },
  claims: { P31: [item('Q5')], P106: [item('Q12299841')], P27: [item('Q100')], ...(file && { P18: [{ rank: 'normal', mainsnak: { datavalue: { value: file } } }] }) },
});
const PEOPLE = {
  'Good One': [cricketer('Q1', 'Good One', 'good.jpg')],
  'Two Same': [cricketer('Q2', 'Two Same', 'a.jpg'), cricketer('Q3', 'Two Same', 'b.jpg')],
  'No Picture': [cricketer('Q4', 'No Picture')],
  'Closed Licence': [cricketer('Q5555', 'Closed Licence', 'nc.jpg')],
};

function fakeFetch(picture, seen) {
  const reply = (body) => new Response(typeof body === 'object' && !Buffer.isBuffer(body) ? JSON.stringify(body) : body);
  let busy = 1;
  return async (address, init) => {
    seen.push({ address, agent: init.headers['User-Agent'] });
    const url = new URL(address);
    const q = url.searchParams;
    if (url.host === 'upload.wikimedia.org') return reply(picture);
    if (busy-- > 0) return new Response('', { status: 429, headers: { 'retry-after': '1' } });
    if (q.get('action') === 'wbsearchentities') return reply({ search: (PEOPLE[q.get('search')] ?? []).map(({ id }) => ({ id })) });
    if (q.get('action') === 'wbgetentities' && q.get('props') === 'labels') return reply({ entities: { Q100: { labels: { en: { value: 'India' } } } } });
    if (q.get('action') === 'wbgetentities') {
      const all = Object.values(PEOPLE).flat();
      return reply({ entities: Object.fromEntries(q.get('ids').split('|').map((id) => [id, all.find((e) => e.id === id)])) });
    }
    const name = q.get('titles') === 'File:nc.jpg' ? 'CC BY-NC 2.0' : 'CC BY-SA 4.0';
    return reply({ query: { pages: [{ imageinfo: [{
      thumburl: 'https://upload.wikimedia.org/thumb/960px-x.jpg',
      descriptionurl: 'https://commons.wikimedia.org/wiki/File:good.jpg',
      extmetadata: { LicenseShortName: { value: name }, Artist: { value: '<a href="x">Ann &amp; Co</a>' } },
    }] }] } });
  };
}

test('licences, author text and crop', () => {
  const ok = (value) => licenceOf({ LicenseShortName: { value } });
  for (const good of ['CC0', 'Public domain', 'CC BY 2.0', 'CC BY-SA 3.0 de']) assert.equal(ok(good), good);
  for (const bad of ['CC BY-NC 2.0', 'CC BY-ND 4.0', 'CC BY-NC-SA 3.0', 'GFDL', 'Fair use', undefined]) assert.equal(ok(bad), null);
  assert.equal(plainText('<span>A&#233;&nbsp;B</span>'), 'Aé B');
  assert.deepEqual(cropBox(1000, 500), { left: 300, top: 0, width: 400, height: 500 });
  assert.deepEqual(cropBox(400, 1000), { left: 0, top: 75, width: 400, height: 500 });
});

test('a run adds what it may, lists the rest and can be repeated', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'packs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp(path.join(ROOT, 'schema'), path.join(root, 'schema'), { recursive: true });
  await cp(path.join(ROOT, 'template'), path.join(root, 'template'), { recursive: true });
  const dir = path.join(root, 'packs', 'trial');
  await mkdir(dir, { recursive: true });
  const pack = await readJson(path.join(ROOT, 'template', 'pack.json'));
  pack.id = 'trial';
  pack.players = [...Object.keys(PEOPLE), 'Nobody Known'].map((name, i) => ({ ...pack.players[0], id: `p${i}`, name, country: 'India', overseas: false }));
  await writeFile(path.join(dir, 'pack.json'), toJson(pack));

  const picture = await sharp({ create: { width: 960, height: 720, channels: 3, background: '#456' } }).jpeg().toBuffer();
  const seen = [];
  const net = () => client({ fetch: fakeFetch(picture, seen), delay: 0, sleep: async () => {}, agent: 'test' });
  const run = (extra) => fetchPhotos({ root, net: net(), log: () => {}, ...extra });

  const before = await readFile(path.join(dir, 'pack.json'), 'utf8');
  const dry = await run({ dryRun: true });
  assert.equal(dry.added.length, 1);
  assert.equal(await readFile(path.join(dir, 'pack.json'), 'utf8'), before);
  assert.ok(!seen.some((s) => s.address.includes('upload.wikimedia.org')));

  const first = await run();
  assert.deepEqual(first.added.map((r) => r.id), ['p0']);
  assert.deepEqual(first.skipped.map((r) => r.text.split(':')[0]), ['ambiguous', 'no picture on Wikidata', 'licence not accepted', 'not found on Wikidata']);
  const saved = await readJson(path.join(dir, 'pack.json'));
  assert.equal(saved.players[0].photoCredit, 'Ann & Co, CC BY-SA 4.0, via Wikimedia Commons');
  const meta = await sharp(path.join(dir, saved.players[0].photo)).metadata();
  assert.deepEqual([meta.width, meta.height, meta.format], [512, 640, 'webp']);
  assert.ok(seen.every((s) => s.agent === 'test'));

  assert.equal((await run()).added.length, 0);
  assert.deepEqual((await check({ root })).errors, []);
  assert.match(await readFile(path.join(dir, 'CREDITS.md'), 'utf8'), /commons\.wikimedia\.org\/wiki\/File:good\.jpg/);
});
