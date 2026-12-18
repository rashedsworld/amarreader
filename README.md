# Bangla Reader — PDF & text reader, Bangla audio, permanent cloud library

What's new
- **Cloud library (MongoDB Atlas via Vercel API)** — files you open are saved to MongoDB and stay there until *you* delete them (see v4).
- **Bangla read-aloud** — sentences split on "।", Bangla text automatically uses a Bangla voice, quick speed chip, sleep timer.
- **OCR** — scanned books work with Bengali OCR (default `eng+ben`); the recognised text feeds read-aloud, search and highlights.
- Refreshed landing page (open card, cloud shelf list, Bangla-friendly fonts, mobile layout).

## Deploy (5 minutes)
1. **MongoDB Atlas** → create a free M0 cluster → *Database Access*: add a user → *Network Access*: allow `0.0.0.0/0`
   (Vercel uses changing IPs) → *Connect → Drivers* and copy the connection string.
2. **Vercel** → your project → *Settings → Environment Variables*:

| Name | Required | Meaning |
|---|---|---|
| `MONGODB_URI` | yes | Atlas connection string |
| `FILE_TTL_HOURS` | no (0 = never) | Optional auto-delete: a file is removed this long after it was last opened. Leave unset to keep files forever |
| `MAX_FILE_MB` | no (100) | Largest single PDF |
| `MAX_TOTAL_MB` | no (400) | Whole library limit — keeps you under the 512 MB free tier |
| `ACCESS_KEY` | no | If set, only people who enter this key (Settings → Cloud shelf) can use the shelf |
| `MONGODB_DB` | no (folio) | Database name |

3. Push this folder to the repo Vercel deploys (or run `vercel --prod`). Vercel installs `mongodb` from `package.json`.

## How the free tier is protected
- Unfinished uploads expire after 1 hour (MongoDB TTL index + a daily Vercel cron). Finished files never expire unless you set `FILE_TTL_HOURS`.
- Uploads are refused when the shelf would pass `MAX_TOTAL_MB`.
- Files are stored in 3 MB chunks (Vercel limits request bodies to 4.5 MB).

## Notes
- Each browser gets a random **library code** (Settings → Cloud shelf). Paste the same code on another device to share the shelf.
- Without `MONGODB_URI` (or when opened from `file://`) the shelf simply stays hidden and everything else works as before.
- The app still talks to Google Drive as before; the API key in `app.js` is visible to visitors, so restrict it in Google Cloud Console.

## Natural (human-like) voices — free
- `api/tts.js` produces speech with Microsoft's free neural voices (Bangla: Nabanita, Pradeep, Tanishaa, Bashkar; English: Aria, Guy) via the `msedge-tts` package. No account or API key.
- Settings → Read aloud → **Voice engine**: *Natural* (default) or *Device*. The next 2 sentences are fetched ahead, so playback has no gaps; the current word is highlighted.
- If the service can't be reached, the reader switches to the device voice by itself and retries after a minute.
- Identical sentences are cached by the browser and Vercel's CDN. It works without MongoDB. If `ACCESS_KEY` is set, the same key protects this endpoint.
- It is an unofficial service, so it can change without notice — the device-voice fallback is there for that reason.

## Bangla reader v2.1 — reads the extracted text in Bangla
Why Bangla PDFs used to be read as "dot, dash" in an English voice: many Bangla books use an old font encoding (Bijoy / SutonnyMJ).
Their text layer looks like `Avwg evsjv‡`‡ki gvbyl`, so it was treated as English. `bangla.js` now:
- **detects the real kind of text** on every page: Unicode Bangla, old Bijoy font, English, or unreadable;
- **converts Bijoy → Unicode** (letters, kars, reph, ya/ra/ba/ma-phala and the common conjuncts) and repairs vowel signs that came out in visual order;
- if a page has a glyph the converter does not know, or no real text at all, it **is never spoken as garbage**: the reader offers OCR (Bengali) for that page instead;
- picks the **Bangla voice per sentence**, and splits mixed sentences so English phrases use the English voice;
- cleans the text for speech (dashes, bullets, `&`, "|" → "।").

**Stored in MongoDB** (`api/text.js`, collection `texts`): the final text of every page (also OCR results) is saved per book and library code,
so the voice reads from stored text and a book OCR'd on one device is readable on another. The whole book is extracted in the background.
- Env vars (optional): `TEXT_TTL_HOURS` (default 0 = keep forever), `MAX_TEXT_MB` (default 60).
- Deleting a book from the cloud shelf deletes its stored text. The daily cron removes expired text.

**Menu → "Reading text (Bangla)"** shows exactly what is spoken for the current page, lets you correct it (saved to MongoDB and used from then on),
re-read the page with OCR, or start listening. **Settings → Read aloud → Old Bangla fonts**: *Convert* (default) or *Use OCR*.

## Text (.txt) files — v2.2
Choose or drop a `.txt` file the same way as a PDF. `textdoc.js` lays the text out as book pages, so everything works on it:
page turning, **Bangla read-aloud with word / sentence highlighting**, search, bookmarks, notes, "Reading text" window, and the MongoDB text store.
- Encoding is detected: UTF-8 (with or without BOM), UTF-16, or old ANSI files (Windows-1252 — an old Bijoy `.txt` is converted to Unicode too).
- Blank lines are paragraph breaks and always end a sentence, so headings and lines without "।" are not run together.
- Text files can be kept on the cloud shelf like PDFs; limit 6 MB per text file. "Download original" gives back the .txt.

## Voice troubleshooting (v2.2.1)
`/api/tts` tries Microsoft's neural voice first and **automatically falls back to Google's Bangla voice** if Microsoft refuses the request
(cloud IPs are refused from time to time). Open **`https://YOUR-SITE/api/tts?diag=1`** in the browser to see which engine works on your deployment:
`"edge":"ok"` / `"google":"ok"`, or the exact error. If both fail, the page also shows the reason in the "Natural voice is unavailable" message.

## v3 — renamed to Bangla Reader, merged with Shruti, new UI
- **One app:** the old Shruti "paste text → audio" page is now the **Paste & listen** tab on the home screen. Pasted text opens as a book and starts reading at once
  (natural voice, word highlighting, speed, sleep timer, bookmarks). Draft text is kept in the browser. `Ctrl/⌘ + Enter` starts listening.
- **New home screen:** tabs (Open file · Paste & listen · From link), a new logo and favicon, emerald/sky colours, feature cards, better mobile layout, reduced-motion support.
- **Upgrade notes:** settings, bookmarks and notes from the old "folio:" browser storage are copied automatically on first load.
  The MongoDB database name still defaults to `folio` (set `MONGODB_DB` to change it) so existing shelves keep working.

## v4 — permanent cloud library, device sync, neon AI look
**Files stay until you delete them.** Uploaded PDFs / .txt files (and their extracted text) no longer expire. Anything saved by an older version that still
had an expiry date is made permanent the next time you open the app. Set `FILE_TTL_HOURS` / `TEXT_TTL_HOURS` only if you *want* auto-delete.

**Sync across all your devices.**
- Open the app → *Cloud library → Link a device* (or *Settings → Cloud library & device sync → Copy sync link*), then open that link on your phone / laptop.
  The device adopts your library code and instantly shows the same files.
- Besides the files, **reading position, bookmarks, notes, highlights and the "Continue reading" list** sync too (`api/sync.js`, collection `sync`).
  Newest change wins per book; changes upload a few seconds after you make them and are pulled when you come back to the tab. *Sync now* forces it.
- The "Continue reading" cards of a file you picked on another device open straight from the cloud library.
- Settings (voice, theme, API key) stay per device on purpose.
- Security: the library code *is* the key. Anyone with the link can open your library — set `ACCESS_KEY` on Vercel for a second lock.

**New look.** `neon.css` adds a new **Neon** theme (futuristic AI HUD: grid, circuit traces, glowing corner brackets, neon gradient headline). It is the default for new visits; the original **Dark**, **Light** and **Sepia** themes are unchanged.
Switch with the theme button, the `D` key, or Settings → Theme (Neon · Dark · Light · Sepia).

New / changed files: `api/sync.js`, `sync.js`, `neon.css`, `api/_db.js`, `api/files.js`, `api/chunk.js`, `api/text.js`, `cloud.js`, `app.js` (one line), `index.html`.
No new environment variables or packages are needed — redeploy and it works with your existing `MONGODB_URI`.

**Mobile navigation.** On phones the reader bar is now `✕ · sidebar · search · bookmark · read‑aloud · ⋮`; the ⋮ menu holds everything else
(view mode, theme, auto page‑turn, focus, fit, fullscreen, go to page, notes, OCR, highlighter …) with large touch targets and scrolling.
The read‑aloud player is a full‑width single row, notches / home indicators are respected (`viewport-fit=cover`), and nothing overflows down to 320 px.
Tablets (≤1024 px) get Theme and Auto page‑turn in the ⋮ menu too.

## v5 — English + Bangla + Arabic OCR and read-aloud
**OCR.** The default book language is now **English + Bengali + Arabic** (`eng+ben+ara`); pick any single language or pair in the OCR window / first-run dialog
(Menu → OCR → *Book language*). Settings saved with the old `eng+ben` default are upgraded once. Each language downloads about 10 MB the first time.
For a book written in only one language, choosing that language alone is faster and slightly more accurate.
Arabic output is cleaned (presentation forms → normal letters, tatweel and invisible direction marks removed) so search and speech work, and right-to-left PDF text gets correct word spacing.

**Text-to-speech.** Arabic is detected automatically, per sentence, and mixed sentences are split into Bangla / English / Arabic parts so each part gets its own voice.
- Natural voices (free, `api/tts.js`): Zariyah and Hamed (Saudi), Salma and Shakir (Egypt) — chosen in *Settings → Read aloud → Natural voice · Arabic*. Google's Arabic voice is the automatic fallback.
- Device voices: an installed Arabic voice is used automatically for Arabic text; if there is none, the app tells you and suggests the Natural engine.
- Sentences also end at the Arabic question mark ؟ and the Urdu full stop ۔; long sentences break at ، and ؛.
- `https://YOUR-SITE/api/tts?diag=1` now also tests an Arabic voice (`edgeArabicBytes`).

Changed files: `ocr.js`, `bangla.js`, `app.js`, `index.html`, `api/tts.js`, `package.json`, `README.md`. No new packages or environment variables.

## v5.1 — download the audio as MP3
**Menu (⋮) → Download audio (MP3).** Enter the pages you want (`5`, `5-8`, `3,5-6`, or `1-N` for the whole book; the default is the page(s) on screen).
The reader fetches each sentence from `/api/tts` (already MP3, using your chosen natural voice and speed), joins them and downloads one `.mp3` file, with progress shown as it goes.
- Choose the same menu item again while it is running to cancel.
- Text in a script without a natural voice is skipped (the count is shown at the end). Pages with no text layer need OCR first.
- Very long ranges (400+ sentences) ask for confirmation. The Google fallback voice ignores the speed setting, as in live reading.
- Needs the deployed site (not `file://`). No new packages or environment variables.

Changed files: `app.js`, `index.html`, `README.md`.

## v6 — automatic sync on every device (no linking)
**Open the Vercel site on any device and your library is already there.** Every device now uses one shared MongoDB library by default,
so there is no link / code step any more.
- Books (cloud shelf), reading position, bookmarks, notes, highlights, the "Continue reading" list **and your look & voice settings** (theme, voice, speed, OCR language …) sync.
  Your Google API key and access key stay on the device.
- Changes upload ~3 s after you make them; every open device checks for news every 30 s, when you switch back to the tab, and when it comes back online.
- **Nothing is lost from v5:** the first time a device opens v6 it moves everything saved under its old random library code into the shared library (`POST /api/sync?action=adopt`, once). Duplicates (same name + size) are merged, newer notes win.
- **Privacy:** the shared library is open to anyone who knows your site address. Set `ACCESS_KEY` in Vercel → Environment Variables (any password) and each device asks for it once (Settings → Access key). Strongly recommended for a public URL.
- Advanced: Settings → Library code can still be changed to keep a separate library.

Changed files: `cloud.js`, `sync.js`, `api/sync.js`, `index.html`, `package.json`, `README.md`. No new packages or environment variables.
