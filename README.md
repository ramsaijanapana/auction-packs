# Auction packs

Packs for the player auction game. A pack holds a league name, ten teams, the players and their photos. You can download these, change them, or make your own.

## Use a pack in the game

1. In the game's main menu, open **Teams and players**.
2. Type `ramsaijanapana/auction-packs` (or paste this page's address) and press **Get**.
3. Press **Get and use** beside a pack. The game starts again with its teams, players and photos. You need an internet connection only while it downloads.

Each pack is fetched as one file from `zips/`, a zip of `pack.json` and its photos: one download of about 2 MB, in place of a hundred small ones.

The address of one pack folder works too, for example `https://github.com/ramsaijanapana/auction-packs/tree/main/packs/india-t20-2027`. This repository has to be public for that.

Without a connection in the game: download a file from `zips/` on another device, send it over, and open it in the game with **Choose a file**.

| Folder | What it is |
| --- | --- |
| `packs/india-t20-2027` | Real players, unofficial. The ten squads as they stood before the December 2026 auction: who was retained and at what salary, who was released, and the players who had no team. Play the auction yourself with it. |
| `packs/india-t20-2027-squads` | Real players, unofficial. The ten squads after that auction, with what each player costs, and the players nobody bought. |
| `template` | A small made-up pack to copy. |

## Make your own

**In the game:** change the teams and players, then export the pack. You get a zip with `pack.json` and `photos/`. Send it to friends, or unzip it into `packs/<id>/` here.

**By fork:**

1. Fork this repository on GitHub.
2. Copy `template/` to `packs/<your-id>/` and set `id` in `pack.json` to the same name (small letters, digits and dashes).
3. Edit `pack.json`. Editors such as VS Code help you, because of `schema/pack.schema.json`.
4. Put photos in `photos/` and give every photo a `photoCredit`.
5. Run `node tools/check.mjs` (Node 22). It checks the packs and writes `index.json`, `CREDITS.md` and the pack's zip in `zips/`. Commit those with your change.
6. Commit. Paste your fork's address into the game.

## Update a pack

Change it, set `updated` to today's date, run the check and commit. Keep the same `id`, so that the game replaces the older copy. Download it again in the game to get the changes. A copy you changed inside the game is yours and stays as it is.

## Photos from Wikimedia Commons

Only pictures that are CC0, public domain, CC BY, CC BY-SA or under the open licence of the Government of India (GODL-India) are taken, always with the author's name. Players without such a picture have none; the game draws them a card.

    npm install
    pip install opencv-python-headless pillow
    NODE_USE_ENV_PROXY=1 node tools/photos-wikipedia.mjs --pack india-t20-2027-squads
    python3 tools/crop.py --sheets
    node tools/check.mjs

The first step finds each player's Wikipedia page and downloads the free picture on it to `.cache/`. It takes a page only when it is about a cricketer of the right country; `wikipedia.json` in the pack names the page where the name alone is not enough, or a picture on Wikimedia Commons directly (`"File:Name.jpg"`; it is taken only when its own page names the player). The second step finds the face, cuts a portrait and puts it into every pack that has the player. Look at every face on the sheets in `.cache/sheets/`, and correct a cut or leave out a wrong picture in `tools/crops.json`. `tools/crop.py` says where to get the face finder.

`tools/photos.mjs` is the older way, one player at a time through Wikidata. The "Fetch photos" workflow on GitHub uses it and opens a pull request. Set `PHOTOS_USER_AGENT` to name your project, as Wikimedia asks.

## What is allowed

- Facts such as names, roles and figures, and your own writing.
- Photos you took yourself, or with a licence that lets anyone share and change them.
- No logos, badges, kit artwork or sponsor names. No pictures taken from a website or a broadcast without permission.
- No private information about anyone, and nothing insulting.

A free licence covers the photo. It does not give permission to suggest that a person or a team supports you.

## Takedown

If you appear here, or own something that does, and want it removed or corrected, write to **[add contact address here]** or open an issue. Say which pack and which entry. We remove it first and discuss afterwards.

## Licence

Pack data: CC0 1.0. Tools: MIT. Photos: each keeps its own licence, listed in the pack's `CREDITS.md`. See `LICENSE`.
