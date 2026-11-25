# Hosted quota page (not deployed)

`index.html` is a single, read-only page that shows only quota bars for each provider. It reads `status.json` from its own folder: the quota-only "public snapshot" made by `collector/lib/public-snapshot.js` (see docs/reviews/2026-11-03-review.md, "Hosting the page somewhere other than the Mac").

The export uses approved public display names and drops unrecognized text. Live usage and its reset times remain private. Any public demo uses synthetic data. The real dashboard still runs on the Mac and reaches the phone through Tailscale. That stays the default.

The page never shows a percentage it cannot vouch for. A window that is expired, looks stuck or comes from a stale provider shows "–%" and the reason. If the snapshot is more than 15 minutes old, the page shows a warning.

To preview it locally:

1. `node scripts/export-public-snapshot.mjs --out hosted/status.json`
2. Serve the `hosted/` folder with any static server, for example `npx serve hosted` or `python3 -m http.server -d hosted`. Then open it in a browser. Opening the file directly will not work, because the page fetches `./status.json`.
3. Delete `hosted/status.json` when you are done.

Never commit `hosted/status.json`. It is a copy of your live usage. `tests/hosted-quota-page.test.js` fails if git tracks it.

Whether to host this page, and where, is Anthony's decision. If it is hosted, put it behind a login, such as Cloudflare Access or Vercel password protection, and upload only the snapshot file.
