# 2026-09-06T21:50Z L6: round 1 corrections landed

Three Sonnet 5 helpers (resumed after the 5:20 AM limit reset) corrected all eight round 1 findings on main with disjoint ownership:
- Generator (1, 2, 3, 5): renderWorkOrder carries the matched lane's real block in update mode and starts every order with the exported ORDER_MARKER; a runtime switch resets the old runtime row and drops a stale fallback; balanced-parenthesis fallback scanning; the preamble is parameterized on project root and run tree. Generator tests 58, lane suites 205.
- Server (1): orders refresh when absent or marker-headed, skip hand-edited files into ordersSkipped; renderWorkOrder receives existingPlanText in update mode. API tests 49. Manual and handoff sentences updated.
- Page (4, 7, 8): 32 px Layouts rows, Delete confirms through confirmDialog with focus restore, writer fallback default on assignment, manual paragraph for the Fallback and Agents fields. Page and dialog tests 66.
- Coordinator (8): guide count corrected to 489 then 504.

Verification on main: npm test 504 of 504; node --check silent; sqlite ok; no dash on added lines since a3bb7ff; collector restarted, routes 200, Host guard 403; a real write produced marker-headed orders and was cleaned up. Payload rebuilt; Opus 5 completion review round 2 launched.
