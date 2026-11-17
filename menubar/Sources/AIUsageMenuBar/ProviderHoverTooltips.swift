import AppKit

/// Native tooltip rectangles leave the status button's click handling intact.
final class ProviderHoverTooltips {
    struct Region {
        let rect: NSRect
        let owner: NSString
    }

    // AppKit keeps tooltip owners weakly, so retain each service's text here.
    private(set) var regions: [Region] = []

    func update(view: NSView, texts: [String]) {
        view.toolTip = nil
        view.removeAllToolTips()
        regions = zip(RingGauge.tooltipRects(in: view.bounds, count: texts.count), texts).map {
            Region(rect: $0.0, owner: $0.1 as NSString)
        }
        for region in regions where region.rect.width > 0 {
            _ = view.addToolTip(region.rect, owner: region.owner, userData: nil)
        }
    }

    static func text(name: String, provider: Provider?, collectorStale: Bool) -> String {
        var lines = [StatusHelpers.displayName(name)]
        let trusted = !collectorStale && provider?.ok == true && provider?.stale != true
        let live = trusted ? ProviderInsight.liveWindows(provider) : []
        if live.isEmpty {
            lines.append("Current limits unavailable")
            if collectorStale {
                lines.append("Collector offline or out of date")
            } else if let error = provider?.error, !error.isEmpty {
                lines.append(error)
            } else {
                lines.append("Awaiting a fresh reading")
            }
        } else {
            for window in live {
                let label = window.label ?? window.key ?? "Usage"
                let used = String(format: "%.0f%% used", window.utilization ?? 0)
                let reset = StatusHelpers.friendlyTime(window.resetsAt).map { "Resets " + $0 }
                    ?? "Reset time unavailable"
                lines.append(label + ": " + used + ". " + reset)
            }
            if live.count < (provider?.windows?.count ?? 0) {
                lines.append("Other limits await a current reading")
            }
        }
        if trusted, let credits = provider?.creditUsage, credits.isCurrent, let used = credits.used {
            lines.append(String(format: "%.0f credits used", used))
            if let remaining = credits.remaining, remaining.isFinite, remaining >= 0,
               let allowance = credits.allowance, allowance.isFinite, allowance > 0, remaining <= allowance {
                lines.append(String(format: "%.0f of %.0f credits remaining", remaining, allowance))
            } else {
                lines.append("Included allowance not verified")
            }
        }
        if let stamp = StatusHelpers.friendlyTime(provider?.snapshotAt ?? provider?.lastSuccessAt) {
            lines.append("Last reading: " + stamp)
        }
        return lines.joined(separator: "\n")
    }
}
