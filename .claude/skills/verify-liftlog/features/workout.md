# Log a workout

The user starts a workout and adds an exercise. Each exercise gets a suggestion with its reason, and set rows prefilled from that suggestion. The user edits weight and reps and ticks each set, which starts a rest timer. Finishing shows a summary (duration, volume, work sets, PRs) and saves the session. The session then appears under Recent workouts on Today.

## Sub-features

- `workout-start`: start a workout, or resume the one that's open.
- `workout-add`: search for and add an exercise. Create one from the search text when nothing matches.
- `workout-suggest`: the suggestion card (kind pill, target, reason) and prefilled set rows; "Last time" once there's history.
- `workout-sets`: edit weight and reps, tick a set, add or remove a set.
- `workout-timer`: the rest timer starts on tick, with ±15 s and Skip.
- `workout-pr`: a PR badge on a ticked set that beats the best e1RM.
- `workout-finish`: the summary sheet. Unticked sets are dropped, and the session is saved.
- `workout-discard`: throw away the open workout after confirming.

## How to get to it (user POV)

- Today → **Start workout**, or **Resume workout** when one is open.
- The **Workout** tab. It shows "No workout in progress" when none is open.

## Driving it with vctl

Preconditions:

- Fresh run. Device `a` is on Today and has no sessions (`vctl state` → `"db": null`).

Steps:

- **Start.** Tap Start workout.
  `vctl browser click --role button --name "Start workout" && vctl browser click --role button --name "+ Add exercise"`
  The exercise picker opens.
- **Add bench press.**
  `vctl browser fill --role searchbox --name "Search exercises" --value "bench barbell" && vctl browser click --css '.pick' --text 'Bench Press (Barbell)'`
  `section.entry[data-exercise="bench-press-barbell"]` appears.
- **First suggestion.**
  `vctl browser text --css 'section.entry[data-exercise="bench-press-barbell"] .suggestion'`
  It prints `FIRST TIME`, `3×5` and "No history yet. Pick a working weight…".
  `vctl browser count --css 'section.entry .set-row'` → `3`.
  `vctl browser value --label "Set 1 reps"` → `5`.
- **Log three sets.** For i in 1 2 3:
  `vctl browser fill --label "Set $i weight in kg" --value 60 && vctl browser fill --label "Set $i reps" --value 8 && vctl browser click --role button --name "Set $i done" --exact`
  `vctl browser text --css '.timer-clock'` → `2:00` (or `1:5x`).
  `vctl browser count --css 'section.entry .set-row.done'` → `3`.
  `vctl browser screenshot sets-logged`
- **Finish.**
  `vctl browser click --role button --name Finish --exact && vctl browser text --css 'dialog[open]'`
  It shows "Workout complete", VOLUME `1,440 kg` (3 × 8 × 60), WORK SETS `3`, PRS `0`.
  `vctl browser screenshot finish-summary && vctl browser click --within 'dialog[open]' --role button --name Done`
- **Persistence (second view).**
  `vctl browser reload && vctl browser text --css '.recent li' --all`
  One entry, "Evening workout … 1,440 kg" (the title depends on the time of day).
  `vctl state --save after-finish`
  `sessions: 1`, `open_session: null`.
- **Progression on the next workout.** Start another workout and add Bench Press (Barbell) again. The default progression is 3×5-8 and all sets hit 8, so the suggestion is `INCREASE`, `3×5 @ 62.5 kg`, with `Last time: 3×8 @ 60 kg`. Rows are prefilled with `62.5` and `5`.
- **Discard.** With a workout open:
  `vctl browser click --role button --name "Discard workout" && vctl browser text --css 'dialog[open]'`
  The sheet reads "Discard workout? Every set in this workout is deleted." with Cancel and Discard buttons.
  `vctl browser click --within 'dialog[open]' --role button --name Discard --exact && vctl browser eval 'location.hash'` → `#/today`.
  `vctl state` → `open_session: null`, `tombstones` up by 1, `sessions` unchanged.
- **Close.** `vctl errors` → `no console errors`.

## Gotchas

- `Set N reps` needs an exact match, because RIR fields have similar labels. `--label` is always exact.
- The `Set N done` button name also matches `Set N done` inside other entries. Scope it with `--within 'section.entry[data-exercise="…"]'` when more than one exercise is open.
- Discard returns to Today, not to the Workout tab. Don't wait for the "No workout in progress" heading; that only shows if you open the Workout tab afterwards.
- Finish with no sets ticked offers to discard the workout instead, in a sheet titled "No sets marked done".
- Finish drops sets that aren't ticked and says how many first. Tick every set you mean to keep.
- Sessions from devices other than this run's clock (e.g. imports) count as history, so a "first" suggestion only appears on an empty device.
- Known cosmetic bug seen on 2026-11-28: the Recent list says "1 Exercises". Report it; it isn't a verification failure.
