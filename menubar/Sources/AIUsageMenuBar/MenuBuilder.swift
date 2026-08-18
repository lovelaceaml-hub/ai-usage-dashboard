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

    /// The initial drawn inside each provider's ring in the merged menu-bar item.
    private let providerLetters: [String: String] = [
        "claude": "C",
        "codex": "X",
        "antigravity": "A",
    ]

    /// ONE status item holding all three rings. Three separate items cost about
    /// three times the width, which matters on a notched MacBook.
    private var statusItem: NSStatusItem?
    private let detailMenu = NSMenu()
    private var timer: Timer?
    private let statusPath: String
    private var lastStatus: Status?
    private let notifications: NotificationBridge

    private let titleFont = NSFont.systemFont(ofSize: 13, weight: .regular)
    private let fallbackDashboardURL = "http://127.0.0.1:8990"

    override init() {
        statusPath = ProcessInfo.processInfo.environment["AI_USAGE_STATUS_PATH"]
            ?? "/Users/anthony/Projects/ai-usage-dashboard/data/status.json"
        // The collector queues notifications beside status.json.
        notifications = NotificationBridge(
            queuePath: (statusPath as NSString).deletingLastPathComponent + "/notify-queue.json"
        )
        super.init()
        notifications.requestAuthorization()

        detailMenu.delegate = self
        detailMenu.autoenablesItems = false

        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        configureButton(item)
        statusItem = item

        refresh()

        let t = Timer(timeInterval: 30, target: self, selector: #selector(refresh), userInfo: nil, repeats: true)
        t.tolerance = 5
        RunLoop.main.add(t, forMode: .common)
        timer = t
    }

    private func configureButton(_ item: NSStatusItem) {
        guard let b = item.button else { return }
        b.font = titleFont
        b.imagePosition = .imageOnly
        b.target = self
        b.action = #selector(statusClicked(_:))
        // Fire our action on BOTH mouse buttons so we can tell open-app (left)
        // from show-details (right) inside the handler.
        b.sendAction(on: [.leftMouseUp, .rightMouseUp])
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
        notifications.drainQueue()
    }

    // MARK: - Menu-bar items (name + ring)

    private func updateStatusItems(_ status: Status?) {
        guard let b = statusItem?.button else { return }
        let stale = status == nil || StatusHelpers.isStale(generatedAt: status?.generatedAt)

        var specs: [RingGauge.Spec] = []
        var tooltipLines: [String] = []

        for name in providerOrder {
            let display = StatusHelpers.displayName(name)
            let provider = stale ? nil : status?.providers?[name]
            let gauge = providerGauge(name: name, provider: provider)
            specs.append(RingGauge.Spec(
                letter: providerLetters[name] ?? "?",
                fraction: gauge.fraction,
                color: gauge.color,
                hasData: gauge.hasData
            ))
            tooltipLines.append(shortTooltipLine(name: name, display: display, provider: provider, stale: stale))
        }

        b.title = ""
        b.image = RingGauge.compositeImage(specs: specs)
        b.imagePosition = .imageOnly
        b.toolTip = tooltipLines.joined(separator: "\n")
            + "\nClick a ring to open it · right-click for details"
    }

    /// One line per provider for the merged item's tooltip. With the names no
    /// longer drawn in the bar, this is where the detail moved to — including
    /// the reset time that used to sit in the title. The composition itself
    /// lives in TooltipText so it can be tested without a status item.
    private func shortTooltipLine(name: String, display: String, provider p: Provider?, stale: Bool) -> String {
        let letter = providerLetters[name] ?? "?"
        if stale || p == nil { return "\(letter) \(display) — collector not running" }
        guard let w = primaryWindow(name: name, provider: p), w.utilization != nil else {
            return "\(letter) \(display) — no data yet"
        }
        var line = TooltipText.line(letter: letter, display: display, primary: w,
                                    binding: bindingMaxedWindow(provider: p))
        if let latest = p?.latestTurn,
           let summary = StatusHelpers.latestTurnSummary(latest) {
            line += " · " + summary
        }
        return line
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
    ///   - Claude shows its weekly window once it reaches 90% utilization;
    ///     otherwise it shows its 5-hour window (key "five_hour").
    ///   - Antigravity always prefers its Gemini pool.
    ///   - Codex prefers a non-Spark window so Spark usage stays separate.
    private func primaryWindow(name: String, provider p: Provider?) -> Window? {
        let live = (p?.windows ?? []).filter { $0.expired != true && $0.suspect != true && $0.utilization != nil }
        if name == "claude" {
            let weekly = live.first(where: { $0.key == "seven_day" })
                ?? live.first(where: { $0.label?.lowercased().contains("week") ?? false })
            if let weekly = weekly, let u = weekly.utilization, u >= 90.0 {
                return weekly
            }
            if let fiveHour = live.first(where: { $0.key == "five_hour" }) {
                return fiveHour
            }
            if let fiveHour = live.first(where: { $0.label == "5-hour" }) {
                return fiveHour
            }
            return weekly ?? live.max { ($0.utilization ?? 0) < ($1.utilization ?? 0) }
        }
        if name == "antigravity", let gem = live.first(where: { $0.key == "gemini_bucket" }) {
            return gem
        }
        if name == "codex" {
            let nonSparkWindows = live.filter { !isSparkWindow($0) }
            if let primary = nonSparkWindows.max(by: { ($0.utilization ?? 0) < ($1.utilization ?? 0) }) {
                return primary
            }
        }
        return live.max { ($0.utilization ?? 0) < ($1.utilization ?? 0) }
    }

    private func isSparkWindow(_ window: Window) -> Bool {
        // Returns true for any window that belongs to Codex Spark usage tracking.
        // These windows keep Spark quota separate from the primary Codex indicator.
        let key = window.key?.lowercased() ?? ""
        let label = window.label?.lowercased() ?? ""
        return key.contains("spark") || label.contains("spark")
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

    // MARK: - Clicks

    /// Which provider's ring sits under a click. The three rings now share one
    /// status item, so the provider comes from the click's x-position inside the
    /// button rather than from a per-item tag. The image is centred in the
    /// button, so we subtract that leading inset before dividing by the stride.
    private func provider(at point: NSPoint, in button: NSStatusBarButton) -> String {
        let imageWidth = RingGauge.compositeWidth(count: providerOrder.count)
        let leadingInset = max(0, (button.bounds.width - imageWidth) / 2)
        let x = point.x - leadingInset
        guard x >= 0, RingGauge.compositeStride > 0 else { return providerOrder[0] }
        let index = Int(x / RingGauge.compositeStride)
        guard providerOrder.indices.contains(index) else {
            return providerOrder[providerOrder.count - 1]
        }
        return providerOrder[index]
    }

    @objc private func statusClicked(_ sender: NSStatusBarButton) {
        let event = NSApp.currentEvent
        let local = event.map { sender.convert($0.locationInWindow, from: nil) }
            ?? NSPoint(x: sender.bounds.midX, y: sender.bounds.midY)
        let name = provider(at: local, in: sender)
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
