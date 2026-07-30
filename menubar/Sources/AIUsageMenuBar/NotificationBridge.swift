import Foundation
import UserNotifications

/// Posts the collector's notifications from THIS app bundle.
///
/// The collector used to fire them with `osascript -e 'display notification'`.
/// That works, but the banner is delivered by the Script Editor process, so
/// macOS shows Anthony "Script Editor" as the sender and files the on/off
/// switch under Script Editor in System Settings › Notifications. Posting from
/// here instead means the banner is attributed to "AI Usage"
/// (`com.anthony.ai-usage-menubar`) with its own settings entry.
///
/// Channel: the collector appends to `data/notify-queue.json`, sitting beside
/// the `status.json` this app already polls every 30 seconds. Nothing is
/// deleted from the file — this side simply remembers the highest id it has
/// posted, so a queue the app never saw (app not running) can't replay.
final class NotificationBridge: NSObject, UNUserNotificationCenterDelegate {

    private struct QueueFile: Codable {
        var nextId: Int?
        var pending: [Entry]?
    }

    private struct Entry: Codable {
        var id: Int
        var title: String?
        var body: String?
        var createdAt: String?
    }

    private let queuePath: String
    private let defaultsKey = "lastPostedNotificationId"

    /// Entries older than this are marked seen but never shown. Without it, a
    /// stretch with the app closed would dump a pile of stale "limit has reset"
    /// banners the moment it reopens.
    private let maxAge: TimeInterval = 60 * 60

    /// nil when this process isn't running from a real app bundle (e.g. the raw
    /// binary during development). `UNUserNotificationCenter.current()` raises
    /// an exception in that case rather than returning nil, so it must not be
    /// touched at all.
    private let center: UNUserNotificationCenter?

    private var authorized = false

    init(queuePath: String) {
        self.queuePath = queuePath
        self.center = Bundle.main.bundleIdentifier != nil ? UNUserNotificationCenter.current() : nil
        super.init()
        center?.delegate = self
    }

    /// Ask once for permission. macOS shows the "AI Usage would like to send
    /// you notifications" prompt on the first run only; after that this just
    /// reports the standing answer.
    func requestAuthorization() {
        guard let center else {
            NSLog("AI Usage: not running from an app bundle — notifications unavailable")
            return
        }
        center.requestAuthorization(options: [.alert, .sound]) { [weak self] granted, error in
            self?.authorized = granted
            if let error {
                NSLog("AI Usage: notification authorization failed: \(error.localizedDescription)")
            } else if !granted {
                NSLog("AI Usage: notifications not allowed — enable them in System Settings › Notifications › AI Usage")
            }
        }
    }

    /// Post anything the collector has queued since the last drain.
    func drainQueue() {
        guard let center else { return }
        guard let data = FileManager.default.contents(atPath: queuePath),
              let queue = try? JSONDecoder().decode(QueueFile.self, from: data),
              let pending = queue.pending, !pending.isEmpty
        else { return }

        let defaults = UserDefaults.standard
        let lastPosted = defaults.integer(forKey: defaultsKey) // 0 when unset
        var highest = lastPosted
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]

        for entry in pending where entry.id > lastPosted {
            highest = max(highest, entry.id)

            let created = entry.createdAt.flatMap { formatter.date(from: $0) }
            if let created, Date().timeIntervalSince(created) > maxAge { continue }

            let content = UNMutableNotificationContent()
            content.title = entry.title ?? "AI Usage"
            content.body = entry.body ?? ""
            content.sound = .default

            let request = UNNotificationRequest(
                identifier: "ai-usage-\(entry.id)",
                content: content,
                trigger: nil // deliver immediately
            )
            center.add(request) { error in
                if let error {
                    NSLog("AI Usage: could not post notification \(entry.id): \(error.localizedDescription)")
                }
            }
        }

        if highest > lastPosted {
            defaults.set(highest, forKey: defaultsKey)
        }
    }

    /// Show the banner even if this app happens to be the active one.
    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .sound])
    }
}
