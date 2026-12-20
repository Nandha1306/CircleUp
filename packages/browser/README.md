# Browser workspaces

From the root install with pnpm install --frozen-lockfile. Run pnpm web
and pnpm admin separately on ports 5173 and 5174. See the
[learning path](../../learning/browser/README.md) and [group map guide](../../learning/PA-A06-group-maps.md).

Start pnpm mock for the default sign-in examples. Use synthetic email and six test digits only. The Groups page mounts Pavi's existing components in Vite development mode.
Use only synthetic demo accounts. Local Groups and Location require the
services on 8102 and 8105. A join link opens Groups with its token. Leaving
Groups stops map polling and resets the demo form. Production builds omit
the demo. Sign-in gates both workspaces. Admin requires an unexpired TOTP challenge and successful MFA after email OTP. The current real Identity endpoint returns 503 for admin. The stateless mock returns a member session which is deliberately refused.

Run pnpm check. The workspace tests exercise invite extraction and initial
page selection. Use the optional Chrome script below to test a development
build with intercepted group and location responses.

~~~sh
npm install --prefix .tmp/ni-acceptance --ignore-scripts --no-audit --no-fund playwright-core@1
node tests/acceptance/groups-shell.mjs
~~~

Chrome must be installed. The test uses loopback Vite, no live user data.


NI-A01 local run on release 142825f passed 113 tests with 34 optional tests skipped. Chrome verified invite handling, map mounting and removal with fixture responses.


## Member sessions

The API helper keeps access tokens in tab memory and sends them only on
protected calls. Browser verification, MFA, refresh and logout use the
Identity cookie protocol. Email OTP comes from Identity. No phone login.
For signup use the accepted version of the consent notice. The real consent
notice source still needs confirmation. An expired session returns to
sign-in. An offline sign-out cannot guarantee server revocation.

The local HTTPS test uses built web assets, Nandha's Fastify routes,
PostgreSQL, temporary test certificates and FakeOtpMailbox. No external
delivery or APISIX is involved. Use a disposable loopback PostgreSQL 16
database named circleup_identity. Set IDENTITY_DATABASE_URL for that database
and IDENTITY_DB_TEST=1 in this process. Install the Chrome driver as above.
Run pnpm build then node --import tsx tests/acceptance/identity-browser.mjs.
The test applies Identity migrations and creates synthetic data. Destroy
only the disposable instance when finished. Never use a shared database.

A deployed browser needs the exact trusted HTTPS origin. The normal HTTP
Vite proxy does not provide this. The Groups demo still uses Pavi's local
accounts. The inbox uses the public contract. It needs PR #3 plus resource
authorization for real integration, with fake responses for local testing.


NI-A03 verification on the local release-based worktree passed Chrome signup,
Secure HttpOnly cookie checks, refresh rotation and logout with the actual
Identity handlers and disposable PostgreSQL 16. The OTP mailbox and TLS
certificates were fixtures. The development test also passed Groups, Park,
and sign-out followed by a second user with no inherited invitation.

Admin policy reads require MFA and a matching scope. See [Scoped policies](../../learning/browser/03-policies.md).

Saves require a reason and loaded version. Reload after conflicts. Audit requires the shared audit endpoint.

After building and installing the Chrome test harness, run `node tests/acceptance/browser.mjs` from the root for intercepted web and admin flows. See [Acceptance](../../learning/browser/04-acceptance.md).

[Stage A regression matrix](../../tests/NI-STAGE-A.md)
