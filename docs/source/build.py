"""Regenerate the CircleUp PDFs and the task workbook: python docs/source/build.py
Needs Python 3 with openpyxl, and Google Chrome (or Microsoft Edge) installed."""
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
DOCS = HERE.parent
BROWSERS = [
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
]
JOBS = [
    ("build_microservices.py", "microservices.html", "CircleUp - Microservices Architecture and Delivery Plan.pdf"),
    ("build_mvp.py", "mvp.html", "CircleUp - MVP Plan and Work Split.pdf"),
]

browser = next((b for b in BROWSERS if Path(b).exists()), None)
if not browser:
    sys.exit("Chrome or Edge not found")

for script, html, pdf in JOBS:
    html_path = HERE / html
    subprocess.run([sys.executable, str(HERE / script), str(html_path)], check=True, cwd=HERE)
    subprocess.run([browser, "--headless=new", "--disable-gpu", "--no-pdf-header-footer",
                    f"--print-to-pdf={DOCS / pdf}", html_path.as_uri()], check=True)
    print("built", DOCS / pdf)
    html_path.unlink()

subprocess.run([sys.executable, str(HERE / "build_tasks_xlsx.py"), str(DOCS / "CircleUp - Tasks.xlsx")], check=True, cwd=HERE)
