# Google Drive connection (no sign-in on every visit)

The site used to get Google Drive access only from Google's popup (Google
Identity Services). That access lasts one hour and lives in `sessionStorage`,
so every new tab, every hour and every upload resumed the next day asked for a
Google sign-in again.

Now the user can **connect Google Drive once** from the user menu. The backend
keeps a refresh token for that user and hands the site short-lived access
tokens on request. The popup is still there as a fallback while Drive isn't
connected.

## How it works

```
Site (browser)                         Backend (Vercel)                      Google
──────────────                         ────────────────                      ──────
User menu → "Connect Google Drive"
  POST /api/drive-oauth-start  ───────► creates a one-time `state`
  (Firebase ID token)                   returns Google's consent URL
  navigates to it  ───────────────────────────────────────────────────────►  consent screen
                                        GET /api/drive-oauth-callback  ◄────  ?code&state
                                        checks `state`, exchanges the code,
                                        stores the refresh token (encrypted)
  ◄─────── redirect back ?driveAuth=connected

Any Drive call
  POST /api/drive-token  ─────────────► decrypts, refreshes with Google
  ◄─────── { accessToken, expiresIn }   (refresh token never leaves the server)
```

- **Storage:** Firestore `serverSecrets/drive/tokens/{uid}`, refresh token
  encrypted with AES-256-GCM (`DRIVE_TOKEN_ENCRYPTION_KEY`). No Firestore rule
  matches `serverSecrets`, so the catch-all `allow read, write: if false`
  denies every client; only the backend (Admin SDK) reads it. The one-time
  OAuth states live in `serverSecrets/drive/states/{state}` (10 minutes).
- **Scopes:** `drive.readonly`, `drive.file`, `openid`, `email` (the email is
  only shown in the user menu: "Connected as …").
- **Revocation:** "Disconnect" in the user menu revokes the grant at Google and
  deletes the token. If the grant is revoked from the Google account page,
  `/api/drive-token` gets `invalid_grant`, deletes the stored token and the site
  falls back to the popup.
- **Client code:** `retro-collections-web/src/api/google-drive/driveServerAuth.ts`.
  `requestDriveToken` / `requestDriveWriteToken` try the backend first and fall
  back to the popup; the background upload queue gets tokens from the backend
  silently (also after a 401). The popup must open inside the click, so the
  backend is only asked first when Drive may be connected
  (`serverDriveMayBeConnected`); the status is loaded right after sign-in.

## One-time setup (per environment)

Do this once for **dev** and once for **prod**. Each environment has its own
Google Cloud project, OAuth web client and Vercel environment.

| | dev | prod |
|---|---|---|
| Google Cloud project | the one of the dev `VITE_GOOGLE_CLIENT_ID` (project number `473822754233`) | the one of `VITE_GOOGLE_CLIENT_ID_PROD` |
| Backend URL (`PUBLIC_BASE_URL`) | `https://retro-collections-dev.vercel.app` | `https://retro-collections.vercel.app` |
| Vercel environment | Preview (`npm run deploy:dev`) | Production (`npm run deploy:prod`) |

### 1. Google Cloud Console

1. Open <https://console.cloud.google.com> and select the project.
2. **Google Auth Platform → Audience**: if *Publishing status* is **Testing**,
   press **Publish app**. In Testing, Google expires refresh tokens after 7
   days. The app stays unverified; that is fine for personal use (Google shows
   an "unverified app" warning on the consent screen: *Advanced → Go to …*).
3. **Google Auth Platform → Clients**: open the site's **web** client (the one
   whose ID is `VITE_GOOGLE_CLIENT_ID`).
   - Under **Authorized redirect URIs** add
     `<PUBLIC_BASE_URL>/api/drive-oauth-callback` and save.
   - Copy the **Client secret** (add one with *Add secret* if none is shown).

### 2. Vercel environment variables

In the Vercel project → *Settings → Environment Variables*, for the matching
environment (Preview for dev, Production for prod):

| Name | Value |
|---|---|
| `GOOGLE_OAUTH_CLIENT_ID` | the web client ID (same as the site's `VITE_GOOGLE_CLIENT_ID`) |
| `GOOGLE_OAUTH_CLIENT_SECRET` | the client secret |
| `DRIVE_TOKEN_ENCRYPTION_KEY` | output of `openssl rand -base64 32` (different per environment; changing it disconnects everyone) |
| `PUBLIC_BASE_URL` | see the table above |

`ALLOWED_ORIGINS` must contain the site's origin (it is also the allow-list for
the page the callback redirects back to). Then redeploy the backend
(`npm run deploy:dev` / `npm run deploy:prod`).

### 3. Connect

On the site: user menu → **Google Drive → Connect Google Drive**, sign in with
the Google account that holds the photos, allow Drive access. Back on the site
the menu shows "Connected as …".

## Troubleshooting

| Symptom | Cause |
|---|---|
| Google says `redirect_uri_mismatch` | The redirect URI in step 1.3 doesn't match `PUBLIC_BASE_URL` exactly. |
| Back on the site: "Drive access was not granted" | The Drive checkbox was unticked on the consent screen. Connect again. |
| "Google did not return a permanent token" | Rare; connect again (the flow always asks for consent). |
| Works for a week, then the popup is back | The OAuth app is still in **Testing** (step 1.2). |
| User menu shows a server error | Backend unreachable or env vars missing; the site keeps working with the popup. |
