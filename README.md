# Satellite Screenings — Building Bolder Futures (map)

A full-bleed community map for **January 2027, orbiting Sundance in Boulder, Colorado**.
GatherRhiza Labs x A Bolder Vision.

The page is just the map and the map key — no marketing copy — so it can be
dropped into A Bolder Vision's website or run as a standalone app.

Contributors pin their own gathering by entering a **place name** or an
**address** — at least one is required. Press **Find** (or just *Add to the map*)
and OpenStreetMap looks up the location and places the pin. If a venue name is
typed and the address box is blank, its street address is looked up and filled
into the address box automatically — when the
field is left, when **Find** is pressed, or when the form is submitted. Clicking
the map itself does not add a pin.

- **Gold pins (1–16):** the 2027 Sundance Film Festival venues in Boulder, from
  the official Festival Map. The "Other Locations" column (box office, store,
  hotels, sponsor houses, lounges) is intentionally excluded.
- **Teal pins (▶ ◉ ✦):** community **screenings**, **dialogues**, and **public art**
  at places people choose for themselves — a coffee shop, a library, a living room,
  a small local theatre — added through the **+ Add to the map** button (a place
  name or address, with the pin located automatically) and filtered on/off from
  the map key. Sundance venues are reference pins only;
  community events are not added to them.
- **What bolder future is emerging?** Click any teal pin to see the **art pieces,
  ideas, and themes** shared from that event, and press **+ Share what's emerging**
  to add your own — words, an **image** (photo or drawing), a link, or any
  combination. A small number on the pin shows how many items have been shared.
  The list refreshes by itself every 15 seconds (and when the tab regains focus),
  so developments appear in real time while the map is open. Gold Sundance venue
  pins do not carry artifacts — only satellite events do.
- **Edit or delete your own additions:** anything added from this browser gets
  **Edit event / Delete event** buttons on the event popup and **Edit / Remove**
  on each shared item (you can change the words, swap or remove the image, or take
  the whole thing down). No account needed — the browser keeps a private key for
  what it added.

## Files

| File | What it is |
| --- | --- |
| `index.html` | The whole page: map, map key, add button, add dialog, "What bolder future is emerging?" dialog, toast |
| `styles.css` | Cream / teal / gold editorial palette from the poster |
| `venues.js` | The 16 Sundance venues (numbers, names, addresses, coordinates) + 9 topics |
| `style.json` | MapLibre basemap style (OpenFreeMap "positron", recoloured to cream/teal/gold) |
| `app.js` | Map, pins, popups, artifacts, key toggles, add form, geocoding, live sync, persistence |
| `embed-example.html` | Example host page: homepage + expandable/compressible map panel (drag divider, toggle button) |
| `netlify/functions/events.mjs` | Serverless API at `/api/events` — shared event storage in Netlify Blobs |
| `netlify/functions/artifacts.mjs` | Serverless API at `/api/artifacts` — shared "What bolder future is emerging?" items in Netlify Blobs |
| `netlify/functions/artifact-image.mjs` | Serves a shared image at `/api/artifact-image?id=…` from Netlify Blobs |
| `netlify.toml`, `package.json` | Netlify config and the `@netlify/blobs` dependency |
| `vendor/` | Local copies of MapLibre GL JS 4.7.1 (BSD-3) and the Cormorant Garamond + Inter webfonts (OFL) — no CDN dependencies |

## Preview locally

```bash
cd satellite-screenings
python3 -m http.server 8080
# then open http://localhost:8080
```

Serve over HTTP (not `file://`) so the map style and tiles load. Without the
Netlify function running, submissions are saved in this browser's `localStorage`.

The page's own files (code, styles, fonts) are all local, so the only outbound
requests are to **tiles.openfreemap.org** (basemap tiles and map-label glyphs)
and — only when someone presses *Find* in the address field —
**nominatim.openstreetmap.org**. If a preview browser blocks external domains,
allow `tiles.openfreemap.org` (or open the page in a normal browser).

## Put it on A Bolder Vision's website

Deploy the site to Netlify first (below), then embed it in any page with one
line — works in Squarespace / Wix / WordPress "embed / custom HTML" blocks and
plain HTML:

```html
<iframe
  src="https://YOUR-SITE.netlify.app/"
  title="Satellite Screenings — Building Bolder Futures map"
  style="width: 100%; height: 680px; max-height: 90vh; border: 0; border-radius: 12px;"
  loading="lazy"
></iframe>
```

Notes for wiring it into the site:

- The map fills whatever height the iframe has. **Recommended height: 620–720px**;
  below ~480px the map key and pins get cramped. On phones, `height: 78vh` works well.
- The iframe has no scrollbars and no background of its own beyond the cream map colour.
- The map key sits bottom-left, zoom controls top-right, and the **+ Add to the map**
  button top-right, so leave that area free of other overlays if you can.
- Events added inside the iframe are stored by the deployed `satellite-screenings`
  site, so they appear for everyone on both the embedded and standalone copies.

## Split screen: homepage + expandable map

Jen's preferred layout — homepage on one side, map on the other, expanded or
compressed as needed — works as-is: the map fills whatever box the iframe is
given, and it automatically re-fits the venue overview whenever the frame is
resized (until the visitor pans or zooms themselves).

- **The drag handle and expand button belong to the host page, not the map.**
  Open `embed-example.html` (served from this folder) for a working pattern to
  copy: homepage panel on the left, draggable divider, an **Expand map / Show
  homepage** button, and an automatic stacked layout below 820px wide.
- **Minimum sizes:** give the map at least ~340px of width and ~420px of height.
  On desktop a 40–50% column works well; 620–720px tall if it fills the viewport.
- Keep the map panel visible while the homepage scrolls with:
  `position: sticky; top: 16px; height: calc(100vh - 32px)`.

Simple flex snippet (no divider):

```html
<div style="display: flex; gap: 16px; min-height: 80vh;">
  <div style="flex: 1 1 420px;"><!-- homepage content --></div>
  <iframe src="https://YOUR-SITE.netlify.app/" title="Satellite Screenings map"
    style="flex: 1.2 1 520px; min-height: 560px; border: 0; border-radius: 12px;"></iframe>
</div>
```

## Deploy standalone to Netlify

**Option A — connect the GitHub repo (recommended; enables shared storage):**
1. Push this folder to GitHub.
2. In Netlify: *Add new site → Import an existing project* → pick the repo.
3. Set **Base directory** to `satellite-screenings` (leave build command empty;
   `netlify.toml` sets publish `.`).
4. Deploy. Netlify installs `@netlify/blobs` and bundles the functions; Blobs
   needs no setup — the first submission creates the `satellite-events`,
   `satellite-artifacts`, and `satellite-artifact-images` stores.

**Option B — drag and drop the folder into Netlify Drop:**
Works for the map immediately. If the function isn't bundled on a manual
deploy, the site still works but each visitor's submissions live only in their
own browser until deployed from Git.

## How persistence works

- On load, `app.js` calls `GET /api/events` and `GET /api/artifacts`. If the API
  answers, those items are shown to everyone and merged with anything saved
  locally in this browser.
- On submit, `POST /api/events` and `POST /api/artifacts` store the item in
  Netlify Blobs (`satellite-events` / `satellite-artifacts`). If the API is
  unavailable (local preview, manual deploy), the item is saved to
  `localStorage` instead and a toast says "saved in this browser".
- **Images:** a chosen photo or drawing is shrunk in the browser (longest side
  ≤ 1100px, JPEG, auto-stepping quality/size until it fits ~600 KB) before upload.
  `POST /api/artifacts` puts the picture in the `satellite-artifact-images` store
  and keeps only `hasImage: true` in the artifact list, so the 15-second refresh
  stays light; images load lazily in the popup from `/api/artifact-image?id=…`
  and open full-size in a new tab when clicked. SVG files are rejected; only
  JPEG/PNG/WebP data is accepted. In local-fallback mode the image is stored
  inline in `localStorage` (and dropped if the browser's storage is full).
- **Who can edit or delete:** each new event / shared item gets a random
  `manageKey` when it is created. The server stores it (and never sends it back in
  `GET` responses); the browser saves it in `localStorage`
  (`satellite-screenings:manage-keys:v1`). Editing and deleting use `PATCH` /
  `DELETE` with an `x-manage-key` header on `/api/events` and `/api/artifacts`;
  a wrong or missing key gets `403`. So you can only edit what *this browser*
  added — not other people's pins. The **pins themselves are shared and appear
  on every device**; only the Edit/Delete buttons depend on this browser's saved
  key. Items that live only in this browser's `localStorage` always show the
  buttons.
- **Edit link (managing from another device):** for your own additions, the
  popup includes a **Copy edit link** button. The link looks like
  `https://…/#manage=<id>~<key>` — the secret sits after the `#`, so it is never
  sent to the server or leaked in referrers. Open that link on a phone or another
  computer: the map stores the key in that browser (so the Edit/Delete buttons
  appear there too), removes the secret from the address bar, flies to the pin,
  and opens its popup. Treat the link as a secret — anyone who has it can edit or
  delete that item. Editing an event keeps its pin where it is (to move the pin,
  delete and re-add). Artifacts can be edited or removed from the same popup.
  Items created before this feature have no stored key and no edit link; remove
  them from the Netlify dashboard → Blobs (`satellite-events`,
  `satellite-artifacts`, `satellite-artifact-images`). Clearing browser data
  (or a private window) forgets the saved keys, but any edit link you kept still
  works.
- **Live updates:** while the API is reachable, the page re-checks both lists
  every 15 seconds and whenever the tab becomes visible again, re-rendering only
  when something changed. An open event popup stays open and picks up new items.
- **Privacy:** the optional email field on events is stored so hosts can be
  contacted, but the API strips it from every `GET` response — it is never
  shown publicly or sent to other visitors. (Known emails can still be read by
  whoever has access to the Netlify site's dashboard.) Artifacts have an
  optional display name, optional link, and optional image only.
- There is no login or moderation queue; anything submitted appears on the map
  for all visitors. Visit the Netlify dashboard → Blobs → `satellite-events`,
  `satellite-artifacts`, or `satellite-artifact-images` to delete entries
  (delete an artifact and its image separately).

## Editing content

- **Venues / topics:** edit `venues.js`. Venue numbers match the Sundance map
  legend. Approximate coordinates should be flagged with `approximate: true`
  (shows a note in the popup).
  - *Note:* Roe Green Theatre has no separate OpenStreetMap listing; its pin is
    approximate within the CU Boulder theatre complex. The four venues at The
    Dairy (2, 9, 10, 15) share one address and are fanned out around the point
    so their pins don't stack.
- **Colours / type:** CSS variables at the top of `styles.css`.
- **Map look:** `style.json` (layer colours and fonts; tiles come from
  OpenFreeMap, no API key needed).
- **Copy:** `index.html` (the dialog labels and the map key).

## Credits & notes

- Venue list transcribed from the official **Sundance Film Festival 2027
  Festival Map** (`080538_Sundance-Map.pdf`).
- Map data © OpenStreetMap contributors; tiles by OpenFreeMap / OpenMapTiles.
- MapLibre GL JS 4.7.1 (BSD-3-Clause) and the Cormorant Garamond + Inter fonts
  (SIL Open Font License 1.1) are bundled in `vendor/` for offline-friendly,
  CDN-free loading.
- Place / address search uses Nominatim (OpenStreetMap) — one lookup per "Find"
  click, submit, or when leaving a filled Place name field, fine for
  community-scale use; swap in a keyed geocoder if traffic grows. The request
  asks for `addressdetails=1`, so a venue name (e.g. "Trident Booksellers")
  resolves to a pin and its street address is filled into the address box
  (e.g. "940 Pearl Street, Boulder, CO 80302"). An address the
  host typed themselves is left exactly as typed; a previously auto-filled
  address is replaced when a new venue name is looked up.
