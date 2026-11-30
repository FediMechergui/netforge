# P3b classroom platform implementation brief

Decision date: 2026-11-24. Status: implementation in progress. The backend foundation has automated evidence in DEVELOPMENT-STATUS.md; the full platform is not yet delivered.

This brief turns the platform requirements in `netforge-spec.md` sections 12, 14, 15 and 17 into a delivery inventory.
The owner explicitly selected self-hosted Docker Compose for schools, with local development defaults, and included
the roadmap through the cybersecurity and CCNP courses. P3c remains the simulator integration prerequisite.
The existing TypeScript simulation engine and React application stay authoritative. A platform feature is complete
only when its application flow, server authorization, persistence, failure behavior and acceptance checks work.

## Deployment and boundaries

The default Compose deployment serves the application at `http://localhost:8080`, bound to loopback. It contains a
reverse proxy/static web service, a TypeScript application API, PostgreSQL, a collaboration service and a grading
dispatcher. Persistent named volumes hold the database, immutable artifacts and collaboration checkpoints. Queue
state lives in PostgreSQL; a separate message broker is not required for a school installation. All services expose
health/readiness checks and shut down without discarding leased grading work.

Local development can run the web and API directly while using Compose for PostgreSQL. Development identity is
explicit, restricted to loopback, and disabled in production mode. It seeds one school and example accounts with
distinct student, instructor and administrator roles. Production startup refuses development authentication,
default signing secrets and a public HTTP origin. An example environment file contains names and safe defaults,
never working production credentials. Database migrations run as a separate deploy step with a migration lock.

Production uses a configured OIDC provider, TLS at the reverse proxy, secure session cookies and institution-owned
storage/backups. An optional identity-provider profile supports schools without an existing provider and brokers
SAML when needed. Provider registrations, LMS registrations and school domains are configuration, not hard-coded
tenants. Installer documentation must cover a clean install, upgrades, restore, key rotation and a LAN deployment.

The browser simulation remains usable without signing in. Cloud/classroom calls are made through a separate
platform client; they do not enter the pure engine package. The server grades the same versioned engine build used
by the assignment. Simulated network packets never become host sockets. Grading input is untrusted data, not host
JavaScript, a shell command or a request to connect to the real network.

## Persistence and authorization

Every school-owned row includes `tenant_id`; relationships use composite foreign keys so a row cannot refer to an
object in another tenant. PostgreSQL row policies and API checks both enforce isolation. A request establishes its
tenant and user inside a database transaction; pooled connections cannot retain the preceding request's identity.
Application credentials do not bypass row policies. Tenant context comes from verified membership, never an
unchecked body field. The migration account is separate from application and grading accounts.

| Entity | Required behavior |
|---|---|
| Tenant and settings | Name, allowed identity providers, retention, analytics preference, storage quota and audit policy |
| User and membership | Provider subject identity, display name, role, account state and tenant membership; email is not an identity key |
| Class and enrollment | Instructor ownership, co-instructors, student roster, invitations, enrollment state and archived classes |
| Lab and revision | Mutable draft plus immutable published revisions, author, objectives, initial state, solution and assertion rubric |
| Assignment | Published revision, class, open/due/close dates, attempt limit, hints, live-feedback and grading policy |
| Workspace | Owner or team, assignment revision, engine build, current checkpoint and collaboration document |
| Submission | Immutable attempt, artifact digest, revision/build/seed, submission time, hint charges and grading state |
| Grade and override | Per-task results, evidence, automatic score, rubric score, reasoned instructor override and complete history |
| Comment and checkpoint | Workspace-scoped thread or named immutable state, author, anchor and revision identity |
| LMS registration and binding | Issuer/client/deployment keys, class and assignment bindings, grade-service scopes and delivery state |
| Audit and analytics | Separate identifiable audit records and optional pseudonymized learning events with retention enforcement |

Students can read their assigned published content and edit only their own or assigned team workspaces. They cannot
fetch solutions, hidden faults, other students' attempts, unpublished revisions or grading credentials. Instructors
manage their classes and authored content; administrators manage their institution. Membership removal and role
changes invalidate active HTTP and collaboration access. Every object lookup checks both tenant and ownership.

Sessions use short lifetimes, rotation and revocation. The OIDC flow validates issuer, audience, state, nonce and
PKCE, constrains redirects, and supports signing-key rollover. Privileged accounts must satisfy the school's MFA
policy. All state-changing browser routes defend against CSRF; WebSocket handshakes validate origin and session.
Logs redact credentials, tokens, simulated passwords and uploaded configuration secrets.

## API and artifacts

The API is versioned under `/api/v1`, with an OpenAPI document generated from the same input schemas. Errors have a
stable code, user-safe message and request identifier. Writes that may be retried accept idempotency keys. Draft
updates and grade overrides use revision preconditions; a conflicting edit returns a conflict instead of silently
replacing someone else's changes. Lists are paginated and scoped before filtering.

| Surface | Operations |
|---|---|
| Session | Begin/callback/logout, current account/memberships, session revocation |
| Classes | Create/update/archive, enroll/invite/remove, import/export roster and list assignments |
| Labs | Draft creation/update, initial/solution capture, assertion proposals, validation, preview, publish and revision history |
| Assignments | Assign a revision, schedule availability, configure attempts/hints/feedback, close and archive |
| Workspaces | Create/load/save/checkpoint, join authorized collaboration, comments and instructor actions |
| Submissions | Validated upload, submit, status, per-task results, trace download, regrade and manual review |
| Gradebook | Class/task/objective views, overrides, CSV export, LMS synchronization and retry status |
| Analytics | Student/class/lab aggregates, objective mastery, hint use and misconceptions, institution opt-out |
| Administration | Quotas, provider/LMS registrations, retention jobs, user export/deletion and audit queries |

Uploaded archives are size-capped before parsing, with limits on expanded size, entry count and individual entries.
Paths are normalized and cannot escape the artifact root. The engine's topology and lab validators remain in the
ingest path. Immutable artifacts are addressed by a cryptographic digest; metadata and ownership stay in PostgreSQL.
Downloads require authorization and never expose a storage path as access control. Student-facing packages omit
solutions and instructor-only faults entirely. Backups include matching database and artifact snapshots, with a
restore test proving referenced artifacts are available.

## Authoring and assessment

The authoring studio captures the current topology as an initial state or reference solution, compares structured
states and proposes assertions. The instructor accepts, edits or removes proposals, chooses weights, supplies
feedback/misconception tags and defines positive and negative checks. Configuration, table state, connectivity,
path, counter, timing, security and manual rubric assertions are represented explicitly. An unsupported assertion
cannot be published as though it were graded. The reference solution must pass and the initial state must expose
the intended unfinished tasks.

Instruction editing has a preview, objective links, accessible text alternatives and validated attachment links.
Fault authoring selects a device/link/configuration mutation and a deterministic trigger. Publishing freezes the
revision and its engine version; editing creates a new draft. Assignments continue to point to their original
revision until the instructor explicitly changes them. Pilot results support difficulty calibration. Marketplace
distribution remains the P6 feature; local authoring, validation and publication are required here.

Submission acceptance is transactional: validate the assignment, attempt policy and immutable artifact, record the
submission, enqueue its job and return a durable identifier. A disconnect cannot consume an attempt twice.
Dispatcher leases, heartbeats and bounded retries recover from worker loss. A result is accepted only for the
matching job generation and immutable input digest, so a stale retry cannot overwrite a newer grade.

Production grading runs each job in a disposable process/container with no network, a read-only application,
bounded temporary storage, one input artifact, a structured output channel, 30 seconds CPU and 1 GiB memory.
The API has no container-control socket. The dispatcher is an infrastructure service with a fixed image/command
allowlist; it cannot execute arbitrary names or arguments from submissions. The worker cannot read tenant secrets
or the platform database. A timeout retains available static results and marks the attempt for review; it is never
reported as a full behavioral pass. Output, trace length, packet count and simulation time are bounded too.

Returned results contain task scores, feedback, hints charged, failed assertions, misconception tags and replayable
evidence. Rubric tasks wait for instructor scoring. Overrides keep the original score and record the editor and
reason. Feedback visibility follows assignment policy, including hidden answers until release. The gradebook can
export and regrade against an explicitly chosen revision/build without changing the submitted artifact.

## Classroom collaboration

Yjs documents carry editable topology and presentation state. Presence is ephemeral and cannot authorize a write.
The server validates each participant's workspace role and document limits. Device configuration uses expiring edit
leases with ownership checks; a disconnected or removed editor loses the lease. Network execution uses an ordered
authoritative command journal and a fixed seed, avoiding competing simulation clocks across collaborators.

Each participant gets an owned CLI session. The shared simulation can assign devices to students; commands for
another student's device are refused server-side. The room persists checkpoints and enough journal information to
resume after reconnect. Rejoining clients receive the authoritative revision before submitting new commands.
Offline edits that conflict with a frozen or reassigned workspace receive an explicit resolution flow.

The instructor view shows each enrolled student's current workspace and connection state. Authorized actions join
or take control of a workspace, send a topology or step to the class, spotlight a workspace, freeze/resume work,
and inject a deterministic fault into selected workspaces or the whole class. Actions are acknowledged per workspace,
audited and visibly attributed to the instructor. A frozen classroom rejects edits through every channel, including
CLI, HTTP, WebSocket and delayed offline updates. Voice and screen streaming remain outside the stated scope.

Async threads anchor to device, link or a checkpoint/timeline position. Deleted anchors remain legible as archived
references. Comments, checkpoint names and instruction HTML cannot execute script in another participant's browser.
Named checkpoints can be compared, copied and restored with a new revision and an audit record.

## LMS and learning records

LTI 1.3 login/launch validates the registered issuer, deployment, client, signature, audience, nonce, message type
and resource context. Nonces are one-use and expire. Deep Linking selects only content the instructor may publish
and returns signed selections. Assignment and Grade Services deliver the assignment's chosen score, with scoped
tokens, bounded retries and visible delivery state. An LMS outage does not lose the internal grade. Membership
mapping never converts a student role into an instructor or crosses institutions.

Roster import/export, LMS roster synchronization and OIDC/SAML identity mapping preserve durable external IDs and
provide a reconciliation preview before removing enrollments. SCORM export covers supported legacy launch and
completion/score records, with the package's reduced capabilities stated in its manifest and UI. Real-time
collaboration continues to require the hosted platform connection.

Analytics collect only the enabled institution's permitted learning events. Hint use, time on task, command errors,
misconceptions and objective outcomes feed student progress, class heat maps and lab completion/time/discrimination
views. Mastery estimates identify the model and data used; they are not presented as certification. Opt-out stops
future collection and the retention process removes expired events. User export/deletion and legally retained
assessment records have explicit, documented behavior rather than a blanket compliance claim.

## Delivery gates

1. Foundation: Compose/local startup, migrations, health, backup/restore, sessions, tenants, roles and class roster.
2. Content: persisted studio drafts, initial/solution capture, assertion proposals, previews, validation and immutable publication.
3. Assessment: assignment policy, upload validation, isolated queue/worker, scored evidence, gradebook and overrides.
4. Classroom: persisted collaboration, reconnect, per-device permissions, instructor controls, comments and checkpoints.
5. Integrations: OIDC/MFA, LTI launch/deep linking/grade passback, roster reconciliation, SCORM and analytics controls.
6. Release: a school-admin installation walkthrough plus instructor author/publish/assign and student join/solve/submit
   workflows; cross-tenant access attempts; expired/replayed sessions; hostile archives; worker loss and timeout;
   simultaneous edits; frozen-room bypass attempts; LMS retry and duplicate callbacks; backup/restore and upgrade.

Every gate includes accessible keyboard flows and server-side negative authorization tests. All earlier simulator
profiles and published course/lab replay gates remain in force. The release report distinguishes automated evidence,
browser verification and any external LMS/provider validation that still needs an institution's deployment.
