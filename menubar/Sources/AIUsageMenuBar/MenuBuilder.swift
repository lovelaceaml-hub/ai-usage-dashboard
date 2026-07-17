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

            b.title = display + " "   // small gap before the ring
            b.image = RingGauge.image(fraction: gauge.fraction, color: gauge.color, hasData: gauge.hasData)
            b.imagePosition = .imageRight
            b.toolTip = tooltip(name: name, display: display, provider: provider, stale: stale)
        }
    }

    /// The representative "how close to running out" value for a provider's ring:
    /// its busiest live window (for Antigravity, the Gemini pool when present).
    private func providerGauge(name: String, provider p: Provider?) -> (fraction: CGFloat, color: NSColor, hasData: Bool) {
        guard let w = primaryWindow(name: name, provider: p), let u = w.utilization else {
            return (0, NSColor.systemGray, false)
        }
        return (CGFloat(u / 100.0), MenuTheme.utilizationColor(u), true)
    }

    /// The window whose percentage represents the provider: the highest-utilization
    /// live (non-expired, non-suspect) window — but Antigravity always prefers its
    /// Gemini pool, matching the dashboard and Anthony's request.
    private func primaryWindow(name: String, provider p: Provider?) -> Window? {
        let live = (p?.windows ?? []).filter { $0.expired != true && $0.suspect != true && $0.utilization != nil }
        if name == "antigravity", let gem = live.first(where: { $0.key == "gemini_bucket" }) {
            return gem
        }
        return live.max { ($0.utilization ?? 0) < ($1.utilization ?? 0) }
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
        return "\(line)\n\(footer)"
    }

    // MARK: - Clicks

    @objc private func statusClicked(_ sender: NSStatusBarButton) {
        let name = providerOrder.indices.contains(sender.tag) ? providerOrder[sender.tag] : providerOrder[0]
        let event = NSApp.currentEvent
        let isRight = event?.type == .rightMouseUp
            || (event?.modifierFlags.contains(.control) ?? false)
        if isRight {
            showDetailMenu(from: sender)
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

    /// Pops the detailed card menu anchored under the clicked item. Uses
    /// NSMenu.popUp(...) rather than assigning statusItem.menu so left-clicks
    /// keep opening the app.
    private func showDetailMenu(from button: NSStatusBarButton) {
        refresh()
        rebuildDetailMenu(lastStatus)
        let point = NSPoint(x: 0, y: button.bounds.height + 5)
        detailMenu.popUp(positioning: nil, at: point, in: button)
    }

    // MARK: - Detail menu (the card view)

    private func rebuildDetailMenu(_ status: Status?) {
        detailMenu.removeAllItems()

        let stale = status == nil || StatusHelpers.isStale(generatedAt: status?.generatedAt)
        if stale {
            detailMenu.addItem(disabledItem("Collector not running — open dashboard for help"))
            detailMenu.addItem(.separator())
            addActionItems()
            return
        }

        let providers = status?.providers
        let names = StatusHelpers.orderedProviderNames(providers)
        if names.isEmpty {
            detailMenu.addItem(disabledItem("No providers reporting"))
        }
        for (index, name) in names.enumerated() {
            guard let p = providers?[name] else { continue }
            if index > 0 { detailMenu.addItem(.separator()) }
            let item = NSMenuItem()
            item.isEnabled = false
            item.view = ProviderCardView(name: name, provider: p)
            detailMenu.addItem(item)
        }

        detailMenu.addItem(.separator())
        addActionItems()
    }

    private func addActionItems() {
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
