# Rules

For team members and demo reviewers: each rule, its default and the service that checks it. Read from migrations and code on 27 December 2026; circle size and chat updated on 29 December. Defaults are development defaults, **not** approved sponsor limits.

## Admin-configurable rules

Scope order: organization, then region, then global. "Admin page" is the [policy editor](../apps/admin/features/policies/Editor.tsx).

| Rule | Default | Allowed values | Checked by | Admin page | Source |
| --- | --- | --- | --- | --- | --- |
| Registration age | 18 to 90 | Whole numbers, min at least 1 | Identity | Yes | [migration](../services/identity/migrations/001_identity_registration.sql), [policy](../services/identity/src/policies.ts) |
| Circle size | 2 to 20 (below 2 the circle is "forming") | Min at least 1 | Groups | Yes | [migration](../services/groups/migrations/014_min_size.sql), [policy](../services/groups/src/policies.ts) |
| Join age | 18 to 120 | 13 to 120 | Groups | Yes | [policy](../services/groups/src/policies.ts) |
| Chat on/off | On | On, off; organization overrides region, which overrides global | Groups | Yes | [migration](../services/groups/migrations/017_chat_policy.sql), [policy](../services/groups/src/chat-policy.ts) |
| Photos on/off | **Off** (the local launcher turns it on) | On, off | Media | Yes | [migration](../services/media/migrations/002-policies.sql), [launcher](../scripts/local/app.mts) |
| Image size limit | 10,000,000 bytes | Above 0 (the API also caps a request at 12 MiB) | Media | Yes | [migration](../services/media/migrations/002-policies.sql), [objects](../services/media/src/objects.ts) |
| Storage per circle | 100,000,000 bytes | Above 0 | Media | Yes | [migration](../services/media/migrations/002-policies.sql) |
| Location on/off | On | On, off | Location | Yes | [migration](../services/location/migrations/001_location.sql) |
| Longest live share | 900 seconds | 60 to 28,800 | Location | Yes | [migration](../services/location/migrations/001_location.sql), [routes](../services/location/src/routes.ts) |
| Pin lifetime | 86,400 seconds | Up to 2,147,483,647 | Location | Yes | same |
| Expenses on/off | On | On, off | Expenses | Yes | [migration](../services/expenses/migrations/001_expenses.sql) |
| New events on/off | On | On, off | Events | Yes | [migration](../services/events/migrations/003_announce.sql), [policy](../services/events/src/policies.ts) |
| Calls on/off | On | On, off | Calls | Yes | [migration](../services/calls/migrations/002_policy.sql) |
| People per call | 8 | 1 to 100 | Calls | Yes | [policy](../services/calls/src/policies.ts) |
| Call length | 3,600 seconds | 1 to 86,400 | Calls | Yes | [policy](../services/calls/src/policies.ts) |

**Teens:** with the defaults, nobody under 18 can register or join a circle. An admin must lower both the registration age and the join age. The [teen journey test](../tests/a05-complete.test.ts) does this.

## Fixed rules (changing them needs a code change)

| Rule | Value | Checked by | Source |
| --- | --- | --- | --- |
| Sign-in code | 6 digits, 5 minutes, 5 tries, 60 seconds between sends | Identity | [otp-rules](../services/identity/src/otp-rules.ts) |
| Access token / refresh session | 15 minutes / 30 days | Identity | [tokens](../services/identity/src/sessions/tokens.ts), [service](../services/identity/src/sessions/service.ts) |
| Admin sign-in | Authenticator code (MFA); elevation lasts 5 minutes | Identity, then each admin API | [admin](../services/identity/src/admin.ts), [test](../tests/a06-admin.test.ts) |
| Adult age | 18 (under 18 needs a parent) | Identity | [guardian rules](../services/identity/src/guardians/rules.ts) |
| Parent notice lock | A current approved guardian may keep a linked under-18 member's email and push preferences on. Each guardian owns a separate lock; a teen can still mute circles. | Notifications, checked against Identity on every lock decision | [migration 009](../services/notifications/migrations/009_parent_notification_locks.sql), [lock enforcement](../services/notifications/src/parent-locks.ts), [routes](../services/notifications/src/writes.ts) |
| Parent request | Lasts 7 days; at most 2 open, 5 per day | Identity | [service](../services/identity/src/guardians/service.ts) |
| Parent handover | Only the current parent of an approved link can ask another adult to take it over. The teen or that parent can cancel while it waits. Accepting swaps the links and records both consents at once, so the teen stays signed in; declining changes nothing. It counts toward the 5 per day, not the 2 open. | Identity | [service](../services/identity/src/guardians/service.ts), [test](../tests/identity-guardians-db.test.ts) |
| Account deletion | 7 day wait, can be cancelled | Identity | [deletions](../services/identity/src/deletions.ts) |
| Circle invitation | Lasts 24 hours | Groups | [migration](../services/groups/migrations/002_invites.sql) |
| Parent approval to join | Lasts 7 days | Groups | [migration](../services/groups/migrations/006_join_approvals.sql) |
| Remove a member | Circle owner only; owner cannot just leave | Groups | [actions](../services/groups/src/actions.ts) |
| Chat message | 1 to 2,000 characters; 20 per person per minute; effective policy must enable chat | Groups | [messages](../services/groups/src/messages.ts), [policy](../services/groups/src/chat-policy.ts) |
| Delete a chat message | The sender or the circle owner | Groups | [messages](../services/groups/src/messages.ts) |
| Class location share | 3,600 seconds | Location | [classes](../services/location/src/classes.ts) |
| Arrival | Fix at most 60 s old, accuracy 50 m or better, distance plus accuracy within 100 m | Location | [arrival-alert](../services/location/src/arrival-alert.ts) |
| Ringing / absent from call | 60 seconds / 30 seconds | Calls | [calls](../services/calls/src/calls.ts) |
| Event announcements | 5 per circle per minute | Events | [repository](../services/events/src/repository.ts) |
| Edit or cancel an event | Organizer or circle owner; cancelling is final; at most one edit notice per event per minute | Events | [repository](../services/events/src/repository.ts) |
| Close a poll early | Creator or circle owner; results are final | Events | [poll-closing](../services/events/src/poll-closing.ts) |
| Expense edit or delete | Creator or circle owner; locked after a later settlement | Expenses | [repository](../services/expenses/src/repository.ts) |
| Settlement | Counts only after the receiver confirms | Expenses | [settlements](../services/expenses/src/settlements.ts) |
| Payment reminder | Once per 24 hours per pair | Expenses | [payment-reminders](../services/expenses/src/payment-reminders.ts) |
| Image pixels | At most 40 million; JPEG, PNG, WebP | Media | [image-processing](../services/media/src/image-processing.ts) |
| Reports | 20 per person per day; one open report per target | Admin | [reports](../services/admin/src/reports.ts) |
| Request rate | 100 per second per IP address (burst 100) | Gateway | [gateway setup](../scripts/gateway/setup.mjs) |
