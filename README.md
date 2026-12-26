# InfinityGrid Sticker Designer

Make labels for your Gridfinity bins: type on the label, pick or draw an icon, and
download a print plate in two or more colors. Free, no accounts, works on a phone.

Your browser makes the labels, pictures, 3MF and STEP files. The server delivers the site,
stores shared items and synced collections, and handles optional word suggestions.

## What it does

**Labels**
- Type directly on the label. Icons that match your text are suggested as you type.
- Sizes from a third of a unit to three units, or any custom size.
- Four plates: InfinityGrid side tabs,
  [Cullenect](https://github.com/CullenJWebb/Cullenect-Labels),
  [Pred](https://www.printables.com/model/592545-gridfinity-bin-with-printable-label-by-pred-parame) style tabs with latch holes, and a plain flat plate.
- For a custom flat plate, enter the outside dimensions at standard fit. The printable face
  (also used for SVG and tape) is 1 mm smaller in each dimension. Existing labels keep their
  physical size. For example, an older 40 × 12 mm face shows as a 41 × 13 mm plate.
- Up to four compartments on one label, for divided bins.
- **Screw labels** support metric and inch sizes and many lengths at once. After you choose
  **Draw this**, typing a new size updates the screw drawing. The label shows when a screw
  has to scale down to fit. Picking a different icon stops automatic updates.
- **Add from a list**: one label per line, patterns such as `M3x{6,8,10} | Socket head`,
  or columns pasted from a spreadsheet. Put copies in their own field, for example
  `M3x{6,8,10} | Socket head | x2` makes three designs and prints six labels.
  For spreadsheet pastes, check the first-row setting and the print count before adding.
  Choose **Increase copies for matches** to combine repeated designs. Undo reverses the batch.

**Icons**
- Search the library by any word people use for a part, and add your own search words.
- Draw icons in the studio with shapes and a pen, in up to four colors, or import an SVG, PNG
  or JPG and edit it.
- Choose a 0.2, 0.4, 0.6 or 0.8 mm nozzle in the studio. The workbench and 3D download
  check Studio icons again at their size on the label, including individual color areas.
  The check is an estimate. Always look at the sliced layers.
- Share an icon with everyone. The owner of the site approves it first.

**Printing**
- Print plates laid out on your bed with copies per label, or one file per label.
- `3MF` with the colors already assigned, `STEP`, `SVG` outlines, and `PNG` for label printers.
- Check the outside dimensions beside Download. Cancel discards changes to the print settings.
  Downloading a fit test lets you try five fits without changing your default.
- **Match icons to text** reduces the number of filaments. Labels with different backgrounds
  can still need more than two. You can use the first label’s colors across the whole batch.
  This batch option and **Enlarge icon for this print** leave saved designs alone.

In PrusaSlicer, choose a printer profile with the filaments you need. When asked, load each
label as a single object with multiple parts. Assign different filaments to Base and Content.
Slice with the letters facing up and check the top layer in Tool view before printing.

Labels are saved in the browser. Backup files and device sync move them elsewhere.

## Run it

With Python 3.12 or newer:

```sh
pip install -r requirements.txt
python server.py
```

Or with Docker:

```sh
docker build -t infinitygrid-sticker .
docker run --rm -p 127.0.0.1:3000:3000 -v infinitygrid_data:/data infinitygrid-sticker
```

There are two addresses:

| Address | For whom |
| --- | --- |
| `http://localhost:3000` | Everybody. People can use everything and add icons and sets. |
| `http://localhost:3001` | You, the owner. The same site, where you can also approve, change and delete. |

A plain `docker run` keeps the owner door shut inside the container, even if you publish port 3001.
To use it on the server itself, open it on purpose, and only for `127.0.0.1`. Add this before the
name of the image:

```sh
-e INFINITYGRID_OWNER_HOST=0.0.0.0 -p 127.0.0.1:3001:3001
```

## Put it online

`docker-compose.yml` runs the site behind a Cloudflare tunnel, so no port of your router has to
be open. It needs Docker 28 or newer with Compose.

1. Make a tunnel in the Cloudflare dashboard. Send its public hostname to `http://app:3000`.
   **Never send it to port 3001.**
2. Copy `.env.example` to `.env` and fill in the tunnel's token.
3. Run `docker compose up -d`.

Compose downloads the published image. To run your own build, change both `image` lines and
remove the `pull_policy` lines next to them.

The app itself can reach neither the internet nor your home network. A second small container, the
gate, passes on two things only: the owner door, and word suggestions to openrouter.ai.

## Open the owner door on your network

At first the owner door opens only on the server itself. To use it from your other devices, put
the server's own address in `.env` and run `docker compose up -d` again:

```sh
INFINITYGRID_LAN_ADDRESS=192.168.1.10
```

Then open `http://192.168.1.10:3001` at home. New icons and sets wait there for you.

There is no password: **everybody on your home network is the owner.** Three rules keep
everybody else out:

- Never forward port 3001 in your router.
- Use the server's own IPv4 address, not `0.0.0.0` or an IPv6 address. Docker can make visitors
  from the internet look as if they came from your own network, so the door stays closed then.
- Give the server a fixed address in your router, so that this one stays right.

`INFINITYGRID_PUBLISHING` in `.env` sets what happens with new items: `review` (they wait for you, the
default), `open` (everybody sees them at once) or `off` (nobody can share).

## Search words from an AI

People who name an icon can ask for more search words. This is off until you connect
[OpenRouter](https://openrouter.ai):

1. Make a key on [openrouter.ai/settings/keys](https://openrouter.ai/settings/keys), only for this
   site, and **give the key a small credit limit of its own** that resets every day.
2. Put it in `.env` as `OPENROUTER_API_KEY` and run `docker compose up -d` again.

The key stays on the server. Only the name and group of the icon are sent, and only when someone
presses the button. The site asks at most 300 times a day for all visitors together
(`INFINITYGRID_AI_PER_DAY`), a tenth of that for one visitor, and remembers the answers. With Claude Haiku at its December 2026 price
that is about $0.05 a day at most. A model that costs more than $1 per million tokens in or
$5 out is refused, which keeps the worst day below $0.50.

## Backups

Shared items and synced devices live in one database, in the `infinitygrid_data` volume (`./data`
without Docker). Copy it out while the site runs:

```sh
docker compose exec app python community.py backup /data/backup.db
docker compose exec -T app cat /data/backup.db > backup.db
```

And put it back:

```sh
docker compose exec -T app sh -c 'cat > /data/backup.db' < backup.db
docker compose exec app python community.py restore /data/backup.db
```

Always restore with this command. It tells synced devices that the server went back in time;
without that, they could remove each other's newer labels. It also checks every shared item again
and tells you how many it left out.

## Good to know

- Shared work is published under [CC0](https://creativecommons.org/publicdomain/zero/1.0/).
- Device sync keeps a copy of someone's labels under a random code. Anyone with that code can read
  them; the server stores only a hash of it.
- When the room for sync is full, nobody's copy is removed for somebody else: new devices are told
  that there is no room. **Free space for sync** on the owner door removes copies that no device has
  used for a while. After 400 days without use a copy goes by itself.
- If the data folder is not writable, sharing and sync turn off and everything else keeps working.
- All settings are explained in `.env.example`. How the site protects itself is in
  [SECURITY.md](SECURITY.md).

## For developers

Plain scripts without a build step, FastAPI and SQLite.

- `index.html`: page shell and script order.
- `assets/js/`: `label.js` (label model and drawing), `store.js` (saved data), `ui.js` (dialogs and
  helpers), `solid.js`, `threemf.js` and `step-file.js` (print files), then one file per screen.
- `assets/css/`: `base.css` (design tokens and controls), then one file per screen.
- `Icons_SVG/`: the built-in icons.
- `server.py`: the two doors, headers and files. `community.py`: shared items, review and sync.
  `words.py`: AI search words. `request_limits.py`: sizes and rates. `relay.py`: the gate.

Checks, with Python and Node.js 22 or newer. The first line also installs a CAD library that reads
exported files back; the site itself does not use it.

```sh
pip install -r requirements-dev.txt
for file in assets/js/*.js; do node --check "$file"; done
node --test tests/frontend-*.test.cjs
python -m unittest discover -s tests
python scripts/qualify_docker.py
```

The last one builds the image, runs it the way Compose does, and checks that the app is shut in and
that only the owner door can delete. See [docs/VALIDATION.md](docs/VALIDATION.md) for what was
checked by hand.

For optional browser regressions, run the local site on port 3000 and use a machine with
Chrome and an emoji font installed. Set `PORT` if your local site uses another port.
These tests use fresh browser profiles. Playwright is only needed for these checks.

```sh
npm install --prefix tmp/browser playwright-core@1.56.1
export NODE_PATH="$PWD/tmp/browser/node_modules"
node --test tests/browser-labels.cjs
node tmp/browser/node_modules/playwright-core/cli.js install firefox
BROWSER=firefox node --test tests/browser-labels.cjs
```

More: [CONTRIBUTING.md](CONTRIBUTING.md), [SUPPORT.md](SUPPORT.md), [CHANGELOG.md](CHANGELOG.md),
[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License
MIT. See [LICENSE](LICENSE).
