# 01. Estimated schedule and progress updates

[Previous: tracking index](README.md) | Next: no further lesson yet

Use the [full-app plan](../../docs%20v2/CircleUp%20-%20Full%20App%20Plan%20-%2018%20to%2027%20Dec%202026.xlsx). This is a planning change. It does not implement application features.

## Before and after

| Before | Current workbook |
| --- | --- |
| Earlier tasks incorrectly moved to 22 December | Original 18–21 December Stage A estimates restored; four separate integration tasks on 22 December |
| Historical and unfinished work mixed together | Remaining Work schedules only unfinished scope on 23–27 December |
| Actual-date fields with no reliable history | Estimated start/end only |
| Deferred stories missing from the task list | Explicit planned APP-US rows with proposed owners |
| Member views without dates | Ordered member tasks with linked estimated dates |

Nandha confirmed 27 December **2026**, correcting the initially typed 2028. On 21 December in Asia/Calcutta, tomorrow means 22 December.

## Read the schedule

Delivery Plan reserves 22 December for integrating the current Stage A candidate and finding gaps. Missing Media, admin, delivery or device behavior is not assumed complete that day. Feature APIs and contracts come before dependent screens. Most remaining feature work is allocated to 23–25 December, combined integration to 26 December, and regression/fixes/acceptance to 27 December.

Stage A Progress restores all 32 exact task estimates from `docs v2/source/stage-a-tasks.json`. Mapped CU rows use the earliest/latest estimates of their linked Stage A tasks. Earlier platform work without an exact CU-level date is explicitly labeled as a historical allocation, not a recovered actual date. No completion status changes merely because its original estimated end date is past. The whole application, including all 17 previously deferred stories, remains in scope.

The four application developers work in parallel. The per-day rows describe a target split, not measured daily effort. Previously deferred stories increase scope considerably. Full completion by the target date remains unverified until criteria, capacity, actual dependencies and regression results are established. Ishwarya's DevOps tasks remain on hold with blank dates. Provider/device/hosting gaps can block acceptance.

## Update one task

Tracker owns master task estimates and progress. Remaining Work owns future follow-up dates. It links the parent task's status from Tracker. An estimated date is a planned calendar date, not a statement that development actually happened then. Excel stores a date as a number and displays it with `dd-mmm-yyyy`, so dates can be sorted properly.

1. Find the stable Task ID in Tracker, such as `CU-020`.
2. Keep the original estimate for historical work. Update its status, remaining work and evidence in Tracker. Change follow-up start/end dates in Remaining Work.
3. Sort by Estimated start, then Estimated end; leave on-hold rows last.
4. Open the member sheet and Team Summary to check the change.

Member views retrieve the current master value by Task ID. For example, this excerpt from the Nandha view reads the task's estimated start:

```excel
=IF(INDEX(Tracker!$E$2:$E$136,MATCH($A12,Tracker!$A$2:$A$136,0))="","",INDEX(Tracker!$E$2:$E$136,MATCH($A12,Tracker!$A$2:$A$136,0)))
```

`MATCH(...,0)` finds the exact ID's position. `INDEX` reads column E at that position. `$A12` fixes the ID column while allowing the row to change. Dollar signs in `$E$2:$E$136` keep the lookup range fixed. The `IF` preserves an empty date for held tasks instead of displaying a date in 1900. The actual final row depends on the workbook's task count; extend every bounded range when adding records.

Member lists use the current ownership snapshot. Editing a task's text/date/status is followed automatically, including after sorting the master. Adding tasks or reassigning owners requires rebuilding member lists and extending count/lookup ranges. This limitation should be removed when task ownership changes frequently enough to justify a dynamic tracking tool.

## Interpret counts honestly

Implemented locally means recorded implementation evidence exists. Done means the full task criteria, integration and required review are accepted. Planned and Not evidenced remain pending. APP-US rows are planning placeholders, not implemented features. The master has 135 tasks: 114 CU tasks, 17 APP-US stories and four integration tasks. Stage A Progress and the 97 REM follow-up rows are separate schedules of that scope; adding them to master totals would count work twice.

Verification for this change reopened the saved workbook, checked original task/status preservation, date bounds/order, held DevOps dates and all owner totals. A temporary in-memory date change confirmed the corresponding member date recalculated. It was not saved. No application tests were rerun for this schedule update.

Exercise: move one estimated date in Tracker, check the matching member row, then restore it. Explain why reaching the estimated end date alone cannot make a task Done.


## Yellow MVP priority highlights

The full-app workbook marks task IDs/titles yellow for the original CU task inventory and four Stage A integration tasks. Coverage includes all 29 P0 and 12 P1 stories, their 66 direct CU mappings, and shared platform, UI, test, operational and deployment tasks (118 master tasks total). The 17 separately labelled APP-US full-app additions are excluded. Yellow indicates required scope, not completion; existing statuses, dates and evidence are unchanged. Owner and Remaining Work views carry the same scope highlights. Check Read Me for the legend. Verification compared every existing cell value/formula and checked every selected row for its yellow fill.
