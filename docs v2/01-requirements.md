# CircleUp requirements and acceptance

The original problem statement remains the product scope. All of the features below are built; [status and next steps](13-status-and-next-steps.md) says what is still unproven. The stages show the original build order.

Stage A delivers email signup/login, age enforcement, link/email/phone invites, accept/decline, transfer/remove/leave, timed live location, pins, group album, thumbnails/downloads and admin changes to domain policies.

Stage B delivers exact equal/fixed/percentage expense splits, balances, debt simplification, confirmed settlement, web/mobile audio/video calls, ringing/mute/leave, events, RSVP, reminders, group announcements, scoped policies and full user/group/report moderation.

Added on 29 December 2026: text chat inside each circle, on web and mobile.

## Server-owned rules

Identity validates registration ages. Groups validates joining ages and min/max size. Location owns time-limited consent and feature switching. Media owns byte, format and storage limits. Calls owns duration and participants. All owners enforce their policies server-side and record scoped admin changes without a new release. Existing members keep membership after a size/age change; future joins use the current policy. A group below minimum is forming. Confirm the cohort with the sponsor before enrolling users.

## Evidence required

Invite/join visible under 2 seconds; location p95 under 3 seconds; calls connect under 5 seconds on typical networks; stable audio with at least 8 participants; exact ledger balances; 10 MB image shared under 5 seconds on a documented 4G profile; 5,000 concurrent users and 500 simultaneous calls. Record sample counts, network conditions and failed results. Measure both preview and full-file readiness for photos and confirm the acceptance endpoint with the sponsor.

Stage A records join/location/photo results and authorization, policy and concurrency tests. Stage B supplies full call, ledger and integrated load results, the threat/security report, deployed web/mobile/admin demo, dashboards, runbooks and measured restore drill with DevOps. A smaller load run stays partial evidence. Dates are fixed targets and every criterion is recorded Pass, Fail or Pending.
