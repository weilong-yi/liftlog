# Lifts and the exercise editor

The Lifts tab lists every exercise with its primary muscles and its best estimated one-rep max. Tapping one opens a detail view with:
- an e1RM-over-time chart;
- PR stats;
- an editor for name, equipment, primary and secondary muscles, increment, and progression (double or linear).

**+ New** creates a custom exercise with the same editor.

## Sub-features

- `lifts-list`: a searchable list, with best e1RM in the right column.
- `lifts-detail`: the e1RM chart and PRs for one exercise.
- `lifts-edit`: change the progression, increment, muscles or equipment, then **Save changes**.
- `lifts-new`: **+ New**, then **Create exercise**.

## How to get to it (user POV)

- The **Lifts** tab, then tap a row (route `#/lift/<id>`).
- Lifts → **+ New** (route `#/lift/new`).
- In a workout, the picker's create option when the search text matches nothing.

## Driving it with vctl

Preconditions:

- Fresh run. For a non-empty chart, log at least one Bench Press (Barbell) session first ([workout.md](workout.md)), or import `app/tests/fixtures/hevy_sample.csv` ([hevy-import.md](hevy-import.md)). With the fixture, Bench shows best e1RM `101.25 kg` and 3 chart points, and the new-exercise step takes `exercises` from 48 to 49.

Steps:

- **List.**
  `vctl browser click --within '#tabs' --role link --name Lifts && vctl browser fill --role searchbox --name "Search lifts" --value bench`
  The rows include "Bench Press (Barbell)".
- **Detail.**
  `vctl browser click --css '.row-btn' --text 'Bench Press (Barbell)'`
  Heading `Bench Press (Barbell)` and the "e1RM over time" card.
  `vctl browser screenshot lift-detail`
- **Edit progression.**
  `vctl browser select --label Progression --value linear && vctl browser fill --css 'input[name=reps]' --value 5 && vctl browser fill --label "Increment in kg" --value 5 && vctl browser click --role button --name "Save changes"`
- **Second view.** `vctl state --save after-edit`, then read `raw.exercises["bench-press-barbell"]` in the saved JSON: `progression.kind == "linear"`, `reps == 5`, `incrementKg == 5`. In a new workout, Bench's suggestion now follows the linear rule. With the fixture it reads `INCREASE 3×5 @ 85 kg`, "All 3 sets hit 5 reps at 80 kg. Add 5 kg". Discard that workout afterwards.
- **New exercise.**
  `vctl browser click --within '#tabs' --role link --name Lifts && vctl browser click --role button --name "+ New" && vctl browser fill --label Name --value "Landmine Press" && vctl browser click --role checkbox --name shoulders --within '[aria-label="primary muscles"]' && vctl browser click --role button --name "Create exercise"`
  The list then includes "Landmine Press". `vctl state` → `exercises` is one higher.
- **Close.** `vctl errors`.

## Gotchas

- The editor renders both the double and the linear field groups and hides one. The visible label `Sets` therefore matches two inputs. Use `--css 'input[name=sets]:visible'` (and `input[name=reps]`, `input[name=repMin]`, `input[name=repMax]`), not `--label Sets`.
- Muscle chips are checkboxes named by muscle (`chest`, `shoulders`, …) inside groups labelled `primary muscles` and `secondary muscles`. Always scope with `--within`, because each muscle name appears in both groups.
- The increment label follows the unit setting: `Increment in kg`, or `Increment in lb`.
- An exercise from a Hevy import shows "no muscles set" until it's edited. It counts toward no weekly sets.
