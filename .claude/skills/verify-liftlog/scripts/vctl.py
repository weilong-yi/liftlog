#!/usr/bin/env python3
"""Drive the real Liftlog PWA for verification.

One run = a static server for the repo (app served at /app/, the same subpath shape as GitHub Pages)
plus a driver daemon that holds headless Chrome with up to two phone-sized "devices" (separate browser
contexts, so separate localStorage) and an in-memory fake of the GitHub Contents API for sync.

    .venv/bin/python .claude/skills/verify-liftlog/scripts/vctl.py --help
"""
import argparse, base64, json, os, signal, socket, subprocess, sys, time, urllib.error, urllib.parse, urllib.request
from datetime import datetime
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

REPO = Path(__file__).resolve().parents[4]
STATE_ROOT = Path(os.environ.get("TMPDIR", "/tmp")) / "liftlog-verify"
ART_ROOT = REPO / "artifacts" / "verify"
FAKE_REPO = "verify/liftlog-data"
FAKE_TOKEN = "verify-token"
VIEWPORT = {"width": 390, "height": 844}


# ---------- shared helpers ----------

def die(msg, code=1):
    print(f"vctl: {msg}", file=sys.stderr)
    sys.exit(code)


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def pid_alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def git_head():
    return subprocess.run(["git", "-C", str(REPO), "rev-parse", "--short", "HEAD"], capture_output=True, text=True).stdout.strip()



def load_instance(run):
    if run is None:
        runs = [p.parent.name for p in sorted(STATE_ROOT.glob("*/instance.json"))] if STATE_ROOT.exists() else []
        if len(runs) != 1:
            die(f"pass --run; live runs: {runs or 'none'}")
        run = runs[0]
    f = STATE_ROOT / run / "instance.json"
    if not f.exists():
        die(f"no live run {run!r}")
    return json.loads(f.read_text())


def call(inst, payload, timeout=180):
    req = urllib.request.Request(f"http://127.0.0.1:{inst['driver_port']}/", data=json.dumps(payload).encode(),
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            out = json.loads(r.read())
    except urllib.error.URLError as e:
        die(f"driver not reachable ({e}); run doctor")
    if not out.get("ok"):
        die(out.get("error", "failed"))
    return out.get("result")


# ---------- driver daemon (holds the browser) ----------

class FakeGitHub:
    """The GitHub Contents API for one file, same contract as tests/e2e.py: Bearer token, sha-checked PUT."""

    def __init__(self):
        self.text, self.sha, self.puts, self.gets = None, None, 0, 0
        self.path = f"/repos/{FAKE_REPO}/contents/liftlog.json"

    def handle(self, route, request):
        cors = {"access-control-allow-origin": "*", "access-control-allow-headers": "*",
                "access-control-allow-methods": "GET,PUT,OPTIONS"}

        def reply(status, body):
            route.fulfill(status=status, content_type="application/json", body=json.dumps(body), headers=cors)

        path = urllib.parse.urlparse(request.url).path
        if request.method == "OPTIONS":
            return route.fulfill(status=204, headers=cors)
        if request.headers.get("authorization") != f"Bearer {FAKE_TOKEN}":
            return reply(401, {"message": "Bad credentials"})
        if path != self.path:
            return reply(404, {"message": "Not Found"})
        if request.method == "GET":
            self.gets += 1
            if self.text is None:
                return reply(404, {"message": "Not Found"})
            return reply(200, {"content": base64.encodebytes(self.text.encode()).decode(), "encoding": "base64", "sha": self.sha})
        body = request.post_data_json
        if body.get("sha") != self.sha:
            return reply(409 if self.text else 422, {"message": "sha does not match"})
        self.text = base64.b64decode(body["content"]).decode()
        self.puts += 1
        self.sha = f"sha{self.puts}"
        return reply(200, {"content": {"sha": self.sha}})


def summarize(db):
    if db is None:
        return None
    live = lambda rs: {k: v for k, v in rs.items() if not v.get("deleted")}
    sessions = sorted(live(db["sessions"]).values(), key=lambda s: s["startedAt"])
    weigh = live(db["weighIns"])
    return {
        "sessions": len(sessions),
        "open_session": next((s["title"] for s in sessions if s["endedAt"] is None), None),
        "latest_session": sessions[-1]["title"] + " @ " + sessions[-1]["startedAt"] if sessions else None,
        "tombstones": sum(1 for part in ("sessions", "weighIns", "exercises") for r in db[part].values() if r.get("deleted")),
        "weigh_ins": len(weigh),
        "latest_weigh_in": (lambda d: f"{d} {weigh[d]['kg']} kg")(max(weigh)) if weigh else None,
        "exercises": len(live(db["exercises"])),
        "settings": {k: v for k, v in db["settings"].items() if k != "updatedAt"},
    }


def daemon(run):
    from playwright.sync_api import sync_playwright

    inst = json.loads((STATE_ROOT / run / "instance.json").read_text())
    art = Path(inst["artifacts"])
    gh = FakeGitHub()
    devices, errors, offline = {}, [], set()
    pw = sync_playwright().start()
    browser = pw.chromium.launch(channel="chrome", headless=True)

    def log(line):
        with open(art / "actions.log", "a") as f:
            f.write(f"{datetime.now().isoformat(timespec='seconds')} {line}\n")

    def on_console(name, msg):
        if msg.type != "error":
            return
        if msg.location.get("url", "").startswith("https://api.github.com/") and any(k in msg.text for k in ("status of 401", "status of 404", "status of 409", "ERR_INTERNET_DISCONNECTED")):
            return  # Chrome logs every non-2xx or failed fetch; these are the sync protocol working (offline included)
        errors.append(f"[{name}] {msg.text}")
        log(f"CONSOLE-ERROR [{name}] {msg.text}")

    def device(name):
        if name not in devices:
            ctx = browser.new_context(viewport=VIEWPORT, device_scale_factor=2, has_touch=True,
                                      service_workers="block" if inst["no_sw"] else "allow")
            # Playwright fulfils routed requests even in an offline context, so the fake must refuse them itself.
            ctx.route("https://api.github.com/**", lambda route, req, name=name:
                      route.abort("internetdisconnected") if name in offline else gh.handle(route, req))
            page = ctx.new_page()
            page.on("pageerror", lambda e: (errors.append(f"[{name}] pageerror: {e}"), log(f"PAGEERROR [{name}] {e}")))
            page.on("console", lambda m: on_console(name, m))
            page.on("dialog", lambda d: (log(f"DIALOG [{name}] {d.message} -> accept"), d.accept()))
            page.goto(inst["url"])
            devices[name] = (ctx, page)
        return devices[name][1]

    def locate(page, a):
        root = page.locator(a["within"]) if a.get("within") else page
        if a.get("role"):
            loc = root.get_by_role(a["role"], name=a.get("name"), exact=a.get("exact", False)) if a.get("name") else root.get_by_role(a["role"])
        elif a.get("label"):
            loc = root.get_by_label(a["label"], exact=True)
        elif a.get("css"):
            loc = root.locator(a["css"])
            if a.get("text"):
                loc = loc.filter(has_text=a["text"])
        elif a.get("text"):
            loc = root.get_by_text(a["text"])
        else:
            raise ValueError("give --role/--name, --label, --css or --text")
        return loc.nth(a["nth"]) if a.get("nth") is not None else loc

    def browser_action(a):
        page = device(a["device"])
        act, t = a["action"], a.get("timeout", 15) * 1000
        if act == "open":
            page.goto(inst["url"] + a.get("path", "").lstrip("/"))
            return page.url
        if act == "reload":
            page.reload()
            return page.url
        if act == "offline":
            devices[a["device"]][0].set_offline(a["value"] == "on")
            (offline.add if a["value"] == "on" else offline.discard)(a["device"])
            return f"offline={a['value']}"
        if act == "eval":
            return page.evaluate(a["expr"])
        if act == "screenshot":
            path = art / f"{a['device']}-{a['name']}.png"
            page.screenshot(path=str(path), full_page=a.get("full", False))
            return str(path)
        if act == "press":
            page.keyboard.press(a["key"])
            return a["key"]
        loc = locate(page, a)
        if act == "click":
            loc.first.click(timeout=t) if a.get("nth") is None else loc.click(timeout=t)
            return "clicked"
        if act == "fill":
            loc.fill(a["value"], timeout=t)
            return loc.input_value()
        if act == "select":
            return loc.select_option(a["value"], timeout=t)
        if act == "upload":
            loc.set_input_files(str(Path(a["file"]).resolve()), timeout=t)
            return a["file"]
        if act == "wait":
            loc.first.wait_for(state="hidden" if a.get("gone") else "visible", timeout=t)
            return "gone" if a.get("gone") else "visible"
        if act == "text":
            loc.first.wait_for(timeout=t)
            return loc.all_inner_texts() if a.get("all") else loc.first.inner_text()
        if act == "value":
            return loc.input_value(timeout=t)
        if act == "count":
            return loc.count()
        raise ValueError(f"unknown action {act}")

    def handle(cmd):
        kind = cmd["cmd"]
        if kind == "ping":
            return {"devices": sorted(devices), "chrome": browser.version, "console_errors": len(errors)}
        if kind == "browser":
            return browser_action(cmd)
        if kind == "state":
            page = device(cmd["device"])
            raw = page.evaluate("localStorage.getItem('liftlog.v1')")
            sync_conf = page.evaluate("localStorage.getItem('liftlog.sync')")
            out = {"device": cmd["device"], "db": summarize(json.loads(raw) if raw else None),
                   "sync_configured": bool(sync_conf), "sync_status": page.evaluate(
                       "document.querySelector('#sync-dot')?.dataset.state ?? null")}
            if cmd.get("raw"):
                out["raw"] = json.loads(raw) if raw else None
            return out
        if kind == "gh":
            if cmd.get("reset"):
                gh.__init__()
            db = json.loads(gh.text) if gh.text else None
            out = {"repo": FAKE_REPO, "token": FAKE_TOKEN, "exists": db is not None, "sha": gh.sha,
                   "puts": gh.puts, "gets": gh.gets, "db": summarize(db)}
            if cmd.get("raw"):
                out["raw"] = db
            return out
        if kind == "errors":
            return errors
        if kind == "shutdown":
            return "bye"
        raise ValueError(f"unknown command {kind}")

    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_POST(self):
            cmd = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            try:
                res = {"ok": True, "result": handle(cmd)}
            except Exception as e:  # report every driver failure to the CLI as a non-zero exit
                res = {"ok": False, "error": f"{type(e).__name__}: {str(e).splitlines()[0] if str(e) else ''}"}
            log(f"{json.dumps({k: v for k, v in cmd.items() if k != 'cmd'} | {'cmd': cmd['cmd']})} -> "
                f"{'ok' if res['ok'] else 'FAIL ' + res['error']}")
            body = json.dumps(res).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            if cmd["cmd"] == "shutdown":
                raise SystemExit

    srv = HTTPServer(("127.0.0.1", inst["driver_port"]), H)
    srv.timeout = 0.05
    (STATE_ROOT / run / "driver.ready").write_text("1")
    try:
        while True:
            srv.handle_request()
            # Playwright's sync API only dispatches events (routes to the fake GitHub, console, dialogs) while a
            # call is in flight, so pump each page between commands. Without this, debounced syncs hang.
            for _, page in devices.values():
                page.wait_for_timeout(10)
    except SystemExit:
        pass
    finally:
        browser.close()
        pw.stop()


# ---------- CLI commands ----------

def cmd_launch(a):
    run = datetime.now().strftime("%Y%m%d-%H%M%S")
    sdir, art = STATE_ROOT / run, ART_ROOT / run
    sdir.mkdir(parents=True)
    art.mkdir(parents=True)
    static_port, driver_port = free_port(), free_port()
    inst = {"run": run, "url": f"http://127.0.0.1:{static_port}/app/", "static_port": static_port,
            "driver_port": driver_port, "artifacts": str(art), "git_head": git_head(), "no_sw": a.no_sw,
            "fake_repo": FAKE_REPO, "fake_token": FAKE_TOKEN}
    static = subprocess.Popen([sys.executable, "-m", "http.server", str(static_port), "--bind", "127.0.0.1",
                               "--directory", str(REPO)], stdout=open(sdir / "static.log", "w"), stderr=subprocess.STDOUT,
                              start_new_session=True)
    inst["static_pid"] = static.pid
    (sdir / "instance.json").write_text(json.dumps(inst, indent=2))
    drv = subprocess.Popen([sys.executable, __file__, "_daemon", run], stdout=open(sdir / "driver.log", "w"),
                           stderr=subprocess.STDOUT, start_new_session=True)
    inst["driver_pid"] = drv.pid
    (sdir / "instance.json").write_text(json.dumps(inst, indent=2))
    deadline = time.time() + 60
    while time.time() < deadline:
        if drv.poll() is not None or static.poll() is not None:
            die(f"launch failed; see {sdir}/driver.log and static.log, then run: vctl stop --run {run}")
        if (sdir / "driver.ready").exists():
            break
        time.sleep(0.25)
    else:
        die(f"driver not ready in 60 s; run: vctl stop --run {run}")
    # Ready means usable: device A has loaded the app and rendered Today.
    call(inst, {"cmd": "browser", "device": "a", "action": "wait", "role": "button", "name": "Start workout"})
    print(json.dumps({k: inst[k] for k in ("run", "url", "artifacts", "git_head", "fake_repo", "fake_token", "no_sw")}, indent=2))


def cmd_doctor(a):
    inst = load_instance(a.run)
    ok = True

    def line(good, msg):
        nonlocal ok
        ok &= good
        print(f"[{'ok' if good else 'FAIL'}] {msg}")

    line(pid_alive(inst["static_pid"]), f"static server pid {inst['static_pid']} alive")
    try:
        with urllib.request.urlopen(inst["url"] + "index.html", timeout=5) as r:
            body = r.read().decode()
        line(r.status == 200 and "<title>Liftlog" in body, f"{inst['url']} serves Liftlog")
        with urllib.request.urlopen(inst["url"] + "sw.js", timeout=5) as r:
            cache = next((l.split("'")[1] for l in r.read().decode().splitlines() if l.startswith("const CACHE")), "?")
        print(f"[info] service worker cache name {cache}; service workers {'BLOCKED' if inst['no_sw'] else 'allowed'}")
    except Exception as e:
        line(False, f"{inst['url']} unreachable: {e}")
    line(pid_alive(inst["driver_pid"]), f"driver pid {inst['driver_pid']} alive")
    try:
        ping = call(inst, {"cmd": "ping"}, timeout=10)
        line(True, f"driver answers: Chrome {ping['chrome']}, devices {ping['devices']}")
        line(ping["console_errors"] == 0, f"console errors so far: {ping['console_errors']} (vctl errors to list)")
    except SystemExit:
        line(False, "driver does not answer")
    head = git_head()
    print(f"[info] launched at {inst['git_head']}, HEAD now {head}" + ("" if head == inst["git_head"] else
          " (files are served live; reload the page, and see the service-worker gotcha)"))
    sys.exit(0 if ok else 1)


def cmd_browser(a):
    inst = load_instance(a.run)
    payload = {"cmd": "browser", **{k: v for k, v in vars(a).items() if k not in ("run", "func") and v is not None}}
    res = call(inst, payload)
    print(res if isinstance(res, str) else json.dumps(res, indent=2))


def cmd_state(a):
    inst = load_instance(a.run)
    res = call(inst, {"cmd": "state", "device": a.device, "raw": bool(a.save)})
    if a.save:
        path = Path(inst["artifacts"]) / f"state-{a.device}-{a.save}.json"
        path.write_text(json.dumps(res, indent=2))
        res.pop("raw", None)
        res["saved"] = str(path)
    print(json.dumps(res, indent=2))


def cmd_gh(a):
    inst = load_instance(a.run)
    res = call(inst, {"cmd": "gh", "reset": a.reset, "raw": bool(a.save)})
    if a.save:
        path = Path(inst["artifacts"]) / f"gh-{a.save}.json"
        path.write_text(json.dumps(res, indent=2))
        res.pop("raw", None)
        res["saved"] = str(path)
    print(json.dumps(res, indent=2))


def cmd_errors(a):
    inst = load_instance(a.run)
    errs = call(inst, {"cmd": "errors"})
    print("\n".join(errs) if errs else "no console errors")
    sys.exit(1 if errs else 0)


def cmd_stop(a):
    inst = load_instance(a.run)
    sdir = STATE_ROOT / inst["run"]
    try:
        call(inst, {"cmd": "shutdown"}, timeout=15)
    except SystemExit:
        pass
    for key in ("driver_pid", "static_pid"):
        pid = inst.get(key)
        if pid and pid_alive(pid):
            try:
                os.killpg(pid, signal.SIGTERM)  # each was started in its own session; kill that group only
            except OSError:
                pass
    art = Path(inst["artifacts"])
    for name in ("driver.log", "static.log"):
        if (sdir / name).exists():
            (art / name).write_bytes((sdir / name).read_bytes())
    for p in sorted(sdir.iterdir(), reverse=True):
        p.unlink()
    sdir.rmdir()
    kept = sorted(p.name for p in art.iterdir())
    print(json.dumps({"stopped": inst["run"], "evidence": str(art), "files": kept}, indent=2))


def main():
    if len(sys.argv) == 3 and sys.argv[1] == "_daemon":
        return daemon(sys.argv[2])
    p = argparse.ArgumentParser(prog="vctl", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(required=True)
    la = sub.add_parser("launch", help="start a static server + driver; prints run id, URL, artifact folder")
    la.add_argument("--no-sw", action="store_true", help="block the service worker (always fetch fresh files)")
    la.set_defaults(func=cmd_launch)
    for name, fn, h in (("doctor", cmd_doctor, "is this run worth driving?"), ("errors", cmd_errors, "console errors so far"),
                        ("stop", cmd_stop, "tear down this run; keeps evidence")):
        s = sub.add_parser(name, help=h)
        s.add_argument("--run")
        s.set_defaults(func=fn)
    st = sub.add_parser("state", help="a device's localStorage Db, summarized")
    st.add_argument("--run")
    st.add_argument("--device", default="a")
    st.add_argument("--save", help="also write the full Db to the artifact folder under this name")
    st.set_defaults(func=cmd_state)
    g = sub.add_parser("gh", help="the fake GitHub's liftlog.json, summarized")
    g.add_argument("--run")
    g.add_argument("--reset", action="store_true", help="empty the fake repo")
    g.add_argument("--save")
    g.set_defaults(func=cmd_gh)
    b = sub.add_parser("browser", help="one action on a device's page")
    b.add_argument("action", choices=["open", "reload", "offline", "click", "fill", "upload", "wait", "text", "value",
                                      "count", "select", "press", "screenshot", "eval"])
    b.add_argument("arg", nargs="?", help="open: path under /app/; offline: on|off; eval: expression; screenshot: name; press: key")
    b.add_argument("--run")
    b.add_argument("--device", default="a", help="a or b; each is its own browser context with its own storage")
    b.add_argument("--role")
    b.add_argument("--name")
    b.add_argument("--exact", action="store_true", default=None)
    b.add_argument("--label")
    b.add_argument("--css")
    b.add_argument("--text")
    b.add_argument("--within", help="CSS scope for the locator")
    b.add_argument("--nth", type=int)
    b.add_argument("--value")
    b.add_argument("--file")
    b.add_argument("--gone", action="store_true", default=None)
    b.add_argument("--all", action="store_true", default=None)
    b.add_argument("--full", action="store_true", default=None)
    b.add_argument("--timeout", type=float)
    b.set_defaults(func=cmd_browser)
    a = p.parse_args()
    if getattr(a, "action", None):
        arg = a.arg
        if a.action == "open":
            a.path = arg or ""
        elif a.action == "offline":
            a.value = arg
        elif a.action == "eval":
            a.expr = arg
        elif a.action == "screenshot":
            a.name = arg or "shot"
        elif a.action == "press":
            a.key = arg
        del a.arg
    a.func(a)


if __name__ == "__main__":
    main()
