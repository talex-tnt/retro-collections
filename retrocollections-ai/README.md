# retrocollections-ai

An AI assistant that turns photos and a short prompt into a Retro Collections item. You upload the photos from your phone and write something like "Crash Bandicoot PAL ita, manual missing". Claude drafts the title, description, tags, collection, Drive folder, preview photo and crops. You refine the draft in a chat or by hand, then press **Accept**. The service then uploads the photos to Drive and saves the item.

It runs on the home Raspberry Pi in Docker and is reachable only from the home network or the WireGuard VPN: `http://192.168.178.43:5057`.

## How it works

```
Phone / PC (LAN or VPN)
   │  http://192.168.178.43:5057
   ▼
retrocollections-ai container (Node 24)
   ├─ UI (React): drafts, chat, photo crops, fields
   ├─ Claude Code (Agent SDK, subscription token), one session per draft,
   │    with no built-in tools: only the draft tools in server/src/tools.ts
   │    (read collections/tags/similar items, browse Drive, edit the draft)
   └─ Accept (button, not the AI): Drive folder + photos, new tags, item
        │                                  │
        ▼                                  ▼
  Firestore, signed in AS the user    Google Drive, with an access token from
  (custom token → security rules      the website backend (/api/drive-token),
   apply as on the website)           i.e. the "Connect Google Drive" link
```

- **The AI never saves anything.** Its tools only read data and change the draft on the Pi. Writing to Drive and Firestore happens in `server/src/accept.ts` when you press Accept.
- **Firestore:** the service account is used only to mint a custom token for `USER_UID`. All reads and writes then go through the Firebase client SDK as that user, so the same security rules as on the website apply. Documents have the same shape the web app writes (`nameLowercase`, `nameTokens`, `metadata.imageFolder/previewImage`, server timestamps).
- **Drive:** no Google credentials live on the Pi. The service asks the website backend for a short-lived access token for the signed-in user (`POST /api/drive-token`, see `docs/google-drive-connection.md`). The user must have pressed **Connect Google Drive** in the website's user menu.
- **Photos:** stored on the Pi as metadata-free JPEGs (EXIF/GPS dropped, orientation applied). Crops and rotations are non-destructive until upload. Uploaded files follow the web app's names: `Preview.jpg`, `IMG_001.jpg`, … inside a new folder named after the title (with " - 1", " - 2" if taken).
- **Accept is resumable:** Drive ids are reserved before uploading and each step is recorded in the draft, so pressing Accept again after an error continues without duplicates.
- **Drafts** live in `data/drafts/<id>/` (`draft.json` + `photos/`). Claude's session transcripts are in `data/home/.claude/`. Both are inside `~/docker`, so the Pi's nightly backup covers them.

### Fixing an item after Accept

A saved draft stays in the list (for `ACCEPTED_KEEP_DAYS` after its last change). Open it, ask in the chat (e.g. "the tags are wrong") or edit title, description and tags by hand, then press **Save changes**: only those three fields are written to the item. Opening the draft or sending a message reloads them from the collection first, so edits made on the website meanwhile are kept. Photos, preview, collection and Drive folder of a saved item are changed on the website.

Any other item of the collection can be fixed the same way: **Fix a saved item** on the home page searches the items by name or tag and opens the chosen one as a saved draft (no local photos; the assistant looks at the photos in its Drive folder with `view_saved_photos`, read-only). In any chat you can also ask "find Resident Evil Zero": the assistant searches and puts an **Open** button in the chat (`open_item`).

The item search (home page and the assistant's `find_similar_items`) tolerates partial words, typos ("zelad"), accents, words written together ("supermario") and abbreviations ("re zero" = Resident Evil Zero).

### Images and website links

Search results, the drafts list and the chat's **Open** buttons show the item's preview. A saved draft without local photos shows the photos of its Drive folder (preview first, marked ★), read-only. The server reads them from Drive (`GET /api/drive/thumb/:id?size=160|480|1600`, `GET /api/drafts/:id/drive-photos`), resizes them without metadata and caches them in `data/cache/thumbs/` (kept 30 days after the last view, counted in `DATA_MAX_MB` and emptied first when space runs out).

**Open on Retro Collections ↗** opens the item on the website (`<SITE_URL>/#/item/<uid>/<public|private>/<collectionId|spare>/<itemId>`): the owner lands on the collection with the item open, others on the collector's page (public items only). The assistant gives the same link (`websiteLink`) when asked to show an item on the website.

Tag ids are case sensitive in Firestore, so tags are matched to the owner's existing ones ignoring case and saved with their spelling ("en" becomes "EN"); new tags are lowercase.

### Disk usage and cleanup

Everything the service stores lives in `data/` (drafts with their photos, Claude session transcripts, Claude Code's own cache). A housekeeping job runs at start and every 6 hours:

- **saved drafts** are deleted `ACCEPTED_KEEP_DAYS` (default 3) after Accept: their photos are on Drive by then;
- **unsaved drafts** nobody touched for `DRAFT_KEEP_DAYS` (default 30) are deleted, empty ones (no photos, no chat) after a day;
- each deleted draft takes its Claude transcript with it; transcripts without a draft, Claude Code logs, caches and config backups older than 7 days go too, Drive thumbnails 30 days after their last view;
- **`DATA_MAX_MB`** (default 2048) caps `data/`: above 90% the thumbnail cache is emptied and the oldest saved drafts are deleted early, and when it's full new photos are refused (HTTP 507) until you save or delete drafts. Unsaved drafts are never deleted to make room.

Deleting a draft from the UI removes its photos and transcript immediately. The footer shows the space used.

### Photo uploads

Photos are uploaded from the browser one by one (two at a time) as soon as you pick them, with progress. Failed uploads are retried automatically, then show Retry/Remove. The queue is kept in the browser's IndexedDB, so a reload resumes it. A chat message sent while photos are uploading waits for them, and Accept is disabled until they're done. Each deploy also removes dangling images and Docker build cache older than 3 days, keeping the current and previous image for `--rollback`.

### Privacy

- Photos go to Claude scaled down (`AI_IMAGE_MAX_SIZE`, default 1568 px) and without metadata.
- With a Claude subscription token, the consumer terms apply: check that "Help improve Claude" is off in claude.ai → Settings → Privacy. To use the API (commercial terms) instead, set `ANTHROPIC_API_KEY` in `secrets/claude.env` instead of the token.
- No login: anyone on the home network can open the page. Don't expose port 5057 to the internet.

## Install on the Pi (once)

Prerequisites: Docker with Compose on the Pi, SSH access (`ssh talex@rasp-pi4.local`), and on the Mac: Node, `rsync`, the repository.

1. **Stack folder and secrets** on the Pi:
   ```sh
   mkdir -p ~/docker/retrocollections-ai/secrets && chmod 700 ~/docker/retrocollections-ai/secrets
   ```
   Put in `secrets/`:
   - `firebase-service-account-dev.json` and/or `firebase-service-account-prod.json` (Firebase console → Project settings → Service accounts → Generate new private key; the same files as `firebase-admin/retro-collections-{dev,prod}.json`).
   - `claude.env` with one line `CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-…`. Easiest: after the first deploy run `./scripts/deploy.sh --renew-claude-token`, which creates it (see [Renewing the tokens](#renewing-the-tokens)). Or create the token with `claude setup-token` on any computer logged in to your subscription (valid one year) and write it in the file on the Pi directly; don't paste it in chats.
   ```sh
   chmod 600 ~/docker/retrocollections-ai/secrets/*
   ```
2. **First deploy** from the Mac, in `retrocollections-ai/`:
   ```sh
   ./scripts/deploy.sh
   ```
   The first run creates `~/docker/retrocollections-ai/.env` from `.env.example` and stops. Edit it on the Pi: `APP_ENV` (`dev`/`prod`) and `USER_UID` (Firebase UID of the collection owner; Firebase console → Authentication). Then run `./scripts/deploy.sh` again.
3. **Google Drive:** on the website for that environment, sign in as the same user and press user menu → **Connect Google Drive**. The page's top bar warns if this is missing.
4. Open `http://192.168.178.43:5057` (from home or the VPN).

## Release

```sh
cd retrocollections-ai
./scripts/deploy.sh               # committed version only
./scripts/deploy.sh --allow-dirty # include uncommitted changes (version shows "-dirty")
./scripts/deploy.sh --status      # container state + /health
./scripts/deploy.sh --rollback    # back to the image that ran before the last deploy
```

The script syncs the sources to `~/docker/retrocollections-ai/app/` with rsync, copies `deploy/docker-compose.yml`, builds the image on the Pi (arm64; takes a few minutes), restarts the container and waits for `/health`. `/health` and the page footer show version and commit. Bump `version` in `package.json` for notable releases.

Layout on the Pi:

```
~/docker/retrocollections-ai/
  docker-compose.yml   copied from deploy/ (edit it in the repo)
  .env                 APP_ENV, USER_UID, options
  secrets/             claude.env, firebase-service-account-*.json (700/600)
  data/                drafts, photos, Claude sessions
  app/                 sources (overwritten by every deploy)
  renew-claude-token.sh  copied from scripts/ (see below)
```

## Renewing the tokens

**Claude token (once a year).** The token from `claude setup-token` lasts one year. From 30 days before it expires the page shows a banner with a **Renew Claude token** button; the same button appears in the chat if Claude refuses the token. Press it, sign in on the Claude page that opens, paste the code back in the page: done, no restart. Behind the button the server runs `claude setup-token` (the Claude Code binary bundled with the Agent SDK) in a pseudo-terminal and saves the new token in `data/auth/claude-token.json` (mode 600), which takes precedence over `secrets/claude.env`. The token never goes through the AI or the browser.

Terminal alternative, on the Pi:

```sh
~/docker/retrocollections-ai/renew-claude-token.sh
```

or from the Mac, in `retrocollections-ai/`: `./scripts/deploy.sh --renew-claude-token`. It runs `claude setup-token` on the Pi (`~/.local/bin/claude`), writes `secrets/claude.env` with the token and its date (`CLAUDE_TOKEN_CREATED`, for the banner), keeps the old file as `claude.env.bak`, removes `data/auth/claude-token.json`, and restarts the container.

**Google Drive: nothing to renew.** The Pi holds no Drive token. It asks the website backend for a one-hour access token whenever it needs one, and the backend mints it from the refresh token stored when you pressed **Connect Google Drive**. That connection doesn't expire by itself; it only ends if you revoke it in your Google account, change the Google password, or don't use it for 6 months. Then the page shows **Reconnect Google Drive**.

## Configuration

See `.env.example`. Main options: `AI_MODELS` (models offered in the UI, first is the default), `DRIVE_IMAGE_MAX_SIZE` (0 = original resolution on Drive), `AI_IMAGE_MAX_SIZE`, `DRIVE_ROOT_FOLDER_ID`, `BACKEND_URL`, `SITE_URL`.

Dev vs prod: `APP_ENV=dev` uses the `retro-collections-dev` Firebase project, the dev backend and the develop website. Test with a user whose Drive holds no real photos: Drive is per Google account, not per environment.

## Development

Needs Node 24.12+ (the Firebase 13 client requires it).

```sh
npm install
cp .env.example .env            # APP_ENV, USER_UID, DATA_DIR=./data, SECRETS_DIR=./secrets
mkdir -p secrets                # service account JSON here
export CLAUDE_CODE_OAUTH_TOKEN=…
npm run dev                     # API on :8080
npm run dev:ui                  # UI on :5173, proxies /api
npm run typecheck
npm run build
```

Code map:

| File | Role |
|---|---|
| `server/src/index.ts` | HTTP API, SSE live updates (`/api/events`), static UI |
| `server/src/agent.ts` | Claude session per draft (Agent SDK `query`, resume) |
| `server/src/tools.ts` | The tools the AI can call (MCP, in-process) |
| `server/src/prompt.ts` | System prompt: cataloguing and tag rules (mirrors the web app's `api/ai/prompt.ts`) |
| `server/src/accept.ts` | Resumable save: collection, Drive folder/photos, tags, item |
| `server/src/drafts.ts` | Draft storage on disk |
| `server/src/images.ts` | sharp: metadata stripping, rotate, crop, resize |
| `server/src/firebase.ts`, `collection.ts` | Sign-in as the user, Firestore paths and documents |
| `server/src/drive.ts` | Drive REST calls with the backend-issued token |
| `ui/src/*` | React UI (daisyUI dark theme like the website) |

## Troubleshooting

- **Google Drive not connected / access revoked**: the page shows a banner with **Reconnect Google Drive** (the assistant also points to it when a Drive call fails). It runs Google's consent for the `USER_UID` user and comes back to the same page; pick the Google account that holds the collection photos. Same as user menu → Connect Google Drive on the website. With the OAuth app "In production" the connection doesn't expire by itself; it ends if you revoke it in your Google account, change the password, or don't use it for 6 months.
- **Firebase sign-in fails**: check `USER_UID` and that the right service account file exists for `APP_ENV`; the user needs the `enabled` (or `admin`) claim.
- **The assistant answers with an authentication error** (Claude token): the token expired or was revoked. Renew it as described in [Renewing the tokens](#renewing-the-tokens).
- **Logs**: `ssh talex@rasp-pi4.local 'cd ~/docker/retrocollections-ai && docker compose logs -f'`.
- **Stuck "busy" draft** after a crash: restarting the container resets it.
