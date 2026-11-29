# Two-device sync

The user enters a GitHub repo and token in Settings on each device. Liftlog then merges local data with `liftlog.json` in that repo. It syncs on load, when the app becomes visible, 3 s after a change, and on **Sync now**. The status reads "Synced just now", "Offline, will retry", "Auth failed, check token" or "Not set up". Edits made on two devices converge, and the latest edit to each record wins.

## Sub-features

- `sync-setup`: Repository and GitHub token fields, then **Save & sync**.
- `sync-first-upload`: when the file doesn't exist yet (404), the first sync creates it.
- `sync-pull`: device `b` receives device `a`'s data.
- `sync-converge`: edits on both devices, synced in any order, give the same data everywhere.
- `sync-auto`: a change syncs by itself 3 s later, without Sync now.
- `sync-auth-fail`: a wrong token shows "Auth failed, check token".
- `sync-offline`: offline shows "Offline, will retry", and the app keeps working.

## How to get to it (user POV)

- Settings → the sync card (Repository, GitHub token, **Save & sync**, **Sync now**, status line).
- The header sync dot (`#sync-dot`, its `data-state`).

## Driving it with vctl

Preconditions:

- Fresh run. Device `a` has at least one saved change (log a workout or a weigh-in first), so there is data to upload.
- `vctl gh` → `"exists": false`.

Steps:

- **Set up device a.**
  `vctl browser click --within '#tabs' --role link --name Settings && vctl browser fill --label Repository --value verify/liftlog-data && vctl browser fill --label "GitHub token" --value verify-token && vctl browser click --role button --name "Save & sync"`
  Then `vctl browser text --css '[data-sync-status]'` → `Synced just now`.
- **Fake GitHub (second view).** `vctl gh --save after-a` → `exists: true`, `puts: 1`, and `db` matches `vctl state --device a`.
- **Set up device b.** Run the same three commands with `--device b` added to each.
  `vctl browser text --device b --css '[data-sync-status]'` → `Synced just now`.
- **Device b sees a's data.**
  `vctl browser click --device b --within '#tabs' --role link --name Today && vctl browser text --device b --css '.recent li' --all`
  It shows a's workout.
  `vctl browser screenshot --device b synced`
  `vctl state --device b` matches `vctl state --device a`.
- **Converge.**
  1. Log a weigh-in on a (today) and a different one on b (yesterday). Also change Goal on b: `vctl browser click --device b --role radio --name Bulk`.
  2. Tap **Sync now** on a, then b, then a: `vctl browser click [--device b] --role button --name "Sync now"`.
  3. `vctl state --save conv` and `vctl state --device b --save conv` must show the same `weigh_ins` count, the same latest weigh-in, and `goal: bulk`.
  4. `vctl gh` shows the same.
- **Auto sync.** Log another weigh-in on a without tapping Sync now. Run `vctl browser wait --css '[data-sync-status]' --text 'Synced' --timeout 15`, then `vctl gh` → `puts` has gone up.
- **Auth failure.** On a, fill the token with `wrong` and tap **Save & sync**. The status shows "Auth failed, check token", and `vctl gh` → `puts` is unchanged.
- **Offline.** `vctl browser offline on`, log a weigh-in, then tap Sync now. The status shows "Offline, will retry". Then `vctl browser offline off` and tap Sync now. The status shows "Synced just now", and `vctl gh` has the weigh-in.
- **Close.** `vctl errors`.

## Gotchas

- The fake accepts only `verify/liftlog-data` and `verify-token`. The Settings default repo is the user's real `weilong-yi/liftlog-data`. Every api.github.com request is routed to the fake, so the real repo is never touched. Without the replacement, though, you get a 404 or auth error, not a sync.
- This proves Liftlog's merge and its use of the Contents API contract. It does **not** prove real GitHub: CORS, fine-grained token scopes, rate limits, and the blob-API path for files over 1 MB. Report those as not verified.
- The merge is per whole record, last writer wins. Two devices editing the same open session lose one side's changes. That's a known design limit, not a harness failure.
- `vctl gh --reset` empties the fake repo mid-run, to re-test first upload.
