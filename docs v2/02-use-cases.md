# Product journeys and policy ownership

## UC-01 Account

Request email OTP, verify and create an eligible account. Refresh rotates credentials and logout revokes them. Admin completes MFA. Verify a phone only when binding a phone invitation. Identity owns the age policy and signup decision.

## UC-02 Groups

Create a group, invite by link/email/phone, preview and accept or decline. Groups checks verified contact, expiry, local age bounds via Identity and atomic capacity. Transfer before owner departure. Removal triggers membership.changed and loss of active access.

## UC-03 Location

Member grants permission and starts a timed share. Location checks its own policy and current membership. A sequence protects the latest Valkey point. Stop, expiry, feature disable and membership loss prevent later updates. Peers read snapshots and receive authorized WSS updates. Pins expire independently.

## UC-04 Photos

Media reserves quota atomically under its local policy, receives bounded bytes through APISIX and queues processing. Worker validates content, strips metadata and writes variants. Only authorized group members list and download approved images. Rejected or abandoned uploads release reservations.

## UC-05 Expenses

Members create equal/fixed/percentage splits with repeat-safe keys. Minor-unit allocations sum to the total. Suggested settlements preserve net balances. Recipient confirmation changes the ledger once. Expenses owns financial invariants.

## UC-06 Calls

Caller starts the group room and rings members. Calls applies local cap, availability and duration. A short-lived join grant connects the media SDK. Participant can mute/leave; removal and expiry end access. HTTPS signaling passes through APISIX and encrypted media uses SFU/TURN.

## UC-07 Events

Create time/place, RSVP yes/no/maybe and claim durable reminders. Delivery retries deduplicate per occurrence and recipient. An event call invokes StartEventCall with an idempotency key. Event creation can succeed while a later call request fails visibly. The organizer or circle owner can edit an event or cancel it. A stale edit is refused, answers are kept, reminders follow the new time, and other members get one inbox notice.

## UC-08 Administration

The separate admin UI shows domain panels. A scoped MFA admin edits the policy of Identity, Groups, Location, Media, Expenses, Events or Calls through its owning endpoint. Each owner validates range/version and records audit and policy.changed. Admins also manage users, circles, reports, teachers, places, regions and organizations.

## UC-09 Live delivery

HTTPS issues a single-use ticket, WSS upgrades through APISIX, and the first authenticate frame consumes the ticket within five seconds. Authorize each subscribe and replay. Client messages authenticate, subscribe and unsubscribe carry ticket or groupId/cursor. Server messages event, resync_required and error include identifiers and coded failures. Reconnect reloads snapshots if history expired. Notifications deduplicates email/push independently.

## UC-10 Chat

An active member opens a circle, reads the newest 50 messages and loads older ones. Sending uses an idempotency key, so a retry does not post twice. Other members with the chat open see the message without a refresh. The sender or the circle owner can delete a message. A member who blocked someone does not see that person's messages. Someone who has left the circle, or was never in it, gets 404.
