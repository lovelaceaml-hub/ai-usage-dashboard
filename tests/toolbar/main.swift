import AppKit

// The pet animation is unrelated to quota and compact-card checks.
enum PetSprite {
    enum Mood {
        case neutral
        static func forRemaining(_ remaining: Double?) -> Mood { .neutral }
    }
}
func provider(_ body: String) throws -> Provider {
    try JSONDecoder().decode(Provider.self, from: Data(body.utf8))
}
let future = ISO8601DateFormatter().string(from: Date().addingTimeInterval(3600))
let valid = "{\"ok\":true,\"stale\":false,\"windows\":[{\"key\":\"primary\",\"utilization\":21,\"resetsAt\":\"\(future)\"}]}"
let p = try provider(valid)
precondition(ProviderInsight.primaryWindow(name: "codex", provider: p)?.utilization == 21)
for fragment in ["\"stale\":true", "\"ok\":false"] {
    let bad = valid.replacingOccurrences(of: fragment.hasPrefix("\"stale") ? "\"stale\":false" : "\"ok\":true", with: fragment)
    let result = try provider(bad)
    precondition(ProviderInsight.primaryWindow(name: "codex", provider: result) == nil)
}
for extra in [",\"expired\":true", ",\"suspect\":true", ",\"limitReached\":true"] {
    let bad = valid.replacingOccurrences(of: "\"utilization\":21", with: "\"utilization\":21" + extra)
    let result = try provider(bad)
    precondition(ProviderInsight.primaryWindow(name: "codex", provider: result) == nil)
}
for reset in ["2020-01-01T00:00:00Z", "invalid"] {
    let result = try provider(valid.replacingOccurrences(of: future, with: reset))
    precondition(ProviderInsight.primaryWindow(name: "codex", provider: result) == nil)
}
for amount in [-1, 101] {
    let result = try provider(valid.replacingOccurrences(of: ":21", with: ":\(amount)"))
    precondition(ProviderInsight.primaryWindow(name: "codex", provider: result) == nil)
}
let old = try provider("{\"ok\":true,\"creditUsage\":{\"used\":1,\"remaining\":6999,\"period\":\"2020-01\",\"resetsAt\":\"\(future)\"}}")
precondition(old.creditUsage?.isCurrent == false)
let compatible = try provider("{\"ok\":true,\"windows\":[],\"futureField\":42}")
precondition(compatible.creditUsage == nil)
print("Swift quota safety and status compatibility fixtures passed")
let pooled = try provider("{\"ok\":true,\"windows\":[{\"key\":\"gemini_bucket\",\"utilization\":10},{\"key\":\"gemini_bucket_2\",\"utilization\":89},{\"key\":\"claude_gpt_bucket\",\"utilization\":99}]}")
precondition(ProviderInsight.primaryWindow(name:"antigravity",provider:pooled)?.utilization == 89)
let noGemini = try provider("{\"ok\":true,\"windows\":[{\"key\":\"claude_gpt_bucket\",\"utilization\":0}]}")
precondition(ProviderInsight.primaryWindow(name:"antigravity",provider:noGemini) == nil)

let fixedNow = StatusHelpers.parseISO("2026-11-16T23:00:00Z")!
let monthlyDate = StatusHelpers.friendlyTime("2026-12-01T00:00:00Z", now:fixedNow) ?? ""
precondition(monthlyDate.contains("Nov 30") || monthlyDate.contains("Dec 1"))
let app = NSApplication.shared
for name in ["claude", "codex", "copilot", "antigravity"] {
    let cardProvider = name == "antigravity" ? try provider(valid.replacingOccurrences(of:"primary",with:"gemini_bucket")) : p
    let card = CompactProviderView(name:name,provider:cardProvider,collectorStale:false)
    precondition(card.frame.width == 340 && card.frame.height == 83)
    precondition(card.subviews.allSatisfy { card.bounds.contains($0.frame) })
    precondition(card.accessibilityLabel()?.contains("21% used") == true)
    let staleCard = CompactProviderView(name:name,provider:p,collectorStale:true)
    precondition(staleCard.accessibilityLabel()?.contains("Unavailable") == true)
}
print("Compact-card width, bounds, accessible labels and stale states passed")
