import AppKit

/// Visual building blocks for the dropdown. Each provider is rendered as ONE
/// custom NSView (a "card") hosted in a single NSMenuItem, so we control every
/// pixel of spacing, colour, and the usage bars — instead of a stack of plain
/// text menu items. All colours are semantic or brand constants so light and
/// dark menu-bar appearances both look right.
enum MenuTheme {
    static let width: CGFloat = 340
    static let hPad: CGFloat = 14
    /// Two bands: the gauge line (label · bar · % · countdown pill) and, under
    /// it, the wall-clock reset line. Same shape as the dashboard's .lg-bar.
    static let rowHeight: CGFloat = 42
    static let rowGaugeHeight: CGFloat = 24
    static let headerHeight: CGFloat = 30
    static let padTop: CGFloat = 4
    static let padBottom: CGFloat = 10
    static let labelColumnWidth: CGFloat = 96
    static let pctColumnWidth: CGFloat = 40
    static let weeklySectionHeaderHeight: CGFloat = 20
    static let weeklyModelRowHeight: CGFloat = 20
    static let weeklyModelLabelWidth: CGFloat = 96
    static let weeklyModelTokenColumnWidth: CGFloat = 52

    /// Brand accent per provider — matches the dashboard's tab dots.
    static func brandColor(_ name: String) -> NSColor {
        switch name.lowercased() {
        case "claude": return NSColor(srgbRed: 0.85, green: 0.46, blue: 0.34, alpha: 1)      // #D97757
        case "codex": return NSColor(srgbRed: 0.13, green: 0.66, blue: 0.53, alpha: 1)       // #22A888
        case "antigravity": return NSColor(srgbRed: 0.49, green: 0.42, blue: 0.96, alpha: 1) // #7C6BF5
        default: return NSColor.systemGray
        }
    }

    /// Usage bar / percentage colour by how full the window is.
    static func utilizationColor(_ pct: Double) -> NSColor {
        if pct >= 90 { return NSColor.systemRed }
        if pct >= 70 { return NSColor.systemOrange }
        return NSColor.systemGreen
    }

    /// Menu-bar ring colour by how much headroom is LEFT (the ring drains as
    /// usage grows, so this is the inverse sense of utilizationColor).
    static func remainingColor(_ remainingPct: Double) -> NSColor {
        if remainingPct > 50 { return NSColor.systemGreen }
        if remainingPct > 20 { return NSColor.systemOrange }
        return NSColor.systemRed
    }

    static var barTrack: NSColor { NSColor.quaternaryLabelColor }
    static func softFill(_ color: NSColor) -> NSColor { color.withAlphaComponent(0.14) }
}

// MARK: - Menu-bar ring gauge

/// Draws the little ring shown next to each provider name in the menu bar. The
/// ring fills clockwise from the top as the provider gets closer to running out,
/// coloured green → amber → red. `hasData == false` draws just the empty track.
enum RingGauge {
    static func image(fraction: CGFloat, color: NSColor, hasData: Bool, diameter: CGFloat = 13) -> NSImage {
        let size = NSSize(width: diameter, height: diameter)
        let image = NSImage(size: size, flipped: false) { rect in
            let lineWidth: CGFloat = 2.2
            let inset = lineWidth / 2 + 0.5
            let center = NSPoint(x: rect.midX, y: rect.midY)
            let radius = (rect.width - inset * 2) / 2

            // Track (always visible so an empty/low ring still reads as a ring).
            let track = NSBezierPath()
            track.appendArc(withCenter: center, radius: radius, startAngle: 0, endAngle: 360)
            track.lineWidth = lineWidth
            NSColor(white: 0.5, alpha: 0.4).setStroke()
            track.stroke()

            // Progress arc, clockwise from 12 o'clock.
            let f = max(0, min(1, fraction))
            if hasData && f > 0 {
                let start: CGFloat = 90
                let end = start - 360 * f
                let arc = NSBezierPath()
                arc.appendArc(withCenter: center, radius: radius, startAngle: start, endAngle: end, clockwise: true)
                arc.lineWidth = lineWidth
                arc.lineCapStyle = .round
                color.setStroke()
                arc.stroke()
            }
            return true
        }
        image.isTemplate = false   // keep the green/amber/red colour
        return image
    }

    /// One ring's worth of drawing instructions for the composite menu-bar image.
    struct Spec {
        let letter: String       // "C", "X", "A" — which provider this ring is
        let fraction: CGFloat
        let color: NSColor
        let hasData: Bool
    }

    /// Layout constants for the composite image. `MenuController` reuses these to
    /// map a click's x-position back to the provider whose ring was hit, so the
    /// two must stay in sync — hence they live here rather than being duplicated.
    static let compositeDiameter: CGFloat = 15
    static let compositeGap: CGFloat = 3

    /// Horizontal advance from one ring's left edge to the next.
    static var compositeStride: CGFloat { compositeDiameter + compositeGap }

    static func compositeWidth(count: Int) -> CGFloat {
        guard count > 0 else { return 0 }
        return CGFloat(count) * compositeDiameter + CGFloat(count - 1) * compositeGap
    }

    /// Select the provider under the actual pointer, including AppKit's image inset.
    static func providerIndex(at x: CGFloat, buttonWidth: CGFloat, count: Int) -> Int? {
        guard count > 0, x.isFinite, buttonWidth.isFinite else { return nil }
        let leadingInset = max(0, (buttonWidth - compositeWidth(count: count)) / 2)
        let local = x - leadingInset
        if local <= 0 { return 0 }
        if local >= compositeWidth(count: count) { return count - 1 }
        return min(count - 1, Int(local / compositeStride))
    }

    /// Hover regions use the same boundaries as clicks, including the outer inset.
    static func tooltipRects(in bounds: NSRect, count: Int) -> [NSRect] {
        guard count > 0, bounds.width > 0, bounds.height > 0 else { return [] }
        let inset = max(0, (bounds.width - compositeWidth(count: count)) / 2)
        return (0..<count).map { index in
            let start = index == 0 ? 0 : min(bounds.width, inset + CGFloat(index) * compositeStride)
            let end = index == count - 1 ? bounds.width : min(bounds.width, inset + CGFloat(index + 1) * compositeStride)
            return NSRect(x: bounds.minX + start, y: bounds.minY, width: max(0, end - start), height: bounds.height)
        }
    }

    /// Draws all providers as a single image: one lettered ring each, evenly
    /// spaced, in a fixed left-to-right order. Replaces the old one-status-item-
    /// per-provider layout, which cost roughly three times the menu-bar width —
    /// expensive on a notched MacBook where the usable strip is only 772 pt.
    static func compositeImage(specs: [Spec]) -> NSImage {
        let d = compositeDiameter
        let size = NSSize(width: compositeWidth(count: specs.count), height: d)
        guard size.width > 0 else { return NSImage(size: NSSize(width: 1, height: 1)) }

        let image = NSImage(size: size, flipped: false) { _ in
            for (i, spec) in specs.enumerated() {
                let originX = CGFloat(i) * compositeStride
                let rect = NSRect(x: originX, y: 0, width: d, height: d)
                drawRing(in: rect, spec: spec)
            }
            return true
        }
        image.isTemplate = false
        return image
    }

    /// A single lettered ring: grey track, coloured progress arc, and the
    /// provider's initial in the middle so the rings stay distinguishable
    /// without relying on colour or remembered position.
    private static func drawRing(in rect: NSRect, spec: Spec) {
        let lineWidth: CGFloat = 2.0
        let inset = lineWidth / 2 + 0.5
        let center = NSPoint(x: rect.midX, y: rect.midY)
        let radius = (rect.width - inset * 2) / 2

        let track = NSBezierPath()
        track.appendArc(withCenter: center, radius: radius, startAngle: 0, endAngle: 360)
        track.lineWidth = lineWidth
        NSColor(white: 0.5, alpha: 0.4).setStroke()
        track.stroke()

        let f = max(0, min(1, spec.fraction))
        if spec.hasData && f > 0 {
            let start: CGFloat = 90
            let arc = NSBezierPath()
            arc.appendArc(withCenter: center, radius: radius,
                          startAngle: start, endAngle: start - 360 * f, clockwise: true)
            arc.lineWidth = lineWidth
            arc.lineCapStyle = .round
            spec.color.setStroke()
            arc.stroke()
        }

        // Provider initial, centred in the ring's hole.
        let letterColor = spec.hasData ? spec.color : NSColor.systemGray
        let attrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: 8, weight: .semibold),
            .foregroundColor: letterColor,
        ]
        let text = spec.letter as NSString
        let textSize = text.size(withAttributes: attrs)
        text.draw(
            at: NSPoint(x: center.x - textSize.width / 2, y: center.y - textSize.height / 2),
            withAttributes: attrs
        )
    }
}

// MARK: - Small reusable pieces

/// A rounded progress bar: a full-width track with a colour fill for `fraction`.
final class BarView: NSView {
    var fraction: CGFloat = 0
    var fillColor: NSColor = .systemGreen
    var trackColor: NSColor = MenuTheme.barTrack

    override func draw(_ dirtyRect: NSRect) {
        let h: CGFloat = 6
        let y = (bounds.height - h) / 2
        let track = NSBezierPath(
            roundedRect: NSRect(x: 0, y: y, width: bounds.width, height: h),
            xRadius: h / 2, yRadius: h / 2
        )
        trackColor.setFill()
        track.fill()

        let f = max(0, min(1, fraction))
        guard f > 0 else { return }
        let w = max(h, f * bounds.width) // keep a rounded nub visible for tiny values
        let fill = NSBezierPath(
            roundedRect: NSRect(x: 0, y: y, width: w, height: h),
            xRadius: h / 2, yRadius: h / 2
        )
        fillColor.setFill()
        fill.fill()
    }
}

/// A single-line label with no background or border.
func menuLabel(_ text: String, size: CGFloat, weight: NSFont.Weight = .regular,
               color: NSColor, mono: Bool = false, align: NSTextAlignment = .left) -> NSTextField {
    let f = NSTextField(labelWithString: text)
    f.font = mono
        ? NSFont.monospacedDigitSystemFont(ofSize: size, weight: weight)
        : NSFont.systemFont(ofSize: size, weight: weight)
    f.textColor = color
    f.alignment = align
    f.lineBreakMode = .byTruncatingTail
    return f
}

/// A rounded "pill" badge sized to its text (e.g. "MAX", "↻ 1h 15m").
func pill(_ text: String, size: CGFloat, weight: NSFont.Weight = .medium,
          textColor: NSColor, background: NSColor) -> NSView {
    let label = menuLabel(text, size: size, weight: weight, color: textColor, align: .center)
    label.sizeToFit()
    let tw = ceil(label.frame.width)
    let th = ceil(label.frame.height)
    let padH: CGFloat = 7
    let padV: CGFloat = 2
    let container = NSView(frame: NSRect(x: 0, y: 0, width: tw + padH * 2, height: th + padV * 2))
    container.wantsLayer = true
    container.layer?.cornerRadius = (th + padV * 2) / 2
    container.layer?.backgroundColor = background.cgColor
    label.frame = NSRect(x: padH, y: padV, width: tw, height: th)
    container.addSubview(label)
    return container
}

// MARK: - Provider card

/// Renders one provider (header + a row per limit window + optional hint) into
/// a single flipped view so layout runs top-to-bottom.
final class ProviderCardView: NSView {
    override var isFlipped: Bool { true }

    init(name: String, provider p: Provider) {
        let windows = p.windows ?? []
        let hint = p.hint ?? ""
        let hasHint = !hint.isEmpty
        let rowCount = windows.isEmpty ? 1 : windows.count
        let hintHeight: CGFloat = hasHint ? 32 : 0
        let weeklyModels = p.weeklyModels ?? []
        let hasWeekly = !weeklyModels.isEmpty
        let weeklyHeight: CGFloat = hasWeekly
            ? MenuTheme.weeklySectionHeaderHeight + CGFloat(weeklyModels.count) * MenuTheme.weeklyModelRowHeight
            : 0
        let height = MenuTheme.padTop + MenuTheme.headerHeight
            + CGFloat(rowCount) * MenuTheme.rowHeight + hintHeight + weeklyHeight + MenuTheme.padBottom
        super.init(frame: NSRect(x: 0, y: 0, width: MenuTheme.width, height: height))

        buildHeader(name: name, provider: p)

        var y = MenuTheme.padTop + MenuTheme.headerHeight
        if windows.isEmpty {
            let empty = menuLabel("no data yet", size: 12, color: .tertiaryLabelColor)
            empty.frame = NSRect(x: MenuTheme.hPad, y: y + 5, width: 200, height: 18)
            addSubview(empty)
            y += MenuTheme.rowHeight
        } else {
            for w in windows {
                buildRow(name: name, window: w, stale: p.ok != true || p.stale == true, atY: y)
                y += MenuTheme.rowHeight
            }
        }

        if hasHint {
            buildHint(hint, atY: y)
            y += hintHeight
        }

        if hasWeekly {
            buildWeeklyModels(name: name, models: weeklyModels, atY: y)
        }
    }

    required init?(coder: NSCoder) { nil }

    private func buildHeader(name: String, provider p: Provider) {
        let top = MenuTheme.padTop
        let h = MenuTheme.headerHeight

        // Brand dot
        let dot = NSView(frame: NSRect(x: MenuTheme.hPad, y: top + (h - 9) / 2, width: 9, height: 9))
        dot.wantsLayer = true
        dot.layer?.cornerRadius = 4.5
        dot.layer?.backgroundColor = MenuTheme.brandColor(name).cgColor
        addSubview(dot)

        // Provider name
        let nameLabel = menuLabel(StatusHelpers.displayName(name), size: 13, weight: .semibold, color: .labelColor)
        nameLabel.sizeToFit()
        let nw = ceil(nameLabel.frame.width)
        let nh = ceil(nameLabel.frame.height)
        let nx = MenuTheme.hPad + 9 + 8
        nameLabel.frame = NSRect(x: nx, y: top + (h - nh) / 2, width: nw, height: nh)
        addSubview(nameLabel)

        var afterX = nx + nw + 8

        // Plan badge (e.g. MAX, GOOGLE AI PRO)
        if let plan = p.plan, !plan.isEmpty {
            let text = plan.replacingOccurrences(of: "-", with: " ")
                .replacingOccurrences(of: "_", with: " ")
                .uppercased()
            let badge = pill(text, size: 10, weight: .semibold,
                             textColor: .secondaryLabelColor,
                             background: MenuTheme.softFill(NSColor.secondaryLabelColor))
            badge.frame.origin = NSPoint(x: afterX, y: top + (h - badge.frame.height) / 2)
            addSubview(badge)
            afterX += badge.frame.width + 8
        }

        // Right-aligned "as of" when the provider is running on a cached snapshot
        if p.stale == true, let asOf = StatusHelpers.shortTime(p.lastSuccessAt) {
            let s = menuLabel("as of \(asOf)", size: 11, color: .tertiaryLabelColor, align: .right)
            s.sizeToFit()
            let sw = ceil(s.frame.width)
            let sh = ceil(s.frame.height)
            s.frame = NSRect(x: MenuTheme.width - MenuTheme.hPad - sw, y: top + (h - sh) / 2, width: sw, height: sh)
            addSubview(s)
        }
    }

    private func buildRow(name: String, window w: Window, stale: Bool, atY y: CGFloat) {
        let rh = MenuTheme.rowGaugeHeight
        let labelText = w.label ?? w.key ?? "window"
        let expired = w.expired == true || (StatusHelpers.parseISO(w.resetsAt).map { $0 <= Date() } ?? false)
        let suspect = w.suspect == true
        let live = !stale && !expired && !suspect && w.limitReached != true && w.utilization?.isFinite == true && (w.utilization ?? -1) >= 0 && (w.utilization ?? 101) <= 100 && (w.resetsAt == nil || StatusHelpers.parseISO(w.resetsAt) != nil)

        // Window label
        let lbl = menuLabel(labelText, size: 12, color: .secondaryLabelColor)
        lbl.frame = NSRect(x: MenuTheme.hPad, y: y + (rh - 16) / 2, width: MenuTheme.labelColumnWidth, height: 16)
        addSubview(lbl)

        // Percentage + bar colour
        var pctText = "?"
        var barFraction: CGFloat = 0
        var barColor = MenuTheme.barTrack
        var pctColor = NSColor.tertiaryLabelColor
        if live, let u = w.utilization {
            pctText = "\(Int(u.rounded()))%"
            barFraction = CGFloat(u / 100)
            barColor = MenuTheme.utilizationColor(u)
            pctColor = MenuTheme.utilizationColor(u)
        }

        // Right-hand pill: countdown when live, otherwise an honest status pill
        var rightPill: NSView?
        if live, let cd = w.resetsCountdown {
            let compact = cd.hasPrefix("in ") ? String(cd.dropFirst(3)) : cd
            rightPill = pill("↻ \(compact)", size: 10, weight: .medium,
                             textColor: .secondaryLabelColor,
                             background: MenuTheme.softFill(NSColor.secondaryLabelColor))
        } else if suspect {
            rightPill = pill("awaiting data", size: 10, weight: .medium,
                             textColor: .systemOrange,
                             background: MenuTheme.softFill(NSColor.systemOrange))
        } else if expired {
            rightPill = pill("window reset", size: 10, weight: .medium,
                             textColor: .secondaryLabelColor,
                             background: MenuTheme.softFill(NSColor.secondaryLabelColor))
        }

        let rightEdge = MenuTheme.width - MenuTheme.hPad
        var pctRight = rightEdge
        if let rightPill {
            rightPill.frame.origin = NSPoint(x: rightEdge - rightPill.frame.width,
                                             y: y + (rh - rightPill.frame.height) / 2)
            addSubview(rightPill)
            pctRight = rightEdge - rightPill.frame.width - 8
        }

        // Percentage (right-aligned, ending at pctRight)
        let pctLabel = menuLabel(pctText, size: 12, weight: .semibold, color: pctColor, mono: true, align: .right)
        pctLabel.frame = NSRect(x: pctRight - MenuTheme.pctColumnWidth, y: y + (rh - 16) / 2,
                                width: MenuTheme.pctColumnWidth, height: 16)
        addSubview(pctLabel)

        // Usage bar fills the space between label column and percentage
        let barX = MenuTheme.hPad + MenuTheme.labelColumnWidth + 10
        let barEnd = (pctRight - MenuTheme.pctColumnWidth) - 10
        let barW = max(24, barEnd - barX)
        let bar = BarView(frame: NSRect(x: barX, y: y, width: barW, height: rh))
        bar.fraction = barFraction
        bar.fillColor = barColor
        addSubview(bar)

        // Second line: the wall-clock time the window comes back. The pill
        // above answers "how long"; this answers "when", which is the one you
        // can actually plan a day around. resetsFriendly is precomputed by the
        // collector ("today 7:29 PM", "Tue 10:59 PM"); friendlyTime covers a
        // status.json written before that field existed.
        let resetAbs = w.resetsFriendly ?? StatusHelpers.friendlyTime(w.resetsAt)
        let resetText: String
        if expired {
            resetText = resetAbs.map { "Window reset \($0)" } ?? "Window reset"
        } else if !live {
            resetText = w.limitReached == true ? "Provider reports this limit is unavailable" : "Awaiting fresh data"
        } else if let resetAbs {
            resetText = "Resets \(resetAbs)"
        } else {
            // Claude's statusline fallback drops fabricated reset times on
            // purpose (providers/claude.js isFabricatedReset), so this is a
            // normal state, not an error.
            resetText = "No reset time yet"
        }
        let sub = menuLabel(resetText, size: 11, color: .tertiaryLabelColor)
        sub.frame = NSRect(x: MenuTheme.hPad, y: y + rh,
                           width: MenuTheme.width - MenuTheme.hPad * 2, height: 15)
        addSubview(sub)
    }

    private func buildHint(_ text: String, atY y: CGFloat) {
        let l = menuLabel(text, size: 11, color: .secondaryLabelColor)
        l.usesSingleLineMode = false
        l.lineBreakMode = .byWordWrapping
        l.maximumNumberOfLines = 2
        l.frame = NSRect(x: MenuTheme.hPad, y: y + 2, width: MenuTheme.width - MenuTheme.hPad * 2, height: 30)
        addSubview(l)
    }

    /// "This week by model" section: a muted section header followed by one
    /// row per model with a usage bar scaled to the max token count among the
    /// listed models. Only called when `models` is non-empty.
    private func buildWeeklyModels(name: String, models: [WeeklyModel], atY startY: CGFloat) {
        var y = startY

        let header = menuLabel("THIS WEEK BY MODEL", size: 11, color: .tertiaryLabelColor)
        header.frame = NSRect(x: MenuTheme.hPad, y: y + (MenuTheme.weeklySectionHeaderHeight - 14) / 2,
                              width: MenuTheme.width - MenuTheme.hPad * 2, height: 14)
        addSubview(header)
        y += MenuTheme.weeklySectionHeaderHeight

        let maxMagnitude = models.map { $0.magnitude }.max() ?? 0
        let barColor = MenuTheme.brandColor(name)
        let rh = MenuTheme.weeklyModelRowHeight

        for m in models {
            let label = m.model ?? "Unknown"

            let nameLabel = menuLabel(label, size: 12, color: .secondaryLabelColor)
            nameLabel.frame = NSRect(x: MenuTheme.hPad, y: y + (rh - 16) / 2,
                                     width: MenuTheme.weeklyModelLabelWidth, height: 16)
            addSubview(nameLabel)

            let tokenText = m.valueText
            let rightEdge = MenuTheme.width - MenuTheme.hPad
            let tokenLabel = menuLabel(tokenText, size: 11, color: .secondaryLabelColor, mono: true, align: .right)
            tokenLabel.frame = NSRect(x: rightEdge - MenuTheme.weeklyModelTokenColumnWidth, y: y + (rh - 16) / 2,
                                      width: MenuTheme.weeklyModelTokenColumnWidth, height: 16)
            addSubview(tokenLabel)

            let barX = MenuTheme.hPad + MenuTheme.weeklyModelLabelWidth + 10
            let barEnd = rightEdge - MenuTheme.weeklyModelTokenColumnWidth - 10
            let barW = max(24, barEnd - barX)
            let bar = BarView(frame: NSRect(x: barX, y: y, width: barW, height: rh))
            bar.fraction = maxMagnitude > 0 ? CGFloat(m.magnitude / maxMagnitude) : 0
            bar.fillColor = barColor
            addSubview(bar)

            y += rh
        }
    }
}


/// Four short, readable provider summaries; expanded detail is in a native submenu.
final class CompactProviderView: NSView {
    override var isFlipped: Bool { true }
    init(name: String, provider p: Provider?, collectorStale: Bool) {
        super.init(frame: NSRect(x: 0, y: 0, width: 340, height: 83))
        let live = !collectorStale && p?.ok == true && p?.stale != true
        let window = live ? ProviderInsight.primaryWindow(name: name, provider: p) : nil
        let title = menuLabel(StatusHelpers.displayName(name), size: 13, weight: .semibold, color: .labelColor)
        title.frame = NSRect(x: 16, y: 8, width: 155, height: 20)
        addSubview(title)
        let usage = (window?.utilization).map { String(format: "%.0f%% used", $0) } ?? "Unavailable"
        let value = menuLabel(usage, size: 12, weight: .medium, color: window == nil ? .secondaryLabelColor : .labelColor, mono: true, align: .right)
        value.frame = NSRect(x: 170, y: 8, width: 152, height: 20)
        addSubview(value)
        var summary: String
        if collectorStale { summary = "Collector offline or out of date" }
        else if p?.stale == true { summary = "Awaiting a fresh reading" }
        else if p?.ok != true { summary = p?.error ?? "Waiting for provider" }
        else if let credits = p?.creditUsage, credits.isCurrent, let used = credits.used {
            if let remaining = credits.remaining, let allowance = credits.allowance {
                summary = String(format: "%.0f of %.0f credits left", remaining, allowance)
            } else { summary = String(format: "%.0f credits used; verify allowance", used) }
        } else { summary = window?.label ?? "Awaiting current quota data" }
        let sub = menuLabel(summary, size: 11, color: .secondaryLabelColor)
        sub.frame = NSRect(x: 16, y: 30, width: 308, height: 17)
        addSubview(sub)
        let nextReset = live ? ProviderInsight.liveWindows(p).compactMap { StatusHelpers.parseISO($0.resetsAt) }.min() : nil
        let reset = nextReset.flatMap { StatusHelpers.friendlyTime(ISO8601DateFormatter().string(from: $0)) }
        let checked = StatusHelpers.friendlyTime(p?.snapshotAt ?? p?.lastSuccessAt)
        let footer = reset.map { "Resets " + $0 } ?? (live ? "Reset time unavailable" : "No current reset estimate")
        let freshness = checked.map { "  ·  As of " + $0 } ?? ""
        let note = menuLabel(footer + freshness, size: 10, color: .tertiaryLabelColor)
        note.frame = NSRect(x: 16, y: 51, width: 308, height: 16)
        addSubview(note)
        let bar = BarView(frame: NSRect(x: 16, y: 72, width: 308, height: 4))
        bar.fraction = CGFloat((window?.utilization ?? 0) / 100)
        bar.fillColor = window.map { MenuTheme.utilizationColor($0.utilization ?? 0) } ?? .systemGray
        addSubview(bar)
        setAccessibilityElement(true)
        setAccessibilityLabel(StatusHelpers.displayName(name) + ", " + usage + ", " + summary + ", " + footer + freshness)
    }
    required init?(coder: NSCoder) { nil }
}
