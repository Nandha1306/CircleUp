# Verified-contact proposal for Groups

Status: implementation proposal prepared by Identity; Pavi's agreement is pending. This file is not a claim of consumer approval or a new public endpoint.

## Implemented boundary

After successful OTP verification and account persistence, the synchronous session response factory receives:

```ts
interface VerifiedAccount {
  id: string;
  email: string;
  emailVerified: true;
}
```

emailVerified is true only after the challenge succeeds. DOB, consent details and calculated age are not forwarded. Email keys trim surrounding whitespace and lowercase the DNS domain, preserving local-part case. Groups must use the same agreed comparison rule when binding email invitations.

## Implemented NA-A02 token mapping; consumer agreement pending

The configured local session issuer maps id to JWT sub, email to email, and emailVerified to email_verified=true. sid identifies the login family. Tokens use configured ES256 keys, issuer/audience and key ID, with typ at+jwt. Groups must validate these, expiry and active-session/revocation policy before trusting the fields. Never trust caller-supplied identity headers. The old unsigned demo token is rejected by the new verifier. This implementation does not itself wire Groups REST authentication or record Pavi's agreement.

Phone claims must not be populated from unverified profile input. Phone verification is separate work. Groups owns join-age policy and requests only the eligibility decision through CheckJoinEligibility; it must not fetch DOB directly or query Identity's database.

## Review with Pavi

Confirm claim names, token audience/issuer and revocation handling during NA-A02. Confirm email comparison and invitation-recipient binding. Confirm how an email change invalidates old contact claims. Record approval and any contract changes in the feature PR/tracker. Until then, contact compatibility remains pending; no message to Pavi has been sent automatically.
