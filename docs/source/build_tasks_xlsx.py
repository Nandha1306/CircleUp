"""Builds 'CircleUp - Tasks.xlsx': MVP stories, the 12-week task list, progress summary, UI checks, security, Git workflow and palette."""
import sys
from pathlib import Path

from openpyxl import Workbook
from openpyxl.chart import BarChart, Reference
from openpyxl.comments import Comment
from openpyxl.formatting.rule import CellIsRule, FormulaRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation

from plan_data import NK, PV, MK, NV, COL, PLAN, MVP, FOCUS, SCREENS, UI_STATES, PALETTE, SECURITY_FEATURES, owner

OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("CircleUp - Tasks.xlsx")
PEOPLE = (NK, PV, MK, NV)
STATUSES = ["To do", "In progress", "In review", "Done", "Blocked"]
CHECKS = ["Not checked", "Pass", "Fail"]

F = "Arial"
HEAD_FILL = PatternFill("solid", fgColor="0F3D5E")
EDIT_FILL = PatternFill("solid", fgColor="FFF6CC")   # cells the team fills in
KIT_FILL = PatternFill("solid", fgColor="EAF2F9")
thin = Side(style="thin", color="D9E0E8")
BORDER = Border(bottom=thin, top=thin, left=thin, right=thin)
WRAP = Alignment(wrap_text=True, vertical="top")
CENTER = Alignment(horizontal="center", vertical="top", wrap_text=True)
GREEN = PatternFill("solid", fgColor="D8F0DF")
AMBER = PatternFill("solid", fgColor="FDEBC8")
BLUE = PatternFill("solid", fgColor="DCE8F7")
RED = PatternFill("solid", fgColor="F8D7DA")

wb = Workbook()


def header(ws, row, names, widths=None):
    for i, n in enumerate(names, 1):
        c = ws.cell(row=row, column=i, value=n)
        c.font = Font(name=F, bold=True, color="FFFFFF", size=10)
        c.fill = HEAD_FILL
        c.alignment = Alignment(wrap_text=True, vertical="center")
        c.border = BORDER
    if widths:
        for i, w in enumerate(widths, 1):
            ws.column_dimensions[get_column_letter(i)].width = w
    ws.row_dimensions[row].height = 30


def put(ws, row, col, value, bold=False, fill=None, align=WRAP, color=None, fmt=None, size=10):
    c = ws.cell(row=row, column=col, value=value)
    c.font = Font(name=F, bold=bold, color=color, size=size)
    c.alignment = align
    c.border = BORDER
    if fill:
        c.fill = fill
    if fmt:
        c.number_format = fmt
    return c


def title(ws, text, sub):
    ws["A1"] = text
    ws["A1"].font = Font(name=F, bold=True, size=14, color="0F3D5E")
    ws["A2"] = sub
    ws["A2"].font = Font(name=F, size=10, color="5B6675")


def status_rules(ws, rng):
    first = rng.split(":")[0]
    ws.conditional_formatting.add(rng, CellIsRule(operator="equal", formula=['"Done"'], fill=GREEN))
    ws.conditional_formatting.add(rng, CellIsRule(operator="equal", formula=['"In progress"'], fill=AMBER))
    ws.conditional_formatting.add(rng, CellIsRule(operator="equal", formula=['"In review"'], fill=BLUE))
    ws.conditional_formatting.add(rng, CellIsRule(operator="equal", formula=['"Blocked"'], fill=RED))


# ---------------------------------------------------------------- Read Me
ws = wb.active
ws.title = "Read Me"
title(ws, "CircleUp · Tasks and progress", "Plan of record for stories, owners and points. Goes with the MVP Plan and Work Split (v1.0) and the Architecture and Delivery Plan (v2.2).")
rows = [
    ("Sheet", "What it holds", "Who edits what"),
    ("MVP Stories", f"All {len(MVP)} Stage A stories (weeks 1-4) with owner, points, week, what to use meanwhile and when it is done", "Each owner updates the yellow columns: Status, Issue #, Branch, PR link, Merged on, Notes"),
    ("All Tasks", "Every task of the 12-week plan (Stages A, B, C). Stage A progress is calculated from the stories", "Owners set Status, Issue # and PR for Stage B and C tasks"),
    ("Summary", "Points done per person and per week, stories by status, tasks by stage", "Nothing: all formulas"),
    ("UI Checks", "Every screen of the product with the four states plus the shared palette", "Screen owner and Niviya (acceptance) set Pass or Fail"),
    ("Security", "Security features built in, with their stories (useful when presenting)", "Owners set Status"),
    ("Git Workflow", "How a story becomes an issue, a branch, a PR and a merge; naming and labels", "Reference"),
    ("Palette", "The color tokens every screen must use", "Reference; changes go through packages/ui-tokens"),
]
for r, row in enumerate(rows, 4):
    for c, v in enumerate(row, 1):
        put(ws, r, c, v, bold=(r == 4), fill=HEAD_FILL if r == 4 else None, color="FFFFFF" if r == 4 else None)
r = len(rows) + 5
put(ws, r, 1, "Legend", bold=True, align=WRAP)
put(ws, r + 1, 1, "Yellow cell", fill=EDIT_FILL)
put(ws, r + 1, 2, "Fill this in (use the drop-down where there is one)")
put(ws, r + 2, 1, "Blue cell", fill=KIT_FILL)
put(ws, r + 2, 2, "Week 1 kit story: others use it from Friday of week 1, so do it first")
put(ws, r + 3, 1, "Status values")
put(ws, r + 3, 2, " → ".join(STATUSES[:4]) + "; Blocked = waiting on something, with one line in Notes")
put(ws, r + 4, 1, "Points")
put(ws, r + 4, 2, "1, 2, 3 or 5; one point is about half a day of focused work")
r += 6
put(ws, r, 1, "Example of a filled row (MVP Stories, yellow columns)", bold=True)
ex = [("Status", "In review"), ("Issue #", "#14"), ("Branch", "feat/PV-A1.4-invites"), ("PR link", "https://github.com/<org>/circleup/pull/31"), ("Merged on", "(date, once merged)"), ("Notes", "Waiting for one approval")]
for i, (k, v) in enumerate(ex, r + 1):
    put(ws, i, 1, k)
    put(ws, i, 2, v, fill=EDIT_FILL)
r += len(ex) + 2
put(ws, r, 1, "Team focus", bold=True)
for i, n in enumerate(PEOPLE, r + 1):
    put(ws, i, 1, n, bold=True, color=COL[n].lstrip("#"))
    put(ws, i, 2, FOCUS[n])
ws.column_dimensions["A"].width = 30
ws.column_dimensions["B"].width = 80
ws.column_dimensions["C"].width = 60

# ---------------------------------------------------------------- MVP Stories
ms = wb.create_sheet("MVP Stories")
cols = ["ID", "Task", "Task name", "Story", "Owner", "Type", "Points", "Week", "Works against (until ready)", "Done when", "Security", "Status", "Issue #", "Branch", "PR link", "Merged on", "Notes"]
header(ms, 1, cols, [10, 8, 20, 60, 15, 10, 8, 7, 24, 40, 9, 13, 9, 26, 30, 12, 30])
task_name = {t[0]: t[1] for v in PLAN.values() for t in v}
kit_ids = {"NK-A5.1", "PV-A1.1", "PV-A2.1", "PV-A4.1", "MK-A3.1", "NV-A3.1", "NK-A1.2", "NK-A1.3", "NK-A2.1", "MK-A1.4", "NV-A2.1", "NV-A2.2", "PV-A2.4", "MK-A1.1"}
order = sorted(MVP, key=lambda s: (s[4], PEOPLE.index(owner(s[0])), s[0]))
for r, s in enumerate(order, 2):
    sid, story, typ, p, wk, uses, done, sec = s
    n = owner(sid)
    fill = KIT_FILL if sid in kit_ids else None
    put(ms, r, 1, sid, bold=True, color=COL[n].lstrip("#"), fill=fill)
    put(ms, r, 2, sid.split(".")[0])
    put(ms, r, 3, task_name[sid.split(".")[0]])
    put(ms, r, 4, story)
    put(ms, r, 5, n, color=COL[n].lstrip("#"))
    put(ms, r, 6, typ)
    put(ms, r, 7, p, align=CENTER)
    put(ms, r, 8, wk, align=CENTER, fmt='"W"0')
    put(ms, r, 9, uses)
    put(ms, r, 10, done)
    put(ms, r, 11, "Yes" if sec else "No", align=CENTER)
    put(ms, r, 12, "To do", fill=EDIT_FILL)
    put(ms, r, 13, None, fill=EDIT_FILL)
    put(ms, r, 14, f"feat/{sid}-", fill=EDIT_FILL)
    put(ms, r, 15, None, fill=EDIT_FILL)
    put(ms, r, 16, None, fill=EDIT_FILL, fmt="dd-mmm-yyyy")
    put(ms, r, 17, None, fill=EDIT_FILL)
last_ms = len(order) + 1
dv = DataValidation(type="list", formula1='"' + ",".join(STATUSES) + '"', allow_blank=False)
ms.add_data_validation(dv)
dv.add(f"L2:L{last_ms}")
status_rules(ms, f"L2:L{last_ms}")
ms.freeze_panes = "B2"
ms.auto_filter.ref = f"A1:Q{last_ms}"
ms["N1"].comment = Comment("Suggested branch prefix; add a short name, e.g. feat/PV-A1.4-invites", "CircleUp")
ms["H1"].comment = Comment("Week of the 4-week MVP (Stage A). Checkpoints: Fri W1 contract freeze, Fri W2 local integration, Wed W4 staging integration, Fri W4 MVP demo.", "CircleUp")

# ---------------------------------------------------------------- All Tasks
at = wb.create_sheet("All Tasks")
cols = ["ID", "Owner", "Stage", "Task", "Detail", "Start week", "End week", "Needs", "Done when", "MVP points", "MVP points done", "% done (MVP)", "Status", "Issue #", "PR link", "Notes"]
header(at, 1, cols, [8, 15, 7, 24, 60, 8, 8, 16, 32, 9, 10, 10, 13, 9, 28, 28])
r = 2
for n in PEOPLE:
    for t in PLAN[n]:
        stg = t[0].split("-")[1][0]
        put(at, r, 1, t[0], bold=True, color=COL[n].lstrip("#"))
        put(at, r, 2, n, color=COL[n].lstrip("#"))
        put(at, r, 3, stg, align=CENTER)
        put(at, r, 4, t[1])
        put(at, r, 5, t[2])
        put(at, r, 6, t[3], align=CENTER, fmt='"W"0')
        put(at, r, 7, t[4], align=CENTER, fmt='"W"0')
        put(at, r, 8, t[5])
        put(at, r, 9, t[6])
        put(at, r, 10, f'=IF(C{r}="A",SUMIF(\'MVP Stories\'!$B:$B,A{r},\'MVP Stories\'!$G:$G),"")', align=CENTER)
        put(at, r, 11, f'=IF(C{r}="A",SUMIFS(\'MVP Stories\'!$G:$G,\'MVP Stories\'!$B:$B,A{r},\'MVP Stories\'!$L:$L,"Done"),"")', align=CENTER)
        put(at, r, 12, f'=IF(C{r}="A",IF(J{r}=0,0,K{r}/J{r}),"")', align=CENTER, fmt="0%")
        if stg == "A":
            put(at, r, 13, f'=IF(L{r}=1,"Done",IF(COUNTIFS(\'MVP Stories\'!$B:$B,A{r},\'MVP Stories\'!$L:$L,"Blocked")>0,"Blocked",IF(COUNTIFS(\'MVP Stories\'!$B:$B,A{r},\'MVP Stories\'!$L:$L,"To do")=COUNTIF(\'MVP Stories\'!$B:$B,A{r}),"To do","In progress")))')
            put(at, r, 14, "see stories")
            put(at, r, 15, "see stories")
        else:
            put(at, r, 13, "To do", fill=EDIT_FILL)
            put(at, r, 14, None, fill=EDIT_FILL)
            put(at, r, 15, None, fill=EDIT_FILL)
        put(at, r, 16, None, fill=EDIT_FILL)
        r += 1
last_at = r - 1
dv2 = DataValidation(type="list", formula1='"' + ",".join(STATUSES) + '"', allow_blank=False)
at.add_data_validation(dv2)
for rr in range(2, last_at + 1):
    if at.cell(rr, 3).value != "A":
        dv2.add(f"M{rr}")
status_rules(at, f"M2:M{last_at}")
at.freeze_panes = "B2"
at.auto_filter.ref = f"A1:P{last_at}"
at["M1"].comment = Comment("Stage A status is calculated from the task's stories. Set Stage B and C status by hand.", "CircleUp")

# ---------------------------------------------------------------- Summary
sm = wb.create_sheet("Summary")
title(sm, "Progress summary", "All values are formulas over the MVP Stories and All Tasks sheets.")
heads = ["Person", "MVP stories", "Stories done", "MVP points", "Points done", "% points done", "In progress", "In review", "Blocked"]
header(sm, 4, heads, [18, 11, 11, 11, 11, 12, 11, 11, 11])
MSR = "'MVP Stories'!"
for i, n in enumerate(PEOPLE, 5):
    put(sm, i, 1, n, bold=True, color=COL[n].lstrip("#"))
    put(sm, i, 2, f'=COUNTIF({MSR}$E:$E,$A{i})', align=CENTER)
    put(sm, i, 3, f'=COUNTIFS({MSR}$E:$E,$A{i},{MSR}$L:$L,"Done")', align=CENTER)
    put(sm, i, 4, f'=SUMIF({MSR}$E:$E,$A{i},{MSR}$G:$G)', align=CENTER)
    put(sm, i, 5, f'=SUMIFS({MSR}$G:$G,{MSR}$E:$E,$A{i},{MSR}$L:$L,"Done")', align=CENTER)
    put(sm, i, 6, f'=IF(D{i}=0,0,E{i}/D{i})', align=CENTER, fmt="0%")
    for c, st in ((7, "In progress"), (8, "In review"), (9, "Blocked")):
        put(sm, i, c, f'=COUNTIFS({MSR}$E:$E,$A{i},{MSR}$L:$L,"{st}")', align=CENTER)
put(sm, 9, 1, "Team", bold=True)
for c in range(2, 10):
    L = get_column_letter(c)
    if c == 6:
        put(sm, 9, c, "=IF(D9=0,0,E9/D9)", bold=True, align=CENTER, fmt="0%")
    else:
        put(sm, 9, c, f"=SUM({L}5:{L}8)", bold=True, align=CENTER)

put(sm, 11, 1, "MVP points per week", bold=True, align=Alignment())
header(sm, 12, ["Person", "W1 planned", "W1 done", "W2 planned", "W2 done", "W3 planned", "W3 done", "W4 planned", "W4 done"])
for i, n in enumerate(PEOPLE, 13):
    put(sm, i, 1, n, bold=True, color=COL[n].lstrip("#"))
    for w in range(1, 5):
        put(sm, i, 2 * w, f'=SUMIFS({MSR}$G:$G,{MSR}$E:$E,$A{i},{MSR}$H:$H,{w})', align=CENTER)
        put(sm, i, 2 * w + 1, f'=SUMIFS({MSR}$G:$G,{MSR}$E:$E,$A{i},{MSR}$H:$H,{w},{MSR}$L:$L,"Done")', align=CENTER)
put(sm, 17, 1, "Team", bold=True)
for c in range(2, 10):
    L = get_column_letter(c)
    put(sm, 17, c, f"=SUM({L}13:{L}16)", bold=True, align=CENTER)

put(sm, 19, 1, "Tasks by stage (12-week plan)", bold=True, align=Alignment())
header(sm, 20, ["Person", "Stage A tasks", "A done", "Stage B tasks", "B done", "Stage C tasks", "C done", "All tasks", "All done"])
ATR = "'All Tasks'!"
for i, n in enumerate(PEOPLE, 21):
    put(sm, i, 1, n, bold=True, color=COL[n].lstrip("#"))
    for k, stg in enumerate("ABC"):
        put(sm, i, 2 + 2 * k, f'=COUNTIFS({ATR}$B:$B,$A{i},{ATR}$C:$C,"{stg}")', align=CENTER)
        put(sm, i, 3 + 2 * k, f'=COUNTIFS({ATR}$B:$B,$A{i},{ATR}$C:$C,"{stg}",{ATR}$M:$M,"Done")', align=CENTER)
    put(sm, i, 8, f"=B{i}+D{i}+F{i}", align=CENTER)
    put(sm, i, 9, f"=C{i}+E{i}+G{i}", align=CENTER)
put(sm, 25, 1, "Team", bold=True)
for c in range(2, 10):
    L = get_column_letter(c)
    put(sm, 25, c, f"=SUM({L}21:{L}24)", bold=True, align=CENTER)

ch = BarChart()
ch.type = "bar"
ch.style = 10
ch.title = "MVP points: planned and done"
ch.y_axis.title = "Points"
ch.add_data(Reference(sm, min_col=4, max_col=5, min_row=4, max_row=8), titles_from_data=True)
ch.set_categories(Reference(sm, min_col=1, min_row=5, max_row=8))
ch.height, ch.width = 7.5, 16
ch.roundedCorners = False
ch.legend.position = "b"
ch.legend.overlay = False
ch.title.overlay = False
ch.x_axis.delete = False
ch.y_axis.delete = False
sm.add_chart(ch, "K4")

# ---------------------------------------------------------------- UI Checks
ui = wb.create_sheet("UI Checks")
cols = ["Screen", "Platform", "Story / task", "Owner", "Stage"] + [s[0] for s in UI_STATES] + ["All passed", "Checked by", "Checked on", "Notes"]
header(ui, 1, cols, [40, 13, 12, 15, 7, 13, 13, 13, 15, 13, 11, 14, 12, 30])
for r, (scr, plat, sid, stg) in enumerate(SCREENS, 2):
    put(ui, r, 1, scr)
    put(ui, r, 2, plat)
    put(ui, r, 3, sid)
    put(ui, r, 4, f'=IFERROR(INDEX({MSR}$E:$E,MATCH(C{r},{MSR}$A:$A,0)),IFERROR(INDEX({ATR}$B:$B,MATCH(C{r},{ATR}$A:$A,0)),"?"))')
    put(ui, r, 5, stg, align=CENTER)
    for c in range(6, 11):
        put(ui, r, c, "Not checked", fill=EDIT_FILL, align=CENTER)
    put(ui, r, 11, f'=IF(COUNTIF(F{r}:J{r},"Pass")=5,"Yes",IF(COUNTIF(F{r}:J{r},"Fail")>0,"No","Pending"))', align=CENTER)
    put(ui, r, 12, None, fill=EDIT_FILL)
    put(ui, r, 13, None, fill=EDIT_FILL, fmt="dd-mmm-yyyy")
    put(ui, r, 14, None, fill=EDIT_FILL)
last_ui = len(SCREENS) + 1
dv3 = DataValidation(type="list", formula1='"' + ",".join(CHECKS) + '"', allow_blank=False)
ui.add_data_validation(dv3)
dv3.add(f"F2:J{last_ui}")
rng = f"F2:J{last_ui}"
ui.conditional_formatting.add(rng, CellIsRule(operator="equal", formula=['"Pass"'], fill=GREEN))
ui.conditional_formatting.add(rng, CellIsRule(operator="equal", formula=['"Fail"'], fill=RED))
ui.conditional_formatting.add(f"K2:K{last_ui}", CellIsRule(operator="equal", formula=['"Yes"'], fill=GREEN))
ui.conditional_formatting.add(f"K2:K{last_ui}", CellIsRule(operator="equal", formula=['"No"'], fill=RED))
for i, (name, what) in enumerate(UI_STATES, 6):
    ui.cell(1, i).comment = Comment(what, "CircleUp")
ui.freeze_panes = "B2"
ui.auto_filter.ref = f"A1:N{last_ui}"
r = last_ui + 2
put(ui, r, 1, "What each check means", bold=True)
for i, (name, what) in enumerate(UI_STATES, r + 1):
    put(ui, i, 1, name, bold=True)
    ui.merge_cells(start_row=i, start_column=2, end_row=i, end_column=10)
    put(ui, i, 2, what)
put(ui, r + 7, 1, "How to test", bold=True)
ui.merge_cells(start_row=r + 7, start_column=2, end_row=r + 7, end_column=10)
put(ui, r + 7, 2, "With data: seed script. Empty: a fresh account. App error: the mock server's error examples (409, 403, 422). Server down: stop the service in Compose or switch on airplane mode; the app must show the banner and recover by itself.")
ui.row_dimensions[r + 7].height = 42

# ---------------------------------------------------------------- Security
sc = wb.create_sheet("Security")
header(sc, 1, ["Security feature", "What it protects", "Stories / tasks", "Stage", "Status", "Notes"], [50, 55, 24, 7, 13, 30])
for r, (feat, why, where, stg) in enumerate(SECURITY_FEATURES, 2):
    put(sc, r, 1, feat, bold=True)
    put(sc, r, 2, why)
    put(sc, r, 3, where)
    put(sc, r, 4, stg, align=CENTER)
    put(sc, r, 5, "To do", fill=EDIT_FILL)
    put(sc, r, 6, None, fill=EDIT_FILL)
last_sc = len(SECURITY_FEATURES) + 1
dv4 = DataValidation(type="list", formula1='"' + ",".join(STATUSES) + '"', allow_blank=False)
sc.add_data_validation(dv4)
dv4.add(f"E2:E{last_sc}")
status_rules(sc, f"E2:E{last_sc}")
sc.freeze_panes = "A2"

# ---------------------------------------------------------------- Git Workflow
gw = wb.create_sheet("Git Workflow")
title(gw, "From story to merge", "Every task is split into stories; every story is an issue, a branch and a reviewed pull request.")
steps = [
    ("1. Story", "A row in MVP Stories (or a Stage B/C story added later): ID, title, owner, points, week, Done when."),
    ("2. Issue", "GitHub issue titled [ID] title, e.g. [PV-A1.4] Invites: link token. Body from the issue template with the acceptance criteria. Labels: stage:A, sp:1/2/3/5, type, security if marked. Assignee = owner. Write the issue number in the workbook."),
    ("3. Branch", "From main: feat/<ID>-<short-name> (or fix/, chore/, docs/). One story per branch."),
    ("4. Commits", "Conventional Commits, e.g. feat(group): hash invite tokens. No secrets (gitleaks blocks them)."),
    ("5. Pull request", "Title like the issue; body contains Closes #<issue>; checklist: tests, contracts updated, four screen states with screenshots, no new scanner findings. Set Status to In review and add the PR link in the workbook."),
    ("6. CI", "Required checks: lint, unit and integration tests, contract tests, issue-link check, Trivy, gitleaks, Semgrep. Only touched services are built."),
    ("7. Review", "One approval from someone else; CODEOWNERS adds the owner; libs/, contracts/ and deploy/ also need Nandha Kumar's review. Review within one working day."),
    ("8. Merge", "Squash merge into protected main; branch deleted; issue closes; card moves to Done. Set Status to Done and fill Merged on."),
    ("9. Deploy", "arm64 image with SBOM, signed with cosign, pushed to GHCR; from week 4 deployed to staging after the signature check, then a smoke test."),
]
header(gw, 4, ["Step", "Rule"], [18, 120])
for r, (a, b) in enumerate(steps, 5):
    put(gw, r, 1, a, bold=True)
    put(gw, r, 2, b)
r = len(steps) + 6
header(gw, r, ["Labels", "Meaning"])
labels = [("stage:A / stage:B / stage:C", "Which stage"), ("sp:1, sp:2, sp:3, sp:5", "Story points"), ("backend, web, mobile, platform, docs, test", "Type of work"),
          ("security", "Security story (counts toward the Security sheet)"), ("blocked", "Waiting on something; one line in the issue saying what"), ("help-wanted", "Anyone free may take it (used for week 1 kit stories)")]
for i, (a, b) in enumerate(labels, r + 1):
    put(gw, i, 1, a, bold=True)
    put(gw, i, 2, b)
r += len(labels) + 2
header(gw, r, ["Board column", "Card is here when"])
board = [("Backlog", "Issue raised"), ("Ready", "Accepted and week set"), ("In progress", "Branch exists"), ("In review", "PR open"), ("Done", "PR merged and issue closed")]
for i, (a, b) in enumerate(board, r + 1):
    put(gw, i, 1, a, bold=True)
    put(gw, i, 2, b)

# ---------------------------------------------------------------- Palette
pl = wb.create_sheet("Palette")
title(pl, "Color palette (packages/ui-tokens)", "Every screen on web, admin and mobile uses only these tokens. A lint rule rejects raw color values in feature folders.")
header(pl, 4, ["Swatch", "Token", "Hex", "Use"], [12, 18, 12, 50])
for r, (tok, hx, use) in enumerate(PALETTE, 5):
    put(pl, r, 1, None, fill=PatternFill("solid", fgColor=hx.lstrip("#")))
    put(pl, r, 2, tok, bold=True)
    put(pl, r, 3, hx)
    put(pl, r, 4, use)

for sh in wb.worksheets:
    sh.sheet_view.zoomScale = 100
wb.calculation.fullCalcOnLoad = True  # Excel and Sheets compute every formula on open
wb.save(OUT)
print("wrote", OUT)
