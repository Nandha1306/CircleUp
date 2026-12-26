# Threats

For team members and demo reviewers: what could go wrong, how we stop it, and what is still open. From code and tests on 27 December 2026. This is not a penetration test, and the tests listed were not run for this document. Some need a database or broker.

| What could go wrong | How we stop it | Test | Still open |
| --- | --- | --- | --- |
| Someone guesses a sign-in code | 6 digits, 5 tries, 5 minutes, 60 s resend wait; only a digest is stored | [otp](../tests/identity-otp.test.ts) | No stricter per-IP limit on code requests than the gateway's 100 per second |
| A stolen token keeps working | 15 minute access token; rotating refresh token with replay revocation; services check the session with Identity | [sessions](../tests/identity-sessions-db.test.ts), [revocation](../tests/a06-revocation.test.ts) | Anyone holding a live token can use it until logout or expiry |
| A member reads another circle's data | Each service checks current membership | [calls](../tests/calls-db.test.ts), [media](../tests/media-album-db.test.ts) | - |
| A removed member keeps live access | Membership rechecked; live views and calls are cleared | [revocation](../tests/a06-revocation.test.ts), [calls](../tests/calls-db.test.ts) | Calls remove people by periodic sweep, not instantly |
| A fake admin changes rules | Separate admin token, MFA, per-domain and per-scope grants, audit rows | [a06-admin](../tests/a06-admin.test.ts) | - |
| Fixture admin credential (`Bearer local-1`) reaches production | Groups and Calls accept it only without a member key, and then only with `CIRCLEUP_LOCAL=1` outside production ([groups](../services/groups/src/routes.ts), [calls](../services/calls/src/routes.ts)) | No dedicated test found | A deployment must set `MEMBER_JWT_PUBLIC_KEY_FILE` and never set `CIRCLEUP_LOCAL` |
| A child is added without consent | Teen login is limited until a parent approves; joining needs a second approval; withdrawal signs out | [guardians](../tests/identity-guardians-db.test.ts), [journey](../tests/a05-complete.test.ts) | The parent is whoever controls the invited email; no identity proof. Date of birth is self-declared |
| Location seen without consent | Off by default, explicit start, bounded time, stop and logout remove it | [location](../tests/location.test.ts), [logout](../tests/member-session.test.ts) | If the stop request cannot reach the server, the share lasts until it expires |
| A harmful or oversized upload | Type and size checks, pixel limit, full re-encode, metadata removed | [worker](../tests/media-worker.test.ts) | No virus scan or content moderation |
| Abusive photo stays up | Uploader or circle owner can delete | [delete](../tests/media-delete-db.test.ts) | **Report and admin removal of photos: in progress** |
| Harassment by another member | Report, block, admin suspend user or disable circle | [reports](../tests/admin-reports-db.test.ts), [arrival](../tests/arrival-live.test.ts) | Block covers one-to-one calls and notices only: both people still see each other in shared circles, including location. Resolving a report removes nothing by itself |
| Report spam or fake targets | 20 per day, one open report per target, reporter hidden from admins' view | [reports](../tests/admin-reports-db.test.ts) | The service does not check that the reported ID exists or that the reporter can see it |
| Personal data kept after deletion | Seven-day wait, then each service erases and confirms | [deletion](../tests/account-deletion-db.test.ts), [erasure](../tests/account-erasure.test.ts) | Backups and provider copies not covered; retention rules not written |
| Secrets leak | Environment files and generated keys are not committed; only `.env.example` is tracked | - | Git history was not scanned for this document. Generated local gateway config contains private keys and must stay in the ignored folder |
| Data read on disk or lost | - | - | Encryption at rest, backups and monitoring: not verified (hosting owner) |
| Push or email leaks content | Muted and blocked checks before delivery; push only to known push services | [push](../tests/browser-push.test.ts) | Delivery through real providers in a deployment: not verified |
