import AppKit

/// The shared reading of "how much room does this provider have left".
///
/// The menu-bar rings and the desktop sheep must never disagree about which
/// window represents a provider, so the selection rules live here once and both
/// call in. Everything is a pure function of the decoded status document.
enum ProviderInsight {

    /// Display order, left to right, in the menu bar and on the desktop.
    static let order = ["claude", "codex", "antigravity"]

    /// The initial drawn in a ring and on a sheep's collar tag.
    static let letters: [String: String] = [
        "claude": "C",
        "codex": "X",
        "antigravity": "A",
    ]

    /// Which app each provider opens.
    static let bundleIds: [String: String] = [
        "claude": "com.anthropic.claudefordesktop",
        "codex": "com.openai.codex",          // the ChatGPT desktop app, which is Codex's home
        "antigravity": "com.google.antigravity",
    ]

    /// Windows that can be believed right now: present, not finished, not stuck.
    static func liveWindows(_ p: Provider?) -> [Window] {
        guard p?.ok == true, p?.stale != true else { return [] }
        return (p?.windows ?? []).filter {
            $0.expired != true && $0.suspect != true && $0.limitReached != true && ($0.utilization?.isFinite == true) && ($0.utilization ?? -1) >= 0 && ($0.utilization ?? 101) <= 100 && ($0.resetsAt == nil || (StatusHelpers.parseISO($0.resetsAt).map { $0 > Date() } ?? false))
        }
    }

    /// The window whose percentage represents the provider:
    ///   - Claude shows its weekly window once that reaches 90% utilization;
    ///     otherwise it shows the 5-hour window, which is what usually binds.
    ///   - Antigravity always prefers its Gemini pool.
    ///   - Codex prefers a non-Spark window so Spark usage stays separate.
    static func primaryWindow(name: String, provider p: Provider?) -> Window? {
        guard p?.ok == true, p?.stale != true else { return nil }
        let refused = (p?.windows ?? []).contains {
            guard $0.limitReached == true, $0.expired != true,
                  StatusHelpers.parseISO($0.resetsAt).map({ $0 > Date() }) ?? true else { return false }
            if name == "antigravity" { return $0.key?.hasPrefix("gemini") == true }
            if name == "codex" { return !isSparkWindow($0) }
            return true
        }
        if refused { return nil }
        let live = liveWindows(p)
        if name == "claude" {
            let weekly = live.first(where: { $0.key == "seven_day" })
                ?? live.first(where: { $0.label?.lowercased().contains("week") ?? false })
            if let weekly, let u = weekly.utilization, u >= 90.0 {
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
        if name == "antigravity" {
            return live.filter { $0.key?.hasPrefix("gemini") == true }
                .max { ($0.utilization ?? 0) < ($1.utilization ?? 0) }
        }
        if name == "codex" {
            let nonSpark = live.filter { !isSparkWindow($0) }
            if let primary = nonSpark.max(by: { ($0.utilization ?? 0) < ($1.utilization ?? 0) }) {
                return primary
            }
        }
        return live.max { ($0.utilization ?? 0) < ($1.utilization ?? 0) }
    }

    /// True for any window tracking Codex Spark, which is kept out of the
    /// primary Codex indicator so Spark usage never masks the main pool.
    static func isSparkWindow(_ window: Window) -> Bool {
        let key = window.key?.lowercased() ?? ""
        let label = window.label?.lowercased() ?? ""
        return key.contains("spark") || label.contains("spark")
    }

    /// Live windows that are effectively maxed out.
    static func maxedWindows(provider p: Provider?) -> [Window] {
        liveWindows(p).filter { ($0.utilization ?? 0) >= 99.5 }
    }

    /// Among the maxed windows, the one that binds longest. Windows with no
    /// parseable reset time can't qualify, because there would be nothing to count down.
    static func bindingMaxedWindow(provider p: Provider?) -> Window? {
        maxedWindows(provider: p)
            .compactMap { w -> (Window, Date)? in
                guard let d = StatusHelpers.parseISO(w.resetsAt) else { return nil }
                return (w, d)
            }
            .max { $0.1 < $1.1 }
            .map { $0.0 }
    }

    // MARK: - Reading

    /// One provider boiled down to what a sheep needs to draw and to talk.
    struct Reading {
        let name: String
        let display: String
        let letter: String
        let brand: NSColor
        /// Percentage of the primary window consumed. nil when unknown.
        let utilization: Double?
        /// Headroom left, i.e. 100 - utilization. nil when unknown.
        let remaining: Double?
        let windowLabel: String?
        let resetsFriendly: String?
        let resetsCountdown: String?
        /// A different window sitting at its limit and still holding the
        /// provider back, worth mentioning alongside the primary number.
        let bindingLabel: String?
        let bindingResets: String?
        /// Plain-English reason there is no number, when there isn't one.
        let problem: String?

        var mood: PetSprite.Mood { PetSprite.Mood.forRemaining(remaining) }

        /// The always-visible pill text, e.g. "35%", or "?" when there is no number.
        var pillText: String {
            guard let utilization else { return "?" }
            return "\(Int(utilization.rounded()))%"
        }

        /// Fraction of the pill's bar that is filled (used), 0...1.
        var usedFraction: CGFloat {
            guard let utilization else { return 0 }
            return CGFloat(max(0, min(100, utilization)) / 100)
        }
    }

    /// Builds the three readings in display order. `stale` collapses every
    /// provider to "unknown" rather than showing numbers nobody should trust.
    static func readings(from status: Status?, stale: Bool) -> [Reading] {
        order.map { name in
            reading(name: name, provider: stale ? nil : status?.providers?[name], stale: stale)
        }
    }

    static func reading(name: String, provider p: Provider?, stale: Bool) -> Reading {
        let display = StatusHelpers.displayName(name)
        let letter = letters[name] ?? "?"
        let brand = MenuTheme.brandColor(name)

        if stale {
            return Reading(name: name, display: display, letter: letter, brand: brand,
                           utilization: nil, remaining: nil, windowLabel: nil,
                           resetsFriendly: nil, resetsCountdown: nil,
                           bindingLabel: nil, bindingResets: nil,
                           problem: "the collector isn't running, so I can't see any numbers")
        }
        guard let p else {
            return Reading(name: name, display: display, letter: letter, brand: brand,
                           utilization: nil, remaining: nil, windowLabel: nil,
                           resetsFriendly: nil, resetsCountdown: nil,
                           bindingLabel: nil, bindingResets: nil,
                           problem: "no data yet")
        }
        guard let w = primaryWindow(name: name, provider: p), let u = w.utilization else {
            let hint = (p.hint?.isEmpty == false) ? p.hint : nil
            return Reading(name: name, display: display, letter: letter, brand: brand,
                           utilization: nil, remaining: nil, windowLabel: nil,
                           resetsFriendly: nil, resetsCountdown: nil,
                           bindingLabel: nil, bindingResets: nil,
                           problem: hint ?? "no current number for this window")
        }

        let binding = bindingMaxedWindow(provider: p)
        let bindingIsOther = binding != nil && binding?.key != w.key

        return Reading(
            name: name,
            display: display,
            letter: letter,
            brand: brand,
            utilization: u,
            remaining: max(0, min(100, 100 - u)),
            windowLabel: w.label ?? w.key,
            resetsFriendly: w.resetsFriendly ?? StatusHelpers.friendlyTime(w.resetsAt),
            resetsCountdown: w.resetsCountdown,
            bindingLabel: bindingIsOther ? (binding?.label ?? binding?.key) : nil,
            bindingResets: bindingIsOther
                ? (binding?.resetsFriendly ?? StatusHelpers.friendlyTime(binding?.resetsAt))
                : nil,
            problem: nil
        )
    }
}
