# 08 · Delivery contracts and pending team decisions

[Task index](README.md) | [Previous · Identity closeout](07-identity-closeout.md)

This is the CU-096 decision register for the integration handoff. It separates existing code from proposals. It does not assign teammates new work, approve a provider or implement a new central Admin service.

## Current boundaries

| Question | Implemented / confirmed from source | Pending decision |
| --- | --- | --- |
| Admin port 8111 | Identity authenticates/elevates administrators; existing policy APIs execute in their domain owners | No new Admin backend is introduced by this increment. Agree ownership for unimplemented admin aggregation before adding a service |
| Organization, report/block, aggregate audit | Full real handlers are not established by core integration; mock screens are not evidence | Nandha coordinates an explicit owner and acceptance scope with the team. Coordination is not approval of final ownership |
| Email | Identity `OtpDelivery` uses guarded `FakeOtpMailbox` in the connected local runtime | SES/Floci is a proposal; provider selection, local compatibility and deployed delivery still need validation |
| Push | This increment adds no push provider | Expo Push versus FCM requires a team decision and device acceptance |
| OTP content | Identity generates plaintext temporarily for its trusted delivery adapter; lifecycle records retain a digest | A durable protected content store and authorized retrieval contract are not implemented |
| Invitation content | Groups owns invitation validity; Notifications uses an invitation reference | Token hashes cannot reconstruct the invitation link. Agree protected original-content retention before production delivery |
| Admin design | Current documented client baseline remains the reference | A separate approved admin Figma is not established here; confirm with the design owner |

## Existing Notifications input and output

[delivery.ts](../../services/notifications/src/delivery.ts) already separates a queued delivery reference from the letter sent to a provider:

```ts
export type Letter = {recipient:string; subject:string; text:string; expiresAt:number};
export type Mailer = {send(key:string, letter:Letter):Promise<void>};
```

`type` gives a name to a TypeScript shape. `Promise<void>` means the operation completes asynchronously without returning a value. A mailer receives private content; it must not put that content in logs or public responses. The existing resolver callback supplies a `Letter`; an interface alone does not implement secure retrieval.

```ts
export function providerKey(kind:Job['kind'], reference:string) {
  return 'circleup:' + kind + ':' + reference.toLowerCase();
}
```

`Job['kind']` selects the type of the `kind` property from `Job`. The stable key names the logical message across retries. It is a deduplication input, not an authorization credential. A provider may not honor such a key automatically; provider-specific duplicate handling must be verified before claiming exactly-once delivery.

## Proposed protected content contract — not implemented

Keep public/event envelopes limited to opaque delivery IDs. An opaque ID is a random reference that has no embedded OTP, address or invitation token; it is not sufficient permission to read content.

The proposed owner RPC accepts a delivery ID plus a request ID and returns the recipient, template kind, expiry and protected template values only to the Notifications workload. Authentication should reuse private mTLS infrastructure, with explicit authorization for Notifications' workload certificate identity. Trusting the same CA without checking the workload is insufficient. Do not add a public APISIX route or grant the end user content-retrieval permission.

Identity owns OTP content; Groups owns invitation content. Each owner must bind the delivery record to the corresponding valid challenge/invitation and check current expiry, replacement, consumption/revocation and recipient before returning it. An OTP digest and an invitation hash cannot recover their original secret values. Supporting retrieval therefore needs separately protected, short-lived original content; do not weaken validation storage into plaintext records.

For example: Identity commits challenge `C1` and delivery reference `D1`; Notifications receives only `D1`. The authorized resolver loads `D1` privately and sends the resulting letter with the existing stable provider key. A later replacement `C2` makes `D1` unavailable. The current code does not yet perform these steps durably; they are the proposed extension.

Before implementation, agree encrypted storage/key provisioning, atomic persistence with the owner outbox, maximum retention and deletion, retry behavior, provider ambiguity and private-RPC error codes. A retry may retrieve still-valid content more than once; consuming it on the first read can lose delivery after a crash. Provider acknowledgement also does not prove the user received or read a message. These are design inputs, not solved behavior.

## Acceptance needed before changing adapters

The future integration must demonstrate: an unauthorized same-CA caller is denied; expired/replaced/consumed/revoked content is unavailable; another delivery/account cannot be substituted; duplicate jobs do not create duplicate logical sends under the chosen provider contract; owner/consumer/provider restart and timeout behavior is explicit; logs, API errors, events and artifacts contain no plaintext secrets. Use synthetic values and isolated storage for verification.

Continue Notifications queue/frontend work behind its existing resolver and mailer seams. Replace the fake mailbox only after owners agree the protected-content lifecycle and provider configuration. No SES, Floci, Expo or FCM compatibility was tested in this increment.

Exercise: explain why `D1` must require workload authorization even if it is hard to guess. Interview question: why is consuming a delivery record on the first RPC read unsafe when the consumer can crash before sending?

[Next: Cross-domain policy and gateway closeout](09-policy-closeout.md)
