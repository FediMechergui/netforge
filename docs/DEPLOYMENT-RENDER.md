# Render deployment

The [Render simulator](https://netforge-learning.onrender.com/) follows the `p3c` branch. The [Netlify simulator](https://netforge-learning.netlify.app/) is also public. Use the existing Render service for releases. `render.yaml` records the settings for rebuilding the site in a new workspace. Render builds the web workspace from the repository root and publishes `apps/web/dist`. The public build emits a second entry at `classroom/index.html` so that a direct classroom link works even when the service does not have the Blueprint rewrite. The public classroom page directs learners to their school's own address. It makes no requests to the school API.

The static site contains the browser simulator and its bundled course content. It does not host school accounts, the classroom API, database, identity provider, file storage, collaboration service or grading workers. Those remain in the self-hosted Docker Compose deployment described in [SELF-HOSTING.md](SELF-HOSTING.md).

The current grading dispatcher launches isolated, network-disabled jobs through the host Docker socket. Keep the dispatcher, its Docker socket, school secrets and persistent classroom data on school infrastructure.

## Build a public site locally

The web build detects Render static sites and Netlify during their hosted builds. When deploying a locally built directory to either host, set `NETFORGE_STATIC_SITE` for the build. Keep this flag unset in a school installation. Docker Compose builds the normal sign-in and assessment workspace.

```powershell
$env:NETFORGE_STATIC_SITE = 'true'
try { npm run build -w @netforge/web } finally { Remove-Item Env:NETFORGE_STATIC_SITE }
node apps/web/test/browser/classroom-entry.mjs
```

## Verify a release

Check the live Render deployment commit against the remote branch. Run the browser tests from the corresponding checkout. Each test uses a clean browser profile and opens its own lab. Set `NETFORGE_QA_URL` to the public site under test or omit it to use the local production build. When Playwright is provided externally, set `NETFORGE_PLAYWRIGHT_MODULE` to its module path.

```powershell
$env:NETFORGE_QA_URL = 'https://netforge-learning.onrender.com/'
node apps/web/test/browser/verify-public-build.mjs
node apps/web/test/browser/classroom-entry.mjs
node apps/web/test/browser/course-catalog.mjs
node apps/web/test/browser/advanced-practice.mjs
node apps/web/test/browser/network-defense-publication.mjs
node apps/web/test/browser/def-zones.mjs
node apps/web/test/browser/def-application-policy.mjs
node apps/web/test/browser/def-ips.mjs
node apps/web/test/browser/def-aaa.mjs
node apps/web/test/browser/def-nac.mjs
node apps/web/test/browser/def-capstone.mjs
node apps/web/test/browser/ftp.mjs
node apps/web/test/browser/def-service-transfer.mjs
node apps/web/test/browser/def-remote-vpn.mjs
node apps/web/test/browser/enarsi-policy.mjs
node apps/web/test/browser/encor-ospf.mjs
node apps/web/test/browser/path-control.mjs
node apps/web/test/browser/encor-assurance.mjs
node apps/web/test/browser/encor-security.mjs
node apps/web/test/browser/encor-provider.mjs
node apps/web/test/browser/encor-overlay.mjs
node apps/web/test/browser/encor-wireless.mjs
node apps/web/test/browser/encor-config-archive.mjs
node apps/web/test/browser/encor-availability.mjs
node apps/web/test/browser/enarsi-evidence.mjs
node apps/web/test/browser/enarsi-services.mjs
node apps/web/test/browser/control-review.mjs
```

Repeat with the Netlify URL. The public build check compares both HTML entry points with the locally built static client and verifies SHA-256 hashes for every JavaScript bundle, stylesheet and favicon. Run this check on static deployments only. For a Compose installation, set `NETFORGE_QA_CLASSROOM` to `school` and use its configured public origin for `NETFORGE_QA_URL` (default `http://localhost:8080/`). The school API checks the hostname, so `127.0.0.1` and `localhost` are distinct.

The catalog test opens every lesson lab, checks the title and grading scale, and verifies that the starting state leaves work for the learner. The other tests exercise the CLI and the evidence review workflow through a full score. The school replay check runs locally using the [Compose stack](SELF-HOSTING.md).
