import AppKit

/// The contents of the floating desktop panel: three winged sheep in a row,
/// each with an always-visible percentage pill, plus one speech bubble at a
/// time floating above whichever sheep is talking.
///
/// The view owns only presentation. What the sheep know and when they speak is
/// decided by PetController; this class just draws it and reports clicks.
final class PetView: NSView {

    // MARK: - Layout
    //
    // The panel is a fixed size, so these are constants rather than autolayout.
    // Zones stack bottom to top: pill, sheep, bubble.

    static let slotWidth: CGFloat = 104
    static let pillZoneHeight: CGFloat = 32
    static let sheepZoneHeight: CGFloat = 96
    static let bubbleZoneHeight: CGFloat = 84

    static var panelSize: NSSize {
        NSSize(width: slotWidth * 3,
               height: pillZoneHeight + sheepZoneHeight + bubbleZoneHeight)
    }

    private var sheepZoneTop: CGFloat { Self.pillZoneHeight + Self.sheepZoneHeight }

    // MARK: - State

    /// One speech bubble waiting to be shown or currently showing.
    struct Bubble {
        let slot: Int
        let text: String
        let duration: TimeInterval
        /// Hover bubbles are transient and never queue behind anything.
        let isHover: Bool
    }

    private(set) var readings: [ProviderInsight.Reading] = []
    private var queued: [Bubble] = []
    private var showing: Bubble?
    private var showingSince: Date?
    private var hoverBubble: Bubble?
    private var hoverSlot: Int?

    private var phase: CGFloat = 0
    private var timer: Timer?
    private var trackingArea: NSTrackingArea?

    /// Set by the controller: what a click and a double-click should do.
    var onClickSheep: ((Int) -> Void)?
    var onDoubleClickSheep: ((Int) -> Void)?
    var onRightClick: ((NSEvent) -> Void)?

    // Drag bookkeeping, so a click can be told apart from a move.
    private var dragOrigin: NSPoint?
    private var windowOriginAtDragStart: NSPoint?
    private var didDrag = false

    // MARK: - Lifecycle

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        wantsLayer = true
        startAnimating()
    }

    required init?(coder: NSCoder) {
        super.init(coder: coder)
        wantsLayer = true
        startAnimating()
    }

    deinit {
        timer?.invalidate()
    }

    override var isFlipped: Bool { false }

    /// The panel is transparent; only what we draw is visible or clickable.
    override var isOpaque: Bool { false }

    private func startAnimating() {
        timer?.invalidate()
        // 15 fps is enough for a wing flap and costs almost nothing. Common mode
        // keeps the sheep alive while a menu is open or the panel is dragged.
        let t = Timer(timeInterval: 1.0 / 15.0, repeats: true) { [weak self] _ in
            guard let self else { return }
            self.phase += 1.0 / 15.0
            self.expireBubbleIfDue()
            self.needsDisplay = true
        }
        RunLoop.main.add(t, forMode: .common)
        timer = t
    }

    // MARK: - Input from the controller

    func setReadings(_ new: [ProviderInsight.Reading]) {
        readings = new
        needsDisplay = true
    }

    /// Queues a bubble. Bubbles are shown one at a time in arrival order so the
    /// panel never turns into a wall of overlapping text.
    func say(slot: Int, text: String, duration: TimeInterval = 9) {
        guard (0..<3).contains(slot) else { return }
        // Collapse an identical message that is already waiting or on screen.
        if showing?.text == text || queued.contains(where: { $0.text == text }) { return }
        queued.append(Bubble(slot: slot, text: text, duration: duration, isHover: false))
        if showing == nil { advanceBubble() }
    }

    /// Drops everything queued, used when the panel is hidden.
    func clearBubbles() {
        queued.removeAll()
        showing = nil
        showingSince = nil
        hoverBubble = nil
        needsDisplay = true
    }

    private func advanceBubble() {
        guard !queued.isEmpty else {
            showing = nil
            showingSince = nil
            return
        }
        showing = queued.removeFirst()
        showingSince = Date()
        needsDisplay = true
    }

    private func expireBubbleIfDue() {
        guard let showing, let since = showingSince else { return }
        if Date().timeIntervalSince(since) >= showing.duration {
            advanceBubble()
        }
    }

    // MARK: - Geometry helpers

    private func slotRect(_ index: Int) -> NSRect {
        NSRect(x: CGFloat(index) * Self.slotWidth, y: 0,
               width: Self.slotWidth, height: bounds.height)
    }

    private func sheepRect(_ index: Int) -> NSRect {
        NSRect(x: CGFloat(index) * Self.slotWidth + 2, y: Self.pillZoneHeight,
               width: Self.slotWidth - 4, height: Self.sheepZoneHeight)
    }

    private func slot(at point: NSPoint) -> Int? {
        guard point.y >= 0, point.y <= sheepZoneTop else { return nil }
        let index = Int(point.x / Self.slotWidth)
        return (0..<3).contains(index) ? index : nil
    }

    /// Only the sheep and their pills are clickable. The empty bubble zone lets
    /// clicks fall through to whatever is behind the panel.
    override func hitTest(_ point: NSPoint) -> NSView? {
        let local = convert(point, from: superview)
        if let showing, !showing.isHover, bubbleFrame(for: showing).contains(local) {
            return self
        }
        return local.y <= sheepZoneTop ? self : nil
    }

    // MARK: - Drawing

    override func draw(_ dirtyRect: NSRect) {
        guard !readings.isEmpty else { return }

        for (index, reading) in readings.enumerated() where index < 3 {
            PetSprite.draw(in: sheepRect(index),
                           mood: reading.mood,
                           phase: phase + CGFloat(index) * 0.7,   // desynchronised wings
                           brand: reading.brand,
                           letter: reading.letter)
            drawPill(reading, in: slotRect(index))
        }

        if let bubble = hoverBubble ?? showing {
            drawBubble(bubble)
        }
    }

    /// The always-visible readout under each sheep: provider initial, the
    /// percentage used, and a bar that fills as the limit is consumed.
    private func drawPill(_ reading: ProviderInsight.Reading, in slot: NSRect) {
        let width: CGFloat = 88
        let height: CGFloat = 24
        let rect = NSRect(x: slot.midX - width / 2, y: 4, width: width, height: height)

        NSColor.black.withAlphaComponent(0.62).setFill()
        let capsule = NSBezierPath(roundedRect: rect, xRadius: height / 2, yRadius: height / 2)
        capsule.fill()
        NSColor.white.withAlphaComponent(0.20).setStroke()
        capsule.lineWidth = 1
        capsule.stroke()

        // Provider initial in its brand colour.
        let letterAttrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: 11, weight: .bold),
            .foregroundColor: reading.brand,
        ]
        let letter = NSAttributedString(string: reading.letter, attributes: letterAttrs)
        letter.draw(at: NSPoint(x: rect.minX + 9, y: rect.minY + 10))

        // The number itself, coloured by how used up the provider is.
        let numberColor: NSColor = reading.utilization == nil
            ? NSColor.white.withAlphaComponent(0.65)
            : MenuTheme.utilizationColor(reading.utilization ?? 0)
        let numberAttrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.monospacedDigitSystemFont(ofSize: 12, weight: .semibold),
            .foregroundColor: numberColor,
        ]
        let number = NSAttributedString(string: reading.pillText, attributes: numberAttrs)
        let numberSize = number.size()
        number.draw(at: NSPoint(x: rect.maxX - 9 - numberSize.width, y: rect.minY + 9))

        // Usage bar along the bottom of the capsule.
        let barRect = NSRect(x: rect.minX + 9, y: rect.minY + 5, width: width - 18, height: 3)
        NSColor.white.withAlphaComponent(0.22).setFill()
        NSBezierPath(roundedRect: barRect, xRadius: 1.5, yRadius: 1.5).fill()
        if reading.utilization != nil {
            let filled = NSRect(x: barRect.minX, y: barRect.minY,
                                width: max(2, barRect.width * reading.usedFraction),
                                height: barRect.height)
            numberColor.setFill()
            NSBezierPath(roundedRect: filled, xRadius: 1.5, yRadius: 1.5).fill()
        }
    }

    // MARK: - Speech bubbles

    private static let bubbleMaxWidth: CGFloat = 232
    private static let bubblePadding = NSSize(width: 11, height: 8)
    private static let bubbleTailHeight: CGFloat = 9

    private func bubbleAttributedText(_ text: String) -> NSAttributedString {
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineBreakMode = .byWordWrapping
        paragraph.lineSpacing = 1.5
        return NSAttributedString(string: text, attributes: [
            .font: NSFont.systemFont(ofSize: 11.5, weight: .medium),
            .foregroundColor: NSColor(srgbRed: 0.11, green: 0.11, blue: 0.13, alpha: 1),
            .paragraphStyle: paragraph,
        ])
    }

    private func bubbleFrame(for bubble: Bubble) -> NSRect {
        let text = bubbleAttributedText(bubble.text)
        let maxTextWidth = Self.bubbleMaxWidth - Self.bubblePadding.width * 2
        let textRect = text.boundingRect(
            with: NSSize(width: maxTextWidth, height: .greatestFiniteMagnitude),
            options: [.usesLineFragmentOrigin, .usesFontLeading]
        )
        let boxWidth = min(Self.bubbleMaxWidth, ceil(textRect.width) + Self.bubblePadding.width * 2)
        let boxHeight = ceil(textRect.height) + Self.bubblePadding.height * 2

        let anchorX = slotRect(bubble.slot).midX
        var x = anchorX - boxWidth / 2
        // Keep the bubble inside the panel so it is never clipped.
        x = max(2, min(bounds.width - boxWidth - 2, x))
        let y = sheepZoneTop + Self.bubbleTailHeight + 2
        return NSRect(x: x, y: y, width: boxWidth, height: boxHeight)
    }

    private func drawBubble(_ bubble: Bubble) {
        let box = bubbleFrame(for: bubble)
        let anchorX = min(max(box.minX + 12, slotRect(bubble.slot).midX), box.maxX - 12)

        // Fade in over the first fifth of a second, out over the last third of a
        // second, so bubbles do not pop.
        var alpha: CGFloat = 1
        if !bubble.isHover, let since = showingSince {
            let age = Date().timeIntervalSince(since)
            let fadeIn = min(1, age / 0.2)
            let fadeOut = min(1, max(0, (bubble.duration - age) / 0.35))
            alpha = CGFloat(min(fadeIn, fadeOut))
        }
        guard alpha > 0.01 else { return }

        let path = NSBezierPath(roundedRect: box, xRadius: 11, yRadius: 11)
        // Tail pointing down at the sheep.
        let tail = NSBezierPath()
        tail.move(to: NSPoint(x: anchorX - 7, y: box.minY + 1))
        tail.line(to: NSPoint(x: anchorX, y: box.minY - Self.bubbleTailHeight))
        tail.line(to: NSPoint(x: anchorX + 7, y: box.minY + 1))
        tail.close()

        NSGraphicsContext.saveGraphicsState()
        let shadow = NSShadow()
        shadow.shadowColor = NSColor.black.withAlphaComponent(0.30 * alpha)
        shadow.shadowBlurRadius = 8
        shadow.shadowOffset = NSSize(width: 0, height: -2)
        shadow.set()
        NSColor.white.withAlphaComponent(alpha).setFill()
        path.fill()
        tail.fill()
        NSGraphicsContext.restoreGraphicsState()

        // Redraw fills without the shadow so the tail seam does not show.
        NSColor.white.withAlphaComponent(alpha).setFill()
        path.fill()
        tail.fill()

        NSColor.black.withAlphaComponent(0.10 * alpha).setStroke()
        path.lineWidth = 1
        path.stroke()

        let text = bubbleAttributedText(bubble.text)
        let textBox = NSRect(x: box.minX + Self.bubblePadding.width,
                             y: box.minY + Self.bubblePadding.height,
                             width: box.width - Self.bubblePadding.width * 2,
                             height: box.height - Self.bubblePadding.height * 2)
        if alpha >= 0.99 {
            text.draw(with: textBox, options: [.usesLineFragmentOrigin, .usesFontLeading])
        } else {
            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current?.compositingOperation = .sourceOver
            let faded = NSMutableAttributedString(attributedString: text)
            faded.addAttribute(.foregroundColor,
                               value: NSColor(srgbRed: 0.11, green: 0.11, blue: 0.13, alpha: alpha),
                               range: NSRange(location: 0, length: faded.length))
            faded.draw(with: textBox, options: [.usesLineFragmentOrigin, .usesFontLeading])
            NSGraphicsContext.restoreGraphicsState()
        }
    }

    // MARK: - Mouse

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let trackingArea { removeTrackingArea(trackingArea) }
        let area = NSTrackingArea(
            rect: bounds,
            options: [.mouseMoved, .mouseEnteredAndExited, .activeAlways],
            owner: self,
            userInfo: nil
        )
        addTrackingArea(area)
        trackingArea = area
    }

    override func mouseMoved(with event: NSEvent) {
        let point = convert(event.locationInWindow, from: nil)
        let index = slot(at: point)
        guard index != hoverSlot else { return }
        hoverSlot = index
        if let index, index < readings.count {
            hoverBubble = Bubble(slot: index, text: PetSpeech.detail(readings[index]),
                                 duration: .infinity, isHover: true)
        } else {
            hoverBubble = nil
        }
        needsDisplay = true
    }

    override func mouseExited(with event: NSEvent) {
        hoverSlot = nil
        hoverBubble = nil
        needsDisplay = true
    }

    override func mouseDown(with event: NSEvent) {
        dragOrigin = NSEvent.mouseLocation
        windowOriginAtDragStart = window?.frame.origin
        didDrag = false
    }

    override func mouseDragged(with event: NSEvent) {
        guard let start = dragOrigin, let origin = windowOriginAtDragStart, let window else { return }
        let now = NSEvent.mouseLocation
        let dx = now.x - start.x
        let dy = now.y - start.y
        // A few pixels of slop so a slightly shaky click still counts as a click.
        if !didDrag, hypot(dx, dy) < 3 { return }
        didDrag = true
        window.setFrameOrigin(NSPoint(x: origin.x + dx, y: origin.y + dy))
    }

    override func mouseUp(with event: NSEvent) {
        defer {
            dragOrigin = nil
            windowOriginAtDragStart = nil
        }
        guard !didDrag else {
            onDragEnded?()
            return
        }
        let point = convert(event.locationInWindow, from: nil)
        guard let index = slot(at: point) else { return }
        if event.clickCount >= 2 {
            onDoubleClickSheep?(index)
        } else {
            onClickSheep?(index)
        }
    }

    override func rightMouseDown(with event: NSEvent) {
        onRightClick?(event)
    }

    /// Called after a drag finishes so the controller can remember the position.
    var onDragEnded: (() -> Void)?
}
