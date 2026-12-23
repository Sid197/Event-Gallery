[Event-Gallery-README.md](https://github.com/user-attachments/files/36748244/Event-Gallery-README.md)
# Event Gallery

**One event. One QR. A shared place for everyone's memories.**

Event Gallery is a small, self-hostable photo-sharing web app for trips, weddings, birthdays and family functions. It started as a just-for-fun personal project: rather than chase everyone for photos after an event, create one gallery, share its QR code, and let guests contribute directly.

[Live personal instance](https://sid197.github.io/Event-Gallery/) · [Report a bug or suggest an idea](https://github.com/Sid197/Event-Gallery/issues) · [Upgrade from V1](V2-UPDATE.md)

> The live instance is for the owner's personal use. Only its Super Admin can create events. Guests need an active event-specific QR or link. To create your own independent galleries, follow the self-hosting guide below.

## How this project was built

**Development approach: Vibe coding with ChatGPT and Codex.**

I used vibe coding with ChatGPT and Codex to turn the idea of a shared event QR into a working web app. AI assisted with planning, code generation, debugging, testing, and documentation; I directed the requirements, iterated on the implementation, configured the cloud services, and checked the deployed interfaces and key workflows. This is a personal, just-for-fun learning experiment, not a commercial product.

## Features

- Organizer-only event creation, with a separate private Google Drive folder per event.
- Unique event QR codes and guest links; download the QR as a PNG.
- Guests can upload, preview and download photos without creating accounts.
- Close/reopen events and rotate guest links to invalidate old QR codes.
- Google sign-in with verified owner identity. Public organizer registration is disabled.
- Connect/reconnect the owner's Google Drive from Settings and test connectivity/storage quota.
- Encrypted Drive refresh-token storage managed by the backend.
- Light, dark and system modes; five color themes; settings saved locally.
- Responsive browser interface, including mobile devices.

## Architecture

```mermaid
flowchart LR
    O[Super Admin] --> F[GitHub Pages frontend]
    G[Guest with event QR] --> F
    F -->|HTTPS API| W[Cloudflare Worker]
    O -->|Google sign-in and consent| A[Google OAuth]
    W -->|Verify identity / exchange tokens| A
    W -->|Metadata and encrypted token| D[(Cloudflare D1)]
    W -->|Private photos and folders| P[(Owner Google Drive)]
```

| Layer | Technology |
| --- | --- |
| Frontend | HTML, CSS, vanilla JavaScript |
| Hosting | GitHub Pages |
| Backend | Cloudflare Workers (JavaScript modules) |
| Database | Cloudflare D1 (SQLite) |
| Authentication / authorization | Google Identity and OAuth 2.0, verified in the Worker |
| Photo storage | Google Drive API, per-file `drive.file` scope |
| QR | Vendored JavaScript QR encoder |

D1 stores event metadata, guest-link keys, photo metadata and encrypted connection information; the image files themselves live in the owner's Drive. The frontend never receives the Drive refresh token or encryption key.

## Quick start: self-host your own instance

Requirements: GitHub account, Cloudflare account with Workers and D1, a Google Cloud project, and the personal Gmail account that will own the Drive storage. No paid service is inherently required for the basic setup, but provider limits apply.

### 1. Fork or clone

```bash
git clone https://github.com/Sid197/Event-Gallery.git
cd Event-Gallery
```

Fork to your own account before publishing. Keep a separate database and OAuth client; do not reuse the demonstration instance's public client ID or Worker URL.

### 2. Initialize D1

1. In Cloudflare, create a D1 database named `event-gallery`.
2. Run [worker/schema.sql](worker/schema.sql), then [worker/v2-personal.sql](worker/v2-personal.sql). In the dashboard console, execute statements individually if necessary.
3. Run [worker/owner.sql](worker/owner.sql) **privately**, substituting your verified personal Gmail address for the placeholder. Do not commit the edited SQL.
4. Bind this database to the Worker as `DB`.

### 3. Create OAuth credentials

In your Google Cloud project, enable the Google Drive API and configure Google Auth Platform (branding, audience and data access). Create a Web application OAuth client.

| Configuration | Example (replace with yours) |
| --- | --- |
| Authorized JavaScript origin | `https://YOUR-USERNAME.github.io` |
| Authorized redirect URI | `https://YOUR-WORKER.YOUR-SUBDOMAIN.workers.dev/oauth/callback` |
| API scope | `https://www.googleapis.com/auth/drive.file` |
| Identity scopes | `openid email` |

The redirect URI must be exact, without an extra trailing slash. If the app is in Testing, add the owner as a test user. Google refresh tokens from external apps in Testing may expire after seven days when Drive access is requested. Complete any applicable Google publishing requirements if moving to production.

### 4. Configure and deploy the Worker

Create a Worker, paste [worker/index.mjs](worker/index.mjs) as the JavaScript module entry point, and configure it in Settings. Keep the D1 binding `DB`.

| Environment variable | Type | Value |
| --- | --- | --- |
| `APP_ORIGIN` | Text | Frontend origin, without path or trailing slash |
| `APP_URL` | Text | Full published site URL, including repository path |
| `OAUTH_REDIRECT_URI` | Text | Exact Worker callback URL from step 3 |
| `OWNER_EMAIL` | Text | Same personal Gmail address as the D1 owner row |
| `GOOGLE_CLIENT_ID` | Text | Your public OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | Secret | Your OAuth client secret |
| `DRIVE_TOKEN_KEY` | Secret | 32 bytes of cryptographically random data encoded as 64 hexadecimal characters |

For the encryption key, generate locally (for example, `openssl rand -hex 32` in Git Bash or Linux). Store it only as a Cloudflare Secret and in a secure backup. Losing or changing it requires reconnecting Drive. A fresh V2 installation does **not** require the legacy `GOOGLE_REFRESH_TOKEN` environment variable.

Deploy. Opening the Worker root should show:

```json
{"service":"Event Gallery","status":"online","build":"2.0.0-personal"}
```

This is a deployment health check, not a Drive connectivity check. For CLI deployments, configure the actual D1 ID and all required non-secret variables in `wrangler.toml` and supply secrets separately. The checked-in Wrangler file contains placeholders; do not deploy it unchanged over a configured Worker.

### 5. Publish the frontend

Edit [config.js](config.js) with your own public values:

```js
window.EVENT_GALLERY_CONFIG = {
  workerUrl: 'https://YOUR-WORKER.YOUR-SUBDOMAIN.workers.dev',
  googleClientId: 'YOUR_CLIENT_ID.apps.googleusercontent.com'
};
```

Push to your own GitHub repository. Under **Settings → Pages**, choose **Deploy from a branch**, select `main` and the root folder, then save. Use the exact resulting URL for `APP_URL` and the origin for `APP_ORIGIN`. Keep all server secrets out of the frontend and Git.

### 6. Connect and use

1. Open your published app and sign in with the owner Gmail account.
2. Go to **Settings → Google Drive → Connect Google Drive** and grant the requested permission with that same account.
3. Click **Test connection**. Verify the account and quota returned by Google.
4. Create a test event, scan its QR from a second device, upload and download a small photo, and confirm the photo appears in the corresponding Drive folder.
5. Close the test event and verify its link stops working. Reopen or rotate the link when needed.

## Project layout

```text
index.html                Application entry point
app.js                    Frontend interface and API requests
styles.css                Responsive layout and themes
config.js                 Public deployment configuration
vendor/                   QR encoder and third-party notices
worker/index.mjs           Worker API and OAuth callback
worker/schema.sql         Base database tables
worker/owner.sql          Owner setup template
worker/v2-personal.sql     Encrypted connection + OAuth state migration
wrangler.toml             Worker configuration template
tests/                    Backend, browser and QR tests
V2-UPDATE.md              Existing V1 installations only
```

## API at a glance

The Worker root returns health JSON on GET. The OAuth callback is `GET /oauth/callback`. Application operations are `POST /?op=...`.

| Operations | Access |
| --- | --- |
| `dashboard`, `create`, `toggle`, `rotate` | Verified Super Admin |
| `drive-start`, `drive-test` | Verified Super Admin |
| `gallery`, `upload`, `download` | Valid active event key |

## Local testing

With a recent Node.js release supporting node:sqlite (e.g. 22.13+ or 24 LTS) run:

```bash
node --check app.js
node --check worker/index.mjs
node tests/backend.mjs
```

Optional: run `python tests/qr.py` with libzbar installed, and `python tests/browser.py` with Python Playwright and Chromium installed. These use local/mocked dependencies, not a live Google account. Verify a real upload and a download after configuring your own deployment.

## Security, privacy and limitations

- Anyone with an active event URL can access that event's gallery and submit photos. Share links privately; they are access credentials. Closing or rotating an event cannot recall photos someone has already downloaded.
- Only the configured, verified Gmail owner can administer the application. The production UI is not a multi-tenant registration service.
- Photos are limited to 10 MiB each, with application limits of 500 photos, 2 GiB and 30 reservations per minute per event. Available Google Drive storage and provider quotas can impose lower limits. Pending upload reservations may require organizer investigation after interrupted uploads.
- Supported image types: JPEG, PNG, WebP, HEIC/HEIF (preview support varies by browser). Files retain original bytes, including possible location metadata. No video, face recognition or automated moderation.
- Do not publish real event invitation links, personal gallery screenshots, tokens, client secrets, encryption keys or your D1 contents.
- This is a personal learning project, not a production-grade hosted service. Review access controls, backups and capacity before relying on it for important events.

## Ideas and contributions

Bug reports, accessibility suggestions, small fixes and improvements are welcome. Use synthetic photos and example data in issues or pull requests; do not include credentials or private event links. Please discuss major new features before submitting a large pull request.

Third-party QR code licensing notices are preserved in [vendor/THIRD-PARTY-LICENSE.txt](vendor/THIRD-PARTY-LICENSE.txt).

Project by [Siddharth Mhetar](https://github.com/Sid197), built with AI-assisted development using ChatGPT and Codex.

## References

- [Cloudflare Workers](https://developers.cloudflare.com/workers/)
- [Cloudflare D1](https://developers.cloudflare.com/d1/)
- [Google OAuth web server flow](https://developers.google.com/identity/protocols/oauth2/web-server)
- [Google Drive API authorization scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)
- [GitHub Pages publishing](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)
