# Learning data, account privacy and retention

This describes the implemented school platform behavior. Schools choose their policies and operate their identity
provider, LMS and backups. These features do not establish legal compliance or replace an institution's records policy.

## Collection and dashboards

**School settings** controls optional analytics and each permitted event family: command use/errors, hints, active
browser time, opened workspaces and assessment outcomes. **Learning progress → Learning-data preferences** lets a
learner opt out or erase their collected history. School and individual permission checks run on the server; stale
browser preferences cannot override an opt-out. Erasure disables future collection and leaves submitted assessments
intact. Re-enabling collection starts a new history; it does not reconstruct erased events.

Commands are reduced to fixed, allowlisted command families before a personal browser sends them. Shared rooms
normalize commands on the classroom server. Arguments, outputs, passwords and interactive answers are excluded;
interactive input is recorded only as `interactive response`. Errors use five coarse categories. At most 10,000
command events per learner per hour are accepted. Local events are browser reported; they are not trusted evidence
of attendance, attention or successful assessment. Submission grading still uses validated simulator evidence.

Active time uses focused, visible browser activity and a recent trusted interaction. A heartbeat is sent approximately
every 20 seconds. One server clock per learner prevents multiple tabs from multiplying time: the first pulse earns
zero, intervals under 10 seconds earn zero, gaps over 45 seconds reset the clock, and an accepted pulse earns at most
30 seconds. Frozen, closed, expired, read-only or superseded workspaces do not accrue time. Hint and workspace-open
receipts deduplicate retries. Only enrolled students produce learning events; instructor controls do not count as
student behavior.

Learners see their released results. Teachers see learners in classes they manage. Administrators can inspect their
school. Removed enrollments remain visible to authorized teachers while retained; deleted accounts are excluded from
analytics. Teacher-only misconception tags, withheld outcomes and private lab definitions never feed a learner's
report. Reports resolve the current grading generation and current feedback policy, including manual review and
overrides; they do not store a second, stale grade.

### Declared mastery model

Objective estimates use four-parameter Bayesian knowledge tracing without forgetting: prior `0.2`, learning `0.1`,
guessing `0.2`, slipping `0.1`. After conditioning on a correct or incorrect observation, the model applies the
learning transition. These are declared defaults, not fitted school parameters. The model follows the general
[knowledge tracing approach](https://doi.org/10.1007/BF01099821).

A reviewed objective outcome at or above 80% is a correct observation. An objective's identity is its lab family plus
objective ID; it stays distinct from similarly named objectives in another lab. No evidence produces **No estimate**.
Shared attempts are counted separately and never update an individual knowledge trace. A total-score override does
not manufacture objective evidence. Pending or withheld grades do not become failures. Class estimates average
individual estimates; they never pool different learners into one trace. Suggested reteach topics require at least
three independent observations and an estimate below 70%. Teachers must inspect the underlying evidence.

### Lab calibration

The studio pilot report uses one latest reviewed individual attempt per learner and published revision. It reports
completion, the fraction scoring at least 80%, observed active-time quantiles and corrected item–total correlation.
Correlation compares a task with the other scored tasks; at least five independent paired observations and variation
in both scores are required. A one-task lab therefore cannot estimate this correlation. Shared attempts are excluded
from discrimination. Completion includes reviewed completions even when an open-workspace event was not collected.

At least five observed learner-workspace times are required to propose a duration. **Use … minutes in draft** edits
the local draft; **Save draft** uses the normal revision check. It never changes a published version or automatically
reclassifies difficulty. A limited activity sample cannot propose a duration.

### Report limits

Limits are visible in the report and API metadata. Narrow the period, assignment or lab version to inspect a complete
sample. A class report represents its current roster page, not a school-wide population.

| Resource | Bound |
|---|---|
| Period | 1–3,650 days, further restricted by school analytics retention |
| Attempt sample | 1,000 newest collected attempts, across at most 32 lab revisions |
| Objective, task, misconception groups | 200 per report; task display shows the 50 most frequently missed |
| Class roster | 20 learners per cursor page; heat map displays eight objective columns at a time |
| Lab versions | 100 newest versions, with a version filter |
| Activity distribution | 5,000 most recently active learner-workspace combinations; aggregate activity totals remain complete |
| Command sequence | 50 events per cursor page; command-family aggregate lists at most 200 families |
| GraphQL request | One query operation, three root reports, 250 expanded fields, depth 10, 4,000 tokens, 20,000 characters |

REST and GraphQL use the same authorization and projection functions. Under `/api/v1/schools/:tenant`, the routes are
`analytics/me`, `classes/:id/analytics`, `labs/:id/analytics`, and `classes/:id/analytics/commands/:user`. GraphQL uses
`POST analytics/graphql`; `GET analytics/schema` returns its bounded SDL and limits. Mutations, general introspection,
cyclic/deep fragments and unsupported filter fields are refused. POST requests require the ordinary session, origin
and CSRF checks. Example query body:

```json
{"query":"query { learner(days:30) { reviewed pending objectives { description estimate observations } activity { activeSeconds hints } } }"}
```

## Account export and deletion

Open **Account data and privacy** in the classroom, including when the account has no active school memberships.
**Download my account data** streams `netforge-personal-data.jsonl` directly to the browser. It includes the profile,
school policies/memberships, enrollments, owned saved work, workspace memberships, device assignments, authored
checkpoints/comments, hint receipts, submissions and their saved work, practice results, analytics, own audit metadata,
LMS identity mappings, delivery metadata, invitation acceptances and authored/published lab records. Authored lab
content requires a current authorized school role. Removed members can still export their own personal records.

Submission and practice feedback follows current release policy. Private grading inputs, server room journals,
hidden instructor faults, other users' profiles, third-party audit details, operational request caches and live
credentials are excluded. A saved personal simulation can contain passwords the learner typed; keep its export
private. This installation cannot export data held only by a separate identity provider or LMS.

Exports use live, paged reads rather than one database snapshot. Changes during a download may appear. There is no
silent record-count cap: every section is paged to completion. Two exports can run at once and one per account.
Idle downloads time out after 30 seconds. A backup/retention lock protects referenced files during the stream.
Each record occupies one JSON line; the final `complete` record gives the preceding record count and SHA-256 of the
preceding UTF-8 lines, including their LF separators. A missing footer is an incomplete download. Verify without
printing private content:

```powershell
node scripts/verify-personal-export.mjs ./netforge-personal-data.jsonl
```

Account deletion requires the current account revision, CSRF, an acknowledgement of retained records and the exact
phrase **DELETE MY ACCOUNT**. It affects every school on this installation. The last active administrator of any
school must appoint another administrator first; a staff MFA policy also applies. The server rechecks these rules
inside the deletion transaction.

Deletion removes name, email and sign-in identifiers, replaces attribution with **Deleted account**, revokes sessions
and memberships, removes analytics, clears authored comment bodies, releases device assignments, invalidates personal
launches/roster previews and removes LMS identity bindings and pending delivery records. New authenticated transactions
are refused, and school membership edits cannot reactivate the erased identity. Already authorized transactions finish
before deletion commits. Signing in again may create a new identity; it does not recover the deleted account's records.

Saved/submitted class work, authored course content, assessment attribution and applicable audit records remain under
the deleted account's durable identifier. Free-form assessment answers and institutional content can still contain
identifying text. This is pseudonymized attribution, not a claim that every retained record is anonymous. Deletion
does not erase downloaded files, browser-local simulator projects, school backups or data already delivered to an LMS.

## Enforced retention and file cleanup

School administrators set analytics, assessment and audit retention independently, from 1 to 3,650 days. Defaults
are 365 days. An assessment hold requires a reason and suspends assessment deletion until an administrator releases
it. Changes are revision checked and audited. The school settings page displays the last maintenance check and
cumulative workspace/audit cleanup counts.

The dispatcher runs bounded maintenance approximately once per minute:

- Analytics receipts expire by their collected timestamps. Erasure can remove an individual's analytics sooner.
- Assessment cleanup requires an archived assignment or class. The workspace, assignment and class must all be older
  than the assessment period, and no newer submission, practice check, checkpoint, comment, grading update or review may remain. Active
  grading jobs and live collaboration leases prevent removal. A hold overrides expiry.
- An expired workspace is removed with its checkpoints, discussion, collaboration state, hints, practice checks,
  submissions, grades/reviews and related learning receipts. Published lab versions and retained engine bundles remain.
- Audit events and completed LMS delivery metadata expire by the audit period. Expired sign-in states, launches and
  roster previews are cleaned independently; operational idempotency receipts remain for 30 days.
- Artifact metadata is retired only after 24 hours and when **no database foreign key references it**. A durable
  deletion queue commits before any filesystem removal. A crash retries the queue without resurrecting metadata for
  a deleted file. Reused artifacts and recent files are preserved.
- A bounded directory scan also removes old files left by rolled-back writes. Only validated tenant/digest filenames
  are considered; symlinks, unrelated paths and retained engine archives are never traversed or deleted.

Metadata cleanup takes the same exclusive advisory lock that backups and artifact writers share. A backup, export or
active artifact write defers maintenance. Filesystem cleanup rechecks references under the lock. Database deletion is
performed only by narrow dispatcher functions; the ordinary API cannot purge grades, audit history or arbitrary files.
The dispatcher's artifact volume is writable for this purpose. Its `retention_checked` and `retention_retry_pending`
log events distinguish successful checks from retries; a database check timestamp alone does not prove filesystem
cleanup succeeded.

Backups are immutable operator-managed records. Apply an appropriate backup expiry policy and restrict access. A
restore can reintroduce deleted identities and expired records from the snapshot; before reopening a restored school,
reapply deletion decisions made since the backup, run retention, and verify identity/LMS settings. Keep the restored
installation isolated until this review is complete. See [self-hosting operations](SELF-HOSTING.md) and
[school identity operations](SCHOOL-IDENTITY.md).
