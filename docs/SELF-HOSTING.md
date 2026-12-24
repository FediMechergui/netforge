# Hosting a NetForge school

The classroom provides school sign-in, roles, enrollment, an authoring studio, immutable published labs, assignments,
saved workspaces, isolated assessment, rubric review and gradebook export. The simulator and CCNA courses also work
without a school account. Shared simulation, instructor direction, checkpoints and LTI classroom integration are available. Consult
`DEVELOPMENT-STATUS.md` for verified delivery status.

The optional local-account and SAML broker is documented in [SCHOOL-IDENTITY.md](SCHOOL-IDENTITY.md), including
Compose activation, protected credentials, subject mapping, MFA, provider/key rotation and combined backup/restore.
Learning reports, opt-out, account export/deletion and automatic cleanup are documented in
[LEARNING-DATA.md](LEARNING-DATA.md). Administrators can set retention periods and place archived assessments on hold.

## Local Docker installation

Use Docker with Compose v2.24.4 or newer. Run these commands from the repository root:

```powershell
docker compose --profile tools build
docker compose up -d db
docker compose --profile tools run --rm migrate
docker compose --profile tools run --rm seed
docker compose up -d api collaboration dispatcher web
docker compose ps
```

Open **http://localhost:8080** and choose **Open your school classroom**. The local identity selector offers a school
administrator, an instructor and two students. The instructor can create a class and enroll the example student;
the student then sees that class. The administrator manages membership roles and reads the audit history.

The default web and database ports bind to loopback. The API has no published host port. The database, artifacts
and Caddy state use named volumes. `docker compose down` retains them; a command that removes volumes deletes
school data and is not part of an upgrade or ordinary shutdown.

The dispatcher needs access to the host Docker socket. Set `NETFORGE_DOCKER_GID` to the group owning
`/var/run/docker.sock` on a Linux host (`stat -c %g /var/run/docker.sock`); the Docker Desktop default is 0. Only the
dispatcher receives that socket. It runs as the artifact-owning application user with the socket group added.
Docker control is an infrastructure privilege; do not expose the dispatcher or Docker daemon to learners.
Its database account can call only the queue functions and cannot read classroom tables directly.

`grader` is a build-only tools service. The dispatcher registers `netforge-grader:current` under the engine's
immutable digest tag and retains existing digest tags. Do not prune grader images referenced by the school.
Each submitted job runs in its own non-root container with no network, no mounted data or credentials, a read-only
application, 64 MiB temporary storage, 1 GiB memory, one CPU and a 30-second CPU limit. The dispatcher enforces a
35-second wall limit, bounded output and lease ownership. Lost workers retry at most three times; failed grading
retains available static evidence and requires review. These limits use Docker's
[documented resource controls](https://docs.docker.com/engine/containers/resource_constraints/).

Migrations run separately from API startup. They acquire migration and backup locks, record checksums, refuse edits
to already applied migrations and create an application role without superuser or row-policy bypass privileges.
The example seed is repeatable and refuses production mode. It does not reset existing account roles or classes.

## Verify course grading

Use `node apps/platform/scripts/verify-course-grades.mjs def-dynamic-acl` to check the weekday diagnostic window. The walkthrough removes the outbound binding, then restores it and uses a daily schedule. The daily schedule should lose only the 20 points for the time window. The browser script `apps/web/test/browser/advanced-practice.mjs` checks both directions of the CCNA 3 practice links.

Run `node apps/platform/scripts/verify-course-grades.mjs def-nac` after building the grader. Expect 0 before configuration, 100 with all three port policies and 80 after removing guest access from the visitor port. The grader rechecks access after a posture change and a directory outage in separate simulations. Use `apps/web/test/browser/def-nac.mjs` against the school URL to check the console, keyboard filter, downloaded evidence and return to service. The lab uses disposable simulated identities. Keep real school credentials out of the simulator.

After building the grader, run `node apps/platform/scripts/verify-course-grades.mjs encor-wireless`. Expect 15 points for the existing central path, 100 after the branch fix and 40 if both WLANs switch locally. The school grader repeats a controller link failure and recovery on isolated copies. Run `apps/web/test/browser/encor-wireless.mjs` against the school web URL to exercise the switch console, WLAN editor and AP overview.

To check the overlay and campus fabric models, run `node apps/platform/scripts/verify-course-grades.mjs encor-overlay-model encor-fabric-model` after the build steps below. Each lab starts at 0 and awards 100 for a complete report. Using the original tenant ID or blaming a group denial on transport reduces the corresponding grade to 80. The browser walkthrough in `apps/web/test/browser/encor-overlay.mjs` reopens and exports both reports, then checks that students can correct an answer and regain credit.

For the MPLS model, run `node apps/platform/scripts/verify-course-grades.mjs encor-provider-labels` after the build steps below. The initial score is 0, the completed report scores 100 and removing the VPN label too early scores 80. Include `encor-availability-model` as a second argument to check the availability model too.

Run `node apps/platform/scripts/verify-course-grades.mjs encor-security` after the build steps below to check directory access, quiet-mode recovery and control-plane policing. Expect 0 at entry, 100 with the solution and 55 when the local policy is also placed on the guest interface. The misplaced policy drops seven out of ten forwarded datagrams and prevents the local policer from observing the complete burst.

For a release check, build the platform and its matching grading image from the same checkout. With Node 24, Docker and the workspace dependencies installed, run these commands at the repository root.

```powershell
npm run build -w @netforge/platform
docker compose build grader
node apps/platform/scripts/verify-course-grades.mjs
```

The walkthrough checks every published cybersecurity and CCNP lesson lab. It grades the initial state and the reference solution in separate disposable containers with networking disabled. Each job receives the published tasks, submitted topology and action journal. The script checks the replay result against the simulator for each task and the total. It fails when a new lab lacks a walkthrough, the starting state earns full credit or the reference solution loses points. It uses no student data and writes no grades to the school database.

Every advanced lab also has a wrong-answer submission. The verifier checks exactly which tasks lost credit and requires a partial grade. Where earlier evidence would persist, it starts a fresh simulation from the same lesson document. For a short check, run `node apps/platform/scripts/verify-course-grades.mjs sec-assets soc-router-export def-rspan eth-report`. The four mistakes are unsupported verification evidence, monitoring only one interface, mirroring only one direction and declaring an incomplete retest fully verified.

In Enterprise Core, `encor-first-hop` sends one workstation through a physical gateway. `encor-hsrp-interface-tracking` lowers the priority by too little to change the active router. That exercise has a 140-point scale, so a score of 100 still misses the tracking task. The EIGRP cases cover missing summary advertisements, an incorrect variance threshold and a metric offset that applies too broadly.

The OSPF walkthroughs each grade a third submission with a deliberate mistake. `encor-ospf-areas` retains extra routes into the branch. `enarsi-ospf-summary` pins the summary metric so that it cannot follow the surviving link. In `enarsi-ospf-auth`, delaying acceptance of key 20 until the changeover loses the staging and clock skew tasks for a score of 55. In `enarsi-ospf-nssa`, restoring forwarding address suppression after solving the lab loses only the translation task for a score of 75. Each check requires the expected tasks to lose credit while the others still pass.

Run `node apps/platform/scripts/verify-course-grades.mjs def-aaa` to exercise SSH with a simulated RADIUS directory. Expect 0 at entry, 100 with the complete policy and 80 after disabling session accounting. Use only disposable lab values. The journal contains typed inputs and the saved training keys are reversible.

Run `node apps/platform/scripts/verify-course-grades.mjs encor-availability-model` to replay the five availability decisions in the isolated grader. The initial report earns 0 points. The complete report earns 100. Moving the grace-period observation to before the incident reduces the score to 80. Keep the simulation journal for grading. The downloadable comparison report is intended for discussion.

Run `node apps/platform/scripts/verify-course-grades.mjs def-capstone` to verify the library incident. Expect 0 at entry, 100 after recovery and 70 for an overly broad sensor rule. The check compares eight traffic outcomes for each submission. Save the input journal for grading. Students can also export the first and latest traffic results for discussion.

Run `node apps/platform/scripts/verify-course-grades.mjs def-ips` to check the sensor lab. The starting monitor earns 0 points. The tuned inline policy earns 100. A rule that blocks every visitor to the queue earns 65 because it interrupts reviews and routine work. The grader generates inert HTTP training labels only inside the simulated network.

Run `node apps/platform/scripts/verify-course-grades.mjs def-application-policy` to verify the two-server publishing exercise. Expect 0 points on entry, 100 after the repair and 80 after moving the draft denial below the broader permission. The test requires a running origin for every denial. The simulated HTTP client never uses the school network to retrieve a lab page.

Run `node apps/platform/scripts/verify-course-grades.mjs def-zones` for the staff portal exercise. Expect 0 points on the original topology, 100 after applying the policy and 65 after replacing inspection with stateless forwarding. Probe results belong to grading copies. To see sessions on the live EDGE router, ping WEB from DESK and open Processes before the echo entry expires.

Run `node apps/platform/scripts/verify-course-grades.mjs enarsi-evidence` for the conditional trace exercise. Expected results are 0 on entry, 35 for the recorded baseline and failed requests, 100 for the verified repair and 75 after restoring the unintended route. The grader replays console activity. Preserve the submission journal until grading is complete. A JSON packet report helps with discussion and contains the simulated network addresses. It cannot replace the journal for scoring.

Run `node apps/platform/scripts/verify-course-grades.mjs encor-config-archive` to check configuration recovery. The initial state scores 0. A working repair without a startup save scores 75. Saving it earns 100. Restoring the prohibited payroll route on the running router drops the score to 50. The grader also restarts a copy to test the saved routes. Protect project files and configuration backups as they can contain readable credentials, including a rollback copy of a previous configuration. Use disposable classroom values.

Run `node apps/platform/scripts/verify-course-grades.mjs encor-assurance` to check the assurance lab. The grader replays a DESK traffic burst after EDGE establishes authenticated time. The starting state scores 0, the reference scores 100 and disabling global NTP enforcement scores 80. Use only the disposable time key in the exercise. The simulated devices can retain that value in configuration and replay data.

The two path selection labs also test partial solutions. In `encor-pbr`, monitoring the local interface alone loses the remote failover task and scores 75. In `enarsi-track`, reducing the recovery delay to one second loses the hold and recovery tasks and scores 60. Run both with `node apps/platform/scripts/verify-course-grades.mjs encor-pbr enarsi-track`.

To repeat only selected labs, append their IDs to the command, for example `node apps/platform/scripts/verify-course-grades.mjs soc-router-export enarsi-eigrp-summary`. The [browser checks](DEPLOYMENT-RENDER.md#verify-a-release) can also target the local web service by setting `NETFORGE_QA_URL` to its address.

## Direct local development

Node 24 is used by the container and supports the platform's TypeScript entry points. Install workspace dependencies,
start the database, migrate and seed, then run the API and web in separate terminals:

```powershell
npm install
docker compose up -d db
npm run migrate --workspace @netforge/platform
npm run seed --workspace @netforge/platform
docker compose --profile tools build grader
$env:NETFORGE_PUBLIC_ORIGIN='http://localhost:5173'
npm run dev --workspace @netforge/platform
```

```powershell
npm run dev
```

Run `node --env-file-if-exists=.env apps/platform/src/dispatcher.ts` in another terminal for grading. Direct local
development uses the local artifact directory; the Compose dispatcher uses its named volume. Use the dispatcher
that matches the API's database and artifact root. Build the platform engine before starting Vite and restart the
API and Vite after engine changes. Browser, published lab and grader identities must match to open an assignment.

Open **http://localhost:5173**. Vite proxies `/api` to port 4000. Use the exact configured hostname and port: origin,
Host and CSRF checks intentionally reject requests from another origin. The API defaults to loopback and the
Compose database at port 54329. `.env.example` lists configuration names; local `.env` files are ignored by Git.

On a filesystem that cannot create workspace symbolic links, ordinary `npm install` may fail. Use a native local
filesystem or Docker's Linux build filesystem. The release checks in this workspace also used an isolated temporary
dependency install for workspace packages. The checked-in lockfile is the dependency source for the Linux builds.

## Production and LAN deployment

Use a school DNS name, HTTPS and an OIDC provider. The production override removes the database's host port, publishes
Caddy on 80/443, enables automatic TLS and forces production OIDC authentication. For a private LAN, configure a
certificate trusted by the school devices or use a DNS name and a reachable certificate issuer; do not enable
development identity for a LAN installation.

Create an untracked `school.env` with the names in `.env.example`, replacing the local values. Set `NODE_ENV` to
`production`, `NETFORGE_AUTH_MODE` to `oidc`, `NETFORGE_PUBLIC_ORIGIN` to the full HTTPS origin and
`NETFORGE_SITE_ADDRESS` to its DNS name. Use separate random credentials of at least 24 characters for the migration
application, grading-dispatcher and collaboration-queue database accounts. Set `NETFORGE_COLLABORATION_DB_PASSWORD` separately too. Hexadecimal credentials avoid URL-encoding ambiguity in Compose connection
strings. A local command to generate one credential is:

```powershell
node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))"
```

Register the OIDC redirect URI **`https://<school-host>/api/v1/session/callback`** with authorization code flow,
PKCE S256 and `openid profile` scopes. The client uses `client_secret_basic`. Configure the exact issuer, client ID
and client secret. Signatures use RS256, PS256 or ES256; issuer, audience, authorized party, nonce, expiry and the
browser-bound single-use state are verified. Provider subjects are identity keys; email and provider role claims
cannot grant application roles. Schools using SAML need an OIDC identity broker for that provider.

Privileged users in newly provisioned schools require MFA. The provider must assert `amr` containing `mfa`, or the
operator must configure the provider's verified MFA assurance-context values in `NETFORGE_OIDC_MFA_ACR`. Do not
map a password-only assurance value to MFA.

```powershell
docker compose --env-file school.env -f compose.yaml -f compose.production.yaml --profile tools build
docker compose --env-file school.env -f compose.yaml -f compose.production.yaml up -d db
docker compose --env-file school.env -f compose.yaml -f compose.production.yaml --profile tools run --rm migrate
docker compose --env-file school.env -f compose.yaml -f compose.production.yaml up -d api collaboration dispatcher web
```

Provision the first administrator using the provider's exact subject identifier. The command creates a school with
MFA required, or `--tenant` can name an existing school. It never identifies an administrator by email:

```powershell
docker compose --env-file school.env -f compose.yaml -f compose.production.yaml --profile tools run --rm migrate node apps/platform/src/provision.ts --name "School networking" --issuer "https://identity.school.example" --subject "provider-subject-id" --display-name "School administrator"
```

The command prints the school and user IDs. Provider registrations, DNS, trusted certificates and external LMS
registrations remain institution-specific inputs. Tests with the bundled test provider do not claim validation of
an institution's external identity system.

## Backup, restore and upgrades

Shared workspaces use the `collaboration` service behind the same HTTPS origin at `/collaboration/`.
It has no published host port or Docker socket. `NETFORGE_MAX_ROOMS` defaults to eight active simulations;
size the host for up to 768 MiB of worker heap per occupied room plus service, database and grading overhead.
Each room accepts up to 50 participants and each user up to eight browser connections. Idle rooms close after
15 seconds. Active sessions recheck membership, session revocation, assignment windows and frozen state.

Learners choose **Open shared workspace**, and instructors choose **Join live workspace**. The simulator clock,
device configuration and replay journal run on the server. Device edits use expiring leases; the instructor can
take control or assign devices. Notes and layout use a validated Yjs document. A reconnect loads the current server
state and opens fresh owned CLI sessions; unaccepted note/layout edits can be downloaded and are not replayed.
Use **Pause and save shared work** before a checkpoint, practice check or submission. Named checkpoints preserve
the private replay and shared notes. Downloaded topology JSON omits the private journal and future faults.
Fault scenarios require this shared execution path. Shared rooms currently require the installed engine build;
older assignment builds remain available for isolated grading and saved-work download.

For direct Node development, build the platform, migrate the database, then run `npm run collaboration --workspace
@netforge/platform` beside the API and web proxy. The service listens on port 4001 by default and exposes
`/health/live` and `/health/ready` internally. Keep the public origin and session configuration identical to the API.
The collaboration service also uses `NETFORGE_COLLABORATION_QUEUE_DATABASE_URL`, a separate account restricted to
claiming and acknowledging instructor actions. Migrations create this role. It cannot read classroom tables directly.

In **Learner workspaces → Classroom direction and spotlight**, instructors can send instructions, advance clocks,
freeze/resume work, inject faults or send a captured topology to selected workspaces or the current assignment's
active workspaces. Delivery is recorded for every target, including offline workspaces. A topology replacement
first creates a private checkpoint; participants reconnect to the replacement. Published fault scenarios retain
their initial topology. Live progress follows the assignment's feedback setting; instructor progress is always available.
Spotlights grant classmates temporary live observation without granting access to private submissions or history.
They expire after 30 minutes from the UI, or can be ended immediately. Team permissions still control editing.
Once a workspace uses server execution, learners save through that simulation or restore named checkpoints;
local uploads cannot discard accepted instructor actions. Shared notes are preserved in private checkpoints.

Run from the repository root with the same Docker context as the installation:

```powershell
node scripts/school-backup.mjs backup .netforge/backups/before-upgrade
node scripts/school-backup.mjs verify .netforge/backups/before-upgrade
node scripts/school-backup.mjs restore .netforge/backups/before-upgrade
```

A backup uses a PostgreSQL exported snapshot and copies only the immutable artifacts referenced by that snapshot.
It holds a shared lock that permits new saves while excluding migrations and artifact retention. Its manifest records migration versions, database and file SHA-256 checksums,
file sizes and counts of foundational records. Existing backup directories are never overwritten. Keep a protected
copy outside the host; backups contain private school records and simulation configurations.

Assessment-aware backups additionally record classroom/assessment table counts and save all registered digest-tagged
grader images in `grader-images.tar`, with its checksum and exact image IDs. Backups refuse a missing registered
image. Restore verifies the archive and refuses to overwrite an installed digest tag with a different image; use
a separate Docker host to resolve such a conflict. Older backups without grading records remain supported.

Restore first verifies integrity, then creates a **new** database and artifact directory. It checks migration
versions, record counts and referenced artifact availability. It prints the verified database and artifact root;
the live school is not replaced. To switch after review, set `NETFORGE_DATABASE_NAME` and
`NETFORGE_ARTIFACT_ROOT` to those printed values and recreate the API, collaboration service and dispatcher. Keep the original database and volume data
until the restored school's sign-in, classes and saved work have been checked.

For production backup commands, use Node's `--env-file=school.env` option and set
`NETFORGE_COMPOSE_PRODUCTION=1`; this selects the production Compose override. Restore only trusted school backups,
not learner uploads. The restore tool applies database schema and data as an administrative operation.

Before upgrading, take and verify a backup. Build the new images, run the migration service, then recreate API,
collaboration, dispatcher and web services and check readiness and a student/instructor workflow. Applied migration files must remain unchanged;
schema changes use a new numbered migration. A rollback that changes schema uses the verified restore copy and
the matching older images.

Starting with migration 009, each application startup retains its compiled validation, grading and classroom
bundles under the artifact volume. SHA-256 manifests are immutable. Engine identities now include the classroom
bundle, and opening an older assignment uses that original shared engine automatically. Never delete retained
bundles or digest-tagged grader images while published revisions still reference them. School backups include
the exact snapshot's runtime manifests and files; restore checks their hashes and references alongside learner data.
The API and collaboration service must share this volume. Imports and startup refuse altered or conflicting bundles.

When upgrading a deployment older than migration 009, preserve its original compiled files **before** replacing
the application container:

```sh
mkdir -p runtime-import/original
docker compose cp api:/app/apps/platform/dist/. runtime-import/original
```

After migrating and starting the new release, import the saved original directory through the operator CLI
(replace the host path with its absolute location):

```sh
docker compose run --rm --no-deps -v /absolute/runtime-import/original:/runtime-import:ro api node apps/platform/src/runtime-archive.ts --source /runtime-import
```

Use only trusted original application builds. The importer verifies both legacy and current build identities and
all three bundle hashes; it has no HTTP upload endpoint. Imports require the original classroom bundle and the
supported classroom protocol. If the original runtime is missing, the assignment reports that it needs an
administrator's restore rather than silently changing simulation versions. A restore never overwrites a live school.

## CSV class rosters

Open a class as its instructor and expand **Import or export a CSV roster**. Download the active roster as a UTF-8
CSV template. Its headers are `user_id,external_id,role,display_name`; user IDs come from existing school accounts.
The name column is for reference and never renames an account. Class roles are `student` or `instructor`; school
instructor membership must already be approved by an administrator. Importing does not create school identities.

Choose a file or paste its contents, then preview the proposed changes. Apply adds/restores or updates the reviewed
accounts. Removals happen only when the removal checkbox is selected, and preserve the class owner and LMS-managed
enrollments. Removing someone from a class does not remove their school account. A changed roster, account role or
class makes the preview stale; preview again. Previews expire after ten minutes.

Existing external identifiers cannot be reassigned through CSV, and an empty cell preserves the current mapping.
LMS identity mapping belongs in **LMS connections**. Exports protect spreadsheet formula prefixes and round-trip
those escaped values on import. Keep exported identifiers intact when editing a template. Quoted commas, doubled
quotes and embedded newlines in CSV cells are supported. Limits are 1 MiB, 1,000 class members including existing
enrollments, and 2,048 characters per cell. The maintained browser check is
`node apps/platform/test/browser/roster-csv.mjs`, using the same Playwright setup as the LTI check below.

## Connecting an LMS

Apply migration 010 and use **LMS connections** as a school administrator. Register the LMS issuer, client ID,
deployment ID, authorization endpoint, public-key URL and OAuth token endpoint supplied by the LMS. List the
origins allowed to receive roster, score and content-selection requests. Production endpoints require HTTPS;
loopback HTTP is supported for local development. Changing the issuer/client/deployment creates a new connection.
Disabling a connection stops new launches and score delivery without discarding its existing school records.

Copy the displayed login, launch/redirect and NetForge public-key URLs into the LMS external-tool configuration.
Select LTI 1.3, OIDC `form_post`, RS256 signatures and **open in a new window**. Enable Deep Linking 2.0,
Names and Role Provisioning 2.0 and Assignment and Grade Services score submission. The requested service scopes are
`https://purl.imsglobal.org/spec/lti-nrps/scope/contextmembership.readonly` and
`https://purl.imsglobal.org/spec/lti-ags/scope/score`. Deep linking asks the LMS to create a 100-point grade column.
An iframe-only launch is not supported. Browser launch cookies use SameSite=None and Secure on HTTPS; ordinary
school sessions remain SameSite=Lax. Both the learner browser and the platform must reach the configured LMS,
and the LMS must reach NetForge's public keys.

By default, instructors must already have a school account. Link their stable LMS subject IDs explicitly, or
enable instructor provisioning only for a trusted LMS. Matching email addresses never merges accounts, and an
existing learner cannot promote themselves through an instructor claim. Optionally connect an existing NetForge
class to its LMS context ID before the first instructor launch; otherwise that launch creates the class.

The instructor publishes and assigns a lab, opens the LMS content-selection tool, and selects assignments from
that course. Returning the selection sends a signed form to the LMS. Learners opening those links receive a school
identity and course enrollment. An explicitly removed school account or enrollment cannot silently rejoin.

In the class, **Preview LMS roster** shows proposed additions, roles and removals before applying anything.
Removing absent/inactive LMS members requires the removal checkbox; manually enrolled members and the class owner
are preserved. A preview expires after ten minutes, and changed enrollment or identity state requires a fresh
preview. Roster reads are bounded to ten pages and 1,000 members; larger courses must be split.

After an LMS resource-link launch supplies its grade column, choose **Send or retry released grades**, or enable
automatic return. Automatic checks run approximately every minute. Highest/latest attempt policy, penalties and
reviewed overrides apply; withheld feedback and incomplete rubric/evidence reviews remain internal. Delivery
history shows queued, sent, failed and superseded updates. Transient failures retry at most five times; an instructor
can retry current grades after restoring the connection. Retries retain the original score timestamp, and later
grades use increasing timestamps. Internal grades survive LMS outages. Service credentials and private lab
solutions are never included in score messages.

The implementation follows the [LTI core](https://www.imsglobal.org/spec/lti/v1p3/),
[Deep Linking](https://www.imsglobal.org/spec/lti-dl/v2p0),
[NRPS](https://www.imsglobal.org/spec/lti-nrps/v2p0) and
[AGS](https://www.imsglobal.org/spec/lti-ags/v2p0) specifications. Automated and browser tests use a signed test LMS
with real HTTP, PostgreSQL and Docker grading; vendor certification and a school's production LMS must be validated
with that institution's actual issuer, deployment and service permissions. With Playwright installed and the web/platform
builds and local Docker grader ready, run `node apps/platform/test/browser/lti.mjs` for the complete browser check.
It creates and removes its own test database. `NETFORGE_PLAYWRIGHT_MODULE` can point to an existing Playwright
installation; `NETFORGE_BROWSER_CHANNEL` chooses the browser. Evidence is saved under `.netforge/qa/lti`.

## Legacy SCORM 1.2 packages

Migration 012 adds hosted SCORM export. An administrator opens **LMS connections ? Legacy SCORM settings** and
approves each LMS origin that may receive completion and scores. In an assignment, an instructor expands
**Export for a legacy LMS**, chooses that origin and a passing percentage, and downloads the ZIP. Import the ZIP
into the approved LMS as a SCORM 1.2 activity. The package contains its manifest, launcher, runtime adapter and
capability notes. Existing packages can be downloaded again, disabled or enabled. Replacing the assignment's
published lab revision requires a new export; the package list identifies outdated packages.

Learners open the activity inside the LMS, choose **Open school assignment**, and sign in to their enrolled school
account in the new window. Keep the LMS activity page open. The school returns only the learner's own released,
fully reviewed highest/latest score, including penalties and overrides. The LMS receives a 0?100 score, passing or
failing completion, session time and a compact resume record. If it cannot commit the grade, both pages show the
failure; **Return current grade to LMS** retries after service recovery. **Finish LMS session** commits and closes
tracking while leaving school work available.

This is a hosted launch package: network access, school sign-in and class enrollment are required. The simulator,
solutions, assessment data and collaborative services are not embedded in the ZIP. SCORM does not automatically
bind the LMS user to the school identity; the returned grade belongs to the signed-in school account. Its records
are browser-reported LMS records, while authoritative assessment remains in the school gradebook. LTI provides
integrated identity and roster provisioning. These capability differences appear in the package manifest, launcher,
README and instructor export view.

The launcher implements the [SCORM 1.2 runtime API](https://xml.coverpages.org/SCORM-12-RunTimeEnv.pdf) and a single
SCO manifest. Message delivery checks the approved origin, opened window and per-launch nonce. Session bindings
belong to one school account and expire after twelve hours; expired bindings are retained against reuse, then
removed on later launches once thirty days past expiry. Removing an approved origin, disabling a package, removing
enrollment or replacing the pinned revision stops further returns. No LMS or school credentials are included in
the exported package.

`node apps/platform/test/browser/scorm.mjs` runs the exported ZIP inside a test LMS API adapter, including real
school sign-in, simulator work, isolated Docker grading, failed-commit recovery, revocation and session finish.
It uses the Playwright setup described above and writes evidence to `.netforge/qa/scorm`. This verifies the exported
workflow locally; it is not a vendor certification or a production test against your institution's LMS.

## LMS signing-key rotation

Signing keys are generated locally and included in the database backup. Keep backups private. A planned rotation
publishes a replacement before using it, retaining the previous public key during the overlap:

```sh
docker compose run --rm --no-deps api node apps/platform/src/lti-key-admin.ts list
docker compose run --rm --no-deps api node apps/platform/src/lti-key-admin.ts stage 900
```

The delay may be 600–86,400 seconds; choose enough time for the LMS's JWKS cache to refresh. Only one replacement
may await activation. No service restart is needed. After confirming successful launches and score delivery,
retire an older key using deployment-owner credentials; the command refuses the current or pending key and
requires at least ten minutes since the replacement activated:

```sh
docker compose --profile tools run --rm migrate node apps/platform/src/lti-key-admin.ts retire OLD_KEY_ID
```

Replace `OLD_KEY_ID` with the public identifier from `list`. Private key material is never printed. Up to 64 keys
may be retained. In production, include `-f compose.yaml -f compose.production.yaml` in these Compose commands.

## Credential changes and diagnostics

For the application, dispatcher or collaboration-queue database credential, update the environment file, run migrations with the existing migration
credential, then recreate the affected service. For the migration database account, use PostgreSQL's interactive `\password`
command as the existing administrator and update the environment file before the next migration. Changing only
`POSTGRES_PASSWORD` on an existing volume does not rotate its stored password. OIDC client-secret changes require
the matching provider update and API recreation; signing-key rollover is handled by the provider's JWKS endpoint.

`/health/live` checks the API process; `/health/ready` checks its database/schema access. `docker compose ps` shows
service health. API errors return a request ID; application logs do not print submitted configurations, SQL or
tokens. The versioned API description is available at `/api/v1/openapi.json`. Session cookies are HttpOnly,
SameSite=Lax and Secure on HTTPS; browser writes also require the exact origin and session-bound CSRF header.

Use `npm run typecheck --workspace @netforge/platform` and `npm test --workspace @netforge/platform` for platform
checks. Build the local platform engine and the Compose grader image first; Docker integration tests compare their
identities and require the local Docker daemon. Integration tests create and remove their own uniquely named PostgreSQL databases; they do not reset the
school database. `NETFORGE_TEST_MIGRATION_URL` selects a dedicated test PostgreSQL cluster when needed.

The schema validator uses Zod 4.6.7, beyond the patched version in
[GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5). The HTTP parser also bounds collections
(10,000 array values; 4,096 object fields), total traversal (200,000 values) and nesting (24 levels) before schema
validation. Shared commands have stricter budgets; simulation validation runs in bounded workers. Regression tests
prove oversized requests are refused before invoking Zod. Run `npm audit --omit=dev` against the current lockfile;
a clean result is a point-in-time dependency check, not a guarantee about all application behavior.
Retained classroom engines keep their original compiled dependencies so published assignments remain reproducible.
The current dependency audit does not audit those archives; their input limits and isolated execution still apply.
