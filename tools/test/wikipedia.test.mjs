import assert from 'node:assert/strict';
import test from 'node:test';
import { findImages, isPlayer, plan, slowClient } from '../photos-wikipedia.mjs';


test('only a cricketer of the right country counts', () => {
  assert.ok(isPlayer('Indian cricketer (born 1988)', 'India'));
  assert.ok(isPlayer('Trinidadian cricketer', 'West Indies'));
  assert.ok(!isPlayer('Indian politician', 'India'));
  assert.ok(!isPlayer('English cricketer', 'India'));
  assert.ok(!isPlayer(undefined, 'India'));
});

test('waits as long as the site asks, and gives up on other errors', async () => {
  const waits = [];
  const answers = [new Response('', { status: 429, headers: { 'retry-after': '7' } }), new Response('{}')];
  const ask = slowClient({ fetch: async () => answers.shift(), wait: async (ms) => void waits.push(ms), delay: 10 });
  assert.equal((await ask('https://en.wikipedia.org/')).status, 200);
  assert.deepEqual(waits, [10, 7250]);
  await assert.rejects(slowClient({ fetch: async () => new Response('', { status: 403 }), wait: async () => {} })('https://en.wikipedia.org/'), /HTTP 403/);
});

test('takes the free picture of the right person and says why not for the others', async () => {
  const image = (title, licence, artist) => ({ title, imageinfo: [{ thumburl: `https://upload.wikimedia.org/${encodeURIComponent(title)}`, descriptionurl: 'https://commons.wikimedia.org/x', extmetadata: { LicenseShortName: { value: licence }, Artist: { value: artist } } }] });
  const ask = async (address) => {
    const url = new URL(address);
    const body = url.host === 'en.wikipedia.org'
      ? { query: { redirects: [{ from: 'Test Old Name', to: 'Test One' }], pages: [
          { title: 'Test One', description: 'Indian cricketer', pageprops: { page_image_free: 'Test_one.jpg' } },
          { title: 'Test Two', description: 'Indian actor', pageprops: { page_image_free: 'Test_two.jpg' } },
          { title: 'Test Three', description: 'Indian cricketer', pageprops: { wikibase_item: 'Q3' } },
          { title: 'Test Four', description: 'Indian cricketer', pageprops: { page_image_free: 'Test_four.jpg' } },
        ] } }
      : url.host === 'www.wikidata.org' ? { entities: { Q3: { claims: {} } } }
        : { query: { pages: [image('File:Test one.jpg', 'CC BY-SA 4.0', '<b>A. Person</b>'), image('File:Test four.jpg', 'CC BY-NC 2.0', 'B')] } };
    return { json: async () => body };
  };
  const player = (id, name) => ({ id, name, country: 'India' });
  // A fresh name each time, so that answers kept by an earlier run are not used.
  const got = await plan(ask, [player('a', 'Test Old Name'), player('b', 'Test Two'), player('c', 'Test Three'), player('d', 'Test Four'), player('e', `Nobody ${Date.now()}`), player('f', 'Test One')], { f: null });
  assert.equal(got.get('a').credit, 'A. Person, CC BY-SA 4.0, via Wikimedia Commons');
  assert.match(got.get('b').skip, /somebody else/);
  assert.match(got.get('c').skip, /no free picture/);
  assert.match(got.get('d').skip, /licence not accepted/);
  assert.match(got.get('e').skip, /no Wikipedia page/);
  assert.match(got.get('f').skip, /by hand/);
  assert.equal((await findImages(ask, [])).get('x.jpg').skip, 'not on Commons');
});
