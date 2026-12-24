// Finds freely licensed portraits through the players' Wikipedia pages: fifty players with one question, where
// photos.mjs asks several times for each. The same rules for licences and authors.
//   node tools/photos-wikipedia.mjs --pack <id> [--dry-run]
// packs/<id>/wikipedia.json may name the page of a player ({ "<player id>": "Page title" }), or null for "take none".
// Environment: PHOTOS_USER_AGENT, PHOTOS_DELAY_MS. Originals are kept in .cache/, so that running again asks for little.
import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { ROOT, packDirs, readJson, toJson, writeAtomic } from './lib.mjs';
import { licenceOf, plainText } from './photos.mjs';

const WIKIPEDIA = 'https://en.wikipedia.org/w/api.php';
const WIKIDATA = 'https://www.wikidata.org/w/api.php';
const COMMONS = 'https://commons.wikimedia.org/w/api.php';
const BATCH = 50;
const HOSTS = ['thumb.wikimedia.org', 'upload.wikimedia.org'];

/**
 * Where to fetch a picture, best first. Wikimedia asks tools to take a resized picture in one of its usual widths and
 * not the original; a picture narrower than the first width asked for comes back as the original, so smaller ones follow.
 */
export function addresses(address) {
  const url = new URL(address);
  const m = /^(\/wikipedia\/commons)\/([0-9a-f]\/[0-9a-f]{2})\/([^/]+\.(?:jpe?g|png))$/i.exec(url.pathname);
  if (url.host !== 'upload.wikimedia.org' || !m) return [address];
  return [...[500, 330, 250].map((w) => `https://thumb.wikimedia.org${m[1]}/thumb/${m[2]}/${m[3]}/${w}px-${m[3]}`), address];
}

/** Does the file's own page name this player? For files somebody named by hand. */
export function names(says, player) {
  const plain = (t) => t.normalize('NFKD').replace(/[^a-z ]/gi, ' ').toLowerCase();
  const last = plain(player).trim().split(/\s+/).pop();
  return plain(says).split(/\s+/).includes(last);
}
const CACHE = path.join(ROOT, '.cache');
/** How a page's short description says where somebody plays. */
const PEOPLE = {
  India: 'Indian', Australia: 'Australian', England: 'English|British|Scottish|Welsh|Barbadian', 'New Zealand': 'New Zealand', 'South Africa': 'South African|Zimbabwean',
  Afghanistan: 'Afghan|Afghanistan', 'Sri Lanka': 'Sri Lankan|Sri Lanka', Bangladesh: 'Bangladeshi|Bangladesh', Zimbabwe: 'Zimbabwean|Zimbabwe', Ireland: 'Irish', Namibia: 'Namibian|South African', Netherlands: 'Dutch', Nepal: 'Nepalese|Nepali',
  'West Indies': 'West Indian|West Indies|Jamaican|Barbadian|Trinidadian|Trinidad and Tobago|Guyanese|Antiguan|Saint Lucian|St Lucian|Grenadian|Vincentian|Dominican|Bahamian',
  Scotland: 'Scottish|British', USA: 'American', UAE: 'Emirati|United Arab Emirates',
};

/** Is this page about a cricketer who plays for that country? */
export function isPlayer(description, country) {
  if (!/\bcricketer\b/i.test(description ?? '')) return false;
  return new RegExp(`(^|\\W)(${PEOPLE[country] ?? country})(\\W|$)`, 'i').test(description);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function slowClient({ fetch: get = fetch, delay = Number(process.env.PHOTOS_DELAY_MS ?? 1500), wait = sleep, agent = process.env.PHOTOS_USER_AGENT || 'auction-packs-photo-tool/1.0', tries = 60 } = {}) {
  return async function ask(url) {
    await wait(delay);
    for (let n = 1; ; n++) {
      const res = await get(url, { headers: { 'User-Agent': agent }, signal: AbortSignal.timeout(60_000) });
      if (res.ok) return res;
      await res.arrayBuffer();
      const after = Number(res.headers.get('retry-after')) || 15;
      // A wait of many minutes is for one address only: go on with the others, the next run takes this one.
      if (![429, 503].includes(res.status) || n >= tries || after > 120) throw new Error(`HTTP ${res.status} from ${new URL(url).host}${after > 120 ? `, asked to come back in ${Math.round(after / 60)} minutes` : ''}`);
      // The site says how long to wait. No longer than that: a shared address may have used up the next minute by then.
      await wait(after * 1000 + 250);
    }
  };
}

/** Answers are kept for a week: a run that is stopped goes on where it was. */
async function api(ask, base, params) {
  const url = `${base}?${new URLSearchParams({ ...params, format: 'json', formatversion: '2', maxlag: '5' })}`;
  const kept = path.join(CACHE, 'api', `${createHash('sha256').update(url).digest('hex').slice(0, 24)}.json`);
  if (await stat(kept).then((f) => Date.now() - f.mtimeMs < 7 * 86_400_000, () => false)) return readJson(kept);
  const body = await (await ask(url)).json();
  if (body.error) throw new Error(`${new URL(base).host}: ${body.error.code}`);
  if (process.env.NODE_TEST_CONTEXT) return body;
  await mkdir(path.dirname(kept), { recursive: true });
  await writeFile(kept, JSON.stringify(body));
  return body;
}
const batches = (list) => Array.from({ length: Math.ceil(list.length / BATCH) }, (_, i) => list.slice(i * BATCH, (i + 1) * BATCH));

/** Page title -> { title, description, item, file }, following redirects. */
export async function findPages(ask, titles) {
  const found = new Map();
  for (const some of batches([...new Set(titles)])) {
    const { query } = await api(ask, WIKIPEDIA, { action: 'query', titles: some.join('|'), redirects: '1', prop: 'pageprops|description', ppprop: 'page_image_free|wikibase_item|disambiguation' });
    const by = new Map((query.pages ?? []).map((p) => [p.title, p]));
    const step = new Map([...(query.normalized ?? []), ...(query.redirects ?? [])].map((r) => [r.from, r.to]));
    for (const title of some) {
      let at = title;
      for (let n = 0; n < 5 && step.has(at); n++) at = step.get(at);
      const p = by.get(at);
      if (p && !p.missing && !p.pageprops?.disambiguation) found.set(title, { title: p.title, description: p.description ?? '', item: p.pageprops?.wikibase_item, file: p.pageprops?.page_image_free });
    }
  }
  return found;
}

async function wikidataFiles(ask, items) {
  const files = new Map();
  for (const some of batches(items)) {
    const { entities } = await api(ask, WIKIDATA, { action: 'wbgetentities', ids: some.join('|'), props: 'claims' });
    for (const [id, e] of Object.entries(entities ?? {})) {
      const file = (e.claims?.P18 ?? []).filter((c) => c.rank !== 'deprecated').sort((a, b) => (b.rank === 'preferred') - (a.rank === 'preferred'))[0]?.mainsnak?.datavalue?.value;
      if (file) files.set(id, file);
    }
  }
  return files;
}

/** File name -> image or { skip }. */
export async function findImages(ask, names) {
  const images = new Map();
  const key = (s) => s.replace(/_/g, ' ').replace(/^File:/, '');
  for (const some of batches([...new Set(names.map(key))])) {
    const { query } = await api(ask, COMMONS, { action: 'query', titles: some.map((f) => `File:${f}`).join('|'), prop: 'imageinfo', iiprop: 'url|mime|extmetadata', iiurlwidth: '960', iiextmetadatalanguage: 'en', iiextmetadatafilter: 'LicenseShortName|Artist|ImageDescription' });
    for (const p of query.pages ?? []) {
      const info = p.imageinfo?.[0];
      const judge = () => {
        if (!info) return { skip: 'not on Commons' };
        const licence = licenceOf(info.extmetadata);
        if (!licence) return { skip: `licence not accepted: ${plainText(info.extmetadata?.LicenseShortName?.value) || 'not stated'}` };
        const author = plainText(info.extmetadata?.Artist?.value);
        if (!author && /^(CC BY|GODL)/i.test(licence)) return { skip: 'the licence asks for an author and none is named' };
        const url = new URL(info.thumburl ?? info.url);
        url.search = '';
        if (url.protocol !== 'https:' || !HOSTS.includes(url.host)) return { skip: 'unexpected picture address' };
        const says = `${p.title} ${plainText(info.extmetadata?.ImageDescription?.value)}`;
        const credit = `${author || 'Unknown author'}, ${licence}, via Wikimedia Commons`;
        return credit.length > 160 ? { skip: 'author line too long, add this one by hand' } : { url: url.href, says, page: info.descriptionurl, author: author || 'Unknown author', licence, credit };
      };
      images.set(key(p.title), judge());
    }
  }
  return { get: (name) => images.get(key(name)) ?? { skip: 'not on Commons' } };
}

/** Everything about the pictures but the pictures: who has one, and why not. */
export async function plan(ask, players, titles = {}) {
  const ask1 = players.filter((p) => titles[p.id] !== null);
  const byHand = (p) => (/^File:/.test(titles[p.id] ?? '') ? titles[p.id] : null);
  const guess = (p) => (byHand(p) ? [] : titles[p.id] ? [titles[p.id]] : [p.name, `${p.name} (cricketer)`]);
  const pages = await findPages(ask, ask1.flatMap(guess));
  const out = new Map();
  for (const p of players) {
    if (titles[p.id] === null) out.set(p.id, { skip: 'left out by hand' });
    else if (byHand(p)) out.set(p.id, { page: { title: undefined, file: byHand(p), check: p.name } });
    else {
      const got = guess(p).map((t) => pages.get(t)).filter(Boolean);
      const page = got.find((x) => isPlayer(x.description, p.country));
      out.set(p.id, page ? { page } : { skip: got.length ? `page is about somebody else: ${got[0].description || got[0].title}` : 'no Wikipedia page' });
    }
  }
  const without = [...out.values()].filter((x) => x.page && !x.page.file && x.page.item);
  const files = await wikidataFiles(ask, without.map((x) => x.page.item));
  for (const x of without) x.page.file = files.get(x.page.item);
  const images = await findImages(ask, [...out.values()].flatMap((x) => (x.page?.file ? [x.page.file] : [])));
  for (const [id, x] of out) {
    if (!x.page) continue;
    const { says, ...image } = x.page.file ? images.get(x.page.file) : { skip: 'no free picture on the page' };
    const wrong = x.page.check && image.url && !names(says, x.page.check);
    out.set(id, { wikipedia: x.page.title, ...(wrong ? { skip: 'the file page does not name this player' } : image) });
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { values } = parseArgs({ options: { pack: { type: 'string' }, 'dry-run': { type: 'boolean' } } });
  if (!(await packDirs(ROOT)).includes(values.pack)) throw new Error('--pack <id> is needed');
  const dir = path.join(ROOT, 'packs', values.pack);
  const cache = CACHE;
  const pack = await readJson(path.join(dir, 'pack.json'));
  const titles = await readJson(path.join(dir, 'wikipedia.json')).catch(() => ({}));
  const ask = slowClient();
  const found = await plan(ask, pack.players.filter((p) => !p.photo), titles);
  await mkdir(cache, { recursive: true });
  const kept = await readJson(path.join(cache, 'found.json')).catch(() => ({}));
  await writeAtomic(path.join(cache, 'found.json'), toJson({ ...kept, ...Object.fromEntries(found) }));
  const good = [...found].filter(([, x]) => x.url);
  console.log(`${good.length} of ${found.size} players have a free picture.`);
  for (const [id, x] of found) if (x.skip) console.log(`  ${id}: ${x.skip}`);
  if (!values['dry-run']) {
    let n = 0;
    for (const [id, x] of good) {
      const file = path.join(cache, `${id}.img`);
      if (await readFile(file).then(() => true, () => false)) continue;
      const tries = addresses(x.url);
      for (const [i, at] of tries.entries()) {
        try {
          await writeFile(file, Buffer.from(await (await ask(at)).arrayBuffer()));
          n++;
          break;
        } catch (e) {
          // A width the picture does not have gives an error; the next smaller one is tried.
          if (i === tries.length - 1 || !/HTTP 4(00|04)/.test(e.message)) {
            console.log(`  ${id}: ${e.message}`);
            break;
          }
        }
      }
    }
    console.log(`${n} downloaded to .cache/. Next: tools/crop.py`);
  }
}
