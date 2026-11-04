# UI quality report

Reviewed: 2026-08-21

> Historical: this check predates the Lane Planner and Results tab work (September to
> October 2026). It has not been re-run since.

## Scope and result

The installed dashboard was exercised against its live collector at desktop (1440 × 900)
and phone (390 × 844) sizes. The established layout and visual system remain intact.
Claude's corrected Weekly Fable limit is prominent without exposing the internal Nimbus
key; Codex Spark says 5-hour; Antigravity contains only its two source-backed family
pools. No page-level horizontal overflow or browser errors were present.

## Checks

- Main ARIA tabs work with click, Left/Right arrows, Home, and End; activation and focus
  stay together after the URL hash changes.
- The phone navigation remains horizontally touch-scrollable while the page itself stays
  at the 390 px viewport width.
- Axe WCAG 2 A/AA audit: zero violations after darkening banner timestamps and card
  update text. Seven contrast checks remained “incomplete” because axe could not resolve
  backgrounds behind partially overlapped tab/ring elements; visual inspection showed
  black primary text on light card surfaces.
- Core Web Vitals on localhost: TTFB 11.3 ms, FCP 148 ms, LCP 180 ms, CLS 0.0. INP was
  unavailable because the automated pass did not create a qualifying interaction sample.
- Temporary screenshots were visually inspected but not added to Git because the cards
  contain Anthony's personal usage and project names.

## Remaining live-state limitation

Antigravity was closed during verification, so its cached 5-hour reset times had expired.
The app correctly rendered both pools as unavailable (`–%`) and did not call the cached
0% readings current. Opening Antigravity will supply the next fresh quota period; this is
expected source behavior, not a dashboard fault.
