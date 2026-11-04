import Foundation

/// One queued notification from the collector's notify-queue.json.
struct NotifyQueueEntry: Codable {
    var id: Int
    var title: String?
    var body: String?
    var createdAt: String?
}

/// The one reader of notify-queue.json. Safe to call off the main thread.
enum NotifyQueue {
    private struct File: Codable {
        var nextId: Int?
        var pending: [NotifyQueueEntry]?
    }

    /// Everything pending, or an empty list when the file is missing or unreadable.
    static func readPending(path: String) -> [NotifyQueueEntry] {
        guard let data = FileManager.default.contents(atPath: path),
              let file = try? JSONDecoder().decode(File.self, from: data)
        else { return [] }
        return file.pending ?? []
    }
}
