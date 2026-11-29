# Liftlog

Liftlog is a personal workout and body-weight tracker. It runs in the browser, works offline, and syncs between devices through a private GitHub repo. It suggests the next weight and reps for each lift from simple, explainable rules.

Live app: https://weilong-yi.github.io/liftlog/

Suggestions are rule-based heuristics, not medical advice.

## Run it locally

The app is plain HTML, CSS and JavaScript modules with no build step.

```sh
cd app
python3 -m http.server 8000
```

Open http://localhost:8000/.

## Run the tests

The tests run in headless Chrome through Playwright. Set up the environment once:

```sh
uv venv -p 3.12 .venv
uv pip install --python .venv/bin/python playwright
```

The scripts use the installed Google Chrome. Without Chrome, run `.venv/bin/playwright install chromium`.

- `.venv/bin/python tests/run_unit.py` runs `app/tests/engine.test.js` against the engine, store, io and sync modules.
- `.venv/bin/python tests/e2e.py` drives the real UI at 390x844, served from `/app/` to prove that relative URLs work. Screenshots go to `tests/screenshots/`.

## Set up sync

Each device keeps its own copy of the data and merges it with `liftlog.json` in a private repo. The merge keeps the newest version of each workout, weigh-in, exercise and setting, so edits on two devices do not overwrite each other.

### Create the token

1. On GitHub, open **Settings** > **Developer settings** > **Personal access tokens** > **Fine-grained tokens**.
2. Select **Generate new token**.
3. Enter a name, such as `Liftlog`, and pick an expiration date.
4. Under **Repository access**, select **Only select repositories**, then select `weilong-yi/liftlog-data`.
5. Under **Permissions** > **Repository permissions**, set **Contents** to **Read and write**. GitHub adds **Metadata: Read-only** by itself.
6. Select **Generate token** and copy it.

### Connect each device

1. Open the app and go to **Settings**.
2. Under **Sync**, keep the repo as `weilong-yi/liftlog-data` and paste the token.
3. Select **Save & sync**. The status changes to "Synced just now".

Repeat these steps on every device. You can reuse one token on all of them.

Sync runs when the app opens, when it comes back to the foreground, 3 seconds after your last change, and when you select **Sync now**. The dot in the header shows the status: green is synced, amber is waiting or offline, red needs attention. **Settings** shows the same status in words.

### Keep the token safe

The token is stored in this browser's localStorage. Anyone who holds your unlocked device and can open this browser has the token. Any other page published under `weilong-yi.github.io` can also read it, because localStorage is shared by the whole origin. The token can read and write only `liftlog-data`.

If you lose a device, revoke the token on GitHub and create a new one. **Disconnect** removes the token from one device. The token is never included in a JSON export.

## Back up and import

- **Export JSON backup** in **Settings** downloads the whole database.
- **Import JSON backup** merges a backup into the current data. It never overwrites changes that are newer than the backup.
- **Import Hevy CSV** reads a Hevy workout export. Files with `weight_kg` or `weight_lbs` both work. Importing the same file again adds nothing.
- With sync on, every sync is a commit to `liftlog.json`, so the repo history is also a backup.

**Reset all data** erases this device only and disconnects sync. The copy in GitHub is not touched.

## Release a new version

1. Bump `CACHE` in `app/sw.js`, for example from `liftlog-v1` to `liftlog-v2`. Without the bump, installed copies keep serving the old files.
2. Add any new file under `app/` to the `SHELL` list in the same file.
3. Commit, push `main`, then run `tools/deploy.sh`. It publishes `app/` to the `gh-pages` branch, which GitHub Pages serves.

## Code layout

| Path | Contents |
| --- | --- |
| `app/js/model.js` | Data types and the parser that validates data coming from files and GitHub |
| `app/js/store.js` | The pure `reduce(db, action)` reducer and the localStorage store |
| `app/js/engine.js` | Suggestions, stalls, weight trend, weekly sets, insights and PRs |
| `app/js/sync.js` | The merge and the GitHub Contents API sync |
| `app/js/io.js` | JSON backup, the CSV parser and the Hevy import |
| `app/js/units.js` | kg and lb conversion at the display and input boundary |
| `app/js/seed.js` | The starting exercise library, named as in Hevy |
| `app/js/ui/` | One module per view, plus DOM, chart and rest-timer helpers |
