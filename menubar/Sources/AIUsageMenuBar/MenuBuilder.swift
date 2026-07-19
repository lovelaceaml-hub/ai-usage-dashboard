import AppKit

/// Owns one menu-bar status item PER provider (Claude, Codex, Antigravity),
/// each showing the provider name plus a small ring gauge for how close that
/// provider is to running out. Left-click a provider opens its app; right-click
/// (or Control-click) opens the detailed card view. Reads data/status.json on a
/// timer and renders everything defensively so malformed/missing JSON never
/// crashes the app.
final class MenuController: NSObject, NSMenuDelegate {
    /// Display order, left to right.
    private let providerOrder = ["claude", "codex", "antigravity"]

    /// Which app each provider name opens on left-click.
    private let bundleIds: [String: String] = [
        "claude": "com.anthropic.claudefordesktop",
        "codex": "com.openai.codex",          // the ChatGPT desktop app — Codex's home
        "antigravity": "com.google.antigravity",
    ]

    private var statusItems: [String: NSStatusItem] = [:]
    private let detailMenu = NSMenu()
    private var timer: Timer?
    private let statusPath: String
    private var lastStatus: Status?

    private let titleFont = NSFont.systemFont(ofSize: 13, weight: .regular)
    private let fallbackDashboardURL = "http://127.0.0.1:8990"

    override init() {
        statusPath = ProcessInfo.processInfo.environment["AI_USAGE_STATUS_PATH"]
            ?? "/Users/anthony/Projects/ai-usage-dashboard/data/status.json"
        super.init()

        detailMenu.delegate = self
        detailMenu.autoenablesItems = false

        // Create the items in reverse so the first provider (Claude) ends up
        // left-most in the menu bar. macOS inserts each new status item to the
        // left of the app's previous ones. (The user can ⌘-drag to reorder.)
        for name in providerOrder.reversed() {
            let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
            configureButton(item, name: name)
            statusItems[name] = item
        }

        refresh()

        let t = Timer(timeInterval: 30, target: self, selector: #selector(refresh), userInfo: nil, repeats: true)
        t.tolerance = 5
        RunLoop.main.add(t, forMode: .common)
        timer = t
    }

    private func configureButton(_ item: NSStatusItem, name: String) {
        guard let b = item.button else { return }
        b.font = titleFont
        b.imagePosition = .imageRight
        b.imageHugsTitle = true
        b.target = self
        b.action = #selector(statusClicked(_:))
        // Fire our action on BOTH mouse buttons so we can tell open-app (left)
        // from show-details (right) inside the handler.
        b.sendAction(on: [.leftMouseUp, .rightMouseUp])
        b.tag = providerOrder.firstIndex(of: name) ?? 0
    }

    // MARK: - Loading

    private func loadStatus() -> Status? {
        guard let data = FileManager.default.contents(atPath: statusPath) else { return nil }
        return try? JSONDecoder().decode(Status.self, from: data)
    }

    @objc private func refresh() {
        let status = loadStatus()
        lastStatus = status
        updateStatusItems(status)
    }

    // MARK: - Menu-bar items (name + ring)

    private func updateStatusItems(_ status: Status?) {
        let stale = status == nil || StatusHelpers.isStale(generatedAt: status?.generatedAt)
        for name in providerOrder {
            guard let item = statusItems[name], let b = item.button else { continue }
            let display = StatusHelpers.displayName(name)
            let provider = stale ? nil : status?.providers?[name]
            let gauge = providerGauge(name: name, provider: provider)

            var titlePrefix = display + " "
            if let binding = bindingMaxedWindow(provider: provider),
               let compact = compactCountdown(binding.resetsAt) {
                titlePrefix = display + " " + compact + " "
            }
            b.title = titlePrefix
            b.image = RingGauge.image(fraction: gauge.fraction, color: gauge.color, hasData: gauge.hasData)
            b.imagePosition = .imageRight
            b.toolTip = tooltip(name: name, display: display, provider: provider, stale: stale)
        }
    }

    /// The representative "how much headroom is LEFT" value for a provider's
    /// ring: it starts full (green) and drains toward empty (red) as usage
    /// approaches the limit — the inverse of the raw utilization number.
    private func providerGauge(name: String, provider p: Provider?) -> (fraction: CGFloat, color: NSColor, hasData: Bool) {
        guard let w = primaryWindow(name: name, provider: p), let u = w.utilization else {
            return (0, NSColor.systemGray, false)
        }
        let remaining = max(0, min(100, 100 - u))
        return (CGFloat(remaining / 100.0), MenuTheme.remainingColor(remaining), true)
    }

    /// The window whose percentage represents the provider's ring:
    ///   - Claude prefers its 5-hour window (key "five_hour", falling back to
    ///     label "5-hour", then the busiest live window) so the ring reflects
    ///     the fast-moving short window even while a longer window is maxed.
    ///   - Antigravity always prefers its Gemini pool.
    ///   - Codex uses the busiest live window (only one today).
    private func primaryWindow(name: String, provider p: Provider?) -> Window? {
        let live = (p?.windows ?? []).filter { $0.expired != true && $0.suspect != true && $0.utilization != nil }
        if name == "claude" {
            if let fiveHour = live.first(where: { $0.key == "five_hour" }) {
                return fiveHour
            }
            if let fiveHour = live.first(where: { $0.label == "5-hour" }) {
                return fiveHour
            }
            return live.max { ($0.utilization ?? 0) < ($1.utilization ?? 0) }
        }
        if name == "antigravity", let gem = live.first(where: { $0.key == "gemini_bucket" }) {
            return gem
        }
        return live.max { ($0.utilization ?? 0) < ($1.utilization ?? 0) }
    }

    /// Live windows that are effectively maxed out (>= 99.5%). "Live" means
    /// not expired, not suspect, and has a utilization value.
    private func maxedWindows(provider p: Provider?) -> [Window] {
        (p?.windows ?? []).filter {
            $0.expired != true && $0.suspect != true &&
            ($0.utilization ?? 0) >= 99.5
        }
    }

    /// Among the maxed windows, the one that binds longest — the latest
    /// resetsAt that we can actually parse. Windows with nil/unparseable
    /// resetsAt can't be the binding window (we'd have nothing to count down).
    private func bindingMaxedWindow(provider p: Provider?) -> Window? {
        let maxed = maxedWindows(provider: p)
        return maxed
            .compactMap { w -> (Window, Date)? in
                guard let d = StatusHelpers.parseISO(w.resetsAt) else { return nil }
                return (w, d)
            }
            .max { $0.1 < $1.1 }
            .map { $0.0 }
    }

    /// Compact single-unit countdown for the menu-bar title, e.g. "4d", "3h",
    /// "12m". Returns nil when resetsAt is missing, unparseable, or already past.
    private func compactCountdown(_ resetsAt: String?) -> String? {
        guard let target = StatusHelpers.parseISO(resetsAt) else { return nil }
        let seconds = target.timeIntervalSinceNow
        guard seconds > 0 else { return nil }
        let minutes = seconds / 60
        let hours = minutes / 60
        let days = hours / 24
        if hours >= 24 {
            return "\(Int(days))d"
        } else if minutes >= 60 {
            return "\(Int(hours))h"
        } else {
            return "\(max(1, Int(minutes)))m"
        }
    }

    private func tooltip(name: String, display: String, provider p: Provider?, stale: Bool) -> String {
        let footer = "Click to open \(display) · right-click for details"
        if stale || p == nil {
            return "AI Usage — collector not running\n\(footer)"
        }
        guard let w = primaryWindow(name: name, provider: p), let u = w.utilization else {
            return "\(display) — no data yet\n\(footer)"
        }
        let label = w.label ?? w.key ?? "usage"
        let pct = Int(u.rounded())
        let resets = w.resetsFriendly ?? StatusHelpers.friendlyTime(w.resetsAt)
        var line = "\(display) · \(label) \(pct)%"
        if let resets { line += " · resets \(resets)" }
        if let binding = bindingMaxedWindow(provider: p) {
            let bindingResets = binding.resetsFriendly ?? StatusHelpers.friendlyTime(binding.resetsAt)
            let bindingLabel = binding.label ?? binding.key ?? "a window"
            if let bindingResets {
                line += " · \(bindingLabel) maxed, resets \(bindingResets)"
            } else {
                line += " · \(bindingLabel) maxed"
            }
        }
        return "\(line)\n\(footer)"
    }

    // MARK: - Clicks

    @objc private func statusClicked(_ sender: NSStatusBarButton) {
        let name = providerOrder.indices.contains(sender.tag) ? providerOrder[sender.tag] : providerOrder[0]
        let event = NSApp.currentEvent
        let isRight = event?.type == .rightMouseUp
            || (event?.modifierFlags.contains(.control) ?? false)
        if isRight {
            showDetailMenu(from: sender, name: name)
        } else {
            openProviderApp(name)
        }
    }

    private func openProviderApp(_ name: String) {
        guard let bundleId = bundleIds[name] else { return }
        let ws = NSWorkspace.shared
        guard let url = ws.urlForApplication(withBundleIdentifier: bundleId) else {
            // App not found — fall back to the dashboard so the click still does something.
            openDashboard()
            return
        }
        let cfg = NSWorkspace.OpenConfiguration()
        cfg.activates = true
        ws.openApplication(at: url, configuration: cfg, completionHandler: nil)
    }

    /// Pops the detailed card menu anchored under the clicked item, showing
    /// ONLY the clicked provider's card. Uses NSMenu.popUp(...) rather than
    /// assigning statusItem.menu so left-clicks keep opening the app.
    private func showDetailMenu(from button: NSStatusBarButton, name: String) {
        refresh()
        rebuildDetailMenu(lastStatus, only: name)
        let point = NSPoint(x: 0, y: button.bounds.height + 5)
        detailMenu.popUp(positioning: nil, at: point, in: button)
    }

    // MARK: - Detail menu (the card view)

    private func rebuildDetailMenu(_ status: Status?, only name: String) {
        detailMenu.removeAllItems()

        let stale = status == nil || StatusHelpers.isStale(generatedAt: status?.generatedAt)
        if stale {
            detailMenu.addItem(disabledItem("Collector not running — open dashboard for help"))
            detailMenu.addItem(.separator())
            addActionItems(name: name)
            return
        }

        guard let p = status?.providers?[name] else {
            detailMenu.addItem(disabledItem("\(StatusHelpers.displayName(name)) — no data yet"))
            detailMenu.addItem(.separator())
            addActionItems(name: name)
            return
        }

        let item = NSMenuItem()
        item.isEnabled = false
        item.view = ProviderCardView(name: name, provider: p)
        detailMenu.addItem(item)

        detailMenu.addItem(.separator())
        addActionItems(name: name)
    }

    private func addActionItems(name: String? = nil) {
        if name == "claude" {
            let reauth = NSMenuItem(title: "Re-authenticate Claude...", action: #selector(reauthenticateClaude), keyEquivalent: "")
            reauth.target = self
            detailMenu.addItem(reauth)
        }

        let open = NSMenuItem(title: "Open Dashboard", action: #selector(openDashboard), keyEquivalent: "d")
        open.target = self
        detailMenu.addItem(open)

        let refreshItem = NSMenuItem(title: "Refresh now", action: #selector(refresh), keyEquivalent: "")
        refreshItem.target = self
        detailMenu.addItem(refreshItem)

        detailMenu.addItem(.separator())

        let quit = NSMenuItem(title: "Quit AI Usage", action: #selector(quit), keyEquivalent: "q")
        quit.target = self
        detailMenu.addItem(quit)
    }

    private func disabledItem(_ title: String, indent: Int = 0) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
        item.isEnabled = false
        item.indentationLevel = indent
        return item
    }

    // MARK: - Actions

    @objc private func reauthenticateClaude() {
        let script = "tell application \"Terminal\" to do script \"~/.local/bin/claude auth login\""
        var error: NSDictionary?
        if let appleScript = NSAppleScript(source: script) {
            appleScript.executeAndReturnError(&error)
        }
    }

    @objc private func openDashboard() {
        let urlStr = lastStatus?.dashboardUrl ?? fallbackDashboardURL
        if let url = URL(string: urlStr) {
            NSWorkspace.shared.open(url)
        } else if let url = URL(string: fallbackDashboardURL) {
            NSWorkspace.shared.open(url)
        }
    }

    @objc private func quit() {
        NSApp.terminate(nil)
    }

    // MARK: - NSMenuDelegate

    func menuWillOpen(_ menu: NSMenu) {
        refresh()
    }
}
