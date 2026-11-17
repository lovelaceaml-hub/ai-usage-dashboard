import Foundation

// MARK: - Codable model for data/status.json
//
// Every field is optional and tolerant so that schema additions on the
// collector side never crash the menu bar app. Unknown keys are ignored by
// Codable automatically; missing keys decode to nil and are handled with
// fallbacks at every read site.

struct Status: Codable {
    var schemaVersion: Int?
    var generatedAt: String?
    var dashboardUrl: String?
    var providers: [String: Provider]?
    var menubar: Menubar?
}

struct Menubar: Codable {
    var text: String?
    var tooltip: String?
    var attention: Bool?
}

struct Provider: Codable {
    var ok: Bool?
    var stale: Bool?
    var lastSuccessAt: String?
    var snapshotAt: String?
    var plan: String?
    var model: String?
    var creditUsage: CreditUsage?
    var availableModels: [String]?
    var error: String?
    var windows: [Window]?
    /// Plain-English action the user can take when the data source is degraded.
    var hint: String?
    /// Per-model weekly usage, sorted descending. Claude and Codex measure it in
    /// tokens; Antigravity publishes no tokens and reports `weeklyPercent` instead,
    /// its sampled share of the weekly limit. Empty/nil when the provider has no
    /// per-model breakdown at all — callers must render no section in that case.
    var weeklyModels: [WeeklyModel]?
    /// The newest locally recorded turn summary, used for the compact tooltip line.
    var latestTurn: LatestTurn?
}

struct CreditUsage: Codable {
    var used: Double?
    var allowance: Double?
    var remaining: Double?
    var period: String?
    var resetsAt: String?

    var isCurrent: Bool {
        guard let reset = StatusHelpers.parseISO(resetsAt), reset > Date(),
              let used, used.isFinite, used >= 0 else { return false }
        let formatter = DateFormatter()
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        formatter.dateFormat = "yyyy-MM"
        return period == formatter.string(from: Date())
    }
}

struct WeeklyModel: Codable {
    var model: String?
    var tokens: Int?
    /// Share of the provider's weekly limit, in percent. Antigravity only — it reports
    /// no token counts, so its breakdown is measured against the limit itself.
    var weeklyPercent: Double?

    /// The number this row sorts and scales its bar by, whichever unit it came in.
    var magnitude: Double { weeklyPercent ?? Double(tokens ?? 0) }

    /// The right-hand value as displayed.
    var valueText: String {
        if let percent = weeklyPercent {
            return percent >= 10 ? String(format: "%.0f%%", percent) : String(format: "%.1f%%", percent)
        }
        return StatusHelpers.formatTokens(tokens ?? 0)
    }
}

struct LatestTurn: Codable {
    var model: String?
    var effort: String?
    var speedMode: String?
    var outputTokensPerSec: Double?
    var timeToFirstTokenMs: Int?
    var durationMs: Int?
    var outputTokens: Int?
    var completedAt: String?
}

struct Window: Codable {
    var key: String?
    var label: String?
    var utilization: Double?
    var resetsAt: String?
    var windowMinutes: Int?
    /// True when the window's reset moment has passed: its percentage belongs to a
    /// finished limit period and must not be shown as the current number.
    var expired: Bool?
    /// True when the source value has not moved for hours despite ongoing local
    /// usage — the official number looks stuck and must not be shown as current.
    var suspect: Bool?
    var limitReached: Bool?
    /// Precomputed absolute reset time from the collector (e.g. "today 9:29 PM").
    /// Prefer this over StatusHelpers.friendlyTime(resetsAt:) when present — it's
    /// the same wording, computed once server-side. Older status.json files won't
    /// have it, so callers must fall back to the local formatter when nil.
    var resetsFriendly: String?
    /// Precomputed countdown from the collector (e.g. "in 2h 15m"). Same
    /// fallback rule as resetsFriendly — nil on older status.json files.
    var resetsCountdown: String?
}

// MARK: - Parsing & formatting helpers

enum StatusHelpers {
    /// Preferred display order: claude first, then codex, then everything else
    /// (alphabetical for stability).
    static func orderedProviderNames(_ providers: [String: Provider]?) -> [String] {
        guard let providers else { return [] }
        let priority: [String: Int] = ["claude": 0, "codex": 1, "antigravity": 2]
        return providers.keys.sorted { a, b in
            let pa = priority[a] ?? 100
            let pb = priority[b] ?? 100
            if pa != pb { return pa < pb }
            return a < b
        }
    }

    /// Capitalize a provider key for display: "claude" -> "Claude".
    static func displayName(_ name: String) -> String {
        guard let first = name.first else { return name }
        return first.uppercased() + name.dropFirst()
    }

    /// Tolerant ISO-8601 parser. Handles fractional and non-fractional seconds.
    static func parseISO(_ iso: String?) -> Date? {
        guard let iso, !iso.isEmpty else { return nil }
        let withFraction = ISO8601DateFormatter()
        withFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = withFraction.date(from: iso) { return d }
        let plain = ISO8601DateFormatter()
        plain.formatOptions = [.withInternetDateTime]
        if let d = plain.date(from: iso) { return d }
        return nil
    }

    /// True if `generatedAt` is missing/unparseable or older than 10 minutes.
    static func isStale(generatedAt: String?, now: Date = Date()) -> Bool {
        guard let d = parseISO(generatedAt) else { return true }
        return now.timeIntervalSince(d) > 600  // 10 minutes
    }

    /// Short local time like "2:10 PM". Returns nil for missing/invalid input.
    static func shortTime(_ iso: String?) -> String? {
        guard let d = parseISO(iso) else { return nil }
        let fmt = DateFormatter()
        fmt.locale = Locale(identifier: "en_US")
        fmt.dateFormat = "h:mm a"
        return fmt.string(from: d)
    }

    /// Friendly local reset time:
    ///   same calendar day  -> "today 10:00 PM"
    ///   next calendar day  -> "tomorrow 1:00 AM"
    ///   otherwise          -> "Sat 1:00 AM"
    /// Returns nil for missing/invalid input.
    static func friendlyTime(_ iso: String?, now: Date = Date()) -> String? {
        guard let d = parseISO(iso) else { return nil }
        let cal = Calendar.current

        let timeFmt = DateFormatter()
        timeFmt.locale = Locale(identifier: "en_US")
        timeFmt.dateFormat = "h:mm a"
        let timeStr = timeFmt.string(from: d)

        let startToday = cal.startOfDay(for: now)
        let startTarget = cal.startOfDay(for: d)
        let dayDiff = cal.dateComponents([.day], from: startToday, to: startTarget).day ?? 0

        if dayDiff == 0 {
            return "today \(timeStr)"
        } else if dayDiff == 1 {
            return "tomorrow \(timeStr)"
        } else {
            let wkFmt = DateFormatter()
            wkFmt.locale = Locale(identifier: "en_US")
            wkFmt.dateFormat = dayDiff >= 7 || dayDiff < -1 ? "MMM d" : "EEE"
            return "\(wkFmt.string(from: d)) \(timeStr)"
        }
    }

    /// Compact token count, mirroring dashboard/lib.js formatTokens:
    /// >=1e6 -> "42.8M", >=1e3 -> "243k" (one decimal, trailing ".0" dropped),
    /// else the rounded integer.
    static func formatTokens(_ n: Int) -> String {
        let value = Double(n)
        let abs = value.magnitude
        func trimmed(_ v: Double) -> String {
            var s = String(format: "%.1f", v)
            if s.hasSuffix(".0") { s = String(s.dropLast(2)) }
            return s
        }
        if abs >= 1_000_000 { return "\(trimmed(value / 1_000_000))M" }
        if abs >= 1_000 { return "\(trimmed(value / 1_000))k" }
        return String(Int(value.rounded()))
    }

    /// Compact latest-turn summary for the menu-bar tooltip.
    static func latestTurnSummary(_ turn: LatestTurn) -> String? {
        guard let model = turn.model, !model.isEmpty else { return nil }
        var parts = ["latest \(model)"]
        if let effort = turn.effort, !effort.isEmpty { parts.append(effort) }
        if let speed = turn.outputTokensPerSec, speed > 0 {
            parts.append("\(Int(speed.rounded())) tok/s")
        }
        if let first = formatMilliseconds(turn.timeToFirstTokenMs) {
            parts.append("first \(first)")
        }
        if turn.outputTokensPerSec == nil, let mode = turn.speedMode, !mode.isEmpty {
            parts.append(mode)
        }
        return parts.joined(separator: " · ")
    }

    static func formatMilliseconds(_ value: Int?) -> String? {
        guard let value, value >= 0 else { return nil }
        if value < 1000 { return "\(value)ms" }
        if value < 60000 { return "\(String(format: "%.1f", Double(value) / 1000).replacingOccurrences(of: ".0", with: ""))s" }
        return "\(String(format: "%.1f", Double(value) / 60000).replacingOccurrences(of: ".0", with: ""))m"
    }
}

/// Composes the menu-bar tooltip line for one provider. A pure function of the
/// status data — kept out of MenuController so it can be exercised headlessly,
/// without a status item or a running app.
enum TooltipText {
    /// `primary` is the window the ring represents; `binding` is a window
    /// sitting at 100% that still holds the provider back. Both reset times are
    /// wall-clock, never a countdown: "resets 7:29 PM" is what you plan around.
    static func line(letter: String, display: String, primary: Window, binding: Window?) -> String {
        let u = primary.utilization ?? 0
        let remaining = Int(max(0, min(100, 100 - u)).rounded())
        var line = "\(letter) \(display) — \(remaining)% left"

        let label = primary.label ?? primary.key ?? "window"
        if let resets = primary.resetsFriendly ?? StatusHelpers.friendlyTime(primary.resetsAt) {
            line += " · \(label) resets \(resets)"
        }

        // Only worth a second clause when it is a *different* window: when the
        // ring's own window is the maxed one, the clause above already said it.
        if let binding, binding.key != primary.key,
           let bindingResets = binding.resetsFriendly ?? StatusHelpers.friendlyTime(binding.resetsAt) {
            let bindingLabel = binding.label ?? binding.key ?? "another window"
            line += " · \(bindingLabel) maxed until \(bindingResets)"
        }
        return line
    }
}
