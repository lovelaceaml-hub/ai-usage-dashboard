import AppKit

/// Keeps provider usage rings visible and opens apps on a normal click.
final class MenuController: NSObject, NSMenuDelegate {
    /// Display order, letters, and target apps are shared with the desktop
    /// sheep so the two surfaces can never disagree. See ProviderInsight.
    private let providerOrder = ["claude", "codex", "copilot", "antigravity"]
    private let bundleIds = ProviderInsight.bundleIds
    private let providerLetters = ProviderInsight.letters.merging(["copilot": "P"]) { _, new in new }

    /// One status item keeps the four provider rings compact on a notched MacBook.
    private var statusItem: NSStatusItem?
    private let hoverTooltips = ProviderHoverTooltips()
    private let detailMenu = NSMenu()
    private var timer: Timer?
    private let statusPath: String
    private let queuePath: String
    /// What the last refresh read from notify-queue.json. Both consumers keep their
    /// own high-water mark, so handing them the same entries twice is harmless.
    private var lastPending: [NotifyQueueEntry] = []
    private var lastStatus: Status?
    private let notifications: NotificationBridge
    /// The floating desktop sheep. Fed from this class's existing refresh so
    /// status.json is read once per cycle, not twice.
    private let pets: PetController

    private let titleFont = NSFont.systemFont(ofSize: 13, weight: .regular)
    private let fallbackDashboardURL = "http://127.0.0.1:8990"

    override init() {
        statusPath = ProcessInfo.processInfo.environment["AI_USAGE_STATUS_PATH"]
            ?? "/Users/anthony/Projects/ai-usage-dashboard/data/status.json"
        // The collector queues notifications beside status.json.
        queuePath = (statusPath as NSString).deletingLastPathComponent + "/notify-queue.json"
        notifications = NotificationBridge()
        pets = PetController()
        super.init()
        notifications.requestAuthorization()

        pets.onOpenDashboard = { [weak self] in self?.openDashboard() }
        pets.onQuit = { [weak self] in self?.quit() }

        detailMenu.delegate = self
        detailMenu.autoenablesItems = false

        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        configureButton(item)
        statusItem = item

        refresh()
        pets.restoreVisibility()

        let t = Timer(timeInterval: 30, target: self, selector: #selector(refreshInBackground), userInfo: nil, repeats: true)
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

    /// Reads the status file. Safe to call off the main thread.
    private static func loadStatus(path: String) -> Status? {
        guard let data = FileManager.default.contents(atPath: path) else { return nil }
        return try? JSONDecoder().decode(Status.self, from: data)
    }

    /// Reads now, on the main thread. For the moments the caller needs the fresh
    /// result straight away: launch, opening a menu, "Refresh now".
    @objc private func refresh() {
        apply(status: Self.loadStatus(path: statusPath),
              pending: NotifyQueue.readPending(path: queuePath))
    }

    /// The 30-second timer: reads and decodes off the main thread, so a slow disk
    /// can never stall the menu bar, then updates the interface on the main thread.
    @objc private func refreshInBackground() {
        let statusPath = statusPath
        let queuePath = queuePath
        DispatchQueue.global(qos: .utility).async { [weak self] in
            let status = Self.loadStatus(path: statusPath)
            let pending = NotifyQueue.readPending(path: queuePath)
            DispatchQueue.main.async {
                self?.apply(status: status, pending: pending)
            }
        }
    }

    private func apply(status: Status?, pending: [NotifyQueueEntry]) {
        lastStatus = status
        lastPending = pending
        updateStatusItems(status)
        notifications.drainQueue(pending)
        pets.update(status: status,
                    stale: status == nil || StatusHelpers.isStale(generatedAt: status?.generatedAt),
                    pending: pending)
    }

    // MARK: - Menu-bar items (name + ring)

    private func updateStatusItems(_ status: Status?) {
        guard let b = statusItem?.button else { return }
        let stale = status == nil || StatusHelpers.isStale(generatedAt: status?.generatedAt)

        var specs: [RingGauge.Spec] = []
        var tooltipLines: [String] = []
        var providerDetails: [String] = []

        for name in providerOrder {
            let display = StatusHelpers.displayName(name)
            let provider = stale ? nil : status?.providers?[name]
            let gauge = providerGauge(name: name, provider: provider)
            specs.append(RingGauge.Spec(letter: providerLetters[name] ?? "?",
                                        fraction: gauge.fraction, color: gauge.color, hasData: gauge.hasData))
            tooltipLines.append(shortTooltipLine(name: name, display: display, provider: provider, stale: stale))
            providerDetails.append(ProviderHoverTooltips.text(name: name, provider: status?.providers?[name], collectorStale: stale))
        }

        b.title = ""
        b.image = RingGauge.compositeImage(specs: specs)
        b.imagePosition = .imageOnly
        // Install after AppKit has laid out the composite image and its button inset.
        DispatchQueue.main.async { [weak self, weak b] in
            guard let self, let b else { return }
            self.hoverTooltips.update(view: b, texts: providerDetails)
        }
        b.setAccessibilityLabel("AI usage: " + tooltipLines.joined(separator: ", ") + ". Right-click or Control-click for provider details.")

    }

    /// One line per provider for the merged item's tooltip. With the names no
    /// longer drawn in the bar, this is where the detail moved to: including
    /// the reset time that used to sit in the title. The composition itself
    /// lives in TooltipText so it can be tested without a status item.
    private func shortTooltipLine(name: String, display: String, provider p: Provider?, stale: Bool) -> String {
        let letter = providerLetters[name] ?? "?"
        if stale || p == nil { return "\(letter) \(display): collector not running" }
        guard let w = primaryWindow(name: name, provider: p), w.utilization != nil else {
            return "\(letter) \(display): no data yet"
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
    /// approaches the limit: the inverse of the raw utilization number.
    private func providerGauge(name: String, provider p: Provider?) -> (fraction: CGFloat, color: NSColor, hasData: Bool) {
        guard let w = primaryWindow(name: name, provider: p), let u = w.utilization else {
            return (0, NSColor.systemGray, false)
        }
        let remaining = max(0, min(100, 100 - u))
        return (CGFloat(remaining / 100.0), MenuTheme.remainingColor(remaining), true)
    }

    /// The window whose percentage represents the provider's ring. The rules
    /// live in ProviderInsight so the sheep pick the same window.
    private func primaryWindow(name: String, provider p: Provider?) -> Window? {
        ProviderInsight.primaryWindow(name: name, provider: p)
    }

    /// Among the provider's maxed-out windows, the one that binds longest.
    private func bindingMaxedWindow(provider p: Provider?) -> Window? {
        ProviderInsight.bindingMaxedWindow(provider: p)
    }

    // MARK: - Clicks

    private func clickLocation(in sender: NSStatusBarButton) -> NSPoint {
        // In macOS 14+, AppKit status-item click events deliver a synthesized
        // locationInWindow pointing to the center of the button, which always
        // maps to the middle ring (Codex). Using NSEvent.mouseLocation in screen
        // coordinates gives the real cursor position where the user clicked.
        if let window = sender.window {
            let mouseScreen = NSEvent.mouseLocation
            if window.frame.insetBy(dx: -10, dy: -10).contains(mouseScreen) {
                let pointInWindow = window.convertPoint(fromScreen: mouseScreen)
                return sender.convert(pointInWindow, from: nil)
            }
        }
        if let event = NSApp.currentEvent {
            return sender.convert(event.locationInWindow, from: nil)
        }
        return NSPoint(x: sender.bounds.midX, y: sender.bounds.midY)
    }

    @objc private func statusClicked(_ sender: NSStatusBarButton) {
        let event = NSApp.currentEvent
        let showDetails = event?.type != .leftMouseUp
            || (event?.modifierFlags.contains(.control) ?? false)
        if showDetails {
            refresh()
            rebuildDetailMenu(lastStatus, only: "")
            detailMenu.popUp(positioning: nil, at: NSPoint(x: 0, y: sender.bounds.height + 5), in: sender)
        } else {
            let point = clickLocation(in: sender)
            guard let index = RingGauge.providerIndex(at: point.x, buttonWidth: sender.bounds.width, count: providerOrder.count) else { return }
            openProviderApp(providerOrder[index])
        }
    }

    private func openProviderApp(_ name: String) {
        if name == "copilot", let url = URL(string: "https://github.com/copilot") {
            NSWorkspace.shared.open(url)
            return
        }
        guard let bundleId = bundleIds[name] else { return }
        let ws = NSWorkspace.shared
        guard let url = ws.urlForApplication(withBundleIdentifier: bundleId) else {
            // App not found: fall back to the dashboard so the click still does something.
            openDashboard()
            return
        }
        let cfg = NSWorkspace.OpenConfiguration()
        cfg.activates = true
        ws.openApplication(at: url, configuration: cfg, completionHandler: nil)
    }

    // MARK: - Detail menu (the card view)

    private func rebuildDetailMenu(_ status: Status?, only name: String) {
        detailMenu.removeAllItems()

        let stale = status == nil || StatusHelpers.isStale(generatedAt: status?.generatedAt)
        for providerName in providerOrder {
            let p = status?.providers?[providerName]
            let card = NSMenuItem()
            card.view = CompactProviderView(name: providerName, provider: p, collectorStale: stale)
            detailMenu.addItem(card)
            let details = NSMenuItem(title: "\(StatusHelpers.displayName(providerName)) details", action: nil, keyEquivalent: "")
            let submenu = NSMenu()
            if let p {
                let full = NSMenuItem()
                var detailProvider = p
                if stale { detailProvider.stale = true }
                full.view = ProviderCardView(name: providerName, provider: detailProvider)
                submenu.addItem(full)
                if providerName == "antigravity" {
                    submenu.addItem(disabledItem("Automatic: Hydrogen (routine), Argon (hard)"))
                    submenu.addItem(disabledItem("Flash fallback when Hydrogen is unavailable"))
                }
                if let models = p.availableModels, !models.isEmpty {
                    submenu.addItem(disabledItem("Available models"))
                    for model in models { submenu.addItem(disabledItem(model)) }
                }
            }
            let link = NSMenuItem(title: providerName == "copilot" ? "Open Copilot billing" : "Open \(StatusHelpers.displayName(providerName))", action: #selector(openProviderLink(_:)), keyEquivalent: "")
            link.representedObject = providerName
            link.target = self
            submenu.addItem(link)
            if providerName == "claude" {
                let reauth = NSMenuItem(title: "Re-authenticate Claude...", action: #selector(reauthenticateClaude), keyEquivalent: "")
                reauth.target = self
                submenu.addItem(reauth)
            }
            details.submenu = submenu
            detailMenu.addItem(details)
            detailMenu.addItem(.separator())
        }
        addActionItems()
    }

    @objc private func openProviderLink(_ sender: NSMenuItem) {
        guard let name = sender.representedObject as? String else { return }
        if name == "copilot", let url = URL(string: "https://github.com/settings/copilot/features") {
            NSWorkspace.shared.open(url)
        } else { openProviderApp(name) }
    }

    private func addActionItems() {
        let petsItem = NSMenuItem(title: pets.isVisible ? "Hide Desktop Sheep" : "Show Desktop Sheep",
                                  action: #selector(togglePets), keyEquivalent: "")
        petsItem.target = self
        detailMenu.addItem(petsItem)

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

    @objc private func togglePets() {
        pets.toggle()
        if pets.isVisible {
            pets.update(status: lastStatus,
                        stale: lastStatus == nil || StatusHelpers.isStale(generatedAt: lastStatus?.generatedAt),
                        pending: lastPending)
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
