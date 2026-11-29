---
name: verify-liftlog
description: Launch an isolated copy of the Liftlog PWA (app/, served under /app/ like GitHub Pages) and drive it in headless Chrome at phone size the way a user does. It covers Today insights, logging a workout, weight trend, Lifts editor, Hevy import, and two-device sync through a fake GitHub. Proof is screenshots, page text, each device's stored data and the fake GitHub file. Use it after any change under app/ (js/engine.js, js/store.js, js/sync.js, js/io.js, js/ui/, sw.js), or whenever you need to prove Liftlog behavior in the real app rather than in tests/run_unit.py.
---

# verify-liftlog

Liftlog is a static, offline-first web app. All its data lives in the browser's localStorage, and it syncs through the GitHub Contents API. One helper, `scripts/vctl.py`, gives each run:
- its own static server, serving the repo root, so the app lives at `/app/` the same way Pages serves `/liftlog/`;
- a driver process that holds headless Chrome with up to two phone-sized **devices**, `a` and `b`. Each device is a separate browser context with its own localStorage;
- an in-memory **fake GitHub**. Every request to `https://api.github.com/**` goes to the fake, so a run can never touch the user's real `weilong-yi/liftlog-data` repo.

Run everything from the liftlog repo root. The helper needs the project venv (`.venv`, with playwright) and Google Chrome. In both bash and zsh, define:

```sh
vctl() { .venv/bin/python .claude/skills/verify-liftlog/scripts/vctl.py "$@"; }
```

(Don't use `V="…"; $V`. zsh doesn't word-split it.) Chain steps with `&&` so the first failure stops the journey. Every `vctl` command exits non-zero on a failed wait, a missing element, or a driver error.

## Launch

If `.venv` is missing, create it once: `uv venv -p 3.12 .venv && uv pip install --python .venv/bin/python playwright`.

```sh
vctl launch            # add --no-sw to block the service worker (see Gotchas)
```

It prints:

```json
{"run": "20261128-192115", "url": "http://127.0.0.1:50308/app/", "artifacts": ".../liftlog/artifacts/verify/20261128-192115",
 "git_head": "f681278", "fake_repo": "verify/liftlog-data", "fake_token": "verify-token", "no_sw": false}
```

- **Ready means usable:** launch returns only after device `a` has loaded the app and Today shows the **Start workout** button. That takes about 3 seconds.
- **Starting data:** every device starts empty, with only the built-in exercises. Nothing is written to localStorage until the first action. This is the empty state the journeys start from.
- **Failure:** launch prints which log to read. Then run `vctl stop --run <id>` before trying again.

With exactly one live run, `--run` is optional. With more than one, pass `--run <id>` to every command.

## Doctor

Run it first, and again whenever anything looks off:

```sh
vctl doctor
```

Every check line must be `[ok]`:
- the static server's PID is alive, and its URL serves the Liftlog `index.html`;
- the driver's PID is alive and answers, and the line shows the Chrome version and open devices;
- there are no console errors so far.

The `[info]` lines show the service worker cache name, whether service workers are blocked, and the launch commit vs the current `HEAD`.

Never drive a run this session didn't launch. Port 8765 may already have the user's own `http.server`; leave it alone. If doctor fails, `vctl stop` and `vctl launch` again.

## Drive

`vctl browser <action> [arg] [--device a|b] [locator] [options]`. The default device is `a`. Device `b` opens on first use.

**Locators.** Prefer them in this order:
1. `--role R --name N [--exact]`: an ARIA role and accessible name.
2. `--label L`: an exact accessible label.
3. `--css SEL [--text T]`: the CSS selector, filtered by contained text.
4. `--text T` alone.

Add `--within CSS` to scope the search and `--nth N` to pick one match.

| Action | Example | Result printed |
|---|---|---|
| `open [path]` | `vctl browser open '#/weight'` | URL |
| `click` | `vctl browser click --within '#tabs' --role link --name Weight` | `clicked` |
| `fill` | `vctl browser fill --label 'Set 1 reps' --value 8` | the new value |
| `select` | `vctl browser select --label Progression --value linear` | selected values |
| `upload` | `vctl browser upload --css 'input[data-import="hevy"]' --file app/tests/fixtures/hevy_sample.csv` | file |
| `wait` | `vctl browser wait --css '.toast' --text 'Imported'` · `--gone` · `--timeout 30` | `visible` / `gone` |
| `text` | `vctl browser text --css '.recent li' --all` | innerText (a list with `--all`) |
| `value` | `vctl browser value --label 'Set 1 weight in kg'` | input value |
| `count` | `vctl browser count --css 'section.entry .set-row.done'` | number |
| `press` | `vctl browser press Enter` | key |
| `offline` | `vctl browser offline on` | `offline=on` |
| `reload` | `vctl browser reload` | URL |
| `screenshot` | `vctl browser screenshot sets-logged [--full]` | PNG path |
| `eval` | `vctl browser eval 'location.hash'` | value (escape hatch; don't use it as proof) |

These views don't go through the page. Use them to confirm side effects:

```sh
vctl state --device a [--save NAME]  # that device's stored data summarized: sessions, open session, weigh-ins, tombstones, settings, sync configured
vctl gh [--save NAME] [--reset]       # the fake GitHub's liftlog.json summarized, plus its sha, PUT count and GET count
vctl errors                           # console errors so far; exits 1 if there are any
```

**Stable handles in the app:**

| What | Handle |
|---|---|
| Tabs | `#tabs` links named Today / Workout / Weight / Lifts / Settings; the current one has `aria-current="page"` |
| Routes | hash routes: `#/today`, `#/workout`, `#/weight`, `#/lifts`, `#/lift/<id>`, `#/lift/new`, `#/settings` |
| Workout entry | `section.entry[data-exercise="<id>"]` |
| Set fields and buttons | labelled `Set N weight in kg`, `Set N reps`, `Set N done` |
| Sync status | `[data-sync-status]` text, and the header `#sync-dot` (its `data-state`) |
| Weekly sets | `.bar-row[data-muscle=…] .bar-value` |
| Modals | `dialog[open]` |
| Notifications | `.toast` |

Seed exercise ids are slugs, e.g. `bench-press-barbell`.

Feature recipes are in [features/README.md](features/README.md). Use the matching feature file as the recipe. When you prove a feature, cover every entry point it lists.

## Evidence

Everything goes in `artifacts/verify/<run>/` (git-ignored) and survives `stop`:
- `actions.log`: every command with its arguments and its ok or FAIL, timestamped, plus each console error and each auto-accepted dialog. This records what was done.
- `<device>-<name>.png`: screenshots. Take one after each state change you claim, not only at the end.
- `state-<device>-<name>.json` and `gh-<name>.json`: full saved data and fake-GitHub snapshots from `--save`.
- `driver.log` and `static.log`, copied in at stop.

Proof standards:
- **Use the user's path.** Use tabs, buttons, forms and file inputs, never `eval` to set state. Use `state` and `gh` as the second view that confirms what the page showed.
- **Capture the action and the result.** Do a `wait` or `text` on the result, then take a screenshot.
- **Check the side effects.** A logged workout must show up in `vctl state` and survive `vctl browser reload`. A sync must show up in `vctl gh` (PUT count and data) and on the other device.
- **The fake GitHub is the only mock.** It sits at the app's existing boundary (`fetch` to api.github.com) and follows the same contract as `tests/e2e.py`: a Bearer token and a sha-checked PUT returning 409/422. Real GitHub transport (CORS, real tokens, the blob API for files over 1 MB) is **not** covered. Say so when you report sync.
- **Report the run.** Give the run id, the `git_head` from launch, the artifact paths and `vctl errors` output with every claim.

## Cleanup

```sh
vctl stop
```

- It shuts the driver down and kills only the two process groups this run started, by their recorded PIDs, never by name.
- It deletes the scratch folder `$TMPDIR/liftlog-verify/<run>/`.
- It copies the logs into the artifact folder and prints the evidence files it kept.

Run it after every attempt, including failed ones. To confirm nothing is left running, use `ps ax | grep "[v]ctl.py _daemon"`. On macOS, `pgrep -f` doesn't match the driver. Delete old `artifacts/verify/<run>/` folders by hand.

## Helpers

`scripts/vctl.py` is the whole harness, and `vctl --help` / `vctl browser --help` list everything. Its commands are `launch`, `doctor`, `browser`, `state`, `gh`, `errors` and `stop`. It uses Playwright from the project venv. The driver is a small local HTTP server holding one Chrome. Between commands it keeps processing the browser's events, so the app's debounced syncs can reach the fake GitHub.

## Gotchas

- **Stale files from the service worker.** The service worker serves cached files first. After you edit files under `app/` during a run, a reload can still show the old code until `CACHE` in `app/sw.js` changes. Launch with `--no-sw` when verifying edits. Leave it on (the default) when proving offline behaviour.
- **`offline on` is enforced by the harness for GitHub.** Playwright still answers routed requests in an offline context, so the driver makes the fake GitHub refuse an offline device's requests itself.
- **Real time, real time zone.** Device clocks are not faked, so the "last 7 days" insights depend on today's date. Weigh-ins can be back-dated through the **Date** field.
- **Sync config must match the fake.** The Settings repo field defaults to `weilong-yi/liftlog-data`. Replace it with `verify/liftlog-data` and token `verify-token`. Otherwise the fake returns 404/401 and the status shows an auth error, which is the right behaviour for a wrong repo or token.
- **Expected console noise.** Chrome logs every non-2xx fetch. The driver ignores 401/404/409 and `ERR_INTERNET_DISCONNECTED` from api.github.com, because those are the sync protocol working. Every other console error is real.
