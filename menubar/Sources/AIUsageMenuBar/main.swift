import AppKit
import Darwin

// Single-instance guard: prevent multiple running instances from creating duplicate
// menu bar items.
let bundleID = Bundle.main.bundleIdentifier ?? "com.anthony.ai-usage-menubar"
let myPID = ProcessInfo.processInfo.processIdentifier
let runningOthers = NSRunningApplication.runningApplications(withBundleIdentifier: bundleID)
    .filter { $0.processIdentifier != myPID }
if !runningOthers.isEmpty {
    exit(0)
}

let lockPath = "/tmp/com.anthony.ai-usage-menubar.lock"
let lockFd = open(lockPath, O_CREAT | O_RDWR, 0o644)
if lockFd >= 0 {
    if flock(lockFd, LOCK_EX | LOCK_NB) != 0 {
        // Another instance holds the file lock.
        exit(0)
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    private var controller: MenuController?

    func applicationDidFinishLaunching(_ notification: Notification) {
        controller = MenuController()
    }
}

let app = NSApplication.shared
// Accessory: no Dock icon, no main menu — a pure menu-bar (agent) app.
app.setActivationPolicy(.accessory)

let delegate = AppDelegate()
app.delegate = delegate
app.run()
