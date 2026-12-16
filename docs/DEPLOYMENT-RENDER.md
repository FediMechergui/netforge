# Render deployment

The [Render simulator](https://netforge-learning.onrender.com/) follows the `p3c` branch. The [Netlify simulator](https://netforge-learning.netlify.app/) is also public. Use the existing Render service for releases. `render.yaml` records the settings for rebuilding the site in a new workspace. Render builds the web workspace from the repository root, publishes `apps/web/dist`, and rewrites client-side routes to `index.html`.

The static site contains the browser simulator and its bundled course content. It does not host school accounts, the classroom API, database, identity provider, file storage, collaboration service or grading workers. Those remain in the self-hosted Docker Compose deployment described in [SELF-HOSTING.md](SELF-HOSTING.md).

The current grading dispatcher launches isolated, network-disabled jobs through the host Docker socket. Keep the dispatcher, its Docker socket, school secrets and persistent classroom data on school infrastructure.

## Verify a release

Check the live Render deployment commit against the remote branch. Run the browser tests from the corresponding checkout. Each test uses a clean browser profile and opens its own lab. Set `NETFORGE_QA_URL` to the public site under test or omit it to use the local production build. When Playwright is provided externally, set `NETFORGE_PLAYWRIGHT_MODULE` to its module path.

```powershell
$env:NETFORGE_QA_URL = 'https://netforge-learning.onrender.com/'
node apps/web/test/browser/course-catalog.mjs
node apps/web/test/browser/network-defense-publication.mjs
node apps/web/test/browser/enarsi-policy.mjs
node apps/web/test/browser/control-review.mjs
```

Repeat with the Netlify URL. The catalog test opens every lesson lab, checks the title and grading scale, and verifies that the starting state leaves work for the learner. The other tests exercise the CLI and the evidence review workflow through a full score. The school replay check runs locally using the [Compose stack](SELF-HOSTING.md).
