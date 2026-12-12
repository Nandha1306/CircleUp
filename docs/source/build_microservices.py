"""Builds 'CircleUp - Microservices Architecture and Delivery Plan' (v2.2) as HTML, printed to PDF by build.py."""
import sys
from pathlib import Path
from common import page, table, figure, svg, box, arrow, seq, esc

OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("microservices.html")
T = table
VERSION = "2.2"

from plan_data import NK, PV, MK, NV, COL, PLAN


def who(n):
    return f'<b style="color:{COL[n]}">{n}</b>'


def nw(s):
    """Table cell that never wraps (week ranges)."""
    return f'<td style="white-space:nowrap">{s}</td>'


# ---------------------------------------------------------------- diagrams
def d_landscape():
    b = ""
    b += box(20, 6, 170, 44, "Admin portal", "React + Ant Design")
    b += box(200, 6, 170, 44, "Member web app", "React + TypeScript (PWA)")
    b += box(380, 6, 170, 44, "Mobile app", "React Native (Expo)")
    b += box(20, 72, 530, 34, "Traefik ingress (k3s): TLS · routing by path · rate limits · WebSocket proxy", "", "b")
    for x in (105, 285, 465):
        b += arrow(x, 50, x, 72)
    b += '<rect x="10" y="116" width="548" height="180" rx="6" class="g"/>'
    b += '<text x="20" y="130" class="grp">MICROSERVICES · EACH OWNS ITS DATA · EACH VERIFIES TOKENS</text>'
    svc = [
        ("identity-service", "auth, users, orgs · NK", "a"), ("rules-service", "rules, /v1/config · NV", "a"),
        ("group-service", "groups, invites · PV", "a"), ("realtime-gateway", "WebSockets · PV", "a"),
        ("location-service", "live share, pins · PV", "a"), ("media-service", "photos + worker · MK", "a"),
        ("notification-service", "email, push · NK", "a"), ("expense-service", "splits, ledger · MK", "c"),
        ("event-service", "events, reminders · NV", "c"), ("admin-service", "users, reports, audit · NK", "c"),
        (None, None, None), ("call-service", "calls via LiveKit · PV", "c"),
    ]
    for i, (n, s, c) in enumerate(svc):
        if not n:
            continue
        x = 20 + (i % 4) * 134
        y = 138 + (i // 4) * 52
        b += box(x, y, 128, 46, n, s, c)
    b += '<rect x="288" y="250" width="10" height="10" class="a"/><text x="302" y="259" class="s">Stage A (MVP)</text>'
    b += '<rect x="288" y="268" width="10" height="10" class="c"/><text x="302" y="277" class="s">Stage B</text>'
    b += arrow(285, 106, 285, 116)
    b += '<rect x="568" y="116" width="34" height="180" rx="5" class="b"/>'
    b += '<text transform="rotate(-90 589 206)" x="589" y="206" text-anchor="middle" class="t">NATS JetStream event bus</text>'
    b += arrow(558, 206, 568, 206, both=True)
    b += box(20, 312, 170, 46, "PostgreSQL 16", "one database per service", "b")
    b += box(200, 312, 170, 46, "Valkey", "live location, presence, deny-list", "b")
    b += box(380, 312, 170, 46, "SeaweedFS (S3 API)", "photo originals + thumbnails", "b")
    b += arrow(285, 296, 285, 312)
    b += box(614, 116, 128, 70, "LiveKit SFU", "+ TURN|call media (WebRTC)|Stage B", "c")
    b += arrow(550, 30, 660, 116, "WebRTC media", green=True, dashed=True, lx=612, ly=62, anchor="start")
    b += '<rect x="614" y="200" width="128" height="158" rx="6" class="g"/>'
    b += '<text x="622" y="214" class="grp">EXTERNAL</text>'
    for i, (t, c) in enumerate([("FCM · Web Push", "b"), ("Brevo email", "b"), ("OpenFreeMap tiles", "b"),
                                ("APNs (paid, optional)", "d"), ("SMS (paid, optional)", "d")]):
        b += box(622, 220 + i * 27, 112, 22, t, "", c)
    return svg(750, 364, b)


def d_stages():
    x0, wkw = 30, 56
    b = ""
    stages = [("Stage A · MVP, ready to deploy", 1, 4, "#dbe9f5", "#0f3d5e"),
              ("Stage B · every feature", 5, 9, "#fbecd5", "#8a5200"),
              ("Stage C · test + deploy", 10, 12, "#dff1ed", "#127c74")]
    for name, s, e, fill, ink in stages:
        x = x0 + (s - 1) * wkw
        w = (e - s + 1) * wkw
        b += f'<rect x="{x}" y="8" width="{w - 4}" height="34" rx="5" fill="{fill}" stroke="{ink}"/>'
        b += f'<text x="{x + (w - 4) / 2}" y="29" text-anchor="middle" class="t" style="fill:{ink}">{name}</text>'
    for w in range(12):
        b += f'<text x="{x0 + w * wkw + wkw / 2 - 2}" y="58" text-anchor="middle" class="s">W{w + 1}</text>'
    ms = [(4, "M-A: MVP demo on the free staging VM"), (9, "M-B: all features on staging"), (12, "M-C: production + live demo")]
    for w, t in ms:
        x = x0 + w * wkw - 4
        b += f'<path d="M{x},64 l5,8 l-5,8 l-5,-8 z" fill="#c0392b"/>'
        b += f'<text x="{x - 8}" y="76" text-anchor="end" class="s" style="fill:#c0392b;font-weight:600">{t}</text>'
    return svg(710, 86, b)


def d_join_seq():
    return seq(
        ["Invitee app", "Traefik|ingress", "group-service", "group DB|PostgreSQL", "NATS|JetStream", "realtime|gateway", "Owner app"],
        [
            (0, 1, "POST /v1/invites/{token}/accept + JWT"),
            (1, 2, "route by path; rate limit per IP"),
            (2, 2, "verify JWT (cached JWKS) + deny-list"),
            (2, 2, "rules from local cache (rules SDK)"),
            (2, 3, "BEGIN; lock group; check size + age"),
            (2, 3, "insert member + outbox row; COMMIT"),
            (2, 0, "200 OK", "r"),
            (2, 4, "outbox relay publishes group.member_joined"),
            (4, 5, "deliver; sequencer adds group seq", "r"),
            (5, 6, "member_joined (target under 2 s)"),
            ("note", 2, 6, "location, media, expense, call and event services also consume it to update their membership copy"),
        ], w=750)


def d_rules_seq():
    return seq(
        ["Admin portal", "Traefik|ingress", "rules-service", "NATS|JetStream", "All services|rules SDK", "realtime|gateway", "Member apps"],
        [
            (0, 1, "PUT /admin/v1/rules/platform/group.size.max"),
            (1, 2, "route"),
            (2, 2, "verify admin token, role + scope; validate"),
            (2, 2, "new version + audit + outbox; COMMIT"),
            (2, 3, "publish rules.changed {version}"),
            (3, 4, "drop cached rules", "r"),
            (3, 5, "rules.changed", "r"),
            (5, 6, "config.updated {version}"),
            (6, 6, "wait random 0-2 s (jitter)"),
            (6, 1, "GET /v1/config"),
            (1, 2, "route"),
            (2, 6, "effective rules", "r"),
            (4, 4, "side effects, e.g. stop location shares"),
            ("note", 0, 6, "Target: every service and connected app uses the new rule within 5 s. No release."),
        ], w=750)


def d_location_seq():
    return seq(
        ["Sharer app", "Traefik|ingress", "location|service", "Valkey", "NATS|core", "realtime|gateway", "Viewer apps"],
        [
            (0, 1, "POST /v1/groups/{id}/location-shares"),
            (1, 2, "route"),
            (2, 2, "token, membership, feature, max duration"),
            (2, 3, "SET share:{id} with TTL"),
            (2, 0, "share id + expiry", "r"),
            (0, 5, "loc.update over WSS (every 3 s while moving)"),
            (5, 4, "loc.ingest.{group}"),
            (4, 2, "deliver to one replica (queue group)", "r"),
            (2, 3, "check share; SET last point (TTL)"),
            (2, 4, "loc.updated.{group}"),
            (4, 5, "deliver to every gateway replica", "r"),
            (5, 6, "loc.updated"),
            ("note", 0, 6, "In the background (Android) the app sends POST /v1/location-shares/{id}/points through Traefik instead"),
        ], w=750)


def d_location_budget():
    segs = [("Capture + send", 300, "#0f3d5e"), ("4G uplink", 600, "#2f6f9f"), ("Traefik + NATS + location-service", 70, "#127c74"),
            ("NATS to realtime gateway", 10, "#3aa597"), ("Downlink to viewer", 600, "#b26a00"), ("Render on map", 150, "#d79a3a")]
    x0, scale, y = 40, 680 / 3000, 30
    b = ""
    x = x0
    for name, ms, col in segs:
        w = ms * scale
        b += f'<rect x="{x}" y="{y}" width="{w}" height="26" fill="{col}"/>'
        if w > 40:
            b += f'<text x="{x + w / 2}" y="{y + 17}" text-anchor="middle" style="fill:#fff;font-size:9px">{ms} ms</text>'
        x += w
    total = sum(s[1] for s in segs)
    end = x0 + 3000 * scale
    b += f'<rect x="{x}" y="{y}" width="{end - x}" height="26" fill="#e9eef3" stroke="#aab4c2" stroke-dasharray="3 3"/>'
    b += f'<text x="{(x + end) / 2}" y="{y + 17}" text-anchor="middle" class="s">headroom for p95 tail</text>'
    for t in range(0, 3001, 500):
        xx = x0 + t * scale
        b += f'<line x1="{xx}" y1="{y + 30}" x2="{xx}" y2="{y + 35}" class="ln"/><text x="{xx}" y="{y + 46}" text-anchor="middle" class="s">{t / 1000:.1f} s</text>'
    b += f'<line x1="{end}" y1="{y - 8}" x2="{end}" y2="{y + 30}" stroke="#c0392b" stroke-width="2"/>'
    b += f'<text x="{end - 4}" y="{y - 12}" text-anchor="end" style="fill:#c0392b;font-size:9.5px;font-weight:600">p95 target 3 s</text>'
    b += f'<text x="{x0}" y="{y - 12}" class="s">Typical path ≈ {total / 1000:.2f} s</text>'
    for i, (name, ms, col) in enumerate(segs):
        cx = x0 + (i % 3) * 230
        cy = y + 64 + (i // 3) * 16
        b += f'<rect x="{cx}" y="{cy - 8}" width="10" height="10" fill="{col}"/><text x="{cx + 15}" y="{cy + 1}" class="s">{name} ({ms} ms)</text>'
    return svg(750, 112, b)


def d_upload_seq():
    return seq(
        ["Uploader app", "media-service", "SeaweedFS|S3 API", "media-worker", "NATS|JetStream", "realtime|gateway", "Group members"],
        [
            (0, 0, "re-encode to 2560 px (about 2-3 MB) + 320 px preview"),
            (0, 1, "POST /v1/groups/{id}/photos/uploads"),
            (1, 1, "token, membership, feature, size; reserve quota"),
            (1, 0, "two presigned PUT URLs", "r"),
            (0, 2, "PUT preview (about 40 KB)"),
            (0, 1, "POST /v1/photos/{id}/preview-complete"),
            (1, 4, "photo.added"),
            (4, 5, "deliver", "r"),
            (5, 6, "preview visible = shared"),
            (0, 2, "PUT original (single request)"),
            (0, 1, "POST /v1/photos/{id}/complete"),
            (1, 4, "photo.uploaded"),
            (4, 3, "deliver (pull consumer)", "r"),
            (3, 2, "verify type, strip EXIF, thumbnails"),
            (3, 4, "photo.ready: original downloadable"),
        ], w=750)


def d_call_seq():
    return seq(
        ["Caller app", "call-service", "LiveKit SFU", "NATS|JetStream", "notification|service", "Callee app"],
        [
            (0, 1, "POST /v1/groups/{id}/calls (via Traefik)"),
            (1, 1, "token, membership, feature, one active call"),
            (1, 2, "CreateRoom(max participants)"),
            (1, 0, "join token (valid 2 min)", "r"),
            (0, 2, "connect: WSS + ICE/DTLS"),
            (1, 3, "call.ringing"),
            (3, 4, "deliver", "r"),
            (4, 5, "push: FCM / Web Push (APNs VoIP if approved)"),
            (5, 1, "on ring: POST /v1/calls/{id}/join (token prefetch)"),
            (1, 5, "join token", "r"),
            (5, 2, "tap Accept: connect; first audio (target under 5 s)"),
            (2, 1, "signed webhooks: joined / left", "r"),
            (1, 1, "45 s unanswered: call.missed; warn, then end at max"),
        ], w=750)


def d_free():
    b = ""
    b += box(260, 4, 230, 30, "Users: web, Android app, admin", "")
    b += box(10, 46, 105, 40, "DuckDNS", "free DNS name", "d")
    b += box(120, 46, 105, 40, "Let's Encrypt", "TLS certificates", "d")
    b += box(230, 46, 100, 40, "GitHub", "Actions + GHCR", "d")
    b += box(620, 46, 130, 40, "Free services", "FCM, Web Push, Brevo|OpenFreeMap", "d")
    b += '<rect x="10" y="100" width="740" height="290" rx="8" class="g"/>'
    b += '<text x="740" y="383" text-anchor="end" class="grp">ORACLE CLOUD ALWAYS FREE · ONE AMPERE A1 VM (ARM64)</text>'
    b += box(20, 124, 220, 44, "k3s server (single node)", "2 OCPU · 12 GB RAM · 200 GB disk|API only over Tailscale", "d")
    b += box(250, 124, 200, 44, "Traefik (bundled)", "HTTPS 443 · WSS · TURN/TLS passthrough", "b")
    b += box(470, 124, 270, 44, "LiveKit SFU + TURN", "UDP ports opened in the security list", "c")
    b += arrow(340, 34, 340, 124, "HTTPS + WSS", lx=346, ly=64, anchor="start")
    b += arrow(470, 34, 600, 124, "WebRTC (UDP)", green=True, dashed=True, lx=556, ly=70, anchor="start")
    b += arrow(280, 86, 190, 124, dashed=True)
    b += box(20, 184, 200, 50, "Stage A services (7)", "identity, rules, group, realtime,|location, media + worker, notification")
    b += box(230, 184, 160, 50, "Stage B services (4)", "expense, call,|event, admin", "c")
    b += box(400, 184, 110, 50, "NATS", "JetStream|file storage", "b")
    b += box(520, 184, 220, 50, "Observability", "Prometheus · Grafana · Loki|Tempo · GlitchTip (7-day retention)")
    b += arrow(310, 168, 310, 184)
    b += box(20, 248, 230, 50, "PostgreSQL 16", "one database + one user per service", "b")
    b += box(260, 248, 200, 50, "Valkey", "locations, presence, deny-list", "b")
    b += box(470, 248, 270, 50, "SeaweedFS (S3 API)", "photo originals, previews, thumbnails", "b")
    b += arrow(310, 234, 310, 248)
    b += box(20, 312, 350, 50, "Backup CronJobs", "nightly pg_dump + SeaweedFS copy, encrypted with age", "d")
    b += box(380, 312, 360, 50, "Network", "open: 80, 443, LiveKit UDP, TURN · SSH only over Tailscale", "d")
    b += box(20, 402, 230, 42, "Oracle Object Storage", "20 GB free · nightly backups", "b")
    b += box(260, 402, 180, 42, "Team laptop", "weekly offline copy", "d")
    b += box(450, 402, 290, 42, "Production: a second free VM", "another member's own account · same charts · W10")
    b += arrow(130, 362, 130, 402)
    b += arrow(250, 362, 330, 402, dashed=True)
    return svg(750, 450, b)


def d_cicd():
    b = ""
    rows = [
        ("PULL REQUEST (ONLY CHANGED SERVICES)", ["Detect changed|services", "Lint + type check", "Unit + contract|tests", "SAST, secrets,|dependency scan", "Build image"]),
        ("MERGE TO MAIN", ["Push arm64 image|GHCR, tag = commit", "Trivy image|+ IaC scan", "Deploy to staging|Helm over Tailscale", "Smoke + E2E", "Nightly: reduced|load, ZAP", "Production VM|manual approval"]),
    ]
    y = 6
    for label, steps in rows:
        b += f'<text x="4" y="{y + 10}" class="grp">{label}</text>'
        n = len(steps)
        w = (742 - (n - 1) * 12) / n
        for i, s in enumerate(steps):
            x = 4 + i * (w + 12)
            p = s.split("|")
            b += box(x, y + 16, w, 40, p[0], p[1] if len(p) > 1 else "", "b" if label == "MERGE TO MAIN" else "a")
            if i < n - 1:
                b += arrow(x + w, y + 36, x + w + 12, y + 36)
        y += 70
    return svg(750, y, b)


# ---------------------------------------------------------------- plan data
# (id, short, task, start, end, needs, done when)
def gantt(name):
    tasks = PLAN[name]
    col = COL[name]
    x0, wkw, rh, top = 262, 40, 17, 22
    h = top + rh * len(tasks) + 6
    b = ""
    for s, e, fill in ((1, 4, "#eef4fa"), (5, 9, "#fdf6ea"), (10, 12, "#eef8f5")):
        b += f'<rect x="{x0 + (s - 1) * wkw}" y="{top - 2}" width="{(e - s + 1) * wkw}" height="{h - top}" fill="{fill}"/>'
    for w in range(12):
        b += f'<text x="{x0 + w * wkw + wkw / 2}" y="14" text-anchor="middle" class="s">W{w + 1}</text>'
    for e in (4, 9):
        x = x0 + e * wkw
        b += f'<line x1="{x}" y1="{top - 4}" x2="{x}" y2="{h}" stroke="#7d8896" stroke-dasharray="3 3"/>'
    for i, t in enumerate(tasks):
        y = top + i * rh
        b += f'<text x="4" y="{y + 11.5}" class="s" style="font-weight:700;fill:{col}">{t[0]}</text>'
        b += f'<text x="50" y="{y + 11.5}" class="s">{esc(t[1])}</text>'
        bx = x0 + (t[3] - 1) * wkw + 2
        bw = (t[4] - t[3] + 1) * wkw - 4
        b += f'<rect x="{bx}" y="{y + 2}" width="{bw}" height="{rh - 5}" rx="3" fill="{col}" opacity="0.88"/>'
    return svg(750, h, b)


def wk(s, e):
    return f"W{s}" if s == e else f"W{s}-{e}"


# ---------------------------------------------------------------- content
cover = f"""
<div class="cover">
 <div>
  <div class="band">
   <div class="eyebrow">New Joinee 2027 · Architecture and delivery plan</div>
   <div class="title">CircleUp</div>
   <div class="subtitle">Microservices architecture for the whole product, from the MVP to deployment, delivered in three stages by four people, at zero running cost by default</div>
  </div>
  <table class="meta">
   <tr><td>Document</td><td>Microservices Architecture and Delivery Plan, version {VERSION} (draft for discussion)</td></tr>
   <tr><td>Date</td><td>11 December 2026</td></tr>
   <tr><td>Team</td><td>Nandha Kumar · Pavitra · Mohan Kumar · Niviya</td></tr>
   <tr><td>Source</td><td>Problem Statement - New Joinee 2027</td></tr>
   <tr><td>Changes in 2.2</td><td>New team; browser protections, no account probing, privacy rights (export, correction, grievance), incident response and breach notice, OpenTofu for cloud resources, image-bomb limits, log redaction, signed images with SBOMs, automatic OS updates; Git workflow and screen-state rules. A separate MVP plan and task workbook go with this document</td></tr>
   <tr><td>Open items</td><td>Paid items (iOS app, SMS, full-scale load test) wait for approval; under-18 users (A-04)</td></tr>
  </table>
  <div class="toc">
   <div><b>1</b>Summary</div>
   <div><b>2</b>Requirements and IDs</div>
   <div><b>3</b>Assumptions to confirm</div>
   <div><b>4</b>Stages A, B and C</div>
   <div><b>5</b>Service landscape</div>
   <div><b>6</b>How the services work together</div>
   <div><b>7</b>Technology stack</div>
   <div><b>8</b>Stage A services (MVP)</div>
   <div><b>9</b>Stage B services</div>
   <div><b>10</b>Client applications</div>
   <div><b>11</b>Repository and service template</div>
   <div><b>12</b>Deployment and cost</div>
   <div><b>13</b>Observability</div>
   <div><b>14</b>Security and threat model</div>
   <div><b>15</b>Testing strategy and load model</div>
   <div><b>16</b>Requirement traceability</div>
   <div><b>17</b>Decision records</div>
   <div><b>18</b>Ownership</div>
   <div><b>19</b>Stage plans per person</div>
   <div><b>20</b>Handoffs and working agreements</div>
   <div><b>21</b>Risks</div>
   <div><b>22</b>Live demo</div>
  </div>
 </div>
 <p class="muted small">Task IDs (for example NK-A3 = Nandha Kumar, Stage A, task 3) are meant to become issue IDs on the project board.</p>
</div>
"""

s1 = """<h1 class="section">1. Summary</h1>
<p>CircleUp lets a friend group share live location and photos, split expenses, make group calls and plan events in one app on web and mobile. An admin portal sets the rules groups must follow, and changes apply within seconds without a release.</p>
<p><b>Architecture.</b> The backend is split into <b>11 microservices</b>, one per business capability. Each service owns its own database and is built, tested and deployed on its own. Clients reach the services through one <b>Traefik ingress</b>, and every service checks the caller's token itself. Services talk to each other mainly through events on a <b>NATS JetStream</b> bus and only make a direct call when they need an answer at once. Every service uses the same Python FastAPI template. The web app and admin portal are React, and the mobile app is React Native (Expo).</p>
<p><b>Delivery in three stages over 12 weeks.</b></p>
""" + T(
    ["Stage", "Weeks", "Goal", "Ends with"],
    [
        ["<b>A · MVP</b>", nw("1-4"), "The base of everything, built properly: ingress, auth, groups and invites, basic admin rules, location sharing, photos, CI, and every service containerized and ready to deploy.", "MVP running on the free staging VM"],
        ["<b>B · Features</b>", nw("5-9"), "Every other feature: expenses, calls, events, push notifications, the complete admin portal, and the advanced rules.", "All features on staging"],
        ["<b>C · Test and deploy</b>", nw("10-12"), "System-level testing (end to end, load, security, resilience, acceptance), production deployment, backups and restore drill, runbooks.", "Production live; live demo"],
    ], widths=["14%", "7%", "55%", "24%"]) + """
<div class="box"><b class="t">Zero cost by default</b>
Nothing in this design needs a paid account. Everything runs on <b>open-source software</b> on <b>Oracle Cloud Always Free</b> virtual machines (one for staging, one for production), with free services for email, push and maps. There is <b>no AWS and no S3</b>: photos go to SeaweedFS, an open-source store with the same API. Four things cannot be done for free and are listed in section 12.3: the iPhone app (Apple charges US$99 a year), SMS, a full-scale load test, and high availability. Each has a free fallback, and none is used without approval.</div>
<div class="box"><b class="t">Who owns what</b>
Work is split <b>by service, full-stack</b>: whoever owns a service also builds its screens on web and mobile.
<br>""" + who(NK) + """: ingress and auth library, identity, notifications, admin-service, CI/CD and hosting.
<br>""" + who(PV) + """: groups, realtime gateway, location, calls.
<br>""" + who(MK) + """: mobile app shell and auth screens, background location, photos, expenses.
<br>""" + who(NV) + """: requirements and acceptance, web app and admin portal shells with web auth screens, rules, events.</div>
<div class="box info"><b class="t">Why microservices here</b>
Each capability scales and changes on its own. Location and realtime traffic is high-volume and short-lived, calls need media servers, photos need storage and processing, and money needs strict transactions. Separate services let each one use the right storage and scaling and be owned end to end by one person. The cost is more moving parts. Section 6 covers how the design keeps them under control: one template, one shared library, events with an outbox, tracing from the first day, and contract tests.</div>
"""

s2 = "<h1>2. Requirements and IDs</h1>" + T(
    ["ID", "Requirement"],
    [
        ['<td class="id">F-GRP</td>', "Groups: create; invite by link, phone or email; accept or decline; remove members; transfer ownership; leave."],
        ['<td class="id">F-LOC</td>', "Location: live share for a set time or a one-time pin; members on a map; stop at any time."],
        ['<td class="id">F-IMG</td>', "Images: upload and share in a group; shared album; thumbnails; download."],
        ['<td class="id">F-EXP</td>', "Expenses: split equally, by amount or by percentage; who owes whom; simplify debts; settle."],
        ['<td class="id">F-CAL</td>', "Calls: group audio and video on web and mobile; join, leave, mute; ringing."],
        ['<td class="id">F-EVT</td>', "Events: time and place; RSVP yes, no or maybe; reminders; call or notify the group."],
        ['<td class="id">F-ADM</td>', "Admin portal: group size, age range, feature switches; manage users, groups and reports."],
        ['<td class="id">R-01</td>', "Minimum and maximum group size."],
        ['<td class="id">R-02 / R-03</td>', "Minimum and maximum age to register / to join a group."],
        ['<td class="id">R-04</td>', "Features can be switched on or off."],
        ['<td class="id">R-05</td>', "Image size limit and storage per group."],
        ['<td class="id">R-06</td>', "Maximum call participants and call duration."],
        ['<td class="id">R-07</td>', "Rules can differ per region or organization and apply without a release."],
        ['<td class="id">N-01</td>', "Group join or invite takes effect in under 2 s."],
        ['<td class="id">N-02</td>', "Live location visible to others with p95 under 3 s."],
        ['<td class="id">N-03</td>', "Call connects in under 5 s on typical networks."],
        ['<td class="id">N-04</td>', "At least 8 participants per call with stable audio."],
        ['<td class="id">N-05</td>', "Expense totals exact; debts balanced to the cent (paisa)."],
        ['<td class="id">N-06</td>', "10 MB image shared in under 5 s on 4G."],
        ['<td class="id">N-07</td>', "Age and group-size rules enforced by the server every time."],
        ['<td class="id">N-08</td>', "5,000 concurrent users and 500 concurrent calls."],
        ['<td class="id">N-09 to N-11</td>', "Threat model and security test report; backups and restore drill; dashboards and runbooks."],
    ], widths=["13%", "87%"])

s3 = "<h1>3. Assumptions to confirm</h1><p>The problem statement leaves these open. The design uses the stated default until Niviya records a decision (task NV-A1).</p>" + T(
    ["ID", "Question", "Default"],
    [
        ['<td class="id">A-01</td>', "A rule changes and existing groups break it", "Not retroactive: existing members stay; new invites and joins must meet the new rule."],
        ['<td class="id">A-02</td>', "A feature is switched off while in use", "Applies at once: UI hides it, API refuses it, live shares stop, calls get a 60 s warning then end."],
        ['<td class="id">A-03</td>', "How age is known", "Self-declared date of birth tied to a verified email (or phone, once SMS is approved); users cannot edit it."],
        ['<td class="id">A-04</td>', "Under-18 users (the brief mentions schools)", "Out of scope for version 1: the minimum age stays 18, because India's DPDP Act 2023 and DPDP Rules 2025 require verifiable parental consent for children. A consent flow is a later release; <b>needs a team decision</b>."],
        ['<td class="id">A-05</td>', "Currency and payments", "One currency per group (INR default); settling records a payment, no money moves in the app."],
        ['<td class="id">A-06</td>', "Owner leaves", "Must transfer ownership first; if the account is deleted, the longest-standing member becomes owner."],
        ['<td class="id">A-07</td>', "Leaving with a balance", "Allowed; balance stays as \"former member\"."],
        ['<td class="id">A-08</td>', "\"Shared\" in the 10 MB / 5 s target", "Members can see the photo. The app uploads a re-encoded copy at most 2560 px on the long edge; the camera's original file is not kept (section 8.5)."],
        ['<td class="id">A-09</td>', "Location history", "Not stored; pins expire after 24 hours."],
        ['<td class="id">A-10</td>', "Region and organization", "Region is the country chosen at sign-up; at most one organization per user, assigned by an admin; a group takes its creator's scope."],
        ['<td class="id">A-11</td>', "Minimum group size", "Group is <i>forming</i> until it reaches the minimum; features unlock when <i>active</i>."],
        ['<td class="id">A-12</td>', "Market and hosting region", "India first; servers in Oracle Cloud's India region chosen as the account's home region (Mumbai or Hyderabad)."],
        ['<td class="id">A-13</td>', "Budget", "Zero. Every default in this document is free. Anything in section 12.3 that costs money needs approval first."],
    ], widths=["7%", "28%", "65%"])

feat = [
    ("Accounts and auth", "Email OTP (SMS adapter built, off), date of birth and age check, country, sessions, admin login with TOTP", "Account deletion across services, organization membership", "Security tests"),
    ("Groups and invites", "Create, invite by link/phone/email, accept, decline, remove, leave, transfer ownership; size and age enforced", "Reports on groups", "Join-burst load test"),
    ("Admin rules", "Platform-level rules: every key seeded; group size, age, feature switches, image limits; edit and history; live propagation", "Region and organization scopes, impact preview, scheduled changes, restore", "UAT, rule-bypass tests"),
    ("Location", "Live share with duration, stop, map, one-time pins, background on Android; stops when switched off or a member is removed", "Realtime hardening", "p95 latency proof, battery tuning"),
    ("Photos", "Preview-first upload, default album, thumbnails, download, size and quota limits", "Custom albums, delete, storage shown", "4G timing proof"),
    ("Notifications", "Email for OTP and invites (Brevo)", "Push (FCM, Web Push), ringing, inbox, preferences", "Notification and reminder tests"),
    ("Expenses", "–", "Everything in F-EXP", "Accuracy evidence"),
    ("Calls", "Call rule keys seeded", "Everything in F-CAL", "Call load test"),
    ("Events", "–", "Everything in F-EVT", "Reminder tests"),
    ("Admin portal", "Login, rules screens", "Users, groups, organizations, reports, audit log", "UAT"),
    ("Platform", "CI, Compose, Helm charts, free staging VM, logs and metrics in every service", "All services on staging, dashboards, alerts, security scans", "Production VM, backups, restore drill, runbooks"),
]
s4 = """<h1 class="section">4. Stages A, B and C</h1>""" + figure(d_stages(), "Figure 1. Twelve weeks in three stages, with a milestone at the end of each.") + T(
    ["Area", "Stage A · MVP (W1-4)", "Stage B · features (W5-9)", "Stage C · test and deploy (W10-12)"], [[f"<b>{a}</b>", b, c, d] for a, b, c, d in feat],
    widths=["15%", "33%", "32%", "20%"]) + """
<h3>\"Ready to deploy\": what every Stage A service must have</h3>
<ul>
<li>Built from the service template: Dockerfile, <code>/healthz</code> and <code>/readyz</code>, configuration only through environment variables, graceful shutdown.</li>
<li>Its own database with Alembic migrations that run as a separate job, plus seed data where needed.</li>
<li>OpenAPI document and event schemas published in <code>contracts/</code>; routes registered in Traefik.</li>
<li>Unit, integration and contract tests running in CI; arm64 image built, scanned and pushed on every merge.</li>
<li>Structured logs, metrics and traces through the shared library.</li>
<li>A Helm chart (from the shared chart) and a Docker Compose entry; deployed and working on the free staging VM.</li>
</ul>
<div class="grid2">
<div class="box"><b class="t">Stage A exit (week 4)</b>One person on an Android phone and one on web sign up, create a group, invite and join, share live location and photos. The admin changes the group size and switches location off: live shares stop and both apps react without a release. All on the free staging VM.</div>
<div class="box"><b class="t">Stage B exit (week 9)</b>Every feature in the problem statement works on staging across web, mobile and admin, with dashboards and security scans running.</div>
</div>
<div class="box"><b class="t">Stage C exit (week 12)</b>Load, security, resilience and acceptance tests passed and reported; production running with backups, a completed restore drill and runbooks; the live demo done.</div>
<p class="small muted">Unit, integration and contract tests are written throughout Stages A and B as part of each task. Stage C adds the system-level testing that needs everything in place.</p>
"""

svc_rows = [
    ("Traefik ingress", "Single entry for HTTPS and WebSockets; TLS; routing by path; rate limits per IP. Does not check tokens.", "Config only", "–", "–", "A", NK),
    ("identity-service", "Sign-up, OTP, tokens, date of birth and age, country, organizations, admin login, devices, account deletion", "identity_db",
     "auth.otp_requested, user.registered, user.updated, user.suspended, user.reinstated, user.deleted, user.purge_due, user.export_requested, user.export_ready, session.revoked",
     "user.deletion_confirmed, user.export_part_ready", "A, B", NK),
    ("rules-service", "Rules catalog, scoped values, /v1/config, admin rule APIs", "rules_db", "rules.changed", "–", "A, B", NV),
    ("group-service", "Groups, members, invites, ownership; size and age rules", "group_db",
     "group.created, group.member_invited, group.member_joined, group.member_left, group.member_removed, group.owner_changed, group.disabled, group.deleted",
     "rules.changed", "A", PV),
    ("realtime-gateway", "Client WebSockets, subscriptions, per-group sequence numbers, fan-out of events to apps", "Valkey (presence, sequence, replay)",
     "loc.ingest.{group}",
     "group.*, loc.updated.*, location.share_started, location.share_stopped, pin.added, photo.added, photo.ready, photo.deleted, expense.changed, balance.updated, settlement.recorded, call.*, event.*, rules.changed", "A", PV),
    ("location-service", "Live shares, points, pins, expiry", "location_db (shares, pins) + Valkey (points)",
     "location.share_started, location.share_stopped, loc.updated.{group}, pin.added",
     "loc.ingest.* (queue group), group.member_left, group.member_removed, group.deleted, rules.changed", "A", PV),
    ("media-service + worker", "Uploads, quotas, albums, thumbnails, downloads", "media_db + SeaweedFS",
     "photo.added, photo.uploaded, photo.ready, photo.rejected, photo.deleted", "photo.uploaded (worker), group.deleted, rules.changed", "A, B", MK),
    ("notification-service", "Email, push (FCM, Web Push, APNs when approved), inbox, preferences", "notify_db", "–",
     "auth.otp_requested, group.member_invited, group.member_joined, call.ringing, call.missed, event.reminder_due, event.notify_requested, report.resolved, user.export_ready", "A, B", NK),
    ("expense-service", "Splits, ledger, balances, simplified debts, settlements", "expense_db", "expense.changed, settlement.recorded, balance.updated",
     "group.member_joined, group.member_left, group.member_removed, group.deleted", "B", MK),
    ("call-service", "LiveKit rooms, tokens, limits, ringing, webhooks", "call_db", "call.ringing, call.started, call.warning, call.ended, call.missed",
     "group.member_removed, group.deleted, rules.changed", "B", PV),
    ("event-service", "Events, RSVP, reminders, event calls", "event_db", "event.changed, event.rsvp, event.reminder_due, event.notify_requested",
     "group.member_joined, group.member_left, group.member_removed, group.deleted", "B", NV),
    ("admin-service", "Admin actions on users and groups, reports, central audit log", "admin_db", "report.resolved", "audit.recorded (from all), user.*, group.*", "B", NK),
]
s5 = "<h1 class=\"section\">5. Service landscape</h1>" + figure(d_landscape(), "Figure 2. Clients, ingress, the 11 services, the event bus and the data stores. Initials show each service's owner. Solid external boxes are free; dashed ones cost money and are off by default.") + T(
    ["Service", "Responsibility", "Data", "Stage", "Owner"],
    [[f"<b>{a}</b>", b, c, f, who(g)] for a, b, c, d, e, f, g in svc_rows],
    widths=["20%", "41%", "16%", "7%", "16%"]) + "<h3>Event catalog</h3>" + """
<div class="box info"><b class="t">Every service, through the shared library</b>Publishes <code>audit.recorded</code> for each admin-visible change. Consumes <code>user.suspended</code> and <code>session.revoked</code> (deny-list), <code>user.deleted</code> and <code>user.purge_due</code> (answers with <code>user.deletion_confirmed</code>), <code>user.export_requested</code> (answers with <code>user.export_part_ready</code>), and every service with membership copies consumes the <code>group.member_*</code> events. These are not repeated in the table.</div>
""" + T(
    ["Service", "Publishes", "Consumes"],
    [[f"<b>{a}</b>", d, e] for a, b, c, d, e, f, g in svc_rows if d != "–" or e != "–"],
    widths=["20%", "42%", "38%"])

s6 = """<h1 class="section">6. How the services work together</h1>
<h3>6.1 Ingress and identity</h3>
<ul>
<li>Every client request goes through <b>Traefik</b>, which ships with k3s and also runs in Compose. Traefik terminates TLS with Let's Encrypt certificates, applies rate limits per IP, proxies WebSockets and routes by path (table below). Routes are path rules with explicit priorities, so a more specific path such as <code>/v1/groups/{id}/photos</code> wins over <code>/v1/groups</code>.</li>
<li>identity-service issues an <b>RS256 JWT</b> valid for 15 minutes with the claims <code>sub</code>, <code>sid</code>, <code>region</code>, <code>org</code>, <code>age</code>, <code>roles</code>. Because the age travels in the token, group-service can check the age rule without calling identity-service.</li>
<li><b>Every service verifies the token itself</b> with the shared library: signature against identity's public keys (JWKS, cached and refreshed when an unknown key ID appears), expiry, audience, and for admin routes the role and scope. A request that bypasses the ingress is still refused.</li>
<li><b>Suspension and sign-out apply at once:</b> identity publishes <code>user.suspended</code> or <code>session.revoked</code>; each service adds the user or session to a deny-list in Valkey for 15 minutes (the longest a token can still be valid), and realtime-gateway closes that user's sockets.</li>
<li><b>WebSockets:</b> browsers cannot send an Authorization header on a WebSocket, so the app first calls <code>POST /v1/ws/ticket</code> and connects with a one-time ticket valid for 30 seconds.</li>
<li><b>Browser protections at the ingress:</b> Traefik adds security headers to every response: Content-Security-Policy (scripts only from our own origin, no inline scripts), Strict-Transport-Security, <code>frame-ancestors 'none'</code> (no framing), <code>X-Content-Type-Options: nosniff</code>, Referrer-Policy and Permissions-Policy. CORS allows only the web app and admin portal origins. The refresh cookie is <code>HttpOnly; Secure; SameSite=Strict</code>, limited to <code>/v1/auth/refresh</code>, and a refresh must also carry a custom header, so another site cannot make the browser use it (CSRF). React escapes output, and no HTML written by users is ever rendered.</li>
<li>Service-to-service calls carry a short-lived service token. k3s network policies allow only the calls listed in 6.3.</li>
</ul>
""" + T(
    ["Path prefix", "Service"],
    [
        ["/v1/auth/*, /v1/me, /admin/v1/auth/*, /admin/v1/orgs*", "identity-service"],
        ["/v1/config, /admin/v1/rules/{scope}/{key}, /admin/v1/rules*", "rules-service"],
        ["/v1/groups, /v1/groups/{id}, /v1/groups/{id}/members*, /v1/groups/{id}/invites*, /v1/invites/*", "group-service"],
        ["/v1/groups/{id}/location-shares, /pins, /locations; /v1/location-shares/*", "location-service"],
        ["/v1/groups/{id}/photos*, /albums*; /v1/photos/*", "media-service"],
        ["/v1/groups/{id}/expenses*, /balances, /settlements; /v1/expenses/*, /v1/settlements/*", "expense-service"],
        ["/v1/groups/{id}/calls; /v1/calls/*; /v1/webhooks/livekit", "call-service"],
        ["/v1/groups/{id}/events; /v1/events/*", "event-service"],
        ["/v1/notifications*, /v1/me/devices", "notification-service"],
        ["/v1/reports; /admin/v1/users*, /admin/v1/groups*, /admin/v1/reports*, /admin/v1/audit-log", "admin-service"],
        ["/v1/ws/ticket, /v1/ws (WebSocket)", "realtime-gateway"],
    ], widths=["70%", "30%"]) + """
<h3>6.2 Events: the main way services talk</h3>
<ul>
<li><b>NATS JetStream</b> carries domain events (group, user, photo, expense, call, event, rules) with at-least-once delivery. Every event has an ID, and each consumer records the IDs it has processed and skips repeats.</li>
<li><b>Transactional outbox:</b> a service writes its change and the event to its own database in one transaction. A relay inside the service publishes it straight after commit and retries anything that failed, so no event is lost and the fast path adds no delay.</li>
<li><b>High-frequency location points</b> use plain NATS subjects without storage (<code>loc.ingest.{group}</code>, <code>loc.updated.{group}</code>). location-service reads <code>loc.ingest.*</code> as a <b>queue group</b>, so each point is handled once even with several replicas. A lost point is replaced by the next one 3 seconds later.</li>
<li><b>Background workers are JetStream consumers</b> inside the owning service (for example media-worker reads <code>photo.uploaded</code>), so there is no second queue system.</li>
<li><b>Event format:</b> <code>{id, type, source, time, subject, version, data}</code> (CloudEvents style). Schemas live in <code>contracts/events/</code> as JSON Schema; a breaking change needs a new version.</li>
<li>Each service has its own NATS user that may publish only its own subjects; realtime-gateway may publish only <code>loc.ingest.*</code>. Apps never connect to NATS.</li>
</ul>
<h3>6.3 Direct calls: only when an answer is needed now</h3>
""" + T(
    ["Caller → callee", "Why", "If the callee is down"],
    [
        ["group-service → identity-service", "Find a user by phone or email for an invite (the inviter never learns whether an account exists)", "Invite by link still works; retry"],
        ["any service → group-service", "Membership check when the local copy has no entry yet (just after joining)", "Refuse with 503; the app retries"],
        ["any service → rules-service", "Load effective rules at start-up or after a cache miss", "Keep using the last cached rules"],
        ["event-service → call-service", "Start the call for an event", "Show an error; the user can start a call manually"],
        ["admin-service → identity / group", "Suspend, ban or sign out a user; disable or delete a group", "Admin retries; actions are idempotent"],
        ["admin-service → media / event", "Remove a reported photo or event", "Admin retries; actions are idempotent"],
        ["LiveKit → call-service", "Signed webhooks: participant joined or left, room finished (through Traefik, signature checked)", "LiveKit retries; call-service also polls room state"],
    ], widths=["30%", "45%", "25%"]) + """
<p>Calls use HTTP with a 2-second timeout, retries with back-off for safe operations, and a circuit breaker in the shared library.</p>
<h3>6.4 Data ownership and local copies</h3>
<ul>
<li>A service reads and writes only its own database. Database credentials are per service, so another service cannot connect even by mistake. Valkey keys are prefixed per service with a separate Valkey user each.</li>
<li>To start with, the databases are separate logical databases on one PostgreSQL server (one VM, one backup). Any of them can move to its own server later without code changes.</li>
<li>Services that need to know \"is this user a member of this group?\" (location, media, expense, call, event, realtime) keep a <b>membership copy</b> built from group events. If the copy has no entry, they ask group-service directly (6.3), so a member who has just joined is never refused.</li>
</ul>
<h3>6.5 Rules across services</h3>
<p>rules-service owns the rules, but <b>each service enforces the rules for its own feature</b>, using the rules SDK from the shared library: identity-service checks the registration age, group-service checks size and join age, location-service checks the location switch and maximum share time, media-service checks image size and storage, call-service checks participants and duration. The SDK loads effective rules for a scope, caches them, drops the cache on <code>rules.changed</code>, and refetches every 60 seconds as a safety net. Apps refetch <code>/v1/config</code> after a random 0-2 s delay so 5,000 clients do not ask at the same moment.</p>
""" + figure(d_rules_seq(), "Figure 3. A rule change reaches every service and every connected app.") + """
<h3>6.6 Work that spans services</h3>
""" + T(
    ["Flow", "How it runs"],
    [
        ["Feature switched off", "rules.changed → location-service stops live shares, call-service warns and ends calls, apps hide the feature through config.updated."],
        ["Member removed or leaves", "group.member_removed / member_left → location-service stops that person's share in the group, call-service drops them from a live call, realtime-gateway closes their subscription, other services update their membership copy."],
        ["User suspended or banned", "user.suspended → deny-list in every service, sockets closed, shares stopped. Suspension is temporary and reversible (user.reinstated); a ban is permanent and the email cannot register again."],
        ["Account deleted", "user.deleted → each service hides the user at once (stops shares, leaves groups, expenses show \"former member\"). After 30 days identity publishes user.purge_due → each service purges personal data and answers user.deletion_confirmed; identity tracks that every service has confirmed."],
        ["Group deleted", "group.deleted → each service removes the group's data; media-service deletes the photos from SeaweedFS."],
        ["Data export requested", "user.export_requested → each service writes its part (JSON, photos as links) to a private export bucket and answers user.export_part_ready; when every service has answered, identity builds one ZIP and publishes user.export_ready; notification-service emails a signed link valid 24 hours; the file is deleted after 7 days."],
    ], widths=["22%", "78%"]) + """
<h3>6.7 Common rules for every service</h3>
<p>One error format: <code>{"error": {"code": "RULE_GROUP_FULL", "message": "...", "rule": "group.size.max", "limit": 50}}</code>. Non-members get 404 so group IDs cannot be probed. Requests that create money records or uploads accept an <code>Idempotency-Key</code>. Every service propagates the trace context over HTTP and NATS headers, so one trace shows a request across all the services it touched.</p>
""" + T(
    ["Code", "HTTP", "When"],
    [
        ["<code>RULE_GROUP_FULL</code>, <code>RULE_GROUP_TOO_SMALL</code>", "409", "Group size rule (R-01)"],
        ["<code>RULE_AGE</code>", "403", "Registration or join age rule (R-02, R-03)"],
        ["<code>FEATURE_DISABLED</code>", "403", "Feature switched off for this scope (R-04)"],
        ["<code>RULE_IMAGE_TOO_LARGE</code>, <code>RULE_STORAGE_FULL</code>", "413 / 409", "Image rules (R-05)"],
        ["<code>RULE_SHARE_TOO_LONG</code>", "422", "Share longer than the maximum"],
        ["<code>RULE_CALL_FULL</code>, <code>CALL_ALREADY_ACTIVE</code>", "409", "Call rules (R-06)"],
        ["<code>SPLIT_SUM_MISMATCH</code>, <code>VERSION_CONFLICT</code>", "422 / 409", "Expense checks"],
        ["<code>INVITE_EXPIRED</code>, <code>PHOTO_PROCESSING</code>", "410 / 409", "Invite no longer valid; original not ready yet"],
        ["<code>SESSION_REVOKED</code>, <code>RATE_LIMITED</code>", "401 / 429", "Deny-list hit; too many requests"],
    ], widths=["46%", "12%", "42%"])

s7 = "<h1 class=\"section\">7. Technology stack</h1><p>Every choice below is open source or has a free plan that covers this project. Paid options are in section 12.3.</p>" + T(
    ["Layer", "Choice", "Why"],
    [
        ['<td class="k">Services</td>', "Python 3.12, FastAPI, Pydantic v2, SQLAlchemy 2.0 (async), Alembic, Uvicorn", "One language and one template for all 11 services; OpenAPI generated automatically"],
        ['<td class="k">Shared backend library</td>', "<code>circleup-common</code>", "Token checks and deny-list, errors, logging, OTel, outbox, NATS client, rules SDK, membership guard, HTTP client with retries"],
        ['<td class="k">Ingress</td>', "Traefik v3 (bundled with k3s) + Let's Encrypt", "No extra component on a small VM; TLS, routing, rate limits, WebSockets"],
        ['<td class="k">Event bus</td>', "NATS with JetStream", "Light, very low latency, persistent streams for domain events and plain subjects for location"],
        ['<td class="k">Databases</td>', "PostgreSQL 16, one database per service", "Transactions and constraints for membership and money"],
        ['<td class="k">Cache and live data</td>', "Valkey 8 (open-source, Redis-compatible)", "Live location with time-to-live, presence, deny-list, caches, rate limits"],
        ['<td class="k">Background jobs</td>', "Workers inside the owning service: JetStream consumers, and job tables claimed with <code>FOR UPDATE SKIP LOCKED</code> for reminders and timers", "Jobs stay with the data they work on; no second queue system"],
        ['<td class="k">Object storage</td>', "SeaweedFS with its S3-compatible API (Apache 2.0)", "Presigned uploads and downloads with the normal S3 SDK; no AWS. MinIO is not used: its free edition is in maintenance mode"],
        ['<td class="k">Image processing</td>', "libvips through pyvips", "Fast thumbnails, EXIF removal; pixel and memory limits stop image bombs"],
        ['<td class="k">Calls</td>', "LiveKit server + built-in TURN (self-hosted, Apache 2.0); LiveKit Cloud free plan as fallback", "SFU with simulcast; SDKs for web and React Native"],
        ['<td class="k">Web app</td>', "React 18, TypeScript, Vite, React Router, TanStack Query, Zustand, Tailwind CSS + Radix UI; installable PWA", "Server-state cache that events can update; Web Push on every browser"],
        ['<td class="k">Admin portal</td>', "React, TypeScript, Vite, Ant Design 5", "Tables and forms out of the box"],
        ['<td class="k">Mobile app</td>', "React Native with Expo (development builds, expo-router); Android first", "Shares TypeScript packages with web"],
        ['<td class="k">Maps</td>', "MapLibre (web and React Native) with OpenFreeMap tiles", "Free, no API key, same renderer everywhere"],
        ['<td class="k">Mobile native</td>', "expo-location + expo-task-manager; @livekit/react-native; react-native-callkeep; react-native-voip-push-notification (iOS, only with an Apple account); Expo config plugins", "Background location; native ringing"],
        ['<td class="k">Messaging providers</td>', "Email: Brevo free SMTP, Mailpit locally. Push: FCM (Android), Web Push with VAPID keys (web). APNs and SMS (MSG91) are adapters, off until approved", "Free for every channel the MVP needs"],
        ['<td class="k">API clients</td>', "OpenAPI → openapi-typescript + openapi-fetch, one client per service in <code>packages/api-client</code>", "Typed calls from web, admin and mobile"],
        ['<td class="k">Repository</td>', "Monorepo: pnpm + Turborepo (TypeScript), uv workspaces (Python)", "Change a service, its contract and its screens in one pull request"],
        ['<td class="k">Infrastructure as code</td>', "OpenTofu (open-source Terraform fork) with the Oracle Cloud provider; cloud-init for the VM", "Every Oracle resource is code reviewed in a PR; a CI check allows only Always Free shapes"],
        ['<td class="k">Containers and deploy</td>', "Docker (arm64 images), Helm charts from one shared chart, k3s; Docker Compose for local", "Same charts for staging and production"],
        ['<td class="k">CI/CD and registry</td>', "GitHub Actions with path filters; GitHub Container Registry (GHCR); Tailscale to reach the VMs", "Only changed services are tested, built and deployed"],
        ['<td class="k">Secrets</td>', "SOPS + age (encrypted in Git), applied as k3s Secrets", "No paid secrets manager"],
        ['<td class="k">Observability</td>', "OpenTelemetry, Prometheus, Grafana, Loki, Tempo, GlitchTip (error tracking, Sentry-compatible)", "Traces across services from day one"],
        ['<td class="k">Security tooling</td>', "Semgrep, gitleaks, Trivy (also SBOMs and IaC scans), Dependabot, cosign, OWASP ZAP", "Scans in every pipeline; only signed images are deployed"],
        ['<td class="k">Testing</td>', "pytest, Hypothesis, testcontainers (PostgreSQL, Valkey, NATS, SeaweedFS), Schemathesis, Vitest, Playwright, Maestro, k6, <code>lk load-test</code>", "Section 15"],
    ], widths=["19%", "43%", "38%"])

s8 = """<h1 class="section">8. Stage A services (MVP)</h1>
<h3>8.1 identity-service · """ + who(NK) + """</h3>
<ul>
<li>Sign-up with email and a one-time code, display name, date of birth and country; the registration age rule (R-02) is checked here. Phone sign-up with SMS uses the same flow through an SMS adapter that stays off until paid SMS is approved. OTP: 6 digits, 5 minutes, 5 attempts, rate limits per address and IP. The code is sent by publishing <code>auth.otp_requested</code>. <b>No account probing:</b> asking for a code gives the same reply in the same time whether or not the address has an account, and the next screen never says which.</li>
<li>Sign-up shows a short consent notice (what is collected, why, how to withdraw, grievance contact) and records the notice version and time.</li>
<li>Access token 15 minutes; refresh token 30 days, rotated on every use, stored hashed; reuse of an old one revokes the session family. Web keeps it in an HttpOnly cookie, mobile in Keychain/Keystore.</li>
<li>Admin login with password and TOTP; admin roles and scope in the token. Organizations (Stage B) live here and are managed through <code>/admin/v1/orgs*</code>.</li>
<li>Tables: users, orgs, sessions, otp_attempts, consents, admin_users, deletion_requests, export_requests. Publishes the <code>user.*</code>, <code>session.revoked</code> and <code>auth.otp_requested</code> events.</li>
</ul>
<h3>8.2 rules-service · """ + who(NV) + """</h3>
""" + T(
    ["Rule key", "Default", "Allowed", "Enforced by", "Stage"],
    [
        ["<code>group.size.min</code> / <code>.max</code>", "2 / 50", "2-500, min ≤ max", "group-service", "A"],
        ["<code>age.registration.min</code> / <code>.max</code>", "18 / 120", "min ≥ 18 (A-04)", "identity-service", "A"],
        ["<code>age.join.min</code> / <code>.max</code>", "18 / 120", "within registration range", "group-service", "A"],
        ["<code>feature.location / images / expenses / calls / events</code>", "on", "on / off", "owning service + apps", "A"],
        ["<code>image.max_size_mb</code>, <code>image.storage_per_group_mb</code>", "20, 2048", "1-50, 100-20480", "media-service", "A"],
        ["<code>location.max_share_minutes</code>", "480", "15-1440", "location-service", "A"],
        ["<code>call.max_participants</code>, <code>call.max_duration_min</code>", "8, 120", "2-16, 10-480", "call-service", "seeded A, used B"],
        ["Region and organization scopes, impact preview, scheduled changes, restore", "", "", "rules-service", "B"],
    ], widths=["38%", "10%", "17%", "19%", "16%"]) + """
<p>Rules are addressed as <code>/admin/v1/rules/{scope}/{key}</code>, for example <code>/admin/v1/rules/platform/group.size.max</code> or <code>/admin/v1/rules/org:42/feature.calls</code>. Stage A stores values at platform level with version history and audit. Stage B adds region and organization values, resolved organization first, then region, then platform. Every change is validated against the key's schema and related keys (min ≤ max). The image storage default keeps a group to 2 GB, which also bounds disk use on the free VM.</p>
<h3>8.3 group-service · """ + who(PV) + """</h3>
<ul>
<li>Membership states: invited → active, declined or expired; active → left or removed. Roles: one owner, members.</li>
<li>Invite links: random 128-bit token stored as a hash, 7-day default expiry, optional maximum uses, revocable. Phone and email invites go to existing users in the app; people without an account get an email (or an SMS, once approved) through notification-service. Either way the inviter sees the same "Invite sent", so invites cannot be used to find out who has an account; lookups are rate-limited per inviter.</li>
<li>Accepting runs in one transaction with <code>SELECT … FOR UPDATE</code> on the group, so two people cannot take the last seat. Age is read from the token; the size and age rules come from the rules SDK.</li>
<li>The owner must transfer ownership before leaving (A-06). Nobody is added without accepting.</li>
</ul>
""" + figure(d_join_seq(), "Figure 4. Accepting an invite across services.") + """
<h3>8.4 realtime-gateway and location-service · """ + who(PV) + """</h3>
<ul>
<li><b>realtime-gateway</b> keeps the apps' WebSocket connections. On connect it checks the ticket and subscribes the connection to the user's groups (from its membership copy).</li>
<li><b>Ordering across replicas:</b> one <i>sequencer</i> consumer (a JetStream queue consumer shared by the replicas) takes each group event, gives it the next number for its group with a Valkey <code>INCR</code>, appends it to a capped per-group replay stream (last 500 events or 10 minutes), and republishes it to every replica. After a reconnect the app sends its last number and gets the missed events, or refetches if it is too far behind. Location updates skip the sequencer: the newest point simply wins.</li>
<li><b>location-service</b> owns share sessions and pins (in its database, pins expire after 24 hours) and the latest point per sharer (in Valkey with a time-to-live). Live points are never written to PostgreSQL and no history is kept.</li>
<li>Live shares last 15 minutes, 1 hour or 8 hours (capped by the rule). The app sends a point every 3 seconds while moving and every 15 seconds when still. In the background, Android uses a foreground service with a visible notification (task MK-A6); iOS uses background location mode once an iOS build exists.</li>
<li>location-service also handles the side effects in Stage A: switching location off stops every share in that scope, and a member who leaves or is removed stops sharing in that group.</li>
</ul>
""" + figure(d_location_seq(), "Figure 5. Live location across services.") + figure(d_location_budget(), "Figure 6. Latency budget for one update, sharer to viewer, including the two NATS hops.") + """
<div class="box info"><b class="t">Privacy built in</b>Sharing is always started by the sharer, for one group, for a fixed time, with a visible banner and one-tap stop. No history. Coordinates are kept out of logs and traces. No admin screen shows locations. Leaving or being removed stops the share.</div>
<h3>8.5 media-service and media-worker · """ + who(MK) + """</h3>
""" + figure(d_upload_seq(), "Figure 7. Photo upload: the preview makes the photo visible before the original finishes.") + """
<ul>
<li><b>Why this meets 10 MB in 5 s on 4G (N-06):</b> a raw 10 MB file takes 7-10 s on an 8-12 Mbit/s 4G uplink, so the phone re-encodes it first (2560 px long edge, quality 0.82, usually 1.5-3 MB, which also removes EXIF). It uploads a 40 KB preview, which members see within about a second, then uploads the original straight to storage in <b>one request</b> (about 2-3 s). Files above 8 MB, which re-encoding should never produce, fall back to a multipart upload with 5 MiB parts.</li>
<li><code>preview-complete</code> checks that the preview object exists and is a small image, then publishes <code>photo.added</code>. <code>complete</code> checks the original's size and publishes <code>photo.uploaded</code>.</li>
<li><b>Image-bomb limits:</b> before decoding, the worker reads only the header and rejects images over 50 megapixels or over 200 MB decoded; libvips runs with memory and time limits, and the worker container has a 512 MB limit, so one crafted file cannot exhaust the VM.</li>
<li>The worker checks the real file type, strips any remaining EXIF (including GPS), and makes 256 px and 1024 px thumbnails, then publishes <code>photo.ready</code>. <b>Until then only the preview can be downloaded</b> (the original returns <code>PHOTO_PROCESSING</code>); a file that fails the checks is deleted with <code>photo.rejected</code> and its quota released.</li>
<li>Size limit checked at start and on completion; storage per group reserved atomically at start, released after 1 hour if the upload never completes. Downloads use signed URLs valid for 5 minutes; buckets are private.</li>
</ul>
<h3>8.6 notification-service v1 · """ + who(NK) + """</h3>
<p>Stage A sends OTP and invite emails through Brevo's free SMTP (Mailpit on laptops), consuming <code>auth.otp_requested</code> and <code>group.member_invited</code>. Templates, de-duplication keys and retries are in place from the start, so Stage B only adds channels. The free plan allows 300 emails a day, enough for development, testing and the demo.</p>
"""

s9 = """<h1 class="section">9. Stage B services</h1>
<h3>9.1 expense-service · """ + who(MK) + """</h3>
<p>All amounts are integers in minor units (paise) in <code>BIGINT</code> columns; no floating point anywhere on the money path.</p>
""" + T(
    ["Split", "Rule"],
    [
        ["Equal", "Each gets ⌊total ÷ n⌋; the leftover paise go one each to the first participants sorted by user ID."],
        ["Exact amounts", "Must add up to the total, otherwise 422 <code>SPLIT_SUM_MISMATCH</code>."],
        ["Percentage", "Basis points adding up to 10,000; each gets ⌊total × bp ÷ 10,000⌋; leftover paise to the largest remainders, ties broken by user ID."],
    ], widths=["16%", "84%"]) + """
<ul>
<li>A constraint trigger declared <code>DEFERRABLE INITIALLY DEFERRED</code> rejects, at commit, any expense whose shares do not add up; balances in a group always sum to zero, and a nightly job checks it.</li>
<li><b>Simplify debts:</b> net balances, then repeatedly match the largest debtor with the largest creditor (ties broken by user ID); at most n − 1 payments, exact to the paisa, same answer every time.</li>
<li>Edits create versions; deletes write a reversing entry; optimistic locking returns 409 on conflicting edits. Settlements can be confirmed or disputed.</li>
<li>Example: ₹100.00 split equally among three → 3,334 + 3,333 + 3,333 paise.</li>
</ul>
<h3>9.2 call-service and LiveKit · """ + who(PV) + """</h3>
""" + figure(d_call_seq(), "Figure 8. Starting a call, ringing and joining.") + """
<ul>
<li>One active call per group. Join tokens are per user and per room and expire in 2 minutes. The participant limit is enforced by call-service and on the LiveKit room; a timer warns 5 minutes before the maximum duration and then ends the room. A ring nobody answers within 45 seconds becomes <code>call.missed</code>.</li>
<li><b>Under 5 s to connect:</b> the callee's app fetches its join token as soon as the ring arrives, before the user taps Accept; UDP first with TURN over TLS on port 443 as fallback. Typical join to first audio: 1-1.5 s.</li>
<li><b>8+ people with stable audio:</b> the SFU forwards each stream once; Opus with DTX and error correction; audio has priority; video uses simulcast, dynacast and adaptive stream.</li>
<li><b>Capacity:</b> the free VM runs a handful of calls at once, enough for development and the demo. LiveKit Cloud's free plan (100 participants at once, 5,000 minutes a month, hard cap so it never bills) is the fallback if the VM's network causes trouble. 500 concurrent calls need paid capacity, sized from the Stage C measurements (section 15).</li>
<li><b>Ringing:</b> high-priority FCM with a full-screen call screen on Android (the app declares <code>USE_FULL_SCREEN_INTENT</code>, which Android 14+ requires and Google Play allows for calling apps); Web Push or the open WebSocket on web. On iOS, VoIP push with CallKit only when an Apple account is approved, and only for <code>call.ringing</code>, because iOS requires every VoIP push to show a call.</li>
</ul>
<h3>9.3 event-service · """ + who(NV) + """</h3>
<ul>
<li>Events with title, times (UTC plus time zone), place (name and coordinates), RSVP yes, no or maybe.</li>
<li>Reminders (24 h and 1 h by default) are rows in the service's own job table, claimed with <code>FOR UPDATE SKIP LOCKED</code>. Firing marks the job done and writes <code>event.reminder_due</code> to the outbox in the same transaction; notification-service de-duplicates on the reminder ID. Each reminder is therefore delivered once, even after a restart or a redelivery.</li>
<li>\"Start event call\" asks call-service to start a call linked to the event and ring members who said yes or maybe; \"notify everyone\" publishes <code>event.notify_requested</code>, which becomes a push with a join button.</li>
</ul>
<h3>9.4 notification-service v2 · """ + who(NK) + """</h3>
<p>Adds push through FCM (Android) and Web Push (every browser, including the web app added to an iPhone home screen on iOS 16.4 or later); device tokens; an in-app inbox; per-group mute and quiet hours; priorities (ringing, realtime, normal); removal of invalid tokens. The APNs adapter (with VoIP) is built and tested with a mock, then switched on only if an Apple account is approved.</p>
<h3>9.5 admin-service · """ + who(NK) + """</h3>
<ul>
<li>Admin actions on users (suspend, ban, reinstate, sign out everywhere) and groups (disable, delete), carried out by calling the owning service. A suspension is temporary and can be lifted; a ban is permanent.</li>
<li>Reports from members (user, group, photo, event) with a queue, assignment and outcomes; the reporter is told the result.</li>
<li>Central, append-only audit log fed by <code>audit.recorded</code> events from every service.</li>
<li>Admin roles: super admin, region admin, organization admin, moderator, read-only support, each limited to its scope by the service that receives the request.</li>
</ul>
"""

s10 = """<h1>10. Client applications</h1>
<ul>
<li><b>One web app, one mobile app, one admin portal.</b> Each has a shell (navigation, layout, auth, config, realtime) owned by one person. Feature screens live in feature folders owned by the person who owns that service, for example <code>apps/mobile/features/photos</code> is Mohan Kumar's and <code>apps/web/features/location</code> is Pavitra's.</li>
<li><b>Shared packages:</b> <code>api-client</code> (generated per service), <code>realtime</code> (WebSocket client with ticket, resync and sequence numbers), <code>domain</code> (money formatting, split preview for display only, time zones), <code>config</code> (loads <code>/v1/config</code>, reacts to <code>config.updated</code> with jitter, hides switched-off features), <code>ui-tokens</code>.</li>
<li><b>Mobile:</b> Android first. Expo development builds (native call and background modules), MMKV cache so the app opens instantly, deep links for invites, permissions asked only when needed. APKs are built locally or on the EAS free plan and installed directly; store listings are optional (section 12.3).</li>
<li><b>Web:</b> installable PWA with a service worker for Web Push; location sharing only while the tab is open; WCAG 2.1 AA for core flows. iPhone users use the web app until an iOS build exists.</li>
<li><b>Admin portal:</b> screens shown by role, but every action is checked again by the service.</li>
<li><b>Same look everywhere:</b> one color palette, type scale and spacing scale in <code>packages/ui-tokens</code>, used by web, admin and mobile; no color is written directly in a screen, and a lint rule rejects raw hex values in feature folders.</li>
<li><b>Four states on every screen:</b> each screen is built and checked with data, with no data (an empty state that says what to do next), with an app error (a message and a retry, never a blank screen or a raw error), and with the server down or offline (cached data where possible, a clear offline banner, automatic retry). These four states are part of "done" for every screen story.</li>
</ul>
"""

s11 = """<h1>11. Repository and service template</h1>
<table><thead><tr><th>Path</th><th>Contents</th></tr></thead><tbody>
<tr><td><code>services/&lt;name&gt;/</code></td><td>One folder per service: <code>app/</code> (api, domain, db, events), <code>migrations/</code>, <code>tests/</code>, <code>Dockerfile</code>, <code>chart-values.yaml</code>, <code>README.md</code> with owner and runbook link</td></tr>
<tr><td><code>libs/circleup-common/</code></td><td>Shared Python library (token checks, deny-list, errors, outbox, NATS, rules SDK, membership guard, telemetry)</td></tr>
<tr><td><code>contracts/</code></td><td><code>openapi/&lt;service&gt;.json</code> and <code>events/&lt;type&gt;.v1.json</code></td></tr>
<tr><td><code>apps/web</code>, <code>apps/admin</code>, <code>apps/mobile</code></td><td>Client applications with feature folders</td></tr>
<tr><td><code>packages/</code></td><td>Shared TypeScript packages</td></tr>
<tr><td><code>deploy/</code></td><td><code>compose/</code>, <code>helm/</code> (shared chart + values per environment), <code>traefik/</code> (routes), <code>infra/</code> (OpenTofu for the Oracle VM, network, firewall rules and bucket; encrypted state in Object Storage), <code>vm/</code> (cloud-init and k3s setup), <code>secrets/</code> (SOPS-encrypted)</td></tr>
<tr><td><code>docs/</code></td><td>Architecture, decision records, requirements, runbooks, reports</td></tr>
<tr><td><code>tests/</code></td><td>Cross-service E2E (Playwright), mobile flows (Maestro), load scripts (k6)</td></tr>
</tbody></table>
<p>A new service is created from the template with one command and starts with health checks, telemetry, an outbox, a test setup and a Helm values file. CODEOWNERS maps each folder to its owner so the right person reviews each change.</p>
"""

free_rows = [
    ("Servers", "Oracle Cloud Always Free: Ampere A1 VM (arm64) with k3s", "2 OCPU and 12 GB RAM per account, 200 GB block storage, 10 TB outbound traffic a month; home region only; a card is needed to sign up (verification only); idle VMs are reclaimed (below)", "Pay-as-you-go VMs or managed Kubernetes"),
    ("Ingress and TLS", "Traefik (in k3s) + Let's Encrypt", "None that matter here", "–"),
    ("Domain name", "DuckDNS subdomain", "Free; one subdomain per environment", "Own domain (yearly fee)"),
    ("Database, cache, bus", "PostgreSQL, Valkey, NATS in containers on the VM", "Backups are our job (NK-A7)", "Managed services"),
    ("Photo storage", "SeaweedFS (S3 API) on the VM disk", "Shares the 200 GB disk; group storage rules bound it", "S3-compatible cloud storage"),
    ("Backups off the VM", "Oracle Object Storage + weekly copy on a team laptop", "20 GB free; database dumps first, photos while they fit", "More object storage"),
    ("Email", "Brevo free SMTP; Mailpit on laptops", "300 emails a day, \"Sent with Brevo\" footer, no card", "Brevo paid plan"),
    ("SMS", "None: email OTP only (adapter built, off)", "–", "MSG91 with DLT registration, paid per message"),
    ("Push", "FCM (Android), Web Push (web, iPhone home-screen app)", "Free", "APNs needs the Apple Developer Program"),
    ("Maps", "OpenFreeMap tiles", "Free, no key, donation-funded", "MapTiler or self-hosted tiles"),
    ("Calls", "LiveKit + TURN on the VM; LiveKit Cloud free plan as fallback", "Free plan: 100 participants at once, 5,000 minutes a month, hard cap", "More media servers or LiveKit Cloud paid"),
    ("CI/CD and images", "GitHub Actions + GHCR", "Public repo: free; private repo: 2,000 minutes a month, so path filters and build cache matter; GHCR storage currently free", "Paid minutes"),
    ("Observability, errors", "Prometheus, Grafana, Loki, Tempo, GlitchTip on the VM", "7-day retention to fit the VM", "Grafana Cloud, Sentry"),
    ("Infrastructure as code", "OpenTofu with the Oracle Cloud provider", "Free and open source; state kept encrypted in the free Object Storage bucket", "–"),
    ("Secrets, admin access", "SOPS + age; Tailscale free plan for SSH and the k3s API", "Free for a small team", "–"),
    ("Mobile builds", "Local Android builds and the EAS free plan; APK installed directly", "EAS free plan has a monthly build limit; local builds have none", "Google Play (US$25 once); Apple (US$99 a year)"),
    ("Load testing", "k6 and lk load-test from laptops or CI against staging", "Reduced scale (section 15)", "Temporary paid environment for a full-scale run"),
]
paid_rows = [
    ("Apple Developer Program", "US$99 a year", "iOS app on iPhones, APNs push, VoIP ringing, TestFlight", "iPhone users use the web app (PWA) with Web Push; the demo phone is Android"),
    ("SMS OTP and SMS invites", "Per message + DLT registration", "Phone-number sign-up and invites to people without the app", "Email OTP; invite by link or email"),
    ("Full-scale load test", "A few hours of paid servers", "Measured proof of 5,000 users and 500 calls (N-08)", "Reduced-scale run + capacity model in the report"),
    ("High availability", "Second paid server or managed services", "Surviving a VM failure without downtime", "Nightly backups and a timed restore drill"),
    ("Google Play listing", "US$25 once", "Store install and Play internal testing", "Signed APK installed directly"),
]
mem_rows = [
    ("k3s, Traefik, system pods", "0.7"), ("11 services (1 replica each) + media-worker", "2.5"), ("PostgreSQL (11 databases + GlitchTip)", "1.5"),
    ("Valkey, NATS JetStream", "0.6"), ("SeaweedFS", "0.5"), ("LiveKit + TURN", "1.0"), ("Prometheus, Loki, Tempo, Grafana", "1.5"), ("GlitchTip", "0.5"),
    ("<b>Total (estimate)</b>", "<b>8.8 of 12</b>"),
]
opts = [
    ("How it runs", "Oracle free VMs + k3s", "Paid VMs + k3s", "Managed Kubernetes (EKS, GKE, AKS)"),
    ("Running cost", "₹0", "Low", "Highest"),
    ("Can prove 5,000 users and 500 calls", "No: reduced scale + capacity model", "Yes, if sized up", "Yes"),
    ("High availability", "No: restore from backup", "Partly", "Yes"),
    ("Autoscaling", "No", "Manual", "Yes"),
    ("Same images and Helm charts", "Yes", "Yes", "Yes"),
]
s12 = """<h1 class="section">12. Deployment and cost</h1>
<div class="box"><b class="t">Decision: free by default</b>Staging and production run on <b>Oracle Cloud Always Free</b> Ampere A1 virtual machines with <b>k3s</b>, one VM per environment, each in a different team member's own free account. All software is open source; the outside services used have free plans with no card. Moving to paid hosting later is a redeploy of the same images and Helm charts, not a rewrite.</div>
<h3>12.1 Free stack, need by need</h3>
""" + T(["Need", "Free default", "Free limits and caveats", "Paid upgrade if approved"], [[f"<b>{a}</b>", b, c, d] for a, b, c, d in free_rows],
        widths=["14%", "27%", "35%", "24%"]) + """
<h3>12.2 What runs on one free VM</h3>
""" + figure(d_free(), "Figure 9. One Oracle Always Free VM per environment. Staging from week 4; production on a second VM from week 10.") + """
<div class="grid2"><div>""" + T(["Component", "Memory (GB)"], [list(r) for r in mem_rows], widths=["72%", "28%"]) + """</div>
<div class="box warn"><b class="t">Keeping the free VM</b>Oracle reclaims an Always Free VM that stays idle for 7 days, meaning CPU, network and (for A1) memory all under 20 % at the 95th percentile. A running CircleUp stack uses well over 20 % of memory, so this should not trigger, but a stack that is shut down will be reclaimed: never leave a VM empty. A1 capacity in a region is sometimes unavailable at creation time; NK-A7 starts in week 3 to leave time to retry. Memory figures are estimates, measured in NK-B5.</div></div>
<h3>12.3 What free cannot do, and the paid items that need approval</h3>
""" + T(["Item", "Cost", "Needed for", "Free fallback used instead"], [[f"<b>{a}</b>", b, c, d] for a, b, c, d in paid_rows],
        widths=["19%", "17%", "32%", "32%"]) + """
<div class="box warn"><b class="t">Guard rails against surprise bills</b>No AWS account and no S3. Oracle accounts stay on the free tier (not upgraded), and only shapes marked Always Free are created: resources are created only through OpenTofu, and a CI check fails any plan that uses a shape outside the Always Free list. GitHub Actions spending limit at zero. LiveKit Cloud's free plan stops at its cap instead of billing. Brevo, Expo, DuckDNS and Tailscale free plans need no card. Any paid item above is used only after approval.</div>
<h3>12.4 If money is approved later</h3>
""" + T(["", "Default · free VMs", "Option · paid VMs", "Option · managed Kubernetes"], [[f"<b>{a}</b>", b, c, d] for a, b, c, d in opts], widths=["25%", "25%", "25%", "25%"]) + """
<h3>12.5 Environments</h3>""" + T(
    ["Environment", "When", "Shape"],
    [
        ["Local", "From week 1", "Docker Compose with profiles; SeaweedFS, Mailpit, Valkey, NATS, PostgreSQL in containers"],
        ["Staging", "From week 4", "Free VM 1 with k3s: all services, data stores, LiveKit and observability; load tests run here"],
        ["Production", "From week 10", "Free VM 2 (another member's own account), same scripts and charts; deploys with manual approval; nightly backups"],
    ], widths=["16%", "16%", "68%"]) + """
<h3>12.6 Pipeline</h3>""" + figure(d_cicd(), "Figure 10. Per-service pipeline: only the services a change touches are tested, built and deployed.") + """
<p>Images are built for arm64, the VMs' architecture; laptops build from source with Compose. Database migrations follow expand-then-contract and run as a pre-deploy job per service. Each service deploys independently with a rolling update and can be rolled back on its own. CI reaches the VMs through Tailscale, so neither SSH nor the k3s API is open to the internet. Every image gets an SBOM (Trivy) and a keyless cosign signature from the GitHub Actions identity; the deploy job verifies the signature before the Helm upgrade. The VMs install OS security updates automatically (unattended-upgrades) and get k3s patch releases monthly. Owner of CI/CD and hosting: Nandha Kumar.</p>
"""

s13 = """<h1>13. Observability</h1>
<p>From the template, every service emits structured logs, RED metrics (rate, errors, duration) and traces through OpenTelemetry. Trace context crosses HTTP and NATS, so one trace follows a request through the ingress and every service it touches. Errors go to GlitchTip. A redaction filter in the shared logging setup masks emails, phone numbers, tokens, one-time codes and coordinates in every log line, trace attribute and error report; a test fails if a known secret pattern reaches the logs. Retention is 7 days to fit the free VM; alerts go out by email.</p>
""" + T(
    ["Target", "Metric", "Objective"],
    [
        ["N-01 join visible", "<code>invite_join_visible_seconds</code>", "p95 under 2 s"],
        ["N-02 location", "<code>location_e2e_latency_seconds</code> (client reported)", "p95 under 3 s"],
        ["N-03 call connect", "<code>call_connect_seconds</code> (client reported)", "p95 under 5 s"],
        ["N-04 call audio", "LiveKit audio loss and jitter", "loss under 2 %, jitter under 30 ms"],
        ["N-05 ledger", "<code>ledger_invariant_violations</code>", "always 0"],
        ["N-06 photo shared", "<code>photo_shared_seconds</code> (client reported)", "p95 under 5 s"],
        ["R-07 rule propagation", "<code>rule_propagation_seconds</code>", "under 5 s"],
        ["Event bus health", "NATS consumer lag and redeliveries per service", "lag under 1 s"],
        ["Service health", "Availability and p95 latency per service", "99.5 % on one VM; reads under 300 ms"],
        ["Free-tier health", "VM CPU, memory, disk; Brevo emails sent today", "disk under 80 %; emails under 250"],
    ], widths=["22%", "48%", "30%"]) + """
<p>Dashboards: overview, one per service, realtime and location, calls, media, money and rules, event bus, VM and free-tier limits. Alerts use burn rates and link to runbooks.</p>
"""

s14 = """<h1 class="section">14. Security and threat model</h1>
<p>Baseline: TLS everywhere (Let's Encrypt); disks encrypted at rest by Oracle; backups encrypted with age; secrets encrypted with SOPS (never in plain text in Git); least-privilege credentials per service for databases, Valkey and NATS; k3s network policies between services; only ports 80, 443 and the LiveKit and TURN ports open; SSH and the k3s API reachable only over Tailscale; Oracle resources only through OpenTofu; automatic OS security updates; only signed images deployed, each with an SBOM; browser security headers and a CORS allowlist; personal data redacted from logs; rate limits at Traefik; input validation with Pydantic; OWASP ASVS level 2 and MASVS checklists.</p>
""" + T(
    ["Threat", "Mitigation"],
    [
        ["Request reaches a service without passing the ingress", "Only Traefik is exposed; every service verifies the token itself"],
        ["Suspended user or stolen session keeps a valid token", "session.revoked and user.suspended put it on a deny-list in every service at once"],
        ["A compromised service publishes fake events (for example a fake member_joined)", "NATS users per service allow publishing only that service's own subjects; events carry their source"],
        ["A service reads another service's data", "Separate database users and databases; separate Valkey users; no shared credentials"],
        ["Modified app skips size or age checks", "Rules enforced in the owning service; rule-bypass tests call APIs directly"],
        ["Account takeover through OTP guessing or a stolen refresh token", "Attempt limits, rate limits, CAPTCHA; token rotation with reuse detection"],
        ["Admin account compromised", "TOTP, separate host name, short sessions, scoped roles checked in each service, central audit log"],
        ["Location stalking or leak", "Consent per share, auto-expiry, no history, member-only delivery, no admin view, redacted logs"],
        ["Reading another group's data by changing IDs", "Membership guard in the shared library; 404 for non-members; authorization tests per service"],
        ["Malicious or oversized file; GPS in EXIF", "Original not downloadable until the worker has checked it; private buckets, 5-minute signed URLs; EXIF stripped on device and server"],
        ["Uninvited person joins a call; forged LiveKit webhook", "Per-user, per-room tokens valid 2 minutes; membership checked; webhook signatures verified; encrypted media"],
        ["Floods of connections, uploads or emails", "Traefik rate limits, connection caps, per-group quotas, OTP limits; Brevo's daily cap is a hard stop"],
        ["Event replayed or delivered twice", "Event IDs with de-duplication in every consumer; idempotency keys on APIs"],
        ["Loss of the VM or of the free account", "Nightly encrypted backups off the VM; timed restore drill onto a fresh VM (NK-C3)"],
        ["Compromised dependency or pipeline", "Pinned dependencies, Dependabot, Trivy, protected branches, required reviews, no long-lived keys in CI"],
        ["Script injection (XSS), clickjacking or cross-site requests in the browser", "CSP without inline scripts, frame-ancestors none, HSTS, CORS allowlist; SameSite=Strict refresh cookie plus a custom header; React escaping, no user-written HTML"],
        ["Someone tests which emails or phone numbers have accounts", "Same reply and timing for code requests and invites whatever the account state; rate limits per IP and per inviter"],
        ["Image crafted to exhaust memory when decoded (image bomb)", "Pixel and decoded-size limits read from the header before decoding; libvips limits; 512 MB worker container"],
        ["Tampered or unknown image deployed", "SBOM for every image; cosign signature checked before every deploy"],
        ["Personal data leaks through logs or error reports", "Redaction filter in the shared library; log-leak test in CI"],
        ["Unpatched VM or cluster", "Automatic OS security updates; monthly k3s patch upgrade; weekly Trivy scan of running images"],
        ["Cloud resources changed by hand, or a paid shape created by mistake", "OpenTofu only; plan reviewed in the PR; CI check allows only Always Free shapes"],
    ], widths=["42%", "58%"]) + """
<h3>Security incident response</h3>
<p>A security incident is any suspected unauthorized access to personal data, leaked secret, or compromised account, service or VM. The runbook (NK-C4) is rehearsed once as a tabletop exercise in Stage C (NK-C2).</p>""" + T(["Step", "What happens"], [
    ["1. Detect", "Alerts, GlitchTip, scanner findings, admin reports or a message from anyone; whoever notices opens an incident issue at once"],
    ["2. Contain", "Revoke sessions through the deny-list; rotate the affected keys (signing key through JWKS, database, NATS, Brevo, SOPS); take a service or route offline if needed"],
    ["3. Assess", "What data, whose, how many people, since when; keep logs and evidence"],
    ["4. Notify", "Under the DPDP Rules 2025: tell the Data Protection Board and each affected user without delay, and send the Board a detailed report within 72 hours"],
    ["5. Recover", "Fix the cause, redeploy signed images, restore from backup if data was changed"],
    ["6. Review", "Blameless review within 5 working days; actions tracked as issues"],
], widths=["14%", "86%"]) + """
<h3>Privacy and retention</h3>
<p>Aligned with India's DPDP Act 2023 and the DPDP Rules 2025 (most of the Rules' duties apply from May 2027; CircleUp follows them from the start). Users under 18 are not admitted in version 1 (A-04). Live points: only while sharing. Pins: at most 24 hours. Photos: until deleted. Personal data: purged 30 days after account deletion in every service through <code>user.purge_due</code>, with confirmations tracked. Call metadata: 90 days; calls are never recorded. Audit log: 1 year.</p>
<p><b>Users' rights in the app:</b> a consent notice at sign-up; <b>download my data</b> (one ZIP from every service, section 6.6); <b>correct</b> name, date of birth (through support, because it gates age rules) and contact details; <b>delete</b> the account; withdraw consent for location by stopping a share or switching it off; and a <b>grievance contact</b> in the app and the privacy notice, answered within 90 days as the Rules require.</p>
"""

load_rows = [
    ("Users", "5,000 connected at once (70 % mobile, 30 % web); about one API request per user every 10 s → about 500 requests/s; 5,000 WebSockets"),
    ("Location", "20 % of users sharing → 1,000 sharers, one point every 3 s → about 330 points/s in; groups of 6 on average → about 1,700 deliveries/s out"),
    ("Calls", "500 rooms with 4 people on average (2,000 participants); 10 % of rooms with 8; video on in 30 % of rooms"),
    ("Joins", "Burst of 50 accepts on one group; 20 joins/s across the platform"),
    ("Photos", "2 uploads/s of 2-3 MB with previews"),
    ("Rules", "One rule change a minute with every client connected (config refetch with jitter)"),
]
s15 = """<h1>15. Testing strategy and load model</h1>
""" + T(
    ["Level", "When", "Tools", "What"],
    [
        ["Unit and property", "Stages A, B (every task)", "pytest, Hypothesis, Vitest", "Logic inside each service and screen; expense splits"],
        ["Service integration", "Stages A, B", "testcontainers (PostgreSQL, Valkey, NATS, SeaweedFS)", "Transactions, locks, outbox, consumers"],
        ["Contract", "Stages A, B", "Schemathesis; JSON Schema checks on events", "Each API matches its OpenAPI; each event matches its schema"],
        ["Authorization and rule bypass", "Stages A, B", "pytest per service", "Non-members, other groups, suspended users, each admin role, every rule"],
        ["End to end", "Stage C (smoke from A)", "Playwright, Maestro", "Two users across web and mobile; admin rule change; push, missed calls, reminders"],
        ["Load", "Stage C", "k6, lk load-test", "The load model below, at reduced scale on staging"],
        ["Resilience", "Stage C", "Staging drills", "Kill pods; restart NATS, PostgreSQL and Valkey; reboot the VM"],
        ["Security", "Scans from A; tests in C", "Semgrep, Trivy, gitleaks, ZAP", "Security test report"],
        ["Acceptance", "End of A (MVP), Stage C (all)", "Test cases from stories", "UAT sign-off"],
    ], widths=["19%", "19%", "26%", "36%"]) + """
<h3>Load model for N-08</h3>
""" + T(["Part", "Assumption at full load"], [[f"<b>{a}</b>", b] for a, b in load_rows], widths=["14%", "86%"]) + """
<div class="box warn"><b class="t">How N-08 is proven without paying</b>The free staging VM (2 OCPU) cannot carry 5,000 users and 500 calls. The load test runs the same mix at the largest scale the VM sustains, measures how many requests, sockets, points and call participants each service handles per CPU core, and turns that into a <b>capacity model</b>: the servers needed for the full load, with their cost. The report says plainly that this is an extrapolation. A full-scale run happens only if a temporary paid environment is approved (section 12.3).</div>
"""

s16 = "<h1>16. Requirement traceability</h1>" + T(
    ["ID", "Met by", "Evidence", "Stage"],
    [
        ['<td class="id">F-GRP</td>', "group-service + group screens", "E2E two-user group flow", "A"],
        ['<td class="id">F-LOC</td>', "location-service, realtime-gateway, location screens, background location", "E2E share and pin; real-device test", "A"],
        ['<td class="id">F-IMG</td>', "media-service + worker, photo screens", "E2E upload, album, download", "A, B"],
        ['<td class="id">F-EXP</td>', "expense-service + expense screens", "Property tests; E2E split and settle", "B"],
        ['<td class="id">F-CAL</td>', "call-service, LiveKit, call screens, push", "E2E call with ringing on Android and web", "B"],
        ['<td class="id">F-EVT</td>', "event-service, event screens, notification-service", "E2E event, RSVP, reminder, event call", "B"],
        ['<td class="id">F-ADM</td>', "admin-service, rules-service, admin portal", "UAT of every admin page", "A, B"],
        ['<td class="id">R-01 to R-03</td>', "group-service (size, join age), identity-service (registration age)", "Rule-bypass tests; concurrent join test", "A"],
        ['<td class="id">R-04</td>', "Every owning service + config in apps", "Switch-off E2E for each feature", "A, B"],
        ['<td class="id">R-05</td>', "media-service", "Size and quota tests, quota race test", "A"],
        ['<td class="id">R-06</td>', "call-service + LiveKit room limits", "Participant and duration tests", "B"],
        ['<td class="id">R-07</td>', "rules-service scopes + rules SDK + config.updated", "Timed E2E test; propagation metric", "A, B"],
        ['<td class="id">N-01</td>', "One transaction in group-service, event published after commit, realtime push", "Join-burst test; metric panel", "A, C"],
        ['<td class="id">N-02</td>', "WebSocket → NATS → location-service → Valkey → NATS → apps; no database writes", "Location-storm test; client histogram", "A, C"],
        ['<td class="id">N-03</td>', "Token fetched while ringing; TURN fallback", "Call load test; real-device timings", "B, C"],
        ['<td class="id">N-04</td>', "SFU, Opus with DTX and FEC, simulcast", "8-device test; LiveKit audio stats", "B, C"],
        ['<td class="id">N-05</td>', "Integer paise, fixed allocation, deferred constraint trigger, nightly check", "Property tests; invariant at 0", "B, C"],
        ['<td class="id">N-06</td>', "Re-encode, preview first, single direct upload", "Throttled and real 4G timings", "A, C"],
        ['<td class="id">N-07</td>', "Each owning service enforces its rules", "Rule-bypass suites; security report", "A, B, C"],
        ['<td class="id">N-08</td>', "Independent scaling per service; capacity model", "Load-test report (reduced scale + model)", "C"],
        ['<td class="id">N-09 to N-11</td>', "Threat model, scans, backups, dashboards, runbooks", "Security and restore drill reports; dashboards; runbooks", "A to C"],
    ], widths=["12%", "44%", "32%", "12%"])

s17 = "<h1 class=\"section\">17. Decision records</h1>" + T(
    ["#", "Decision", "Alternatives", "Consequence"],
    [
        ['<td class="id">01</td>', "Microservices: 11 services by business capability, built over two stages", "Modular monolith (v1)", "Independent ownership and scaling; more moving parts, handled by template, library and tracing"],
        ['<td class="id">02</td>', "Python FastAPI for every service, one template", "Mix of languages", "Anyone can work on any service"],
        ['<td class="id">03</td>', "NATS JetStream as the event bus", "Kafka, RabbitMQ, Redis Streams", "Low latency and light to run; smaller ecosystem than Kafka"],
        ['<td class="id">04</td>', "Database per service, on one PostgreSQL server at first", "Shared schema; one server per service from day one", "Real isolation at low cost; split servers later if needed"],
        ['<td class="id">05</td>', "Traefik as ingress; token checks in every service", "Kong, NGINX, Envoy Gateway", "Bundled with k3s, nothing extra to run; services stay safe even if a request skips the edge"],
        ['<td class="id">06</td>', "RS256 JWT with age, region and org claims; deny-list for revoked sessions", "Session lookups on every call", "No call to identity on the hot path; revocation still immediate"],
        ['<td class="id">07</td>', "Membership copies from events, direct call as fallback", "Call group-service on every request", "Services keep working if group-service is slow"],
        ['<td class="id">08</td>', "Transactional outbox in every publishing service", "Publish without outbox", "No lost events"],
        ['<td class="id">09</td>', "Rules SDK with event-driven cache; each service enforces its own rules", "Central rule-check service", "No extra call per request; rules apply within seconds"],
        ['<td class="id">10</td>', "Monorepo with per-service pipelines", "Repository per service", "One PR can change a service, its contract and its screens"],
        ['<td class="id">11</td>', "Self-hosted LiveKit SFU; LiveKit Cloud free plan as fallback", "Mesh; Twilio, Agora", "Handles 8+ people at no cost; we run the media server"],
        ['<td class="id">12</td>', "Money as integer minor units", "Decimals or floats", "Exact by construction"],
        ['<td class="id">13</td>', "Live points only in Valkey and over NATS; pins in location_db for 24 h", "Store a trail", "Fast and private"],
        ['<td class="id">14</td>', "Direct-to-storage upload with preview first", "Upload through the API", "Meets the 4G target"],
        ['<td class="id">15</td>', "React and React Native (Expo); Android first", "Flutter; native apps", "Shared TypeScript across clients"],
        ['<td class="id">16</td>', "Hosting on Oracle Always Free VMs with k3s", "AWS (EKS, ECS), GCP, Azure", "₹0 running cost; single VM per environment; load proven by model"],
        ['<td class="id">17</td>', "Valkey instead of Redis", "Redis", "Open-source license, same protocol and clients"],
        ['<td class="id">18</td>', "SeaweedFS (S3 API) for photos", "Amazon S3, MinIO", "No cloud bill; same S3 SDK; MinIO's free edition is no longer maintained"],
        ['<td class="id">19</td>', "Email OTP first; SMS behind an adapter", "SMS OTP from day one", "No SMS cost or DLT wait; phone sign-up added only if approved"],
        ['<td class="id">20</td>', "OpenTofu for all Oracle resources", "Creating resources by hand; Terraform", "Reviewable, repeatable VMs; open-source license; free-shape check in CI"],
        ['<td class="id">21</td>', "Signed images with SBOMs; deploy only verified images", "Trust the registry", "A tampered image cannot reach the VMs; known contents for every release"],
    ], widths=["5%", "33%", "24%", "38%"])

own = [
    ("Traefik ingress + auth library", NK, "A"), ("identity-service", NK, "A, B"), ("notification-service", NK, "A, B"), ("admin-service", NK, "B"),
    ("CI/CD, free hosting, observability, backups", NK, "A to C"),
    ("group-service + group screens", PV, "A"), ("realtime-gateway", PV, "A"), ("location-service + location screens", PV, "A"),
    ("call-service, LiveKit + call screens", PV, "B"), ("Load and resilience testing", PV, "C"),
    ("Mobile app shell, auth screens + background location", MK, "A"), ("media-service + photo screens", MK, "A, B"), ("expense-service + expense screens", MK, "B"), ("Mobile E2E and device testing", MK, "C"),
    ("Requirements pack, traceability, UAT", NV, "A to C"), ("Web app and admin portal shells + web auth screens", NV, "A"), ("rules-service + admin rules screens", NV, "A, B"),
    ("event-service + event screens", NV, "B"), ("Admin portal pages for admin-service", NV, "B"), ("Web E2E", NV, "C"),
]
roles = [
    ("Business Analyst: requirements, journeys, rules catalog, acceptance, privacy and safety scenarios", who(NV)),
    ("Backend: APIs, groups, expense engine, rule enforcement, notifications, file storage", "Everyone, per service: " + who(PV) + " (groups), " + who(MK) + " (expenses, file storage), " + who(NV) + " (rules), " + who(NK) + " (notifications)"),
    ("Web: member web app, admin portal", who(NV) + " (shells, admin pages) with each feature's owner"),
    ("Mobile: member app, background location, call UI", who(MK) + " (shell, background location), " + who(PV) + " (call UI)"),
    ("Platform/DevOps: infrastructure as code, CI/CD, realtime and media servers, monitoring, security scanning, backups", who(NK) + "; " + who(PV) + " for the realtime gateway and LiveKit"),
]
s18 = """<h1 class="section">18. Ownership</h1>
<p>Every service and deliverable has one owner who builds it end to end (backend, web screens and mobile screens) and keeps it working. Others review and contribute.</p>
""" + T(["Service or deliverable", "Owner", "Stage"], [[a, who(b), c] for a, b, c in own], widths=["60%", "25%", "15%"]) + """
<h3>Roles in the problem statement</h3>""" + T(["Role", "Covered by"], [list(r) for r in roles], widths=["55%", "45%"]) + """
<h3>Deliverables</h3>""" + T(
    ["Problem statement deliverable", "Owner"],
    [
        ["Requirements pack (stories, rules catalog, traceability matrix)", who(NV)],
        ["Architecture document, decision records, threat model", who(NK) + " (Pavitra reviews realtime and calls)"],
        ["Working web app, mobile app and admin portal, deployed", "Each feature's owner; shells by " + who(NV) + " (web, admin) and " + who(MK) + " (mobile); deployment by " + who(NK)],
        ["Automated tests", "Each service owner; cross-service E2E by " + who(NV) + " (web) and " + who(MK) + " (mobile)"],
        ["Load-test report", who(PV)],
        ["Security test report", who(NK)],
        ["Dashboards, runbooks, restore drill", who(NK)],
        ["Live demo", "Everyone (section 22)"],
    ], widths=["50%", "50%"])

s19 = "<h1 class=\"section\">19. Stage plans per person</h1><p>Shaded columns: Stage A (blue, W1-4), Stage B (amber, W5-9), Stage C (green, W10-12). In Stage A, nobody waits on another person: each cross-person need in the Needs column is covered by a contract frozen in week 1 and a mock until the real service is ready. The separate <i>MVP Plan and Work Split</i> breaks Stage A into stories.</p>"
areas = {
    NK: "Traefik ingress and auth library, identity, notifications, admin-service; CI/CD, free hosting, observability, security testing, backups.",
    PV: "Groups, realtime gateway, location, calls; load and resilience testing.",
    MK: "Mobile app shell and auth screens, background location, photos, expenses; mobile E2E and device testing.",
    NV: "Requirements and acceptance; web and admin shells with web auth screens and the shared color palette; rules, events, admin portal pages; web E2E.",
}
for n in (NK, PV, MK, NV):
    s19 += f'<h2 style="color:{COL[n]}">{n}</h2><p class="small">{areas[n]}</p>' + figure(gantt(n), f"Timeline for {n}.")
    for stg, label in (("A", "Stage A · MVP"), ("B", "Stage B · features"), ("C", "Stage C · test and deploy")):
        rows = [[f'<td class="id" style="color:{COL[n]}">{t[0]}</td>', t[2], nw(wk(t[3], t[4])), t[5], t[6]] for t in PLAN[n] if t[0].split("-")[1][0] == stg]
        s19 += f"<h3>{label}</h3>" + T(["ID", "Task", "Weeks", "Needs", "Done when"], rows, widths=["8%", "46%", "7%", "13%", "26%"])
    s19 += '<div style="break-after: page"></div>'

handoffs = [
    ("W1", "everyone", "everyone", "Contracts frozen on Friday: OpenAPI and event schemas for every MVP service (the .1 story of each service task)"),
    ("W1", NK, "everyone", "Service template, shared library with test tokens, local stack (NK-A1, NK-A2)"),
    ("W1", MK, "everyone", "Generated API clients, mock servers and fake-event publisher (MK-A1.4); FCM and Web Push keys (MK-A2)"),
    ("W1", NV, "everyone", "Color palette tokens and web shell (NV-A2); rules SDK interface with a defaults file (NV-A3.1)"),
    ("W1", PV, "everyone", "packages/realtime client (PV-A2.4)"),
    ("W2", NK, "everyone", "Traefik routes, security headers and token checks (NK-A4)"),
    ("W2", "everyone", "everyone", "Friday: local integration, mocks swapped for the real services"),
    ("W3", PV, "everyone", "Group events and membership API; realtime gateway (PV-A1, PV-A2)"),
    ("W4", NK, "everyone", "identity-service complete; free staging VM with every MVP service (NK-A5, NK-A7)"),
    ("W4", "everyone", "everyone", "Wednesday: staging integration; Friday: MVP demo"),
    ("W5", PV, NV, "LiveKit on staging (PV-B1)"),
    ("W6", NK, "everyone", "Push through FCM and Web Push (NK-B1)"),
    ("W7", PV, NV, "call-service API for event calls (PV-B2)"),
    ("W7", NV, PV, "Scoped rules (NV-B3)"),
    ("W8", NK, NV, "admin-service and organization APIs for portal pages (NK-B4)"),
    ("W8", "Pavitra, Mohan Kumar, Niviya", NK, "Deletion handlers in their services (PV-B4, MK-B3, NV-B2)"),
    ("W9", "everyone", "everyone", "Feature freeze on staging"),
    ("W10", NK, PV, "Production VM live, so staging is free for load tests (NK-C1)"),
    ("W11", PV, "service owners", "Load-test findings to fix (PV-C2)"),
]


def nm(x):
    return who(x) if x in COL else x


s20 = "<h1>20. Handoffs and working agreements</h1>" + T(
    ["Week", "From", "To", "What"], [[f"<b>{a}</b>", nm(b), nm(c), d] for a, b, c, d in handoffs], widths=["7%", "24%", "16%", "53%"]) + """
<ul>
<li><b>Contracts first, then mocks:</b> every service publishes its OpenAPI and event schemas in week 1, frozen on Friday. Until a service is ready, others build against its mock server, fake events, test tokens and the rules defaults file, so nobody waits. After the freeze, changes are additive; a breaking change needs a new version and a note to every consumer.</li>
<li><b>Git workflow:</b> every task is split into stories; each story is a GitHub issue with its points, owner and acceptance criteria, also tracked in the task workbook. Work happens on a branch named after the story; the pull request links its issue (<code>Closes #n</code>), CI must pass, one reviewer approves, and it is squash-merged into <code>main</code>, which closes the issue. Progress shows on the GitHub Projects board.</li>
<li><b>Reviews:</b> every pull request needs one approval from another team member; CODEOWNERS adds the service owner automatically. Changes to <code>libs/circleup-common</code>, <code>contracts/</code> or <code>deploy/</code> are also reviewed by Nandha Kumar.</li>
<li><b>Done means:</b> code and tests merged, contracts updated, deployed to staging, traceability updated, no new high scanner finding; for screens, all four states checked with the shared palette.</li>
<li><b>Rhythm:</b> daily 15-minute stand-up; Friday run of the end-to-end flow on staging; a review at the end of each stage.</li>
<li><b>Decisions:</b> anything that changes this architecture gets a decision record in <code>docs/adr/</code>. Anything that costs money is raised before it is used.</li>
</ul>
"""

s21 = "<h1>21. Risks</h1>" + T(
    ["Risk", "Response"],
    [
        ["Eleven services is a lot for four people", "One template and shared library; Stage A builds only 7; Compose profiles so nobody runs everything"],
        ["Bugs from eventual consistency (event arrives late)", "Membership fallback call; per-group sequence numbers; idempotent consumers; integration tests with NATS"],
        ["Hard to debug across services", "Tracing and correlation IDs from day one; one Grafana view per request"],
        ["Contracts drift between services and apps", "Contract tests in CI; generated clients; schemas versioned in contracts/"],
        ["Free-tier terms change or an account is closed", "Everything is plain containers and Helm charts; the same scripts rebuild on any VM; nightly backups off the VM"],
        ["Oracle has no free A1 capacity when the VM is created, or reclaims an idle VM", "Start in week 3; retry or try the other India region; never leave a VM idle; runbook for rebuild from backup"],
        ["One VM per environment is a single point of failure", "Accepted for zero cost; restore drill gives a measured recovery time; paid upgrade in 12.4"],
        ["The free VM is too small for every service at once", "Memory budget per pod; 7-day retention; one replica each; measured in NK-B5"],
        ["Brevo's 300 emails a day run out during testing", "Mailpit for local and automated tests; Brevo only on staging and production"],
        ["N-08 not proven at full scale", "Capacity model from reduced-scale runs; full run only with approval"],
        ["Store policies: Play background location declaration, full-screen intent; Apple review if iOS is approved", "APK sideloading needs no review; declarations prepared before any store listing"],
        ["If SMS is approved: DLT registration takes weeks", "Start registration the day it is approved; email OTP meanwhile"],
        ["Media servers are new to the team", "LiveKit in Compose from week 5; LiveKit Cloud free plan as a fallback"],
        ["Background location limits on phones", "Show freshness on the map; test on real devices early"],
        ["A breach is handled late or not reported", "Incident runbook with the DPDP steps; tabletop exercise in Stage C; contacts kept in the runbook"],
    ], widths=["40%", "60%"])

demo = [
    ("1", "Sign in with an email code, create \"Goa Trip\", share the invite link", MK, "Android", NK + ", " + PV, "F-GRP"),
    ("2", "Accept on web; the new member appears on the phone at once", NV, "Web", PV, "N-01"),
    ("3", "Live share for 15 minutes from the phone; the web map follows; web drops a pin", MK + " + " + NV, "Android → web", PV, "F-LOC, N-02"),
    ("4", "Photos from both sides; time a 10 MB photo", MK + " + " + NV, "Both", MK, "F-IMG, N-06"),
    ("5", "Dinner split by percentage on web, cab split equally on the phone; simplify; settle", NV + " + " + MK, "Both", MK, "F-EXP, N-05"),
    ("6", "Event, RSVP, start the event call; the phone rings on the lock screen; mute, leave", NV + " + " + MK, "Both", NV + ", " + PV, "F-EVT, F-CAL, N-03, N-04"),
    ("7", "Admin lowers the maximum group size: next invite refused; switches location off: button disappears, no release", NK, "Admin portal", NV, "F-ADM, R-07, N-07"),
    ("8", "Dashboards, load-test, security and restore drill reports", NK, "Grafana, reports", PV + ", " + NK, "N-08 to N-11"),
]


def names(s):
    for n in COL:
        s = s.replace(n, who(n))
    return s


s22 = "<h1>22. Live demo</h1><p>One run with one person on web and one on an Android phone, on production, rehearsed twice in week 12. Mohan Kumar drives the phone and Niviya drives the web app; whoever owns a feature explains it. Steps 1-4 and 7 are also the Stage A milestone demo on staging.</p>" + T(
    ["#", "Step", "Driven by", "Where", "Explained by", "Proves"], [[a, b, names(c), d, names(e), f] for a, b, c, d, e, f in demo],
    widths=["4%", "40%", "17%", "11%", "15%", "13%"])

content = cover + s1 + s2 + s3 + s4 + s5 + s6 + s7 + s8 + s9 + s10 + s11 + s12 + s13 + s14 + s15 + s16 + s17 + s18 + s19 + s20 + s21 + s22
OUT.write_text(page("CircleUp - Microservices Architecture and Delivery Plan", f"CircleUp · Microservices Architecture and Delivery Plan v{VERSION}", content), encoding="utf-8")
print("wrote", OUT)
