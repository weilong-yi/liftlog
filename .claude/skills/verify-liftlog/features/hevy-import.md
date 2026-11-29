# Hevy import and Today insights

The user imports a Hevy CSV export from Settings. A toast reports how many workouts were imported and how many were new. Importing the same file again adds none. Today then shows insight cards (stalled lifts, low or high weekly volume, deload, weight-vs-goal, inactivity), sets per muscle against the 10-20 band, and recent workouts.

## Sub-features

- `import-hevy`: CSV with `weight_kg`; the toast says "Imported N workouts from Hevy, N new".
- `import-hevy-lbs`: CSV with `weight_lbs`, converted to kg.
- `import-idempotent`: a second import of the same file reports "0 new".
- `import-json`: restore a JSON backup, merged so newer local data wins.
- `today-insights`: `.insight` cards, each with a title and reason.
- `today-sets`: `.bar-row[data-muscle]` values. Primary muscles count 1, secondary 0.5.

## How to get to it (user POV)

- Settings → **Import Hevy CSV** (the file input `input[data-import="hevy"]`).
- Settings → **Import JSON** (the JSON backup file input).
- The **Today** tab, for insights and weekly sets.

## Driving it with vctl

Preconditions:

- Fresh run. Device `a` is empty.
- The fixture dates in `app/tests/fixtures/hevy_sample.csv` are fixed. Weekly-set numbers and "last 7 days" insights depend on today's date, so read the fixture's `start_time` values before asserting them.

Steps:

- **Import.**
  `vctl browser click --within '#tabs' --role link --name Settings && vctl browser upload --css 'input[data-import="hevy"]' --file app/tests/fixtures/hevy_sample.csv && vctl browser wait --css '.toast' --text 'Imported 7 workouts from Hevy, 7 new'`
- **Re-import.**
  `vctl browser upload --css 'input[data-import="hevy"]' --file app/tests/fixtures/hevy_sample.csv && vctl browser wait --css '.toast' --text '0 new'`
  Then `vctl state` → `sessions: 7`, not 14.
- **lbs file.**
  `vctl browser upload --css 'input[data-import="hevy"]' --file app/tests/fixtures/hevy_sample_lbs.csv`
  The toast reads "Imported 2 workouts from Hevy, 2 new".
  In `vctl state --save lbs`, read `raw.sessions` for "Upper" on 3 Nov: bench is `warmup 43.09 kg`, then `working 61.235 kg × 8, rir 2` (135 lb ÷ 2.20462; RPE 8 → RIR 2). Unknown "Zercher Squat" exists with no muscles.
- **Today.**
  `vctl browser click --within '#tabs' --role link --name Today && vctl browser text --css '.insight h3' --all`
  This lists the insight titles. When the fixture's sessions fall in the stall window, it includes "Overhead Press (Barbell) has stalled".
  `vctl browser count --css '.recent li'` → `7`.
  `vctl browser screenshot today-after-import --full`
- **JSON backup, rejected.** On a fresh device, write `{"version":2}` to a scratch file.
  `vctl browser upload --css 'input[data-import="json"]' --file <it> && vctl browser text --css '.toast'` → "backup.version is 2, but this Liftlog reads version 1". `vctl state` → `"db": null`; nothing was saved.
- **JSON backup, accepted.** Use the `raw` object from a `state --save` file as the backup.
  Upload it to `input[data-import="json"]`. The toast reads "Backup merged. Newer local changes were kept.", and `vctl state` shows the same session count as the source.
- **Second view.** `vctl state --save after-import` → `sessions: 7`, `exercises` ≥ 47. Unknown Hevy exercises are added with no muscles.
- **Close.** `vctl errors`.

## Gotchas

- `tests/e2e.py` fixes its clock at 2026-11-28 17:30, but vctl doesn't. If today is long after the fixture dates, the "last 7 days" insights and weekly sets will be empty. That's correct behaviour, not a failure. Stall insights also only cover lifts trained in the last 28 days.
- Hevy start times are read in the device's local time zone. Importing the same file under a different time zone creates duplicate sessions (a known gap).
- The toast disappears after a few seconds. `wait` for it right after the upload.
