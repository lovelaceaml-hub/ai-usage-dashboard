# Vendored uPlot

- **Package**: `uplot` (official npm registry)
- **Version**: 1.6.32
- **Fetched**: via `npm_config_cache=/tmp/npm-cache npm pack uplot` (mandatory cache
  prefix on this Mac — see the anthony-mac-environment skill), extracted, and renamed:
  - `package/dist/uPlot.iife.min.js` → `uplot.min.js`
  - `package/dist/uPlot.min.css` → `uplot.min.css`
- **Source**: https://github.com/leeoniya/uPlot
- **License**: MIT (see the package's own `LICENSE`, not copied here — the dashboard
  is private and not redistributed)

Loaded as a plain `<script>` (IIFE build, no bundler) — it defines the global
`uPlot` constructor. The dashboard's own `.ct-uplot` wrapper class (in
`/design/components/chart-theme/component.css`) themes uPlot's generated DOM via
CSS only; no JS-side style overrides are needed.

To upgrade: repeat the `npm pack` step with a newer version number and replace
both files.
