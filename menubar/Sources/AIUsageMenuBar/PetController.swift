import AppKit

// MARK: - What the sheep say

/// Every line a sheep can speak. Kept apart from the controller so the wording
/// can be read and changed in one place, and so it stays a pure function of a
/// reading rather than of app state.
enum PetSpeech {

    /// The full status line, shown on hover and on click.
    static func detail(_ r: ProviderInsight.Reading) -> String {
        guard let used = r.utilization else {
            return "\(r.display): \(r.problem ?? "no number right now")."
        }
        let left = Int((r.remaining ?? 0).rounded())
        var line = "\(r.display) \(r.windowLabel ?? "window"): \(Int(used.rounded()))% used, \(left)% left."
        if let resets = r.resetsFriendly {
            line += " Resets \(resets)"
            if let countdown = r.resetsCountdown { line += " (\(countdown))" }
            line += "."
        }
        if let bindingLabel = r.bindingLabel, let bindingResets = r.bindingResets {
            line += " \(bindingLabel) is maxed until \(bindingResets)."
        }
        return line
    }

    /// Spoken when a provider crosses into a worse band.
    static func warning(_ r: ProviderInsight.Reading, band: Int) -> String {
        let left = Int((r.remaining ?? 0).rounded())
        let window = r.windowLabel ?? "window"
        let resets = r.resetsFriendly.map { " Back \($0)." } ?? ""
        switch band {
        case 3:
            return "\(r.display) is out. \(window) is fully used.\(resets)"
        case 2:
            return "\(r.display) is nearly gone: \(left)% left on \(window).\(resets)"
        default:
            return "\(r.display) just passed 70%. \(left)% left on \(window).\(resets)"
        }
    }

    /// Spoken when a window resets and the headroom comes back.
    static func refilled(_ r: ProviderInsight.Reading) -> String {
        let left = Int((r.remaining ?? 0).rounded())
        return "\(r.display) reset. \(left)% available again."
    }

    /// Spoken when a provider stops reporting a usable number.
    static func lostSight(_ r: ProviderInsight.Reading) -> String {
        "I can't read \(r.display) right now: \(r.problem ?? "no data")."
    }

    /// The periodic unprompted check-in, from whichever sheep is worst off.
    static func chatter(_ r: ProviderInsight.Reading) -> String {
        guard r.utilization != nil else { return lostSight(r) }
        let left = Int((r.remaining ?? 0).rounded())
        if left <= 1 { return "Still nothing left on \(r.display)." }
        if left <= 20 { return "Careful: \(r.display) is down to \(left)%." }
        return "\(r.display) is your tightest pool at \(left)% left. Everything else has room."
    }

    static func greeting(_ readings: [ProviderInsight.Reading]) -> String {
        let parts = readings.map { r -> String in
            "\(r.display) \(r.pillText)"
        }
        return "Here's where you stand: " + parts.joined(separator: ", ") + " used."
    }
}

// MARK: - The floating panel

/// A borderless, transparent, always-on-top panel that joins every Space, so
/// the sheep stay visible whatever desktop or full-screen app is in front.
final class PetPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

// MARK: - Controller

/// Owns the desktop sheep: the panel, the animation view, and the decision
/// about when a sheep should speak. Status data is pushed in by MenuController
/// on its existing 30-second refresh, so nothing here polls the disk twice.
final class PetController: NSObject {

    private var panel: PetPanel?
    private var view: PetView?
    private let notifyQueuePath: String

    /// What each provider looked like on the previous refresh, so a change can
    /// be recognised. Keyed by provider name.
    private struct Memory {
        var band: Int
        var utilization: Double?
        var hadNumber: Bool
    }
    private var memory: [String: Memory] = [:]
    private var lastChatterAt = Date()
    private var lastReadings: [ProviderInsight.Reading] = []
    private var hasGreeted = false

    /// The pet reads the collector's notification queue independently of
    /// NotificationBridge, with its own high-water mark, so a banner and a
    /// bubble can both appear without either consuming the other's events.
    private let bubbledIdKey = "lastBubbledNotificationId"
    private let visibleKey = "petsVisible"
    private let originKey = "petPanelOrigin"

    /// Minutes between unprompted check-ins.
    private let chatterInterval: TimeInterval = 15 * 60

    var onOpenDashboard: (() -> Void)?
    var onQuit: (() -> Void)?
    /// Told whenever visibility changes so the menu item's title can follow.
    var onVisibilityChanged: ((Bool) -> Void)?

    var isVisible: Bool { panel?.isVisible ?? false }

    init(notifyQueuePath: String) {
        self.notifyQueuePath = notifyQueuePath
        super.init()
    }

    // MARK: - Show / hide

    /// Restores the sheep if they were on screen last time. Defaults to on: the
    /// pets are the point of the feature, not an opt-in extra.
    func restoreVisibility() {
        let defaults = UserDefaults.standard
        if defaults.object(forKey: visibleKey) == nil {
            defaults.set(true, forKey: visibleKey)
        }
        if defaults.bool(forKey: visibleKey) { show() }
    }

    func toggle() {
        isVisible ? hide() : show()
    }

    func show() {
        if panel == nil { buildPanel() }
        panel?.orderFrontRegardless()
        UserDefaults.standard.set(true, forKey: visibleKey)
        onVisibilityChanged?(true)
        if !lastReadings.isEmpty {
            view?.setReadings(lastReadings)
            greetIfNeeded()
        }
    }

    func hide() {
        view?.clearBubbles()
        panel?.orderOut(nil)
        UserDefaults.standard.set(false, forKey: visibleKey)
        onVisibilityChanged?(false)
    }

    private func buildPanel() {
        let size = PetView.panelSize
        let panel = PetPanel(
            contentRect: NSRect(origin: .zero, size: size),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.isFloatingPanel = true
        panel.hidesOnDeactivate = false
        panel.becomesKeyOnlyIfNeeded = true
        panel.acceptsMouseMovedEvents = true
        panel.isMovableByWindowBackground = false
        // Above ordinary windows, and carried onto every Space and over
        // full-screen apps. This pair is what makes it a desktop pet rather
        // than a window that vanishes when you switch desktops.
        panel.level = .floating
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]

        let view = PetView(frame: NSRect(origin: .zero, size: size))
        panel.contentView = view

        view.onClickSheep = { [weak self] index in
            guard let self, index < self.lastReadings.count else { return }
            self.view?.say(slot: index, text: PetSpeech.detail(self.lastReadings[index]), duration: 10)
        }
        view.onDoubleClickSheep = { [weak self] index in
            guard let self, index < self.lastReadings.count else { return }
            self.openProviderApp(self.lastReadings[index].name)
        }
        view.onRightClick = { [weak self] event in
            self?.showContextMenu(event: event)
        }
        view.onDragEnded = { [weak self] in
            self?.savePosition()
        }

        self.panel = panel
        self.view = view
        restorePosition()
    }

    // MARK: - Position

    private func restorePosition() {
        guard let panel else { return }
        let size = panel.frame.size
        let defaults = UserDefaults.standard

        if let saved = defaults.string(forKey: originKey) {
            let origin = NSPointFromString(saved)
            let frame = NSRect(origin: origin, size: size)
            // Only reuse a saved spot that is still on a connected display.
            if NSScreen.screens.contains(where: { $0.visibleFrame.intersects(frame) }) {
                panel.setFrameOrigin(origin)
                return
            }
        }

        // Default home: bottom-right of the main screen, clear of the Dock.
        let visible = (NSScreen.main ?? NSScreen.screens.first)?.visibleFrame
            ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        panel.setFrameOrigin(NSPoint(x: visible.maxX - size.width - 24,
                                     y: visible.minY + 16))
    }

    private func savePosition() {
        guard let panel else { return }
        UserDefaults.standard.set(NSStringFromPoint(panel.frame.origin), forKey: originKey)
    }

    // MARK: - Status updates

    /// Called by MenuController every refresh with the freshly decoded status.
    func update(status: Status?, stale: Bool) {
        let readings = ProviderInsight.readings(from: status, stale: stale)
        lastReadings = readings
        guard isVisible else {
            // Keep the memory current while hidden so showing the panel later
            // does not replay a pile of transitions that happened out of sight.
            for r in readings { memory[r.name] = memoryFor(r) }
            return
        }

        view?.setReadings(readings)
        greetIfNeeded()
        announceChanges(readings)
        drainNotifyQueue(readings)
        chatterIfDue(readings)
    }

    private func greetIfNeeded() {
        guard !hasGreeted, !lastReadings.isEmpty else { return }
        hasGreeted = true
        let worst = worstIndex(lastReadings)
        view?.say(slot: worst, text: PetSpeech.greeting(lastReadings), duration: 10)
    }

    /// Bands are the thresholds worth speaking about: 0 comfortable, 1 past
    /// 70%, 2 past 90%, 3 spent. Only a change between bands talks, so a sheep
    /// does not narrate every single percent.
    private func band(for utilization: Double?) -> Int {
        guard let u = utilization else { return -1 }
        if u >= 99.5 { return 3 }
        if u >= 90 { return 2 }
        if u >= 70 { return 1 }
        return 0
    }

    private func memoryFor(_ r: ProviderInsight.Reading) -> Memory {
        Memory(band: band(for: r.utilization),
               utilization: r.utilization,
               hadNumber: r.utilization != nil)
    }

    private func announceChanges(_ readings: [ProviderInsight.Reading]) {
        for (index, r) in readings.enumerated() {
            let current = memoryFor(r)
            guard let previous = memory[r.name] else {
                memory[r.name] = current
                continue
            }
            memory[r.name] = current

            // Lost the number entirely: say so rather than going quiet.
            if previous.hadNumber && !current.hadNumber {
                view?.say(slot: index, text: PetSpeech.lostSight(r), duration: 10)
                continue
            }
            guard current.hadNumber else { continue }

            // Recovered, or the window reset and headroom came back.
            let droppedALot = (previous.utilization ?? 0) - (current.utilization ?? 0) >= 20
            if (!previous.hadNumber && current.hadNumber) || (current.band < previous.band && droppedALot) {
                view?.say(slot: index, text: PetSpeech.refilled(r), duration: 9)
                continue
            }

            // Crossed into a worse band.
            if current.band > previous.band, current.band >= 1 {
                view?.say(slot: index, text: PetSpeech.warning(r, band: current.band), duration: 11)
            }
        }
    }

    /// Mirrors the collector's queued notifications into bubbles, using a
    /// separate high-water mark from NotificationBridge so both can fire.
    private func drainNotifyQueue(_ readings: [ProviderInsight.Reading]) {
        struct QueueFile: Codable {
            var nextId: Int?
            var pending: [Entry]?
        }
        struct Entry: Codable {
            var id: Int
            var title: String?
            var body: String?
            var createdAt: String?
        }

        guard let data = FileManager.default.contents(atPath: notifyQueuePath),
              let queue = try? JSONDecoder().decode(QueueFile.self, from: data),
              let pending = queue.pending, !pending.isEmpty
        else { return }

        let defaults = UserDefaults.standard
        let lastBubbled = defaults.integer(forKey: bubbledIdKey)
        var highest = lastBubbled

        for entry in pending where entry.id > lastBubbled {
            highest = max(highest, entry.id)
            // Anything older than an hour is marked seen but not spoken, so a
            // panel opened after a quiet stretch does not replay old news.
            if let created = StatusHelpers.parseISO(entry.createdAt),
               Date().timeIntervalSince(created) > 3600 { continue }

            let title = entry.title ?? ""
            let body = entry.body ?? ""
            let text = [title, body].filter { !$0.isEmpty }.joined(separator: ": ")
            guard !text.isEmpty else { continue }
            view?.say(slot: slotForMessage(text, readings: readings), text: text, duration: 11)
        }

        if highest > lastBubbled { defaults.set(highest, forKey: bubbledIdKey) }
    }

    /// Guesses which sheep a collector message belongs to by looking for a
    /// provider name in it; falls back to the most constrained one.
    private func slotForMessage(_ text: String, readings: [ProviderInsight.Reading]) -> Int {
        let lower = text.lowercased()
        for (index, r) in readings.enumerated() where lower.contains(r.name.lowercased()) {
            return index
        }
        return worstIndex(readings)
    }

    private func chatterIfDue(_ readings: [ProviderInsight.Reading]) {
        guard Date().timeIntervalSince(lastChatterAt) >= chatterInterval else { return }
        lastChatterAt = Date()
        let index = worstIndex(readings)
        guard index < readings.count else { return }
        view?.say(slot: index, text: PetSpeech.chatter(readings[index]), duration: 9)
    }

    /// The provider with the least headroom. A provider with no number counts as
    /// worst, because not knowing is the thing most worth surfacing.
    private func worstIndex(_ readings: [ProviderInsight.Reading]) -> Int {
        var bestIndex = 0
        var bestScore = Double.greatestFiniteMagnitude
        for (index, r) in readings.enumerated() {
            let score = r.remaining ?? -1
            if score < bestScore {
                bestScore = score
                bestIndex = index
            }
        }
        return bestIndex
    }

    // MARK: - Actions

    private func openProviderApp(_ name: String) {
        guard let bundleId = ProviderInsight.bundleIds[name],
              let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId)
        else {
            onOpenDashboard?()
            return
        }
        let cfg = NSWorkspace.OpenConfiguration()
        cfg.activates = true
        NSWorkspace.shared.openApplication(at: url, configuration: cfg, completionHandler: nil)
    }

    private func showContextMenu(event: NSEvent) {
        guard let view else { return }
        let menu = NSMenu()
        menu.autoenablesItems = false

        let dashboard = NSMenuItem(title: "Open Dashboard", action: #selector(contextOpenDashboard), keyEquivalent: "")
        dashboard.target = self
        menu.addItem(dashboard)

        let hide = NSMenuItem(title: "Hide Sheep", action: #selector(contextHide), keyEquivalent: "")
        hide.target = self
        menu.addItem(hide)

        let reset = NSMenuItem(title: "Move to Bottom Right", action: #selector(contextResetPosition), keyEquivalent: "")
        reset.target = self
        menu.addItem(reset)

        menu.addItem(.separator())

        let quit = NSMenuItem(title: "Quit AI Usage", action: #selector(contextQuit), keyEquivalent: "")
        quit.target = self
        menu.addItem(quit)

        NSMenu.popUpContextMenu(menu, with: event, for: view)
    }

    @objc private func contextOpenDashboard() { onOpenDashboard?() }
    @objc private func contextHide() { hide() }
    @objc private func contextQuit() { onQuit?() }

    @objc private func contextResetPosition() {
        UserDefaults.standard.removeObject(forKey: originKey)
        restorePosition()
    }
}
