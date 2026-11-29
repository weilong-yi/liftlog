# Weight and trend

The user logs a body weight for a date. The Weight tab shows:
- raw weigh-ins as dots and the smoothed Hacker's Diet trend as a line, on an SVG chart;
- the current trend;
- the weekly rate, in kg/week and in % of body weight per week;
- a list of weigh-ins, each of which can be deleted (with Undo).

## Sub-features

- `weight-log`: log a weight for today or a back-dated day. The same date overwrites.
- `weight-chart`: raw dots plus a trend polyline, over the last 90 days.
- `weight-rate`: the per-week and % bodyweight stats. They need at least 7 days of span.
- `weight-delete`: delete a row, with an Undo toast.

## How to get to it (user POV)

- The **Weight** tab.

## Driving it with vctl

Preconditions:

- Fresh run. Device `a` has no weigh-ins.

Steps:

- **Open Weight.** `vctl browser click --within '#tabs' --role link --name Weight`. The **Log weight** button is visible.
- **Log 12 days**, dated today−11 through today. Compute each date in the shell, e.g. `D=$(date -v-${n}d +%F)` on macOS. For n from 11 down to 0:
  `vctl browser fill --label "Weight in kg" --value <82.0 − 0.2·(11−n)> && vctl browser fill --label Date --value $D && vctl browser click --role button --name "Log weight"`
  After each one, `vctl browser count --css '.weigh-row'` goes up by 1.
- **Chart.**
  `vctl browser count --css '.chart circle.raw'` → `12`.
  `vctl browser count --css '.chart polyline.trend'` → `1`.
  `vctl browser screenshot weight`
- **Rate.**
  `vctl browser text --css '.stat' --text 'Per week'` shows a negative `kg` value.
  `vctl browser text --css '.stat' --text '% bodyweight'` shows a negative `%/wk`.
  `vctl browser value --label "Weight in kg"` → `79.8`, prefilled with the last value.
- **Persistence.** `vctl browser reload && vctl state` → `weigh_ins: 12`, `latest_weigh_in` is today at `79.8 kg`.
- **Delete.**
  `vctl browser click --role button --name "Delete weigh-in on $(date +%F)" && vctl browser text --css '.toast'` → "Deleted <day>" and Undo.
  `.weigh-row` count → 11. `vctl state` → `weigh_ins: 11`, `tombstones: 1`.
- **Undo.**
  `vctl browser click --within '.toast' --role button --name Undo`
  `.weigh-row` count → 12. `vctl state` → `weigh_ins: 12`, `tombstones: 0`.
- **Close.** `vctl errors`.

## Gotchas

- Undo re-logs the weigh-in, so the deleted-record marker is replaced and `tombstones` goes back to 0.
- The Date field has `max` set to today, so a future date is refused by the input itself.
- Body weight shows to 0.1 precision (79.8, not 79.75). Lifting loads round to 0.25 kg / 0.5 lb.
- With fewer than 7 days between the first and last weigh-in, the rate is blank by design.
- Logging the same date twice overwrites it. The row count doesn't go up.
