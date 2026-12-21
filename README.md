# Event Gallery 1.0 — Cloudflare edition
A standalone photo-sharing app for trips, weddings, birthdays, family functions and other events. One event, one QR, one private Google Drive folder.

## What it does
- The app owner approves organizer emails. Organizers sign in with Google and manage their own events; the app owner manages all events.
- Creating an event automatically creates a **private** Google Drive folder in the connected storage owner's account and generates a random 256-bit guest link and downloadable QR PNG.
- Guests scan the QR, upload original photos, preview photos and download them without signing in. Each event is isolated.
- Close/reopen events or replace the QR. Previous links stop working when the event is closed or its key is replaced. Files are not publicly shared in Drive.
- Initial limits: JPEG, PNG, WebP, HEIC/HEIF; up to 10 MiB per photo, 500 photos and 2 GiB per event, 30 upload reservations/minute/event. Photos are not compressed. HEIC preview depends on device support.
- D1 holds event, organizer and photo metadata. The Worker proxies files to/from Google Drive; **D1 does not store the media bytes**.

## Setup
Use a new Cloudflare Worker and D1 database. **No Supabase project is required.** This repository is separate from Trip Control.

### Step 1 — Create the D1 database
1. Log into <https://dash.cloudflare.com/>.
2. Go to **Storage & databases > D1 SQL database** (navigation names may vary).
3. Create a database named `event-gallery`. Save its Database ID for CLI deployments.
4. Open the database's Console. Execute the SQL in [worker/schema.sql](worker/schema.sql). If the console only runs one statement at a time, execute the statements individually in order (or use the Wrangler command below).
5. Run [worker/owner.sql](worker/owner.sql) privately after replacing ONLY the placeholder email with your actual Gmail or Google Workspace account. This grants owner access. Do not commit your edited owner.sql.

### Step 2 — Create the Google OAuth client and connect Drive
A single web OAuth client is used for organizer sign-in and for authorizing the storage owner's Google Drive. Each organizer only signs in with Google; **only the storage owner** grants Drive access.

1. Open <https://console.cloud.google.com/> and create/select the project **Event Gallery**.
2. Enable **Google Drive API** under APIs & Services > Library.
3. Configure Google Auth Platform > Branding and Audience. Choose External for a personal Gmail account. If testing, add the storage owner and any required test organizer users. Under Data Access, add `https://www.googleapis.com/auth/drive.file` (app-created/accessed files only). Google sign-in uses basic identity claims. Follow Google's consent/publishing or verification requirements, if prompted.
4. Create an OAuth client of type **Web application**.
   - Authorized JavaScript origins: `https://sid197.github.io` (no path, no trailing slash).
   - Authorized redirect URIs: `https://developers.google.com/oauthplayground`.
   - Save the client ID and **keep the client secret private**.
5. Go to <https://developers.google.com/oauthplayground/>. In the gear settings, choose **Use your own OAuth credentials** and enter the OAuth client ID and secret. Request offline access; authorize the exact scope `https://www.googleapis.com/auth/drive.file` using the storage owner's account. Exchange the code for tokens in Step 2 and copy the refresh token privately.
6. An External OAuth app in Testing generally receives a refresh token that expires after 7 days for Drive scopes. Use production publishing when eligible, or reconnect by replacing the secret when it expires. See the OAuth documentation below. Do not use full Drive access or a service account for this personal My Drive setup.

### Step 3 — Deploy the Worker (dashboard method)
1. Go to **Compute (Workers) > Workers & Pages**. Create a Worker named `event-gallery` using a basic/Hello World template. Deploy the template first.
2. On the Worker **Edit code** page, replace the default entrypoint with the complete contents of [worker/index.mjs](worker/index.mjs) (ES module syntax). Deploy.
3. In the Worker's **Bindings** tab choose Add binding > D1 database. Variable name: **DB**. Database: **event-gallery**. Save/deploy.
4. In the Worker's **Settings > Variables and Secrets**, add:
   | Name | Type | Value |
   |---|---|---|
   | APP_ORIGIN | Text | `https://sid197.github.io` |
   | GOOGLE_CLIENT_ID | Text | Your Google web OAuth client ID |
   | GOOGLE_CLIENT_SECRET | Secret | Your Google client secret |
   | GOOGLE_REFRESH_TOKEN | Secret | Your Google OAuth refresh token |

   Use Secret type for the last two. **Never put them in GitHub, screenshots, config.js, or chat.**
5. Copy your public Worker URL, for example `https://event-gallery.YOUR_SUBDOMAIN.workers.dev`. Opening its root should respond with service status JSON, which only confirms the Worker is deployed, not Google Drive connectivity.

### CLI alternative (Windows PowerShell or Bash)
Use Node.js 22+ and the Wrangler CLI if you prefer command-line setup. From the repository root:
```powershell
npx wrangler login
npx wrangler d1 create event-gallery
```
If you already created the database in the dashboard, do not create it again; copy its ID. Insert the real D1 ID into `wrangler.toml`, and set the public Google client ID in its `[vars]` section. Then:
```powershell
npx wrangler d1 execute event-gallery --remote --file=worker/schema.sql
npx wrangler deploy
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put GOOGLE_REFRESH_TOKEN
```
Enter each secret when prompted, not in a shell argument. Run owner.sql with your actual email privately in the D1 console. Do not connect automatic Git deployments until the placeholder D1 ID in wrangler.toml has been replaced. The dashboard-only method does not require editing wrangler.toml.

### Step 4 — GitHub Pages
1. Edit only the two **public** values in [config.js](config.js):
   ```js
   window.EVENT_GALLERY_CONFIG = {
     workerUrl: 'https://event-gallery.YOUR_SUBDOMAIN.workers.dev',
     googleClientId: 'YOUR_WEB_OAUTH_CLIENT_ID.apps.googleusercontent.com'
   };
   ```
   Use your exact deployed values and commit the edit. The client ID must match the Worker's GOOGLE_CLIENT_ID. By design the current frontend shows a setup message until configured.
2. Go to the repository Settings > Pages. Choose Deploy from a branch > main > / (root), Save.
3. Open <https://sid197.github.io/Event-Gallery/> after the Pages deployment finishes.

### Step 5 — Test from two devices
1. Sign in as the owner using the exact Google account approved in D1.
2. Create a test wedding. Confirm a new "Event Gallery – Test Wedding (...)" folder in the storage owner's My Drive. Its sharing setting must remain **Restricted**.
3. Download the QR PNG and scan it from a second phone. No sign-in should be required.
4. Upload a small JPEG and download from the other device; confirm the bytes match. Create a second event and confirm the QR and photos are separate.
5. Close the first event: its QR must stop resolving. Reopen, then replace its QR: old link must fail and new link must work.
6. Owner's Organizers tab can approve another Gmail/Google Workspace account. Verify that organizer can manage only their own events. An unapproved Google account must be denied.
7. Check Worker metrics, D1 usage and Google Drive storage before using at a large event.

## Security and limitations
- Visitors holding a QR/link can access that event and can forward the link. Do not treat the QR as a private invitation or use it for sensitive photos. Closing or rotating prevents subsequent application requests but cannot revoke already downloaded copies or cancel in-flight operations.
- The QR opens the app's event gallery page instead of a public Drive folder URL. This preserves the access controls. Organizers may not have permission to open the raw Drive folder, as all files belong to the central storage account.
- ID tokens are validated against Google's signing keys, issuer, client audience, expiry and verified authoritative email. First login binds the approved email to Google's stable account subject. Only Gmail and Google Workspace organizer identities are supported in V1. Organizer sessions last until Google's short-lived ID token expires; sign in again if prompted.
- Guest event keys and Drive credential secrets are never exposed to guests as Drive API credentials. The public frontend contains no server secrets. The original files may include camera/location metadata: only share photos you are authorized to share.
- The backend checks image signatures and byte limits, not full image validity or malware. No video, moderation, face recognition or automated backup. The organizer should manually review media; avoid making folders publicly shared in Google Drive.
- Cloudflare Free CPU/traffic/D1 quotas, Google Drive API quota and Google-account storage apply. Test real upload performance and concurrency before a large wedding. This is an MVP; 200 newest events/organizers are shown in the admin list.
- A post-transfer failure may leave an unfinished reservation or orphan Drive file. The backend retains ambiguous reservations to avoid silently exceeding quotas. Review pending `eg_photos` rows and Drive contents before manually resolving. A folder created before a failed event insert may also remain in Drive.
- The backend and D1 schema were exercised using actual local SQLite, real cryptographic token signatures, and mocked Google API calls. QR decoding was independently tested. A browser smoke test is included, but Chromium was unavailable in the development environment. Real Cloudflare/Google integration has not yet been verified.

## Local tests
```bash
node tests/backend.mjs
python tests/qr.py
python tests/browser.py
```
Backend test requires Node.js 22.13+ with node:sqlite (Node 24 recommended). QR test requires Python, Node.js and libzbar. Browser test requires Python Playwright and a compatible installed Chromium.

## Official documentation
- https://developers.cloudflare.com/d1/get-started/
- https://developers.cloudflare.com/workers/configuration/secrets/
- https://developers.cloudflare.com/workers/platform/limits/
- https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid
- https://developers.google.com/identity/gsi/web/guides/verify-google-id-token
- https://developers.google.com/drive/api/guides/api-specific-auth
- https://developers.google.com/identity/protocols/oauth2
