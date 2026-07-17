import AppKit

/// Owns the menu-bar status item and its dropdown menu. Reads data/status.json
/// on a timer and whenever the menu is about to open, and renders everything
/// defensively so malformed or missing JSON can never crash the app.
final class MenuController: NSObject, NSMenuDelegate {
    private let statusItem: NSStatusItem
    private let menu = NSMenu()
    private var timer: Timer?
    private let statusPath: String
    private var lastStatus: Status?

    private let titleFont = NSFont.monospacedDigitSystemFont(ofSize: 12, weight: .regular)
    private let fallbackDashboardURL = "http://127.0.0.1:8990"

    override init() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        statusPath = ProcessInfo.processInfo.environment["AI_USAGE_STATUS_PATH"]
            ?? "/Users/anthony/Projects/ai-usage-dashboard/data/status.json"
        super.init()

        menu.delegate = self
        menu.autoenablesItems = false
        statusItem.menu = menu

        refresh()

        let t = Timer(timeInterval: 30, target: self, selector: #selector(refresh), userInfo: nil, repeats: true)
        t.tolerance = 5
        RunLoop.main.add(t, forMode: .common)
        timer = t
    }

    // MARK: - Loading

    private func loadStatus() -> Status? {
        guard let data = FileManager.default.contents(atPath: statusPath) else { return nil }
        return try? JSONDecoder().decode(Status.self, from: data)
    }

    @objc private func refresh() {
        let status = loadStatus()
        lastStatus = status
        updateTitle(status)
        rebuildMenu(status)
    }

    // MARK: - Title

    private func updateTitle(_ status: Status?) {
        guard let button = statusItem.button else { return }
        button.font = titleFont

        let stale = status == nil || StatusHelpers.isStale(generatedAt: status?.generatedAt)
        if stale {
            // Plain title respects the menu-bar appearance (light/dark) automatically.
            button.title = "AI –"
            button.toolTip = nil
            debugDump(title: "AI –", attention: false)
            return
        }

        let text = status?.menubar?.text ?? "AI –"
        let attention = status?.menubar?.attention ?? false
        if attention {
            let attrs: [NSAttributedString.Key: Any] = [
                .font: titleFont,
                .foregroundColor: NSColor.systemOrange,
            ]
            button.attributedTitle = NSAttributedString(string: text, attributes: attrs)
        } else {
            button.title = text
        }
        button.toolTip = status?.menubar?.tooltip
        debugDump(title: text, attention: attention)
    }

    /// When AI_USAGE_DEBUG=1, print the rendered menu-bar title. No effect in
    /// normal use (the app is launched without that variable set).
    private func debugDump(title: String, attention: Bool) {
        guard ProcessInfo.processInfo.environment["AI_USAGE_DEBUG"] == "1" else { return }
        FileHandle.standardError.write(
            Data("MENUBAR_TITLE=\(title)\tattention=\(attention)\n".utf8)
        )
    }

    // MARK: - Menu

    private func rebuildMenu(_ status: Status?) {
        menu.removeAllItems()

        let stale = status == nil || StatusHelpers.isStale(generatedAt: status?.generatedAt)
        if stale {
            menu.addItem(disabledItem("Collector not running — open dashboard for help"))
            menu.addItem(.separator())
            addActionItems(includeRefresh: true)
            return
        }

        let providers = status?.providers
        let names = StatusHelpers.orderedProviderNames(providers)

        if names.isEmpty {
            menu.addItem(disabledItem("No providers reporting"))
        }

        for name in names {
            guard let p = providers?[name] else { continue }
            addProviderSection(name: name, provider: p)
        }

        menu.addItem(.separator())
        addActionItems(includeRefresh: true)
    }

    private func addProviderSection(name: String, provider p: Provider) {
        // Header: "Claude — Max plan"  (plan capitalized; omitted when null)
        var header = StatusHelpers.displayName(name)
        if let plan = p.plan, !plan.isEmpty {
            header += " — \(StatusHelpers.displayName(plan)) plan"
        }
        if p.stale == true, let asOf = StatusHelpers.shortTime(p.lastSuccessAt) {
            header += " (as of \(asOf))"
        }
        menu.addItem(disabledItem(header, bold: true))

        let windows = p.windows ?? []
        if windows.isEmpty {
            menu.addItem(disabledItem("no data yet", indent: 1))
            return
        }

        for w in windows {
            let label = w.label ?? w.key ?? "window"
            let expired = w.expired == true
            let suspect = w.suspect == true
            let pct: String
            if expired || suspect {
                // Expired: the window already reset. Suspect: the official number has
                // been stuck for hours. Either way the old percentage is not current.
                pct = "–%"
            } else if let u = w.utilization {
                pct = "\(Int(u.rounded()))%"
            } else {
                pct = "–%"
            }
            menu.addItem(disabledItem("\(label)   \(pct)", indent: 1))

            // Reset info gets its own indented secondary line under the percentage,
            // rather than trailing "· ..." text on the same line — easier to read at
            // a glance. Prefer the collector's precomputed resetsFriendly, falling
            // back to the local formatter for older status.json files.
            let resets = w.resetsFriendly ?? StatusHelpers.friendlyTime(w.resetsAt)
            if suspect && !expired {
                menu.addItem(disabledItem("official number looks stuck, awaiting fresh data", indent: 2))
            } else if expired {
                if let resets {
                    menu.addItem(disabledItem("window reset \(resets), awaiting fresh data", indent: 2))
                } else {
                    menu.addItem(disabledItem("window reset, awaiting fresh data", indent: 2))
                }
            } else if let resets {
                // resetsCountdown is only ever present for a genuinely live window
                // (see status-writer.js) — never fabricated for expired/suspect ones,
                // which are already handled above.
                if let countdown = w.resetsCountdown {
                    menu.addItem(disabledItem("resets \(resets)  ·  \(countdown)", indent: 2))
                } else {
                    menu.addItem(disabledItem("resets \(resets)", indent: 2))
                }
            }
        }

        if let hint = p.hint, !hint.isEmpty {
            menu.addItem(disabledItem(hint, indent: 1))
        }
    }

    private func addActionItems(includeRefresh: Bool) {
        let open = NSMenuItem(title: "Open Dashboard", action: #selector(openDashboard), keyEquivalent: "d")
        open.target = self
        open.isEnabled = true
        menu.addItem(open)

        if includeRefresh {
            let refreshItem = NSMenuItem(title: "Refresh now", action: #selector(refresh), keyEquivalent: "")
            refreshItem.target = self
            refreshItem.isEnabled = true
            menu.addItem(refreshItem)
        }

        menu.addItem(.separator())

        let quit = NSMenuItem(title: "Quit AI Usage", action: #selector(quit), keyEquivalent: "q")
        quit.target = self
        quit.isEnabled = true
        menu.addItem(quit)
    }

    private func disabledItem(_ title: String, bold: Bool = false, indent: Int = 0) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
        item.isEnabled = false
        item.indentationLevel = indent
        if bold {
            item.attributedTitle = NSAttributedString(
                string: title,
                attributes: [.font: NSFont.boldSystemFont(ofSize: NSFont.systemFontSize)]
            )
        }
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
