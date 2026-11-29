# Liftlog verification map

This folder is the maintained source for verifying what a Liftlog user can see and do. Read this index before driving the app, then use the matching feature file as the recipe.

| Feature | File | Proven by |
|---|---|---|
| Log a workout | [workout.md](workout.md) | a finished session in `vctl state`, surviving reload |
| Weight and trend | [weight.md](weight.md) | weigh-ins, the trend chart and the weekly rate |
| Hevy import and Today insights | [hevy-import.md](hevy-import.md) | imported sessions, insight cards, weekly sets |
| Two-device sync | [sync.md](sync.md) | the fake GitHub file plus device `b` showing device `a`'s data |
| Lifts and the exercise editor | [lifts.md](lifts.md) | an edited or created exercise in `vctl state --save` |

## Baseline preconditions

- `vctl` is defined as in [../SKILL.md](../SKILL.md), and `vctl launch` printed a run.
- `vctl doctor` shows only `[ok]` lines.
- Every device starts empty, with the built-in exercises, and its clock is the real time.
- Never drive a run you did not launch.

## Driving conventions

- Start every recipe from a fresh run unless it says otherwise. The recipes leave data behind, and a fresh `launch` is cheaper than cleaning up.
- Prefer `--role/--name` and `--label` over CSS. Use CSS only for the handles listed in SKILL.md.
- Switch tabs with `vctl browser click --within '#tabs' --role link --name <Tab>`.
- Treat every command as literal. Labels are case-sensitive and use `exact` matching.

## Proof and skip reporting

- Capture the action and the result: `wait` or `text` on the result, then `screenshot`.
- Confirm every saved change with a second, independent view: `vctl state` after `vctl browser reload`, or `vctl gh` for sync.
- End every journey with `vctl errors` and report its output.
- Record the feature file and entry point used with every artifact.
- If a path can't be reached, report the command you tried and the precondition that wasn't met. Never report an entry point as verified through a different one.

## Feature entry contract

Each feature file opens with an H1 and one paragraph on what the user sees. Four H2s follow, in this order:
1. `Sub-features`: short IDs, one line each.
2. `How to get to it (user POV)`.
3. `Driving it with vctl`: a `Preconditions:` list, then labelled bullets, each pairing a user action with exact commands and the result you should see.
4. `Gotchas`.
