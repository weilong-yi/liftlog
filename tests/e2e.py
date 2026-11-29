"""Drive Liftlog's real UI in headless Chrome at 390x844, served from a subpath (/app/).

Usage: .venv/bin/python tests/e2e.py
Covers a full workout, persistence across reload, weigh-ins, offline reload through the service
worker, the Hevy import, Today's insights, and two-device sync against a fake GitHub Contents API.
Exits non-zero on any failed check or console error. Screenshots go to tests/screenshots/.
"""

import base64
import datetime
import json
import re
import sys
import urllib.parse

from playwright.sync_api import expect, sync_playwright

from run_unit import REPO, launch, serve

NOW = datetime.datetime(2026, 11, 28, 17, 30)  # local time; the Hevy fixture is dated relative to this
REPO_NAME = "weilong-yi/liftlog-data"
TOKEN = "test-token"
SHOTS = REPO / "tests" / "screenshots"
FIXTURE = REPO / "app" / "tests" / "fixtures" / "hevy_sample.csv"
CORS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, PUT, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, content-type, accept",
}


class FakeGitHub:
    """The GitHub Contents API for one private repo holding liftlog.json, with sha checks."""

    def __init__(self):
        self.path = f"/repos/{REPO_NAME}/contents/liftlog.json"
        self.text = None
        self.sha = None
        self.puts = 0
        self.not_found = 0

    def db(self):
        return json.loads(self.text) if self.text else None

    def handle(self, route, request):
        def reply(status, body):
            route.fulfill(status=status, content_type="application/json", body=json.dumps(body), headers=CORS)

        path = urllib.parse.urlparse(request.url).path
        if request.method == "OPTIONS":
            return route.fulfill(status=204, headers=CORS)
        if request.headers.get("authorization") != f"Bearer {TOKEN}":
            return reply(401, {"message": "Bad credentials"})
        if request.headers.get("accept") != "application/vnd.github+json" or path != self.path:
            return reply(404, {"message": "Not Found"})
        if request.method == "GET":
            if self.text is None:
                self.not_found += 1
                return reply(404, {"message": "Not Found"})
            content = base64.encodebytes(self.text.encode()).decode()
            return reply(200, {"content": content, "encoding": "base64", "sha": self.sha})
        body = request.post_data_json
        if body.get("sha") != self.sha:
            return reply(409 if self.text else 422, {"message": "sha does not match"})
        self.text = base64.b64decode(body["content"]).decode()
        self.puts += 1
        self.sha = f"sha{self.puts}"
        return reply(200, {"content": {"sha": self.sha}})


class Run:
    def __init__(self, browser, github):
        self.browser = browser
        self.github = github
        self.console_errors = []
        self.expected_errors = 0
        self.shots = []

    def device(self, name):
        ctx = self.browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, has_touch=True)
        ctx.clock.install(time=NOW)
        ctx.route("https://api.github.com/**", self.github.handle)
        page = ctx.new_page()
        page.on("pageerror", lambda e: self.console_errors.append(f"[{name}] pageerror: {e}"))
        page.on("console", lambda m: self.on_console(name, m))
        return ctx, page

    def on_console(self, name, msg):
        if msg.type != "error":
            return
        # Chrome logs every non-2xx fetch. The first sync's 404 (file not created yet) is the protocol working.
        if msg.location.get("url", "").startswith("https://api.github.com/") and "status of 404" in msg.text:
            self.expected_errors += 1
            return
        self.console_errors.append(f"[{name}] console: {msg.text}")

    def shot(self, page, name):
        path = SHOTS / f"{name}.png"
        page.screenshot(path=str(path))
        self.shots.append(path)


def step(title):
    print(f"- {title}", flush=True)


def stable_db(page):
    return page.evaluate("""() => {
      const stable = (v) => Array.isArray(v) ? `[${v.map(stable).join(',')}]`
        : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',')}}`
        : JSON.stringify(v);
      return stable(JSON.parse(localStorage.getItem('liftlog.v1')));
    }""")


def local_db(page):
    return json.loads(page.evaluate("localStorage.getItem('liftlog.v1')"))


def tab(page, name):
    page.locator("#tabs").get_by_role("link", name=name).click()
    expect(page.locator(f'#tabs a[data-tab="{name.lower()}"]')).to_have_attribute("aria-current", "page")


def sync_now(page, github, until):
    """Press Sync now and wait until `until(github)` holds and the status reads Synced."""
    tab(page, "Settings")
    page.get_by_role("button", name="Sync now").click()
    for _ in range(100):
        if until(github) and page.locator("[data-sync-status]").inner_text().startswith("Synced"):
            return
        page.wait_for_timeout(100)
    local = local_db(page)
    raise AssertionError(f"sync did not finish: {page.locator('[data-sync-status]').inner_text()}; "
                         f"local weighIns tail {sorted(local['weighIns'].items())[-2:]}; remote tail {sorted(github.db()['weighIns'].items())[-2:]}")


def set_up_sync(page):
    tab(page, "Settings")
    expect(page.locator("[data-sync-status]")).to_have_text("Not set up")
    expect(page.get_by_label("Repository")).to_have_value(REPO_NAME)
    page.get_by_label("GitHub token").fill(TOKEN)
    page.get_by_role("button", name="Save & sync").click()
    expect(page.locator("[data-sync-status]")).to_have_text("Synced just now")


def workout_flow(run, a, base):
    step("open the app from the /app/ subpath; the service worker registers with that scope")
    a.goto(base)
    expect(a.get_by_role("button", name="Start workout")).to_be_visible()
    scope = a.evaluate("navigator.serviceWorker.ready.then((r) => r.scope)")
    assert scope == base, f"service worker scope {scope}"

    step("import the Hevy fixture via Settings")
    tab(a, "Settings")
    a.locator('input[data-import="hevy"]').set_input_files(str(FIXTURE))
    expect(a.locator(".toast")).to_contain_text("Imported 7 workouts from Hevy, 7 new")
    a.locator('input[data-import="hevy"]').set_input_files(str(FIXTURE))
    expect(a.locator(".toast").last).to_contain_text("Imported 7 workouts from Hevy, 0 new")

    step("Today shows insights and this week's sets per muscle")
    tab(a, "Today")
    insights = a.locator(".insight h3")
    expect(insights.filter(has_text="Overhead Press (Barbell) has stalled")).to_have_count(1)
    expect(insights.filter(has_text="Low weekly volume")).to_have_count(1)
    expect(a.locator('.bar-row[data-muscle="chest"] .bar-value')).to_have_text("3")
    expect(a.locator('.bar-row[data-muscle="quads"] .bar-value')).to_have_text("6")
    expect(a.locator(".recent li")).to_have_count(7)
    run.shot(a, "01-today-after-import")

    step("start a workout and add Bench Press; the suggestion and prefilled sets come from history")
    a.get_by_role("button", name="Start workout").click()
    a.get_by_role("button", name="+ Add exercise").click()
    a.get_by_role("searchbox", name="Search exercises").fill("bench barbell")
    a.locator(".pick", has=a.locator(".pick-name", has_text=re.compile(r"^Bench Press \(Barbell\)$"))).click()
    entry = a.locator('section.entry[data-exercise="bench-press-barbell"]')
    expect(entry.locator(".suggestion .pill")).to_have_text("Increase")
    expect(entry.locator(".suggestion .target")).to_have_text("3×5 @ 82.5 kg")
    expect(entry.locator(".suggestion .reason")).to_contain_text("Move up to 82.5 kg")
    expect(entry.locator(".last-time")).to_have_text("Last time: 3×8 @ 80 kg")
    rows = entry.locator(".set-row")
    expect(rows).to_have_count(3)
    for i in range(3):
        expect(rows.nth(i).get_by_label(f"Set {i + 1} weight in kg")).to_have_value("82.5")
        expect(rows.nth(i).get_by_label(f"Set {i + 1} reps", exact=True)).to_have_value("5")

    step("mark set 1 done; the rest timer starts at 2:00 and takes +15 s")
    rows.nth(0).get_by_role("button", name="Set 1 done").click()
    expect(a.locator("#timer")).to_be_visible()
    expect(a.locator(".timer-clock")).to_have_text(re.compile(r"^(2:00|1:5\d)$"))
    a.get_by_role("button", name="Rest 15 seconds more").click()
    expect(a.locator(".timer-clock")).to_have_text(re.compile(r"^2:1\d$"))
    run.shot(a, "02-workout-rest-timer")

    step("add and remove a set, then log sets 2 and 3; 82.5 x 8 beats the best e1RM")
    entry.get_by_role("button", name="+ Add set").click()
    expect(rows).to_have_count(4)
    entry.get_by_role("button", name="Remove set 4").click()
    expect(rows).to_have_count(3)
    rows.nth(1).get_by_label("Set 2 reps", exact=True).fill("6")
    rows.nth(1).get_by_role("button", name="Set 2 done").click()
    rows.nth(2).get_by_label("Set 3 reps", exact=True).fill("8")
    rows.nth(2).get_by_role("button", name="Set 3 done").click()
    expect(entry.locator(".set-row.done")).to_have_count(3)
    expect(entry.locator(".pr-badge")).to_have_count(1)
    expect(rows.nth(2).locator(".pr-badge")).to_contain_text("PR")
    run.shot(a, "03-workout-logged")

    step("finish; the summary shows volume and the PR")
    a.get_by_role("button", name="Finish").click()
    sheet = a.locator("dialog[open]")
    expect(sheet.get_by_role("heading", name="Workout complete")).to_be_visible()
    expect(sheet.locator(".stat", has_text="Volume").locator("dd")).to_have_text("1,568 kg")
    expect(sheet.locator(".stat", has_text="PRs").locator("dd")).to_have_text("1")
    expect(sheet.locator(".pr-list")).to_contain_text("Bench Press (Barbell)")
    run.shot(a, "04-finish-summary")
    sheet.get_by_role("button", name="Done").click()
    expect(a.locator("#timer")).to_be_hidden()

    step("reload; the workout persisted")
    a.reload()
    expect(a.locator(".recent li").first).to_contain_text("Evening workout")
    expect(a.locator(".recent li")).to_have_count(8)
    saved = [s for s in local_db(a)["sessions"].values() if s["title"] == "Evening workout"]
    assert len(saved) == 1 and saved[0]["endedAt"], saved
    assert [(x["kg"], x["reps"]) for x in saved[0]["entries"][0]["sets"]] == [(82.5, 5), (82.5, 6), (82.5, 8)]
    tab(a, "Workout")
    expect(a.get_by_role("heading", name="No workout in progress")).to_be_visible()


def weight_flow(run, a):
    step("log weights over 12 days spread across 3 weeks; the chart and rates appear")
    tab(a, "Weight")
    for i in range(12):
        day = (NOW - datetime.timedelta(days=22 - 2 * i)).date().isoformat()
        a.get_by_label("Weight in kg", exact=True).fill(f"{82.0 - 0.2 * i:.1f}")
        a.get_by_label("Date", exact=True).fill(day)
        a.get_by_role("button", name="Log weight").click()
        expect(a.locator(".weigh-row")).to_have_count(i + 1)
    expect(a.locator(".chart circle.raw")).to_have_count(12)
    expect(a.locator(".chart polyline.trend")).to_have_count(1)
    expect(a.locator(".stat", has_text="Per week").locator("dd")).to_have_text(re.compile(r"^-\d+(\.\d+)? kg$"))
    expect(a.locator(".stat", has_text="% bodyweight").locator("dd")).to_have_text(re.compile(r"^-\d+(\.\d+)?%/wk$"))
    expect(a.get_by_label("Weight in kg", exact=True)).to_have_value("79.8")
    run.shot(a, "05-weight")


def offline_flow(a_ctx, a):
    step("go offline and reload; the service worker serves the app shell")
    a_ctx.set_offline(True)
    a.reload()
    expect(a.get_by_role("button", name="Log weight")).to_be_visible()
    for name in ("Today", "Workout", "Lifts", "Settings"):
        tab(a, name)
    expect(a.get_by_role("heading", name="Settings")).to_be_visible()
    a_ctx.set_offline(False)


def sync_flow(run, a, b, base, github):
    step("device A sets up sync; the first sync creates liftlog.json (404, then PUT without sha)")
    set_up_sync(a)
    assert github.not_found >= 1 and github.puts == 1, (github.not_found, github.puts)
    assert len(github.db()["sessions"]) == 8

    step("device B sets up sync and receives A's data")
    b.goto(base)
    set_up_sync(b)
    tab(b, "Weight")
    expect(b.locator(".weigh-row")).to_have_count(12)
    tab(b, "Today")
    expect(b.locator(".recent li").first).to_contain_text("Evening workout")
    run.shot(b, "06-device-b-after-sync")

    step("edit on both devices, sync A, B, A; both converge")
    today = NOW.date().isoformat()
    yesterday = (NOW - datetime.timedelta(days=1)).date().isoformat()
    tab(a, "Weight")
    a.get_by_label("Weight in kg", exact=True).fill("80.5")
    a.get_by_label("Date", exact=True).fill(today)
    a.get_by_role("button", name="Log weight").click()
    tab(b, "Weight")
    b.get_by_label("Weight in kg", exact=True).fill("81.3")
    b.get_by_label("Date", exact=True).fill(yesterday)
    b.get_by_role("button", name="Log weight").click()
    tab(b, "Settings")
    b.get_by_role("radio", name="Bulk").click()

    sync_now(a, github, lambda g: g.db()["weighIns"][today]["kg"] == 80.5)
    sync_now(b, github, lambda g: yesterday in g.db()["weighIns"] and g.db()["settings"]["goal"] == "bulk")
    sync_now(a, github, lambda g: True)
    for page in (a, b):
        page.wait_for_function(f"JSON.parse(localStorage.getItem('liftlog.v1')).weighIns['{yesterday}']?.kg === 81.3")
    assert stable_db(a) == stable_db(b), "devices did not converge"
    db = local_db(a)
    assert db == github.db(), "device A differs from liftlog.json"
    assert db["weighIns"][today]["kg"] == 80.5 and db["weighIns"][yesterday]["kg"] == 81.3 and db["settings"]["goal"] == "bulk"
    tab(a, "Weight")
    expect(a.locator(".weigh-row .kg").filter(has_text=re.compile(r"^81\.3 kg$"))).to_have_count(1)
    tab(b, "Weight")
    expect(b.locator(".weigh-row .kg").filter(has_text=re.compile(r"^80\.5 kg$"))).to_have_count(1)
    run.shot(a, "07-device-a-converged")
    run.shot(b, "08-device-b-converged")

    step("the service worker cache holds no api.github.com responses")
    cached = a.evaluate("caches.keys().then((ks) => Promise.all(ks.map((k) => caches.open(k).then((c) => c.keys())))).then((all) => all.flat().map((r) => r.url))")
    assert cached and not [u for u in cached if "api.github.com" in u], cached


def main():
    SHOTS.mkdir(exist_ok=True)
    server = serve(REPO)
    base = f"http://127.0.0.1:{server.server_port}/app/"
    github = FakeGitHub()
    failure = None
    with sync_playwright() as p:
        browser = launch(p)
        run = Run(browser, github)
        a_ctx, a = run.device("A")
        b_ctx, b = run.device("B")
        try:
            workout_flow(run, a, base)
            weight_flow(run, a)
            offline_flow(a_ctx, a)
            sync_flow(run, a, b, base, github)
        except Exception as e:  # report, keep a screenshot, and fail below
            failure = e
            run.shot(a, "failure-device-a")
            run.shot(b, "failure-device-b")
        browser.close()
    server.shutdown()

    print("\nScreenshots:")
    for path in run.shots:
        print(f"  {path}")
    print(f"\nExpected GitHub 404 console lines (first sync, file not created yet): {run.expected_errors}")
    for line in run.console_errors:
        print(line)
    if failure:
        print(f"\nFAILED: {type(failure).__name__}: {failure}")
        return 1
    if run.console_errors:
        print(f"\nFAILED: {len(run.console_errors)} console errors")
        return 1
    print("\nE2E passed: workout, reload, weight, offline, Hevy import, insights, two-device sync, no console errors")
    return 0


if __name__ == "__main__":
    sys.exit(main())
