"""Builds 'CircleUp - MVP Plan and Work Split' as HTML, printed to PDF by build.py."""
import sys
from collections import defaultdict
from pathlib import Path

from common import page, table, figure, svg, arrow, esc
from plan_data import NK, PV, MK, NV, COL, PLAN, MVP, FOCUS, FOCUS_DETAIL, SCREENS, UI_STATES, PALETTE, SECURITY_FEATURES, owner

OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("mvp.html")
T = table
VERSION = "1.0"
PEOPLE = (NK, PV, MK, NV)
INIT = {NK: "NK", PV: "PV", MK: "MK", NV: "NV"}
SOFT = {NK: "#e6eef5", PV: "#e3f2f0", MK: "#fbf0e0", NV: "#efeaf6"}

pts = defaultdict(lambda: defaultdict(int))
for s in MVP:
    pts[owner(s[0])][s[4]] += s[3]
TOTAL = sum(s[3] for s in MVP)


def who(n):
    return f'<b style="color:{COL[n]}">{n}</b>'


def obox(x, y, w, h, title, sub, n=None, dashed=False):
    fill, stroke = (SOFT[n], COL[n]) if n else ("#f4f4f6", "#8a94a3")
    da = ' stroke-dasharray="4 3"' if dashed else ""
    out = f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="5" fill="{fill}" stroke="{stroke}" stroke-width="1.3"{da}/>'
    lines = [l for l in sub.split("|") if l]
    ty = y + h / 2 - (13 + 11 * len(lines)) / 2 + 10
    out += f'<text x="{x + w / 2}" y="{ty}" text-anchor="middle" class="t">{esc(title)}</text>'
    for i, l in enumerate(lines):
        out += f'<text x="{x + w / 2}" y="{ty + 12 + 11 * i}" text-anchor="middle" class="s">{esc(l)}</text>'
    if n:
        out += f'<text x="{x + w - 4}" y="{y + 10}" text-anchor="end" style="font-size:8px;font-weight:700;fill:{COL[n]}">{INIT[n]}</text>'
    return out


# ---------------------------------------------------------------- diagrams
def d_flow():
    steps = [
        ("1. Sign up", "email code, date of birth,|country, consent", NK),
        ("2. Create a group", "group-service|rules: size, age", PV),
        ("3. Invite", "link, email or phone|email via Brevo", PV),
        ("4. Accept on the other app", "row lock, rules checked|joined in under 2 s", PV),
        ("5. Share live location", "location-service, realtime|p95 under 3 s; pins", PV),
        ("6. Share photos", "preview first, then original|10 MB in under 5 s", MK),
        ("7. Admin changes a rule", "rules-service, /v1/config|apps react, no release", NV),
    ]
    b = ""
    w, h, gx = 166, 58, 18
    pos = []
    for i, (t, s, n) in enumerate(steps):
        row, col = (0, i) if i < 4 else (1, 6 - i)
        x = 8 + col * (w + gx) if row == 0 else 8 + (col + 0.5) * (w + gx)
        y = 14 + row * 104
        pos.append((x, y))
        b += obox(x, y, w, h, t, s, n)
    for i in range(3):
        x, y = pos[i]
        b += arrow(x + w, y + h / 2, pos[i + 1][0], y + h / 2)
    x3, y3 = pos[3]
    x4, y4 = pos[4]
    b += f'<path d="M{x3 + w / 2},{y3 + h} V{y3 + h + 23} H{x4 + w / 2} V{y4 - 2}" class="ln" marker-end="url(#ah)"/>'
    for i in (4, 5):
        x, y = pos[i]
        b += arrow(x, y + h / 2, pos[i + 1][0] + w, y + h / 2)
    b += '<text x="375" y="200" text-anchor="middle" class="s">One person on web and one on an Android phone; owner initials in each box. Every step also passes through the ingress and identity token checks.</text>'
    return svg(750, 210, b)


def d_arch():
    b = ""
    b += obox(70, 8, 180, 40, "Web app (PWA)", "React, MapLibre", NV)
    b += obox(285, 8, 180, 40, "Android app", "React Native (Expo)", MK)
    b += obox(500, 8, 180, 40, "Admin portal", "React, Ant Design", NV)
    for x in (160, 375, 590):
        b += arrow(x, 48, x, 74)
    b += obox(40, 76, 670, 40, "Traefik ingress", "TLS, security headers, CORS allowlist, rate limits, WebSockets", NK)
    svcs = [("identity", "sign-in, tokens", NK), ("notification", "email (Brevo)", NK), ("rules", "rules, /v1/config", NV),
            ("group", "groups, invites", PV), ("realtime-gateway", "WebSockets", PV), ("location", "shares, pins", PV), ("media + worker", "photos", MK)]
    x0, sw, gap = 14, 98, 6
    for i, (t, s, n) in enumerate(svcs):
        x = x0 + i * (sw + gap)
        b += arrow(x + sw / 2, 116, x + sw / 2, 140)
        b += obox(x, 142, sw, 44, t, s, n)
        b += f'<line x1="{x + sw / 2}" y1="186" x2="{x + sw / 2}" y2="206" class="ln dash"/>'
    b += '<rect x="14" y="206" width="722" height="24" rx="5" class="b"/><text x="375" y="222" text-anchor="middle" class="t">NATS JetStream: events with an outbox; plain subjects for location points</text>'
    stores = [("PostgreSQL", "one database per service"), ("Valkey", "live points, deny-list, cache"), ("SeaweedFS", "photos (S3 API)")]
    for i, (t, s) in enumerate(stores):
        b += obox(14 + i * 150, 248, 140, 40, t, s)
    b += obox(470, 248, 128, 40, "Brevo SMTP", "OTP, invites", None, dashed=False)
    b += obox(608, 248, 128, 40, "OpenFreeMap", "map tiles", None)
    b += '<text x="375" y="306" text-anchor="middle" class="s">All on one Oracle Always Free VM with k3s (staging) from week 4; Docker Compose on laptops from week 1. No paid service.</text>'
    return svg(750, 314, b)


def d_git():
    b = ""
    top = [("Story", "row in the workbook|points, owner, week"), ("Issue", "GitHub issue|[ID] title, labels"), ("Branch", "feat/PV-A1.4-invites"),
           ("Commits", "Conventional Commits|feat(group): ..."), ("Pull request", "Closes #n|checklist filled")]
    bottom = [("CI checks", "lint, tests, contracts|Trivy, gitleaks, Semgrep"), ("Review", "1 approval|CODEOWNERS"), ("Squash merge", "into main|issue closes itself"),
              ("Signed image", "arm64 to GHCR|SBOM + cosign"), ("Staging", "deploy and smoke test|from week 4")]
    w, h, gx = 128, 46, 22
    for i, (t, s) in enumerate(top):
        x = 8 + i * (w + gx)
        b += f'<rect x="{x}" y="10" width="{w}" height="{h}" rx="5" class="a"/>'
        b += f'<text x="{x + w / 2}" y="28" text-anchor="middle" class="t">{esc(t)}</text>'
        for k, l in enumerate(s.split("|")):
            b += f'<text x="{x + w / 2}" y="{41 + 10 * k}" text-anchor="middle" class="s">{esc(l)}</text>'
        if i < 4:
            b += arrow(x + w, 33, x + w + gx, 33)
    for i, (t, s) in enumerate(bottom):
        x = 8 + (4 - i) * (w + gx)
        b += f'<rect x="{x}" y="96" width="{w}" height="{h}" rx="5" class="b"/>'
        b += f'<text x="{x + w / 2}" y="114" text-anchor="middle" class="t">{esc(t)}</text>'
        for k, l in enumerate(s.split("|")):
            b += f'<text x="{x + w / 2}" y="{127 + 10 * k}" text-anchor="middle" class="s">{esc(l)}</text>'
        if i < 4:
            b += arrow(x, 119, x - gx, 119)
    xr = 8 + 4 * (w + gx) + w / 2
    b += arrow(xr, 56, xr, 94)
    xc = 8 + 3 * (w + gx) + w / 2  # Commits sits above Review
    b += f'<line x1="{xc}" y1="96" x2="{xc}" y2="58" class="ln dash" marker-end="url(#ah)"/>'
    b += f'<text x="{xc - 6}" y="80" text-anchor="end" class="lbl">changes requested: more commits</text>'
    cols = ["Backlog", "Ready", "In progress", "In review", "Done"]
    for i, c in enumerate(cols):
        x = 8 + i * (w + gx)
        b += f'<rect x="{x}" y="164" width="{w}" height="22" rx="11" fill="#f1f4f8" stroke="#9aa6b5"/>'
        b += f'<text x="{x + w / 2}" y="179" text-anchor="middle" class="s" style="font-weight:600">{c}</text>'
        if i < 4:
            b += arrow(x + w, 175, x + w + gx, 175)
    b += '<text x="375" y="204" text-anchor="middle" class="s">GitHub Projects board: a story moves right as its issue, branch, PR and merge happen. The workbook status column mirrors it.</text>'
    return svg(750, 212, b)


# ---------------------------------------------------------------- content
toc = ["The MVP in one page", "MVP product flow", "MVP architecture", "Who does what", "Working without waiting", "Week-by-week board",
       "Stories per person", "Git workflow and CI/CD", "Screens: one palette, four states", "Security features in the MVP", "Done, exit and demo"]
cover = f"""
<div class="cover"><div>
 <div class="band">
  <div class="eyebrow">New Joinee 2027 · MVP plan</div>
  <div class="title">CircleUp MVP</div>
  <div class="subtitle">Stage A in four weeks: what we build, who builds it, and how four people work in parallel without waiting on each other</div>
 </div>
 <table class="meta">
  <tr><td>Document</td><td>MVP Plan and Work Split, version {VERSION}</td></tr>
  <tr><td>Date</td><td>11 December 2026</td></tr>
  <tr><td>Team</td><td>Nandha Kumar · Pavitra · Mohan Kumar · Niviya</td></tr>
  <tr><td>Goes with</td><td>Microservices Architecture and Delivery Plan v2.2 · CircleUp - Tasks.xlsx · CircleUp - Flows.html</td></tr>
  <tr><td>Size</td><td>4 weeks · 7 services · {len(MVP)} stories · {TOTAL} story points · ₹0 running cost</td></tr>
 </table>
 <div class="toc">{"".join(f"<div><b>{i + 1}</b>{t}</div>" for i, t in enumerate(toc))}</div>
</div>
<p class="muted small">Story IDs (for example PV-A1.4 = Pavitra, Stage A, task 1, story 4) are used for GitHub issues, branches and the task workbook.</p>
</div>
"""

s1 = """<h1 class="section">1. The MVP in one page</h1>
<p>The MVP is Stage A of the architecture plan: the base of the whole product, built properly and running on the free staging VM by the end of week 4. Every later feature plugs into it.</p>
""" + T(["Area", "In the MVP (weeks 1-4)", "Later (Stage B, weeks 5-9)"], [
    ["<b>Sign-in</b>", "Email code sign-up and login, date of birth and age rule, country, consent notice, sessions; admin login with TOTP", "Organizations, privacy rights (export, deletion), SMS if approved"],
    ["<b>Groups</b>", "Create, invite by link, email or phone, accept, decline, remove, leave, transfer ownership; size and age rules", "Reports on groups"],
    ["<b>Admin rules</b>", "Platform rules for every key; edit with validation and history; changes reach apps in seconds", "Region and organization rules, impact preview, scheduled changes"],
    ["<b>Location</b>", "Live share with a time limit, stop, map, one-time pins, Android background sharing", "Realtime hardening"],
    ["<b>Photos</b>", "Preview-first upload, album, thumbnails, download, size and storage limits", "Custom albums, delete"],
    ["<b>Platform</b>", "Template, shared library, CI with scans and signed images, ingress with security headers, free staging VM, backups, threat model draft", "Observability, all services on staging"],
    ["<b>Not in the MVP</b>", "Expenses, calls, events, push notifications, full admin portal", "All of these"],
], widths=["13%", "52%", "35%"]) + """
<div class="box"><b class="t">MVP exit (Friday of week 4, on the free staging VM)</b>One person on an Android phone and one on web sign up, create a group, invite and join, share live location and photos. The admin lowers the maximum group size (the next invite is refused) and switches location off (live shares stop and the button disappears), with no release.</div>
<div class="grid2">
<div class="box info"><b class="t">Rule 1: nobody waits</b>Each person owns whole services. Anything owned by someone else is used through its contract and a mock until the real thing is ready (section 5).</div>
<div class="box info"><b class="t">Rule 2: every story is an issue, a branch, a PR</b>Stories live in the workbook and as GitHub issues; each PR closes its issue and is reviewed before merge (section 8).</div>
</div>
"""

s2 = """<h1 class="section">2. MVP product flow</h1>
<p>The demo path, step by step, with the service and owner behind each step. The interactive <i>CircleUp - Flows.html</i> page shows every flow with every component.</p>
""" + figure(d_flow(), "Figure 1. The MVP flow from sign-up to an admin rule change.") + T(
    ["Step", "What the user sees", "What happens behind it", "Target"], [
        ["1", "Enter email, get a code, enter date of birth and country, accept the notice", "identity-service checks the code and the age rule, issues tokens; notification-service sends the email", "Same reply whether or not the email has an account"],
        ["2", "Name the group", "group-service creates it; the creator is the owner", "–"],
        ["3", "Share a link or enter an email or phone", "A hashed invite token; email through Brevo; the inviter always sees \"Invite sent\"", "No account probing"],
        ["4", "Tap Accept on the other device", "Row lock, size and age rules; group.member_joined through the outbox; the gateway pushes it to members", "Visible in under 2 s (N-01)"],
        ["5", "Share for 15 minutes; a banner and a Stop button; the map follows", "Points through NATS to location-service, Valkey with a time-to-live, out through the gateway", "p95 under 3 s (N-02)"],
        ["6", "Pick photos; they appear for others almost at once", "Preview uploaded first, original straight to SeaweedFS, worker checks and makes thumbnails", "10 MB shared in under 5 s (N-06)"],
        ["7", "Admin edits a rule; apps change on their own", "rules-service validates, audits, publishes rules.changed; services drop their cache; apps refetch config", "Under 5 s, no release (R-07)"],
    ], widths=["5%", "30%", "45%", "20%"])

s3 = """<h1 class="section">3. MVP architecture</h1>
<p>Seven services, one ingress, one event bus and three data stores. Box colors show the owner. The full design for all eleven services is in the architecture plan.</p>
""" + figure(d_arch(), "Figure 2. What runs in the MVP. Initials in each box show the owner.") + T(
    ["Service", "Owner", "Does", "Talks to"], [
        ["identity-service", who(NK), "Email-code sign-in, tokens (RS256, JWKS), age rule, consent, admin TOTP, suspend and sign-out", "Publishes user.*, session.revoked, auth.otp_requested"],
        ["notification-service", who(NK), "Sends OTP and invite emails through Brevo (Mailpit on laptops)", "Consumes auth.otp_requested, group.member_invited"],
        ["rules-service", who(NV), "Rules catalog, values, validation, history, /v1/config", "Publishes rules.changed; every service reads rules through the SDK"],
        ["group-service", who(PV), "Groups, invites, membership, ownership, size and age rules", "Publishes group.*; membership API"],
        ["realtime-gateway", who(PV), "WebSockets with tickets, per-group order, replay after reconnect", "Consumes group, location, photo and rules events"],
        ["location-service", who(PV), "Live shares, points, pins, stop and expiry", "loc.ingest / loc.updated subjects; location.* events"],
        ["media-service + worker", who(MK), "Uploads, quota, album, thumbnails, signed downloads, image checks", "Publishes photo.*; SeaweedFS"],
    ], widths=["19%", "14%", "40%", "27%"])

s4 = """<h1 class="section">4. Who does what</h1>
<p>Each person has a focus area and owns whole services end to end: the API, the database, the events, the tests, and the screens on web and mobile. Shells and sign-in screens sit with the people who own each app.</p>
"""
for n in PEOPLE:
    tasks = [t for t in PLAN[n] if "-A" in t[0]]
    wk = " · ".join(f"W{w}: {pts[n][w]}" for w in (1, 2, 3, 4))
    s4 += f'<div class="box" style="border-color:{COL[n]};background:{SOFT[n]}"><b class="t" style="color:{COL[n]}">{n} · {FOCUS[n]}</b>{FOCUS_DETAIL[n]}.<br><span class="small"><b>Tasks:</b> ' + "; ".join(f"{t[0]} {esc(t[1])}" for t in tasks) + f'<br><b>Story points per week:</b> {wk} · total {sum(pts[n].values())}</span></div>'
s4 += """<p class="small muted">A point is about half a day of focused work. Weeks 1 and 2 carry the shared kit, so they look full for the people who build it; anyone who finishes early takes a story labeled <code>help-wanted</code> from the board.</p>"""

kit = [
    ("Contracts for every MVP service (OpenAPI + event schemas)", "Each service owner (the .1 story)", "Everyone", "NK-A5.1, PV-A1.1, PV-A2.1, PV-A4.1, MK-A3.1, NV-A3.1"),
    ("Service template and circleup-common with test tokens", who(NK), "Every backend story", "NK-A1.2, NK-A1.3"),
    ("Local stack in one command", who(NK), "Everyone", "NK-A2.1"),
    ("Generated API clients, mock servers, fake-event publisher", who(MK), "Every screen and every event consumer", "MK-A1.4"),
    ("Color palette tokens and web shell", who(NV), "Every web and admin screen", "NV-A2.1, NV-A2.2"),
    ("Rules SDK interface with a defaults file", who(NV), "identity, group, location, media", "NV-A3.1"),
    ("packages/realtime client", who(PV), "Web and mobile screens with live updates", "PV-A2.4"),
    ("Mobile shell", who(MK), "Every mobile screen (from week 2)", "MK-A1.1"),
]
standins = [
    ("Real sign-in (identity-service)", "Test tokens from circleup-common signed with the test key", "Real tokens in week 3-4; the token check does not change"),
    ("Another service's API", "Its Prism mock server, generated from the frozen contract", "Point the client at the real service on the integration day"),
    ("Another service's events", "Fake-event publisher sending schema-valid events into NATS", "Real events arrive; consumers already match the schema"),
    ("rules-service", "Rules SDK reading rules.defaults.yaml", "SDK switches to rules-service when it answers"),
    ("Email delivery", "Mailpit on every laptop", "Brevo on staging"),
    ("The staging VM", "Docker Compose locally", "Same images on k3s from week 4"),
]
s5 = """<h1 class="section">5. Working without waiting</h1>
<p>Dependencies between people are removed in three ways: a <b>week 1 kit</b> that everyone gets by Friday of week 1, <b>contracts and mocks</b> for anything another person is still building, and three fixed <b>integration checkpoints</b> where mocks are swapped for real services. After week 1, no story waits for another person's story.</p>
<h3>5.1 The week 1 kit (ready by Friday, week 1)</h3>""" + T(["Item", "Built by", "Used by", "Stories"], [list(r) for r in kit], widths=["38%", "17%", "25%", "20%"]) + """
<h3>5.2 Until it is ready, use this</h3>""" + T(["You need", "Use meanwhile", "Switch-over"], [list(r) for r in standins], widths=["24%", "42%", "34%"]) + """
<h3>5.3 Checkpoints</h3>""" + T(["When", "Checkpoint", "What must work"], [
    ["Friday, week 1", "Contract freeze", "Every MVP service's OpenAPI and event schemas merged; mocks generated; shells and palette ready. After this, contract changes are additive only."],
    ["Friday, week 2", "Local integration", "Mocks swapped for the real services in Docker Compose: groups, invites, rules, photo upload, realtime with test tokens."],
    ["Wednesday, week 4", "Staging integration", "Every MVP service on the free staging VM with real sign-in and email; the MVP flow end to end."],
    ["Friday, week 4", "MVP demo", "The exit demo in section 1, on staging, with the Android APK and the web app."],
], widths=["16%", "18%", "66%"]) + """
<div class="box warn"><b class="t">If something still blocks you</b>Add the <code>blocked</code> label to the issue with one line on what is missing, tell the owner at stand-up, and start your next story. A contract that turns out wrong is fixed by a PR to <code>contracts/</code> reviewed by every consumer; nobody changes another person's service to unblock themselves.</div>
"""

s6 = """<h1 style="margin-top:22px">6. Week-by-week board</h1>
<p>Story IDs with points. Bold IDs are part of the week 1 kit. The same rows are in the <i>MVP Stories</i> sheet of the workbook, where status, issue number and PR link are tracked.</p>
"""
def short(t, n=32):
    t = t.split(":")[0].rstrip(";,. ")
    if len(t) <= n:
        return t
    cut = t[:n].rsplit(" ", 1)[0].rstrip(";,. ")
    return cut + "…"


kit_ids = {"NK-A5.1", "PV-A1.1", "PV-A2.1", "PV-A4.1", "MK-A3.1", "NV-A3.1", "NK-A1.2", "NK-A1.3", "NK-A2.1", "MK-A1.4", "NV-A2.1", "NV-A2.2", "PV-A2.4", "MK-A1.1"}
rows = []
for w in (1, 2, 3, 4):
    cells = [f"<b>W{w}</b>"]
    for n in PEOPLE:
        items = [s for s in MVP if owner(s[0]) == n and s[4] == w]
        cells.append("<br>".join((f"<b>{s[0]}</b>" if s[0] in kit_ids else s[0]) + f" {esc(short(s[1]))} ({s[3]})" for s in items) + f'<br><span class="muted">{pts[n][w]} pts</span>')
    rows.append(cells)
s6 += T(["Week"] + [f'<span style="color:#fff">{n}</span>' for n in PEOPLE], rows, widths=["6%", "23.5%", "23.5%", "23.5%", "23.5%"])

s7 = """<h1 class="section">7. Stories per person</h1><p><span class="tag">SEC</span> marks a security story. "Works against" says what to use from others until it is ready.</p>"""
for n in PEOPLE:
    s7 += f'<h2 style="color:{COL[n]}">{n} · {FOCUS[n]}</h2>'
    rows = []
    for s in sorted([s for s in MVP if owner(s[0]) == n], key=lambda s: (s[4], s[0])):
        sec = ' <span class="tag">SEC</span>' if s[7] else ""
        rows.append([f'<td class="id" style="color:{COL[n]}">{s[0]}</td>', esc(s[1]) + sec, s[2], str(s[3]), f"W{s[4]}", esc(s[5]), esc(s[6])])
    s7 += T(["ID", "Story", "Type", "Pts", "Wk", "Works against", "Done when"], rows, widths=["8%", "38%", "8%", "4%", "4%", "14%", "24%"])

s8 = """<h1 class="section">8. Git workflow and CI/CD</h1>
<p>Every task is split into stories. Every story is raised as a GitHub issue, built on its own branch, opened as a pull request linked to the issue, reviewed, and merged. Merging closes the issue and moves the card to Done.</p>
""" + figure(d_git(), "Figure 3. From story to staging.") + T(["Step", "Rule"], [
    ["1. Story", "One row in the workbook's MVP Stories sheet: ID, title, owner, points, week, acceptance (\"Done when\"). The workbook is the plan of record."],
    ["2. Issue", "Title <code>[PV-A1.4] Invites: link token, ...</code>; body from the issue template with the acceptance criteria; labels <code>stage:A</code>, <code>sp:5</code>, type (<code>backend</code>, <code>web</code>, <code>mobile</code>, <code>platform</code>, <code>docs</code>, <code>test</code>), <code>security</code> where marked; assignee = owner; added to the board. Write the issue number into the workbook."],
    ["3. Branch", "From <code>main</code>, named <code>feat/PV-A1.4-invites</code> (or <code>fix/</code>, <code>chore/</code>, <code>docs/</code>). One story per branch."],
    ["4. Commits", "Conventional Commits: <code>feat(group): hash invite tokens</code>, <code>fix(media): release quota on timeout</code>. Small commits; no secrets (gitleaks blocks them)."],
    ["5. Pull request", "Title like the issue; body has <code>Closes #123</code> and the checklist: tests added, contracts updated, four screen states checked with screenshots, no new scanner findings. Open as a draft early if you want feedback."],
    ["6. CI", "Required checks: lint, unit and integration tests, contract tests, issue-link check, Trivy, gitleaks, Semgrep. Only the services the PR touches are built."],
    ["7. Review", "One approval from someone other than the author; CODEOWNERS adds the owner. Changes to <code>libs/</code>, <code>contracts/</code> or <code>deploy/</code> are also reviewed by Nandha Kumar. Reviews within one working day."],
    ["8. Merge", "Squash merge into <code>main</code> (protected: no direct pushes, no force pushes); the branch is deleted; the issue closes; the card moves to Done. Write the PR link and merge date into the workbook."],
    ["9. Deploy", "Each merge builds an arm64 image, adds an SBOM, signs it with cosign and pushes it to GHCR. From week 4 it deploys to staging automatically after the signature check, then a smoke test runs."],
], widths=["13%", "87%"]) + """
<div class="grid2">
<div class="box info"><b class="t">Board columns</b><b>Backlog</b> (raised) → <b>Ready</b> (accepted, week set) → <b>In progress</b> (branch exists) → <b>In review</b> (PR open) → <b>Done</b> (merged). GitHub Projects' built-in workflows move cards on PR open and on close.</div>
<div class="box info"><b class="t">Workbook and GitHub stay in step</b>At the daily stand-up each person updates the Status, Issue and PR columns for their stories. The Summary sheet turns them into points done per person and per week.</div>
</div>
"""

sw = "".join(f'<tr><td><span style="display:inline-block;width:34px;height:14px;border:1px solid #c9d1db;border-radius:3px;background:{h};vertical-align:middle"></span></td><td><code>{t}</code></td><td class="id">{h}</td><td>{u}</td></tr>' for t, h, u in PALETTE)
s9 = """<h1 class="section">9. Screens: one palette, four states</h1>
<h3>9.1 One color palette everywhere</h3>
<p>Web, admin and mobile import the same tokens from <code>packages/ui-tokens</code> (NV-A2.1). A lint rule rejects raw color values in feature folders, so every screen uses the same palette. Spacing uses a 4 px scale; type uses one scale for all three apps.</p>
<table><colgroup><col style="width:10%"><col style="width:20%"><col style="width:14%"><col style="width:56%"></colgroup><thead><tr><th>Swatch</th><th>Token</th><th>Hex</th><th>Use</th></tr></thead><tbody>""" + sw + """</tbody></table>
<h3>9.2 Every screen is checked in four states</h3>""" + T(["State", "What the screen must show"], [[f"<b>{a}</b>", esc(b)] for a, b in UI_STATES], widths=["20%", "80%"]) + f"""
<p>Shared components make this cheap: loading, empty, error-with-retry and offline banners are built once per app (MK-A1.3, NV-A2.4) and used everywhere. The <i>UI Checks</i> sheet in the workbook lists all {len(SCREENS)} screens of the product ({sum(1 for s in SCREENS if s[3] == "A")} in the MVP) with a pass or fail column for each state. A screen story is not done until all its checks pass, and NV-A5.2 runs the whole sheet on staging before the MVP demo.</p>
<div class="box"><b class="t">How to test each state</b>With data: seed script. Empty: a fresh account. App error: the mock server's error examples (409, 403, 422). Server down: stop the service in Compose or turn on airplane mode; the app must show the banner and recover on its own when it comes back.</div>
"""

s10 = """<h1 class="section">10. Security features in the MVP</h1>
<p>The brief asks for server-side rules and a threat model. The MVP goes further: the features below are built in from week 1, and each one is a story with an owner. They are worth calling out when presenting, as security work beyond the brief.</p>
""" + T(["Security feature", "What it protects", "Story", "Stage"], [[f"<b>{esc(a)}</b>", esc(b), f'<span class="mono">{c}</span>', d] for a, b, c, d in SECURITY_FEATURES], widths=["33%", "41%", "18%", "8%"])

s11 = """<h1 class="section">11. Done, exit and demo</h1>
<h3>11.1 A story is done when</h3>
<ul>
<li>Its "Done when" is met and shown in the PR (test output, screenshot or recording).</li>
<li>Code and tests are merged through a reviewed PR that closed the issue; CI is green with no new high scanner finding.</li>
<li>Contracts are updated if the API or an event changed.</li>
<li>For screens: all four states pass with the shared palette, on every platform the story covers.</li>
<li>The workbook row shows Done, the issue number and the PR link.</li>
</ul>
<h3>11.2 MVP exit criteria (week 4)</h3>
<ul>
<li>Every MVP story is Done, or moved to Stage B with a reason agreed by the team.</li>
<li>All seven services run on the free staging VM from signed images; nightly backup taken and restored once.</li>
<li>Targets measured on staging: join under 2 s, location p95 under 3 s, 10 MB photo under 5 s on throttled 4G, rule change under 5 s.</li>
<li>Threat model draft reviewed; security checklist items either done or raised as issues.</li>
<li>Acceptance run (NV-A5.2) passed, including the four-state check on every MVP screen.</li>
</ul>
<h3>11.3 MVP demo script</h3>""" + T(["#", "Step", "Driven by", "Explains"], [
    ["1", "Sign up with an email code on the phone, create \"Goa Trip\", share the invite link", who(MK), who(NK) + ", " + who(PV)],
    ["2", "Accept on web; the new member appears on the phone at once", who(NV), who(PV)],
    ["3", "Share live location for 15 minutes from the phone; the web map follows; web drops a pin", who(MK) + " + " + who(NV), who(PV)],
    ["4", "Photos from both sides; time a 10 MB photo", who(MK) + " + " + who(NV), who(MK)],
    ["5", "Admin lowers the maximum group size: next invite refused; switches location off: shares stop, button disappears", who(NK), who(NV)],
    ["6", "Security in one minute: headers, no account probing, signed images, threat model", who(NK), who(NK)],
], widths=["4%", "58%", "19%", "19%"]) + """
<h3>11.4 MVP risks</h3>""" + T(["Risk", "Response"], [
    ["Oracle has no free A1 capacity when the VM is created", "NK-A7.1 starts in week 3; retry or use the other India region; demo from Compose on a laptop as the last resort"],
    ["A contract is wrong after the freeze", "Additive change by PR to contracts/, reviewed by every consumer; mocks regenerate on merge"],
    ["Week 1 kit is late", "The kit stories are the first on the board; help-wanted label so anyone free can pick one up"],
    ["Brevo's 300 emails a day run out", "Mailpit for local and automated tests; Brevo only on staging"],
    ["Screens look different across apps", "Tokens only, lint rule, four-state checklist in every PR"],
], widths=["38%", "62%"])

content = cover + s1 + s2 + s3 + s4 + s5 + s6 + s7 + s8 + s9 + s10 + s11
OUT.write_text(page("CircleUp - MVP Plan and Work Split", f"CircleUp · MVP Plan and Work Split v{VERSION}", content), encoding="utf-8")
print("wrote", OUT)
