# Event Gallery V3.0 — User management

An incremental update for the existing V2 Personal Edition. Built through vibe coding with ChatGPT and Codex.

## Account model

- **User / organizer:** verified Gmail or Google Workspace sign-in. A first login registers the account when public registration is enabled. Connect your own Google Drive in Settings; the Worker creates folders and writes photos using only your own authorized Drive connection.
- **Super Admin:** separate Google identity configured by the Worker administrator. Only the user-management screen is available. It can view account emails, registration status, connection status, counts, suspend/restore accounts, and open/close public registration. It cannot manage another person's events, see their QR keys, read their photos, or use their Drive token via admin APIs.
- **Guest:** no sign-in required when visiting an active event QR/link. Any holder of that link can view/upload/download photos. Closing or rotating an event link prevents subsequent access; suspension also blocks guest access to the suspended organizer's events. In-flight requests may finish. Data is retained.

Your current personal Google account and existing V2 folders/events remain yours. The V3 migration copies the existing encrypted Drive record into the per-account table, using the same encryption secret. It does not change event IDs, QR keys, photo records or folders. Older V1 events stored in a different account's central Drive may need a manual review; the app will never silently redirect those files to another account.

## Before deploying

1. Create a **different Gmail account** for administration (do not create events with it). Your current personal email remains a normal user. The same dedicated admin email can be used for Trip Control.
2. Back up the current Git branch, D1 database (including the connection table), Worker settings, and Drive folders. Keep backup data private. Record the currently deployed Worker version for rollback.
3. In Google Cloud, select your existing Event-Gallery project and keep the existing OAuth web client ID, client secret, authorized origin and redirect URI. In Google Auth Platform → Audience ensure External is selected if you want outside Google users. While Testing, add the new admin and test users to the test-user list. Production/public access requires the applicable Google consent/publishing/verification and privacy-policy setup. Google Drive `drive.file` refresh tokens issued in External Testing normally expire after seven days. See [Google OAuth token expiration](https://developers.google.com/identity/protocols/oauth2#expiration) and [Drive scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth).
4. Do not publish real personal galleries or QR links in a public repository. Guests can forward QR links. Enable registration only after testing, reviewing privacy information/consent and storage-abuse controls. Account creation and traffic can consume Worker/D1 quotas; the photos consume the connected organizer's Google storage.
5. **Keep `DRIVE_TOKEN_KEY` unchanged**. Make sure it and the Google client secret are stored as Cloudflare Secrets. V3 does not read the old `GOOGLE_REFRESH_TOKEN` at all. Remove that legacy plaintext variable after validating the new connection; if it was exposed, revoke the old OAuth grant and reconnect the personal account (revoking the grant may invalidate the current connection too). Never paste token values into GitHub.

## Deploy D1 migration first

Cloudflare Dashboard → Storage & databases → D1 → event-gallery → Console.

Run each SQL statement from **worker/v3-users.sql** individually if the dashboard console cannot execute the whole file. Run in order. V2 tables must already exist. The script is repeatable.

Verify without exposing credentials:

```sql
SELECT name FROM sqlite_master
WHERE type='table' AND name IN ('eg_user_drive_connection','eg_app_settings');
SELECT registration FROM eg_app_settings WHERE id=1;
SELECT count(*) AS migrated_connections FROM eg_user_drive_connection;
```

Expect both tables, registration = 0 (closed initially on a first migration), and one migrated connection if personal V2 had one.

## Configure Worker

Cloudflare → Workers & Pages → event-gallery → Settings → Variables and secrets → Add variable, Production:

| Key | Value |
| --- | --- |
| ADMIN_EMAIL | Your NEW, separate admin Google email |
| OWNER_EMAIL | Existing personal email, unchanged |
| APP_ORIGIN | https://sid197.github.io |
| APP_URL | https://sid197.github.io/Event-Gallery/ |
| OAUTH_REDIRECT_URI | https://event-gallery.siddharthmhetar95.workers.dev/oauth/callback |

Keep existing GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET (Secret), DRIVE_TOKEN_KEY (Secret), and DB binding. You only need to add ADMIN_EMAIL if all other settings already exist. V3 authorizes admin only from ADMIN_EMAIL and binds verified Google subject; the existing OWNER_EMAIL is not the administrator. Do not rename the current personal email or modify the old event ownership rows.

## Frontend and Worker deployment

Extract the ZIP contents into the existing local Event-Gallery repository, keeping the folder structure. The package intentionally contains only changed files and tests; it does not overwrite config.js, README.md, schema.sql or wrangler.toml.

Cloudflare → event-gallery → Edit code, replace all current Worker code with **worker/index.mjs**, then Deploy. Visit the existing Worker root; expect:

```json
{"service":"Event Gallery","status":"online","build":"3.0.0-users"}
```

Then in PowerShell, from your existing Event-Gallery Git repository:

```powershell
git status
git add app.js index.html styles.css worker/index.mjs worker/v3-users.sql tests/backend.mjs tests/browser.py V3-UPDATE.md
git commit -m "Event Gallery v3.0 - User management and per-user Drive"
git push origin main
```

Wait for GitHub Pages deployment and reload with Ctrl+F5. No new Worker, D1 database, Google OAuth client or hosting URL is required.

## Acceptance checklist

1. Sign in using your existing personal Google account. Confirm it says Organizer, existing events are visible, and Google Drive → Test connection is successful. Check an old QR/link and its files.
2. Sign out. Sign in with the dedicated admin Google account. It should open User management, without Events/Drive controls or a personal event workspace. Public registration must initially be disabled.
3. Enable registration in User management. Sign in as a different test Google account (use a separate browser profile). Go to Settings → Connect Google Drive, select that exact Google account, grant access, return to app, and Test connection.
4. Create one small test event and verify the new folder appears in the test account's Drive, not your personal Drive. Open the guest QR in a signed-out browser and upload/download a harmless test photo. Verify you can only see your own events in each organizer workspace.
5. As admin, suspend the test organizer. Confirm the organizer cannot load the workspace and its QR cannot be used by guests. Restore access and confirm the same QR works. Disable registration and confirm existing users still sign in but a new Google user cannot register.
6. Only after successful tests and Google publishing requirements are satisfied, enable public registration for outside users. Guests do not need Google sign-in.

## Test results and limitations

- Node 24: `node tests/backend.mjs` passed. Uses real SQLite and mocked Google OAuth/Drive; tests V2 migration, token isolation, account permissions, guest upload/download, suspension and QR rotation.
- QR decoder test passed: `python tests/qr.py`.
- Browser test is included but could not execute in the development environment because Chromium's executable was missing.
- Live Google OAuth, Cloudflare and GitHub Pages deployment have NOT been tested or changed by this update.
- Local limits from V2 remain: 10 MB/photo, 500 photos and 2 GiB/event, 30 reservations/minute/event. The app is a personal/early-stage project; review monitoring, bot/rate controls, reporting/deletion workflows and Google policies before broad public launch. Reconnect Drive when authorization is revoked or expires.
- If rolling back to V2, first close public registration and suspend newly onboarded users, keep all V3 tables/Drive files, and restore the V2 Worker and frontend together. V2 cannot work with other organizers' per-user Drive credentials; do not delete their data.
