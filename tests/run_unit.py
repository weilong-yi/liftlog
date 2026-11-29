"""Run Liftlog's browser unit tests (app/tests/test.html) in headless Chrome.

Usage: .venv/bin/python tests/run_unit.py
Exits non-zero on any failed test or console error.
"""

import functools
import http.server
import pathlib
import sys
import threading

from playwright.sync_api import sync_playwright

REPO = pathlib.Path(__file__).resolve().parent.parent


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".webmanifest": "application/manifest+json",
    }

    def log_message(self, *args):
        pass


def serve(root):
    """Serve `root` on a free localhost port in a background thread."""
    handler = functools.partial(QuietHandler, directory=str(root))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def launch(playwright):
    try:
        return playwright.chromium.launch(channel="chrome")
    except Exception:
        return playwright.chromium.launch()


def main():
    server = serve(REPO / "app")
    url = f"http://127.0.0.1:{server.server_port}/tests/test.html"
    errors = []
    with sync_playwright() as p:
        browser = launch(p)
        page = browser.new_page()
        page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
        page.on("console", lambda m: m.type == "error" and errors.append(f"console: {m.text}"))
        page.goto(url)
        page.wait_for_function("window.__results && window.__results.done", timeout=60_000)
        res = page.evaluate("window.__results")
        browser.close()
    server.shutdown()

    for r in res["results"]:
        print(("ok    " if r["ok"] else "FAIL  ") + r["name"])
        if not r["ok"]:
            print("      " + r["error"].replace("\n", "\n      "))
    for e in errors:
        print(e)
    print(f"\n{res['passed']} passed, {res['failed']} failed, {len(errors)} console errors")
    return 1 if res["failed"] or errors or not res["results"] else 0


if __name__ == "__main__":
    sys.exit(main())
