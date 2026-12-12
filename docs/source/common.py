"""Shared styles and small HTML/SVG helpers for the CircleUp documents."""
from html import escape

CSS = r"""
@page {
  size: A4;
  margin: 17mm 15mm 18mm 15mm;
  @bottom-left { content: "__FOOTER__"; font: 7.5pt "Segoe UI", Arial, sans-serif; color: #6b7686; }
  @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 7.5pt "Segoe UI", Arial, sans-serif; color: #6b7686; }
}
@page :first { @bottom-left { content: none; } @bottom-right { content: none; } }
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { font-family: "Segoe UI", Arial, sans-serif; font-size: 9.6pt; line-height: 1.45; color: #1d2433; margin: 0; }
h1 { font-size: 17pt; color: #0f3d5e; margin: 0 0 8px; padding-bottom: 5px; border-bottom: 2px solid #127c74; break-after: avoid; }
h2 { font-size: 13pt; color: #0f3d5e; margin: 18px 0 6px; break-after: avoid; }
h3 { font-size: 10.6pt; color: #127c74; margin: 12px 0 4px; break-after: avoid; }
p { margin: 4px 0 7px; }
ul, ol { margin: 3px 0 8px; padding-left: 18px; }
li { margin: 1.5px 0; }
.section { break-before: page; }
code, .mono { font-family: Consolas, "Cascadia Mono", monospace; font-size: 8.6pt; background: #f1f4f8; padding: 0 3px; border-radius: 3px; }
table { width: 100%; border-collapse: collapse; margin: 6px 0 10px; font-size: 8.5pt; line-height: 1.35; }
th { background: #0f3d5e; color: #fff; text-align: left; font-weight: 600; padding: 4px 6px; vertical-align: bottom; }
td { border-bottom: 1px solid #d9e0e8; padding: 4px 6px; vertical-align: top; }
tr { break-inside: avoid; }
tbody tr:nth-child(even) td { background: #f7f9fb; }
td.k, th.k { white-space: nowrap; font-weight: 600; }
td.id { white-space: nowrap; font-family: Consolas, monospace; font-size: 8pt; color: #0f3d5e; font-weight: 600; }
.box { border-left: 4px solid #127c74; background: #eef7f5; padding: 7px 10px; margin: 8px 0 10px; break-inside: avoid; }
.box.warn { border-color: #b26a00; background: #fdf5e8; }
.box.info { border-color: #0f3d5e; background: #eef3f8; }
.box b.t { display: block; margin-bottom: 2px; color: #0f3d5e; }
.box.warn b.t { color: #8a5200; }
figure { margin: 8px 0 12px; break-inside: avoid; text-align: center; }
figure svg { max-width: 100%; height: auto; }
figcaption { font-size: 8.2pt; color: #5b6676; margin-top: 3px; }
.grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.tag { display: inline-block; font-size: 7.6pt; padding: 0 5px; border-radius: 8px; background: #e3edf6; color: #0f3d5e; font-weight: 600; margin-right: 3px; }
.muted { color: #5b6676; }
.small { font-size: 8.4pt; }
/* cover */
.cover { height: 255mm; display: flex; flex-direction: column; justify-content: space-between; }
.cover .band { background: #0f3d5e; color: #fff; padding: 26mm 14mm 18mm; margin: -2mm -1mm 0; border-radius: 4px; }
.cover .eyebrow { font-size: 10pt; letter-spacing: 2px; text-transform: uppercase; color: #8fd3c9; margin-bottom: 8px; }
.cover .title { font-size: 30pt; font-weight: 700; line-height: 1.1; }
.cover .subtitle { font-size: 13pt; margin-top: 10px; color: #d7e6f2; }
.cover table.meta { width: auto; margin-top: 10mm; font-size: 10pt; }
.cover table.meta td { border: none; padding: 3px 14px 3px 0; background: none !important; }
.cover table.meta td:first-child { color: #5b6676; }
.toc { columns: 2; column-gap: 24px; font-size: 9.4pt; margin-top: 6mm; }
.toc div { break-inside: avoid; padding: 1.5px 0; }
.toc b { color: #0f3d5e; display: inline-block; width: 24px; }
"""

SVG_DEFS = """<defs>
<marker id="ah" markerWidth="8" markerHeight="8" refX="7.5" refY="4" orient="auto" markerUnits="userSpaceOnUse"><path d="M0,0 L8,4 L0,8 z" fill="#3b4656"/></marker>
<marker id="ahg" markerWidth="8" markerHeight="8" refX="7.5" refY="4" orient="auto" markerUnits="userSpaceOnUse"><path d="M0,0 L8,4 L0,8 z" fill="#127c74"/></marker>
</defs>
<style>
text { font-family: "Segoe UI", Arial, sans-serif; fill: #1d2433; }
.t { font-size: 11px; font-weight: 600; }
.s { font-size: 9px; fill: #4a5566; }
.lbl { font-size: 9px; fill: #26303e; paint-order: stroke; stroke: #fff; stroke-width: 3px; stroke-linejoin: round; }
.grp { font-size: 9.5px; font-weight: 700; fill: #5b6676; letter-spacing: .5px; }
.a { fill: #eaf2f9; stroke: #0f3d5e; stroke-width: 1.2; }
.b { fill: #e5f4f1; stroke: #127c74; stroke-width: 1.2; }
.c { fill: #fdf3e4; stroke: #b26a00; stroke-width: 1.2; }
.d { fill: #f4f4f6; stroke: #8a94a3; stroke-width: 1; stroke-dasharray: 4 3; }
.g { fill: none; stroke: #9aa6b5; stroke-width: 1; stroke-dasharray: 5 4; }
.ln { stroke: #3b4656; stroke-width: 1.2; fill: none; }
.lng { stroke: #127c74; stroke-width: 1.4; fill: none; }
.dash { stroke-dasharray: 5 3; }
.life { stroke: #aab4c2; stroke-width: 1; stroke-dasharray: 4 4; }
</style>"""


def esc(s):
    return escape(str(s), quote=False)


def table(headers, rows, widths=None, cls=""):
    """rows: list of lists of HTML strings (already safe)."""
    cols = ""
    if widths:
        cols = "<colgroup>" + "".join(f'<col style="width:{w}">' for w in widths) + "</colgroup>"
    th = "".join(f"<th>{h}</th>" for h in headers)
    body = ""
    for r in rows:
        body += "<tr>" + "".join(
            (c if c.startswith("<td") else f"<td>{c}</td>") for c in r
        ) + "</tr>"
    return f'<table class="{cls}">{cols}<thead><tr>{th}</tr></thead><tbody>{body}</tbody></table>'


def box(x, y, w, h, title, sub="", cls="a"):
    out = f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="5" class="{cls}"/>'
    lines = [l for l in sub.split("|") if l] if sub else []
    total = 13 + 11 * len(lines)
    ty = y + h / 2 - total / 2 + 10
    out += f'<text x="{x + w / 2}" y="{ty}" text-anchor="middle" class="t">{esc(title)}</text>'
    for i, l in enumerate(lines):
        out += f'<text x="{x + w / 2}" y="{ty + 12 + 11 * i}" text-anchor="middle" class="s">{esc(l)}</text>'
    return out


def arrow(x1, y1, x2, y2, label="", dashed=False, green=False, lx=None, ly=None, anchor="middle", both=False):
    cls = "lng" if green else "ln"
    if dashed:
        cls += " dash"
    mk = "ahg" if green else "ah"
    start = f' marker-start="url(#{mk})"' if both else ""
    out = f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" class="{cls}" marker-end="url(#{mk})"{start}/>'
    if label:
        lx = (x1 + x2) / 2 if lx is None else lx
        ly = (y1 + y2) / 2 - 4 if ly is None else ly
        out += f'<text x="{lx}" y="{ly}" text-anchor="{anchor}" class="lbl">{esc(label)}</text>'
    return out


def svg(w, h, body):
    return f'<svg viewBox="0 0 {w} {h}" width="{w}" height="{h}" xmlns="http://www.w3.org/2000/svg">{SVG_DEFS}{body}</svg>'


def figure(svg_markup, caption):
    return f"<figure>{svg_markup}<figcaption>{caption}</figcaption></figure>"


def seq(parts, steps, w=720, step_h=23):
    """Simple sequence diagram.
    parts: list of participant names (use '|' for a second line).
    steps: tuples (src_idx, dst_idx, label[, 'r' for dashed reply]) or ('note', i, j, text)."""
    n = len(parts)
    m = 62
    xs = [m + i * (w - 2 * m) / (n - 1) for i in range(n)]
    bw = min((w - 2 * m) / (n - 1) - 8, 118)
    body = ""
    y = 58
    items = ""
    k = 0
    for st in steps:
        if st[0] == "note":
            _, a, b, text = st
            x1 = min(xs[a], xs[b]) - bw / 2 + 4
            x2 = max(xs[a], xs[b]) + bw / 2 - 4
            y += 8
            items += f'<rect x="{x1}" y="{y}" width="{x2 - x1}" height="18" rx="3" class="c"/>'
            items += f'<text x="{(x1 + x2) / 2}" y="{y + 12.5}" text-anchor="middle" class="s">{esc(text)}</text>'
            y += 22
            continue
        a, b, label = st[0], st[1], st[2]
        reply = len(st) > 3 and st[3] == "r"
        k += 1
        y += step_h
        lab = f"{k}. {label}"
        if a == b:
            x = xs[a]
            if a == n - 1:  # last column: loop and label on the left
                items += f'<path d="M{x},{y - 6} h-26 v12 h24" class="ln" marker-end="url(#ah)"/>'
                items += f'<text x="{x - 31}" y="{y + 3}" text-anchor="end" class="lbl">{esc(lab)}</text>'
            else:
                items += f'<path d="M{x},{y - 6} h26 v12 h-24" class="ln" marker-end="url(#ah)"/>'
                items += f'<text x="{x + 31}" y="{y + 3}" class="lbl">{esc(lab)}</text>'
            y += 4
        else:
            cls = "ln dash" if reply else "ln"
            items += f'<line x1="{xs[a]}" y1="{y}" x2="{xs[b]}" y2="{y}" class="{cls}" marker-end="url(#ah)"/>'
            items += f'<text x="{(xs[a] + xs[b]) / 2}" y="{y - 4}" text-anchor="middle" class="lbl">{esc(lab)}</text>'
    h = y + 18
    for i, p in enumerate(parts):
        body += f'<line x1="{xs[i]}" y1="44" x2="{xs[i]}" y2="{h - 4}" class="life"/>'
    for i, p in enumerate(parts):
        lines = p.split("|")
        body += f'<rect x="{xs[i] - bw / 2}" y="6" width="{bw}" height="36" rx="5" class="a"/>'
        if len(lines) == 1:
            body += f'<text x="{xs[i]}" y="28" text-anchor="middle" class="t">{esc(lines[0])}</text>'
        else:
            body += f'<text x="{xs[i]}" y="21" text-anchor="middle" class="t">{esc(lines[0])}</text>'
            body += f'<text x="{xs[i]}" y="34" text-anchor="middle" class="s">{esc(lines[1])}</text>'
    return svg(w, h, body + items)


def page(title_tag, footer, content):
    return f"""<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>{esc(title_tag)}</title>
<style>{CSS.replace("__FOOTER__", footer)}</style></head><body>{content}</body></html>"""
