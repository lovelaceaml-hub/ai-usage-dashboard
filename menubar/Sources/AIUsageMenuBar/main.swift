import AppKit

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
