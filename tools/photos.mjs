// Finds freely licensed portraits on Wikimedia Commons for players who have none.
//   node tools/photos.mjs [--pack <id>] [--limit <n>] [--dry-run]
// Environment: PHOTOS_USER_AGENT (name your repository or project here), PHOTOS_DELAY_MS.
// Safe to stop and run again: the pack is saved after every photo.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { ROOT, packDirs, readJson, toJson, writeAtomic } from './lib.mjs';
import { MAX_PHOTO_BYTES } from './check.mjs';

const WIKIDATA = 'https://www.wikidata.org/w/api.php';
const COMMONS = 'https://commons.wikimedia.org/w/api.php';
const HUMAN = 'Q5';
const CRICKETER = 'Q12299841';
/** A standard Commons thumbnail size, large enough to crop 512 px out of. */
const THUMB_WIDTH = 960;
const MAX_DOWNLOAD = 8 * 1024 * 1024;

/** Wikidata gives the nation, cricket sometimes a wider side. */
const COUNTRY_NAMES = {
  England: ['England', 'United Kingdom'],
  'West Indies': ['West Indies', 'West Indies cricket team', 'Jamaica', 'Barbados', 'Trinidad and Tobago', 'Guyana', 'Antigua and Barbuda', 'Saint Lucia', 'Grenada', 'Saint Vincent and the Grenadines', 'Saint Kitts and Nevis', 'Dominica'],
  Scotland: ['Scotland', 'United Kingdom'],
  Netherlands: ['Netherlands', 'Kingdom of the Netherlands'],
  UAE: ['United Arab Emirates'],
  USA: ['United States', 'United States of America'],
};

const fold = (s) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const claimValues = (entity, prop) => (entity.claims?.[prop] ?? [])
  .filter((c) => c.rank !== 'deprecated')
  .sort((a, b) => (b.rank === 'preferred') - (a.rank === 'preferred'))
  .map((c) => c.mainsnak?.datavalue?.value)
  .filter((v) => v !== undefined);

/** Commons author fields are HTML. */
export function plainText(html) {
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return String(html ?? '')
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
      if (e[0] !== '#') return entities[e.toLowerCase()] ?? m;
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
    })
    .replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ')
    .trim();
}

/** CC0, public domain, CC BY, CC BY-SA and the open licence of the Government of India (credit is all it asks); anything non-commercial or no-derivatives is out. */
export function licenceOf(meta) {
  const name = plainText(meta?.LicenseShortName?.value);
  if (/^CC0( 1\.0)?$/i.test(name) || /^public domain$/i.test(name)) return name;
  if (name === 'GODL-India') return name;
  return /^CC BY(-SA)? \d\.\d( [A-Za-z]{2,3})?$/.test(name) ? name : null;
}

export function cropBox(width, height) {
  if (width / height > 0.8) {
    const w = Math.round(height * 0.8);
    return { left: Math.floor((width - w) / 2), top: 0, width: w, height };
  }
  const h = Math.min(height, Math.round(width / 0.8));
  return { left: 0, top: Math.floor((height - h) * 0.15), width, height: h };
}

export function client({ fetch: get = fetch, delay = Number(process.env.PHOTOS_DELAY_MS ?? 1000), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), agent = process.env.PHOTOS_USER_AGENT || 'auction-packs-photo-tool/1.0' } = {}) {
  async function request(url) {
    for (let attempt = 0; ; attempt++) {
      await sleep(delay);
      const res = await get(url, { headers: { 'User-Agent': agent }, signal: AbortSignal.timeout(30_000) });
      if ((res.status === 429 || res.status === 503) && attempt < 3) {
        await sleep((Number(res.headers.get('retry-after')) || 5 * 2 ** attempt) * 1000);
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
      return res;
    }
  }
  async function api(base, params) {
    const query = new URLSearchParams({ ...params, format: 'json', formatversion: '2', maxlag: '5' });
    for (let attempt = 0; ; attempt++) {
      const body = await (await request(`${base}?${query}`)).json();
      if (!body.error) return body;
      if (body.error.code !== 'maxlag' || attempt >= 3) throw new Error(`${new URL(base).host}: ${body.error.code}`);
      await sleep(5000);
    }
  }
  return { request, api };
}

/** The one cricketer of this name and country, or why there is none. */
export async function findPerson({ api }, player, labels = new Map()) {
  const search = await api(WIKIDATA, { action: 'wbsearchentities', search: player.name, language: 'en', type: 'item', limit: '20' });
  const ids = (search.search ?? []).map((r) => r.id);
  if (!ids.length) return { skip: 'not found on Wikidata' };
  const { entities } = await api(WIKIDATA, { action: 'wbgetentities', ids: ids.join('|'), props: 'claims|labels|aliases', languages: 'en' });
  const named = Object.values(entities ?? {}).filter((e) => {
    const names = [e.labels?.en?.value, ...(e.aliases?.en ?? []).map((a) => a.value)];
    return names.some((n) => n && fold(n) === fold(player.name))
      && claimValues(e, 'P31').some((v) => v.id === HUMAN)
      && claimValues(e, 'P106').some((v) => v.id === CRICKETER);
  });
  // P1532 is the country played for, P27 citizenship.
  const countriesOf = (e) => [...claimValues(e, 'P1532'), ...claimValues(e, 'P27')].map((v) => v.id);
  const unknown = [...new Set(named.flatMap(countriesOf))].filter((id) => !labels.has(id));
  if (unknown.length) {
    const found = await api(WIKIDATA, { action: 'wbgetentities', ids: unknown.slice(0, 50).join('|'), props: 'labels', languages: 'en' });
    for (const id of unknown) labels.set(id, found.entities?.[id]?.labels?.en?.value ?? '');
  }
  const wanted = (COUNTRY_NAMES[player.country] ?? [player.country]).map(fold);
  const matches = named.filter((e) => countriesOf(e).some((id) => wanted.includes(fold(labels.get(id) ?? ''))));
  if (!matches.length) return { skip: 'no cricketer of this name and country on Wikidata' };
  if (matches.length > 1) return { skip: `ambiguous: ${matches.map((e) => e.id).join(', ')}` };
  const file = claimValues(matches[0], 'P18')[0];
  return file ? { file } : { skip: 'no picture on Wikidata' };
}

export async function findImage({ api }, file) {
  const body = await api(COMMONS, { action: 'query', titles: `File:${file}`, prop: 'imageinfo', iiprop: 'url|mime|extmetadata', iiurlwidth: String(THUMB_WIDTH), iiextmetadatalanguage: 'en' });
  const info = body.query?.pages?.[0]?.imageinfo?.[0];
  if (!info) return { skip: 'file not found on Commons' };
  const licence = licenceOf(info.extmetadata);
  if (!licence) return { skip: `licence not accepted: ${plainText(info.extmetadata?.LicenseShortName?.value) || 'not stated'}` };
  let author = plainText(info.extmetadata?.Artist?.value);
  if (!author) {
    if (/^(CC BY|GODL)/i.test(licence)) return { skip: 'the licence asks for an author and none is named' };
    author = 'Unknown author';
  }
  const url = new URL(info.thumburl ?? info.url);
  if (url.protocol !== 'https:' || url.host !== 'upload.wikimedia.org') return { skip: 'unexpected picture address' };
  const suffix = `, ${licence}, via Wikimedia Commons`;
  if (author.length + suffix.length > 160) return { skip: 'author line too long, add this one by hand' };
  return { url: url.href, page: info.descriptionurl, author, licence, credit: author + suffix };
}

export async function makePortrait(input) {
  const { default: sharp } = await import('sharp');
  // Rotate first: the crop works on the picture as it is seen.
  const { data, info } = await sharp(input).rotate().toBuffer({ resolveWithObject: true });
  const box = cropBox(info.width, info.height);
  for (const quality of [82, 70, 55, 40]) {
    const out = await sharp(data).extract(box).resize({ width: Math.min(512, box.width) }).webp({ quality }).toBuffer();
    if (out.length <= MAX_PHOTO_BYTES) return out;
  }
  throw new Error('cannot be made smaller than 150 KB');
}

export async function fetchPhotos({ root = ROOT, only, limit = Infinity, dryRun = false, net = client(), portrait = makePortrait, log = console.log } = {}) {
  const ids = await packDirs(root);
  if (only && !ids.includes(only)) throw new Error(`There is no pack "${only}"`);
  const report = { added: [], skipped: [] };
  const labels = new Map();
  let left = limit;
  for (const id of only ? [only] : ids) {
    const dir = path.join(root, 'packs', id);
    const pack = await readJson(path.join(dir, 'pack.json'));
    const sources = await readJson(path.join(dir, 'photo-sources.json')).catch(() => ({}));
    for (const player of pack.players) {
      if (player.photo || left <= 0) continue;
      left--;
      const note = (list, text) => {
        list.push({ pack: id, id: player.id, name: player.name, text });
        log(`${id}/${player.id}: ${text}`);
      };
      try {
        // The id becomes a file name.
        if (!/^[A-Za-z0-9-]{1,64}$/.test(player.id)) throw new Error('bad player id');
        const person = await findPerson(net, player, labels);
        const image = person.skip ? person : await findImage(net, person.file);
        if (image.skip) {
          note(report.skipped, image.skip);
          continue;
        }
        if (dryRun) {
          note(report.added, `would add ${image.credit} (${image.page})`);
          continue;
        }
        const res = await net.request(image.url);
        if (Number(res.headers.get('content-length')) > MAX_DOWNLOAD) throw new Error('download too large');
        const raw = Buffer.from(await res.arrayBuffer());
        if (raw.length > MAX_DOWNLOAD) throw new Error('download too large');
        const data = await portrait(raw);
        await mkdir(path.join(dir, 'photos'), { recursive: true });
        await writeFile(path.join(dir, 'photos', `${player.id}.webp`), data);
        player.photo = `photos/${player.id}.webp`;
        player.photoCredit = image.credit;
        sources[player.id] = { page: image.page, author: image.author, licence: image.licence };
        pack.updated = new Date().toISOString().slice(0, 10);
        await writeAtomic(path.join(dir, 'photo-sources.json'), toJson(sources));
        await writeAtomic(path.join(dir, 'pack.json'), toJson(pack));
        note(report.added, image.credit);
      } catch (e) {
        note(report.skipped, `failed: ${e.message}`);
      }
    }
  }
  return report;
}

export function reportText({ added, skipped }, dryRun) {
  const safe = (s) => s.replace(/[\r\n]+/g, ' ').replace(/[\\|<>[\]`*_@#]/g, '\\$&');
  const list = (rows) => rows.map((r) => `- ${safe(`${r.name} (${r.pack}): ${r.text}`)}`);
  return [`## Photo run${dryRun ? ' (dry run)' : ''}`, '', `Added: ${added.length}. Skipped: ${skipped.length}.`, '',
    'Check that every picture shows the right person before you accept it.', '', '### Added', ...list(added), '', '### Skipped', ...list(skipped), ''].join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { values } = parseArgs({ options: { pack: { type: 'string' }, limit: { type: 'string' }, 'dry-run': { type: 'boolean' } } });
  const limit = values.limit ? Number(values.limit) : Infinity;
  if (!(limit > 0)) throw new Error('--limit must be a number above 0');
  const report = await fetchPhotos({ only: values.pack || undefined, limit, dryRun: values['dry-run'] });
  const text = reportText(report, values['dry-run']);
  await writeFile(path.join(ROOT, 'photo-report.md'), text);
  console.log(`Added ${report.added.length}, skipped ${report.skipped.length}. See photo-report.md.`);
}
