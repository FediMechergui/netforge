# Optional school identity and SAML

NetForge can use a school's existing OIDC provider directly. For schools that need local accounts or SAML,
`compose.identity.yaml` adds Keycloak and a separate PostgreSQL volume. The application still verifies OIDC
issuer, subject, audience, nonce, PKCE and signing keys. The broker verifies signed SAML assertions and translates
the stable SAML subject into its own stable OIDC subject. Email and provider roles do not grant school membership.

The default development installation keeps its example account selector. Include the identity override only when
activating the broker. This optional deployment uses Keycloak **26.8.2**, pinned by image digest. Its configuration
follows the official [SAML brokering guide](https://www.keycloak.org/docs/latest/server_admin/),
[hostname guidance](https://www.keycloak.org/server/hostname) and
[reverse-proxy guidance](https://www.keycloak.org/server/reverseproxy).

## Initialize and activate

From the repository root, create a new, protected configuration directory:

```powershell
node scripts/school-identity.mjs init http://localhost:8080
docker compose --env-file .netforge/identity/identity.env -f compose.yaml -f compose.identity.yaml up -d identity-db identity
node scripts/school-identity.mjs secure-operator
node scripts/school-identity.mjs status
```

Initialization generates independent random database, operator and OIDC client secrets. It refuses to overwrite an
existing directory. Files are excluded from Git; POSIX mode and Windows directory ACLs restrict access to the
operator. Wait for `identity` to be healthy before securing the operator. `secure-operator` verifies a permanent
operator and removes the temporary bootstrap account. If interrupted, run it again; its protected recovery file
retains the generated credential. Do not copy credentials into tickets, terminal transcripts or source control.

For production, initialize with the school's **HTTPS origin** instead. Prepare `.env` using SELF-HOSTING.md, then use
both `--env-file .env --env-file .netforge/identity/identity.env` and all three files in this order:
`-f compose.yaml -f compose.production.yaml -f compose.identity.yaml`. Keep the same origin in both environments.
The generated identity environment contains secrets but does not replace the school's application database passwords.

Create local users from a protected JSON file containing `username`, `firstName`, `lastName` and a temporary
`password` of at least 14 characters:

```powershell
node scripts/school-identity.mjs create-user .netforge/identity/first-user.json
```

The command returns the user's public issuer and immutable subject. Use those exact values with the existing
`apps/platform/src/provision.ts` administrator command described in SELF-HOSTING.md. This creates a school or adds
an administrator to an explicitly selected school. Other users join through school invitations. Creating a broker
account alone grants no school role. Email is optional, self-registration is disabled, and password reset through
email is disabled until the school deliberately configures its recovery process.

After provisioning the administrator, activate the optional model:

```powershell
docker compose --env-file .netforge/identity/identity.env -f compose.yaml -f compose.identity.yaml up -d api collaboration web
```

The user changes the temporary password and enrolls an authenticator. Keycloak reports a verified MFA claim only
after a completed authenticator challenge. After initial enrollment, staff in an MFA-required school use the
**verify school sign-in again** link and a fresh code. Codes cannot be reused. The application does not infer MFA
from enrollment or from an unverified SAML attribute. The generated broker also requires its authenticator after
SAML sign-in, so privileged access does not depend on a guessed upstream assurance level.

The API reaches the broker over the private `identity:8080` transport while validating the public issuer. Browser
URLs remain under the school's `/identity` path. Only realm and static resource paths are proxied publicly; master
realm, administration, health and metrics paths are refused. Operator API access is bound to `127.0.0.1:18081`.
Use an authenticated SSH tunnel for a remote operator. Do not publish that port on the LAN.

## Connect a school SAML provider

Obtain the provider's entity ID, SSO URL and currently valid RSA signing certificates from the school's identity
administrator. Confirm certificate fingerprints through the institution's trusted channel. The configuration uses
explicit certificates, not an automatically trusted metadata URL. Persistent NameID is required; transient IDs and
email-based identity mapping are not supported by this deployment.

Create a JSON file with these fields:

| Field | Meaning |
|---|---|
| `alias` | Stable lowercase provider identifier, such as `school-saml`; do not rename after use |
| `name` | Sign-in button label |
| `entityId` | School provider's exact entity ID |
| `ssoUrl` | HTTPS SAML SSO endpoint |
| `certificates` | Array of one to three complete PEM signing certificates |
| `logoutUrl` | Optional HTTPS provider logout endpoint |
| `profileAttributes` | Optional mapping of `firstName`, `lastName`, and optional `email` to SAML attribute names |

Default name attributes are `givenName` and `surname`; email is not imported by default. An empty profile mapping
imports no profile attributes. Names are presentation data. The first-login flow refuses existing-account
collisions and never automatically links matching email addresses or usernames.

```powershell
node scripts/school-identity.mjs configure-saml .netforge/identity/school-saml.json
```

The command prints the service-provider metadata URL. Give that metadata to the school's identity administrator.
The provider must verify signed authentication requests and return signed assertions, with the correct recipient,
audience, destination and expiry. The broker uses RSA-SHA256 and a 30-second clock tolerance. HTTPS is required
except for loopback development fixtures. Keep the host clock synchronized.

For certificate rollover, configure the current and replacement certificates together, rotate the provider, verify
a new sign-in, then remove the retired certificate. The command preserves the provider alias and entity ID and
refuses replacing an existing identity namespace. A changed entity ID needs a new alias and an explicit membership
migration. Disabling a school membership revokes application access independently of upstream sessions.

School logout ends the NetForge session. It does not promise upstream SAML single logout. The school must also
disable an account at its provider when revoking identity access. Existing NetForge sessions are bounded to eight
hours; immediate revocation uses school account/session controls.

## Secrets, keys and upgrades

Rotate the OIDC client secret without displaying it:

```powershell
node scripts/school-identity.mjs rotate-client-secret
docker compose --env-file .netforge/identity/identity.env -f compose.yaml -f compose.identity.yaml up -d --force-recreate api
```

If interrupted after the provider changes, `sync-client-secret` retrieves its current value into protected local
files. The realm import file is also updated, but ordinary startup never overwrites an existing realm. Application
sign-in can be unavailable between rotation and API recreation; existing application sessions continue.

Keycloak manages realm signing keys. Stage a replacement key with higher priority, retain the old public key during
the configured session/token lifetime, and exchange updated SAML metadata with providers before retiring the old
certificate. Never delete the realm or recreate its users to rotate keys: that changes durable identity. Follow
Keycloak's [key rotation procedure](https://www.keycloak.org/docs/latest/server_admin/#realm_keys).

Before upgrading the pinned broker image, back up both databases, retain the old image, restore into separate
databases and verify a sign-in using the same issuer/subject. Database schema upgrades may prevent an old server
from using the upgraded database; rollback uses the pre-upgrade restore. Do not reset the identity volume.

## Backup and restore

Include identity explicitly when backing up an installation that uses it:

```powershell
$env:NETFORGE_COMPOSE_IDENTITY='1'
node scripts/school-backup.mjs backup .netforge/backups/school-with-identity
node scripts/school-backup.mjs verify .netforge/backups/school-with-identity
node scripts/school-backup.mjs restore .netforge/backups/school-with-identity
```

For production, also set `NETFORGE_COMPOSE_PRODUCTION=1`. The backup contains the complete identity database,
including signing keys, federation links, credentials and authenticator state, plus protected operator/environment
and import files. Hashes cover every file and the identity manifest. The application and identity database snapshots
are individually consistent; they are not a distributed transaction. For a coordinated recovery point, schedule a
maintenance window that pauses account provisioning and identity changes during backup.

Restore creates **separate** application and identity databases. It verifies application artifacts, migrations,
grader images and the identity realm/key inventory, leaving live data in place. The result gives the new identity
database name and the verified configuration directory. A restore containing identity refuses to proceed without
the identity override. Store backups in institution-controlled encrypted storage with an appropriate retention policy.

To activate a verified restore, stop application/identity traffic, restore the backed-up private configuration into
the protected `.netforge/identity` directory, and set `NETFORGE_IDENTITY_DATABASE_NAME` to the returned identity
database. Set the application database/artifact variables to their returned restore targets as described in
SELF-HOSTING.md. Keep the original public origin and issuer; recreate the services with the same pinned image,
then verify school sign-in and memberships before reopening traffic. Restore and activation are separate operations.

## Verification

The maintained `apps/platform/test/browser/identity.mjs` check owns disposable broker/provider realms and a separate
school database. It uses the real Keycloak image, real signed SAML, real OIDC and browser authenticator challenges.
It needs the identity services running, the production web build, and Playwright available through
`NETFORGE_PLAYWRIGHT_MODULE` when it is installed outside the repository. Run it with
`node apps/platform/test/browser/identity.mjs`. It leaves evidence under `.netforge/qa/identity` and removes its realms.
External school-provider interoperability is checked during that school's installation; no vendor certification is claimed.
