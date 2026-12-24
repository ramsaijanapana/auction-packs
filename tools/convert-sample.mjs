// One-off conversion of the game's sample list into packs/india-t20-2027. Photos already added are kept.
//   node tools/convert-sample.mjs <path to the game's src folder>
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, readJson, toJson, writeAtomic } from './lib.mjs';

const src = process.argv[2];
if (!src) throw new Error('Give the path of the game\'s src folder');
const load = (file) => import(pathToFileURL(path.resolve(src, file)).href);
const { SAMPLE_PLAYERS } = await load('data/samplePlayers.ts');
const { TEAM_IDS, TEAMS } = await load('shared/constants.ts');

// Our own colours and marks, in slot order. No logos, no franchise colours.
const LOOK = [
  ['#0f6e6e', '#f2d9a0', 'lighthouse'], ['#8a3b12', '#f4e3c1', 'sealink'], ['#1f6b3a', '#f0c75e', 'leaves'],
  ['#44546a', '#e0a458', 'bridge'], ['#2e4a8c', '#e8e4da', 'pearl'], ['#7a2e24', '#f1d3b3', 'fort'],
  ['#8a6d0b', '#fff1c2', 'wheat'], ['#2f6f5e', '#d9c6a0', 'stepwell'], ['#7d2b5c', '#f3c9dd', 'flower'], ['#3d3f5c', '#c9d6ea', 'arch'],
];

/** The league's own names for itself and its awards stay out. */
const plain = (note) => note
  .replace('Orange Cap winner in 2021.', 'Top run-scorer of the 2021 season.')
  .replace(/Orange Cap winner in/g, 'Top run-scorer in')
  .replace(/Purple Cap winner in/g, 'Top wicket-taker in')
  .replace(/ and the Orange Cap in IPL (\d{4})/, ', the most of the $1 season')
  .replace(/\bin IPL (\d{4})/g, 'in the $1 season')
  .replace(/\bIPL (\d{4})/g, 'the $1 season')
  .replace(/\ban IPL\b/g, 'a league')
  .replace(/\bthe IPL\b/g, 'the league')
  .replace(/\bIPL\b/g, 'league');

const dir = path.join(ROOT, 'packs', 'india-t20-2027');
await mkdir(path.join(dir, 'photos'), { recursive: true });
const old = await readJson(path.join(dir, 'pack.json')).catch(() => ({ players: [] }));
const kept = new Map(old.players.filter((p) => p.photo).map((p) => [p.id, { photo: p.photo, photoCredit: p.photoCredit }]));

const pack = {
  $schema: '../../schema/pack.schema.json',
  format: 'auction-pack',
  version: 1,
  id: 'india-t20-2027',
  name: 'India Twenty20 2027 (unofficial)',
  author: 'auction-packs contributors',
  licence: 'CC0-1.0',
  description: 'Unofficial: not connected with any league, team or player. Squads before the 2027 season auction; figures are rounded estimates.',
  updated: old.updated ?? new Date().toISOString().slice(0, 10),
  league: { name: 'India Twenty20', short: 'T20' },
  teams: TEAM_IDS.map((id, i) => ({ code: TEAMS[id].code, name: TEAMS[id].name, city: TEAMS[id].city, primary: LOOK[i][0], secondary: LOOK[i][1], mark: LOOK[i][2] })),
  players: SAMPLE_PLAYERS.map(({ prevTeam, note, photo, photoCredit, ...p }) => ({
    ...p,
    ...(prevTeam && { prevTeam: TEAMS[prevTeam].code }),
    ...(note && { note: plain(note) }),
    ...kept.get(p.id),
  })),
};
await writeAtomic(path.join(dir, 'pack.json'), toJson(pack));
await writeAtomic(path.join(dir, 'photos', '.gitkeep'), '');
console.log(`${pack.players.length} players written`);
