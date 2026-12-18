"""Render active review PDFs and regenerate an offline, contract-linked flow guide.

Run after revise_plan.py. Layout uses the existing navy/teal document palette.
Tables are parsed from Markdown. Machine contracts remain separate attachments.
"""
from pathlib import Path
from xml.sax.saxutils import escape
import json
import re
import pymupdf as fitz
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, PageBreak
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont

ROOT = Path("docs v2")
for name, path in [("UI", "segoeui.ttf"), ("Bold", "segoeuib.ttf")]:
    pdfmetrics.registerFont(TTFont(name, "C:/Windows/Fonts/" + path))
STYLES = {
    "body": ParagraphStyle("body", fontName="UI", fontSize=10, leading=14, spaceAfter=8),
    "h": ParagraphStyle("h", fontName="Bold", fontSize=14, leading=19, spaceBefore=9, spaceAfter=8, textColor=colors.HexColor("#0f3d5e"), keepWithNext=True),
    "title": ParagraphStyle("title", fontName="Bold", fontSize=22, leading=28, spaceAfter=15, textColor=colors.HexColor("#0f3d5e")),
    "cell": ParagraphStyle("cell", fontName="UI", fontSize=9, leading=12),
}

def paragraph(text, style="body"):
    text = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", text)
    return Paragraph(escape(text), STYLES[style])

def footer(canvas, doc):
    canvas.setStrokeColor(colors.HexColor("#087e73"))
    canvas.line(40, 35, 555, 35)
    canvas.setFont("UI", 8)
    canvas.drawString(40, 22, "CircleUp · Service-owned policies · Deadline baseline")
    canvas.drawRightString(555, 22, str(doc.page))

def build(name, sources):
    story = []
    for index, source in enumerate(sources):
        if index:
            story.append(PageBreak())
        lines = source.splitlines()
        i = 0
        while i < len(lines):
            line = lines[i].strip()
            i += 1
            if not line:
                continue
            if line.startswith("|"):
                rows = [line]
                while i < len(lines) and lines[i].strip().startswith("|"):
                    rows.append(lines[i].strip())
                    i += 1
                rows = [r for r in rows if not re.fullmatch(r"[| :—\-]+", r)]
                cells = [[paragraph(c.strip(), "cell") for c in row.strip("|").split("|")] for row in rows]
                table = Table(cells, colWidths=[515 / len(cells[0])] * len(cells[0]), repeatRows=1)
                table.setStyle(TableStyle([
                    ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#cde5e9")),
                    ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#f0f5f7")]),
                    ("VALIGN", (0, 0), (-1, -1), "TOP"),
                    ("TOPPADDING", (0, 0), (-1, -1), 5),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
                ]))
                story.extend([table, Spacer(1, 10)])
            else:
                style = "title" if line.startswith("# ") else "h" if line.startswith("## ") else "body"
                story.append(paragraph(line.lstrip("# "), style))
    SimpleDocTemplate(str(ROOT / name), pagesize=A4, leftMargin=40, rightMargin=40, topMargin=38, bottomMargin=45).build(story, onFirstPage=footer, onLaterPages=footer)

sources = {p.name: p.read_text("utf-8") for p in ROOT.glob("0*.md")}
build("CircleUp - Microservices Architecture and Delivery Plan.pdf", [sources["03-architecture.md"], sources["04-delivery.md"]])
build("CircleUp - Stage A Build Plan.pdf", [sources["05-stage-a.md"], sources["04-delivery.md"]])
build("CircleUp - Implementation Guide.pdf", [sources["02-use-cases.md"], sources["03-architecture.md"]])
build("CircleUp - Project Handbook.pdf", list(sources.values()))

api = json.loads((ROOT / "openapi.json").read_text("utf-8"))
tasks = json.loads((ROOT / "source/stage-a-tasks.json").read_text("utf-8"))
cards = []
for title, body in re.findall(r"## (UC-\d+[^\n]*)\n(.*?)(?=\n## |\Z)", sources["02-use-cases.md"], re.S):
    cards.append({"title": title, "body": body.strip()})
cards.append({"title": "Cross-service example · Join and local policies", "body": "Client → APISIX → Groups → Identity eligibility RPC → Groups transaction → Valkey membership.changed → Realtime → authorized members. Groups owns joining policy; Identity evaluates DOB privately."})
cards.append({"title": "Admin example · Media policy edit", "body": "Admin UI → APISIX → Media policy endpoint → Media policy/audit/outbox transaction → Media event stream → affected consumers. A stale version fails. Media applies its own size and quota checks."})
operations = [{"method": method.upper(), "path": "/v1" + path, "id": op["operationId"], "port": op["x-upstream-port"]} for path, methods in api["paths"].items() for method, op in methods.items()]
html = """<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CircleUp flows</title>
<style>body{margin:0;background:#f5f7fa;color:#233649;font:16px/1.6 system-ui}main{max-width:1000px;margin:auto;padding:32px}h1,h2{color:#0f3d5e}article{background:white;padding:24px;margin:20px 0;border-radius:12px}button,select,input{font:inherit;padding:10px;max-width:100%}button{background:#0f3d5e;color:white;border:0;border-radius:6px}li{padding:10px 0}code{overflow-wrap:anywhere}.notice{padding:16px;background:#dcefea}</style>
<main><h1>CircleUp flows and service contracts</h1><p class="notice">Stage A · 21 Dec 2026. Stage B · 4 Jan 2027 provisionally. Each domain owns its policy data and enforcement.</p>
<label for="flow">Journey </label><select id="flow"></select><article><h2 id="title"></h2><p id="body"></p><button id="next">Next journey</button></article><h2>API routes through APISIX</h2><label for="search">Filter routes </label><input id="search" placeholder="Service, route or operation"><ul id="routes"></ul></main><script>
const flows=FLOWS,operations=OPERATIONS;
const pick=document.querySelector('#flow');
flows.forEach((f,i)=>{const o=document.createElement('option');o.value=i;o.textContent=f.title;pick.append(o)});
function show(){const f=flows[Number(pick.value)];document.querySelector('#title').textContent=f.title;document.querySelector('#body').textContent=f.body}
pick.addEventListener('change',show);document.querySelector('#next').onclick=()=>{pick.value=(Number(pick.value)+1)%flows.length;show()};show();
function routes(){const q=document.querySelector('#search').value.toLowerCase();const list=document.querySelector('#routes');list.replaceChildren();operations.filter(o=>JSON.stringify(o).toLowerCase().includes(q)).forEach(o=>{const li=document.createElement('li');li.textContent=o.method+' '+o.path+' → private '+o.port+' · '+o.id;list.append(li)})}
document.querySelector('#search').addEventListener('input',routes);routes();
</script></html>"""
html = html.replace("FLOWS", json.dumps(cards)).replace("OPERATIONS", json.dumps(operations))
(ROOT / "CircleUp - Flows.html").write_text(html, encoding="utf-8")
# Store current, byte-identical machine contracts in the complete PDF.
path = ROOT / "CircleUp - Project Handbook.pdf"
with fitz.open(path) as doc:
    for name in ["openapi.json", "internal.proto", "valkey-events.schema.json"]:
        doc.embfile_add(name, (ROOT / name).read_bytes(), filename=name)
    doc.saveIncr()
print("Rendered four PDFs and", len(cards), "flow walkthroughs with", len(operations), "route entries.")
