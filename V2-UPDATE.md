# Event Gallery v2.0.0 — Personal Edition

This is an update for the existing Event Gallery v1 project, not a new installation. It retains the current D1 database, the same Google OAuth client, the original event keys, and existing Google Drive folders. Guests still use QR links without signing in. Only the enabled owner account can create and manage events. Registration is permanently disabled in this edition (not a toggle).

## 1. Back up and copy the update
Keep a copy of the existing frontend and the live Worker code, especially the working signing-key redirect fix. The ZIP contains changed files only. Extract it over the existing Event-Gallery repository, preserving the worker/ and tests/ directories. Do not clone a new repository or replace wrangler.toml. Do not edit or rerun the original owner.sql unless the existing owner row is absent. Do not delete existing D1 data.

## 2. Apply the additive D1 migration
Cloudflare > Storage & databases > D1 SQLite Database > event-gallery > Console.

Run the three statements in worker/v2-personal.sql separately, omitting the leading comment if the Cloudflare Console ignores it. The two new tables store encrypted Drive credentials and temporary authorization state; they do not replace existing tables. Check:
```sql
SELECT name FROM sqlite_master WHERE type='table'
AND name IN ('eg_organizers','eg_events','eg_photos','eg_drive_connection','eg_drive_oauth');
```
Expect five rows. The existing owner should be enabled and linked:
```sql
SELECT email, role, enabled,
  CASE WHEN google_sub IS NULL THEN 'Not linked' ELSE 'Linked' END AS google_account
FROM eg_organizers WHERE email='siddharthmhetar95@gmail.com';
```

## 3. Configure Google OAuth
Google Cloud Console > Google Auth Platform > Clients > your existing Event Gallery Web application client.
Keep the existing authorized JavaScript origin:
```
https://sid197.github.io
```
Add this exact **Authorized redirect URI** (not a JavaScript origin, no trailing slash):
```
https://event-gallery.siddharthmhetar95.workers.dev/oauth/callback
```
Save. Keep the existing client ID, secret and Google Drive API enabled. If the app is in Testing, ensure your owner email remains a test user. For external OAuth apps in Testing requesting Drive access, Google refresh tokens generally expire after seven days; consider production publishing if eligible and complete any applicable Google requirements. App registration stays disabled independently of Google's publishing status.

## 4. Cloudflare Worker variables
Workers & Pages > event-gallery > Settings > Runtime variables and secrets > Production.
The existing D1 binding name must remain DB.
Keep these existing values: APP_ORIGIN, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN.
Add the following:
| Key | Type | Value |
|---|---|---|
| OWNER_EMAIL | Variable | siddharthmhetar95@gmail.com |
| APP_URL | Variable | https://sid197.github.io/Event-Gallery/ |
| OAUTH_REDIRECT_URI | Variable | https://event-gallery.siddharthmhetar95.workers.dev/oauth/callback |
| DRIVE_TOKEN_KEY | **Secret** | Random 32 bytes encoded as exactly 64 hexadecimal characters |

Use the following PowerShell to generate a key locally and copy it directly to your clipboard without printing it:
```powershell
$bytes = New-Object byte[] 32
$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$rng.GetBytes($bytes)
$rng.Dispose()
Set-Clipboard -Value (([System.BitConverter]::ToString($bytes)).Replace('-', '').ToLowerInvariant())
```
Immediately paste the clipboard into the DRIVE_TOKEN_KEY value, tick Secret and deploy. Keep the key securely in your password manager or other secret store. Do not send it in chat, put it on GitHub, or share screenshots. Do not change it casually; changing it makes the stored token unreadable until you reconnect. Clear your clipboard after use (copying another command replaces its contents).

The OLD Google refresh token remains temporarily available while upgrading. Do not copy its plaintext value into wrangler.toml or GitHub. Do not make a new client or authorize a different Drive account: the drive.file scope limits access to files associated with the app.

## 5. Deploy Worker
Workers & Pages > event-gallery > Edit code. Replace the Worker entrypoint with the complete contents of worker/index.mjs. Deploy. Verify the root URL returns:
```json
{"service":"Event Gallery","status":"online","build":"2.0.0-personal"}
```
This health check only confirms the deployed build, not working database or Drive access.
Keep dashboard-managed deployments; the existing wrangler.toml may contain placeholders.

## 6. Publish frontend
In PowerShell, open the existing repository (not a nested clone):
```powershell
cd "C:\Siddharth\monitoring_configs\Event-Gallery"
git status
git add app.js config.js styles.css index.html worker/index.mjs worker/v2-personal.sql V2-UPDATE.md tests/backend.mjs tests/browser.py
git diff --cached --stat
git commit -m "Event Gallery v2.0 - Personal Edition"
git push origin main
```
Wait for GitHub Pages to deploy. Open https://sid197.github.io/Event-Gallery/ and hard-refresh. Sign in using the exact owner email. Settings replaces Organizers. Test dark/light/system and the five color themes.

## 7. Reconnect Drive and test
Go to Settings > Google Drive > Reconnect Google Drive. Use the same owner Google account, accept the requested Drive file permission, and wait for the app to reopen. The token is exchanged on the Worker and encrypted before being stored in D1; no secret is sent to the frontend. A cancelled or incorrect-account attempt leaves the previous connection intact.
Click Test connection. Confirm the email and, if reported by Google, storage quota. Then open an existing QR, download one old photo, create a small test event, upload a photo as a guest and download it again.
After successful tests, delete the legacy GOOGLE_REFRESH_TOKEN variable from Cloudflare and deploy. The encrypted D1 connection takes priority even before you remove the legacy variable. Because the original token was previously visible, consider revoking its Google account grant if you suspect exposure; revoking the grant may also invalidate the new token, so reconnect afterward, using the same client and owner account. Set client secret as a Cloudflare Secret, never a public variable.

## Access and limits
- Super Admin: existing owner only, enforced on the Worker with Google signature, verified account email and stable account ID.
- All other Google accounts: denied organizer access. No signup or organizer-management endpoints.
- Guests: anyone with a valid active event link can upload/download the corresponding photos. Closing a gallery blocks guest access; rotating a QR invalidates its old link.
- Appearance: light/dark/system; Forest, Ocean, Plum, Sunset, Slate; saved locally per device.
- Original image types and 10 MiB per-photo limit retained. Existing resource quotas still apply.
- No multi-user storage, automatic face recognition or video in this version.

## Local verification
The Node backend tests use real SQLite and mocked Google requests. They cover owner-only authorization, signed Google credentials, encrypted token storage, OAuth state, PKCE, account and nonce validation, and original QR/photo flows. QR encoder independently decoded successfully. JavaScript syntax checks passed. Browser smoke test is provided but could not finish here because the Chromium executable is missing. Live Google OAuth and production D1/Drive deployment must be verified with the steps above.

## Rollback
The migration adds only tables/indexes. Before deleting the old refresh token you can restore the previous Worker version and frontend if necessary, retaining D1 data. After deleting the old refresh token, the old Worker cannot read the new encrypted connection. Prefer fixing V2 or reconnecting instead of restoring a plaintext token. Never drop the existing tables.

Official documentation:
- https://developers.google.com/identity/protocols/oauth2/web-server
- https://developers.google.com/identity/protocols/oauth2#expiration
- https://developers.google.com/workspace/drive/api/guides/api-specific-auth
- https://developers.cloudflare.com/workers/configuration/secrets/
