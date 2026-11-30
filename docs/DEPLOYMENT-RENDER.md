# Render deployment

`render.yaml` defines the free Render static site for the browser simulator. Create a Blueprint in the Render dashboard from this repository and select the branch containing the Blueprint. Render builds the web workspace from the repository root, publishes `apps/web/dist`, and rewrites client-side routes to `index.html`.

The static site contains the browser simulator and its bundled course content. It does not host school accounts, the classroom API, database, identity provider, file storage, collaboration service or grading workers. Those remain in the self-hosted Docker Compose deployment described in [SELF-HOSTING.md](SELF-HOSTING.md).

The current grading dispatcher launches isolated, network-disabled jobs through the host Docker socket. The Render Blueprint creates a static site only, so it does not provide that school backend or its grading isolation. Keep the Netlify site as the current production URL until a Render service is provisioned and its published routes are checked.

Render static sites are free to deploy. Render free web services and free Postgres have different limits and are not used by this static-site Blueprint; do not replace the school's persistent Compose deployment with those resources.
