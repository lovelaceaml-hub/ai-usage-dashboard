import AppKit

/// Drawing for one winged sheep.
///
/// Everything here is a pure function of (mood, animation phase, brand colour),
/// so the sprite can be redrawn 15 times a second without consulting any state.
/// The sheep is authored inside a fixed 100 x 84 box and scaled to whatever
/// rectangle the caller hands it, which keeps the proportions stable if the
/// panel size ever changes.
enum PetSprite {

    /// How the sheep feels, derived from how much headroom the provider has left.
    /// Ordered best to worst so `<` comparisons read naturally.
    enum Mood: Int, Comparable {
        /// Plenty left: flying high, wings beating, wide awake.
        case happy = 0
        /// Past the halfway mark: still airborne, calmer.
        case content = 1
        /// Running low: flying low and slow, eyes half shut.
        case tired = 2
        /// Limit reached (or nearly): landed, wings folded, fast asleep.
        case spent = 3
        /// No usable number: the collector is down, or the window expired.
        /// Drawn faded with a question mark rather than a cheerful zero.
        case unknown = 4

        static func < (a: Mood, b: Mood) -> Bool { a.rawValue < b.rawValue }

        /// Mood from remaining headroom (100 - utilization). nil means no data.
        static func forRemaining(_ remaining: Double?) -> Mood {
            guard let remaining else { return .unknown }
            if remaining <= 1 { return .spent }
            if remaining <= 20 { return .tired }
            if remaining <= 50 { return .content }
            return .happy
        }
    }

    // MARK: - Palette
    //
    // The sheep floats over an unknown wallpaper, so its colours are fixed
    // rather than appearance-derived: a cream fleece with a dark face reads on
    // both a white document and a dark desktop picture.

    private static let fleece = NSColor(srgbRed: 0.99, green: 0.98, blue: 0.96, alpha: 1)
    private static let fleeceShade = NSColor(srgbRed: 0.80, green: 0.79, blue: 0.83, alpha: 1)
    private static let skin = NSColor(srgbRed: 0.24, green: 0.23, blue: 0.28, alpha: 1)
    private static let skinLight = NSColor(srgbRed: 0.35, green: 0.34, blue: 0.40, alpha: 1)
    private static let wing = NSColor(srgbRed: 0.89, green: 0.93, blue: 1.00, alpha: 1)
    private static let wingShade = NSColor(srgbRed: 0.70, green: 0.77, blue: 0.91, alpha: 1)
    private static let wingLine = NSColor(srgbRed: 0.44, green: 0.53, blue: 0.75, alpha: 1)

    /// The authoring box. All coordinates below are in this space.
    static let designSize = CGSize(width: 104, height: 102)

    // MARK: - Entry point

    /// Draws one sheep to fill `rect`.
    ///
    /// - Parameters:
    ///   - phase: seconds since the animation started. Drives wing flap and bob.
    ///   - brand: the provider's accent colour, worn as a collar and name tag.
    ///   - letter: the provider initial shown on the collar tag ("C", "X", "A").
    static func draw(in rect: NSRect, mood: Mood, phase: CGFloat, brand: NSColor, letter: String) {
        guard rect.width > 0, rect.height > 0 else { return }

        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }

        // Map the 100 x 84 design box onto the caller's rectangle.
        let scale = min(rect.width / designSize.width, rect.height / designSize.height)
        let drawnWidth = designSize.width * scale
        let drawnHeight = designSize.height * scale
        let originX = rect.minX + (rect.width - drawnWidth) / 2
        let originY = rect.minY + (rect.height - drawnHeight) / 2

        let placement = NSAffineTransform()
        placement.translateX(by: originX, yBy: originY)
        placement.scaleX(by: scale, yBy: scale)
        placement.concat()

        // A spent sheep has landed; everyone else hovers with a slow bob.
        let bobAmplitude: CGFloat
        switch mood {
        case .happy: bobAmplitude = 3.2
        case .content: bobAmplitude = 2.4
        case .tired: bobAmplitude = 1.4
        case .spent, .unknown: bobAmplitude = 0.6
        }
        let bobSpeed: CGFloat = mood == .spent ? 0.8 : 1.6
        let bob = sin(phase * bobSpeed) * bobAmplitude
        let altitude: CGFloat = mood == .spent ? 0 : (mood == .tired ? 5 : 10)

        // A sheep with no data is a faint outline of itself.
        if mood == .unknown {
            NSGraphicsContext.current?.compositingOperation = .sourceOver
        }
        let bodyAlpha: CGFloat = mood == .unknown ? 0.38 : 1.0

        let lift = NSAffineTransform()
        lift.translateX(by: 0, yBy: bob + altitude)
        lift.concat()

        drawShadow(mood: mood, altitude: altitude + bob, alpha: bodyAlpha)

        // Wing beat: fast and wide when fresh, folded when spent.
        let flap = wingAngle(mood: mood, phase: phase)
        drawWing(angle: flap, isFar: true, alpha: bodyAlpha)
        drawBody(alpha: bodyAlpha)
        drawLegs(mood: mood, alpha: bodyAlpha)
        drawHead(mood: mood, phase: phase, alpha: bodyAlpha)
        drawCollar(brand: brand, letter: letter, alpha: bodyAlpha)
        drawWing(angle: flap, isFar: false, alpha: bodyAlpha)

        if mood == .spent { drawSleepMarks(phase: phase) }
        if mood == .unknown { drawQuestionMark() }
    }

    // MARK: - Pieces

    /// Wing rotation in degrees. Positive lifts the wing tip upward.
    private static func wingAngle(mood: Mood, phase: CGFloat) -> CGFloat {
        switch mood {
        case .happy: return sin(phase * 6.0) * 26 + 6
        case .content: return sin(phase * 4.2) * 18 + 2
        case .tired: return sin(phase * 2.2) * 10 - 6
        case .spent: return -34            // folded down against the body
        case .unknown: return sin(phase * 1.4) * 5 - 10
        }
    }

    /// A soft ellipse on the ground so a flying sheep reads as airborne.
    private static func drawShadow(mood: Mood, altitude: CGFloat, alpha: CGFloat) {
        let spread = max(0.45, 1.0 - altitude / 40)
        let width = 46 * spread
        let rect = NSRect(x: 50 - width / 2, y: 2 - altitude, width: width, height: 8 * spread)
        NSColor.black.withAlphaComponent(0.16 * spread * alpha).setFill()
        NSBezierPath(ovalIn: rect).fill()
    }

    /// The fleece: one ellipse plus a ring of bumps, filled as a single union so
    /// no internal seams show. Depth comes from a shaded copy offset downward
    /// rather than from an outline, which would draw every internal arc.
    private static func drawBody(alpha: CGFloat) {
        let path = fleecePath()

        NSGraphicsContext.saveGraphicsState()
        let down = NSAffineTransform()
        down.translateX(by: 0, yBy: -1.6)
        down.concat()
        fleeceShade.withAlphaComponent(alpha).setFill()
        path.fill()
        NSGraphicsContext.restoreGraphicsState()

        fleece.withAlphaComponent(alpha).setFill()
        path.fill()

        // A hint of shading along the underside keeps it from looking flat.
        NSGraphicsContext.saveGraphicsState()
        path.addClip()
        fleeceShade.withAlphaComponent(0.35 * alpha).setFill()
        NSBezierPath(ovalIn: NSRect(x: 14, y: 24, width: 56, height: 14)).fill()
        NSGraphicsContext.restoreGraphicsState()
    }

    private static func fleecePath() -> NSBezierPath {
        let path = NSBezierPath()
        path.windingRule = .nonZero
        path.appendOval(in: NSRect(x: 16, y: 30, width: 52, height: 34))
        // Bumps around the outline, clockwise from the top left.
        let bumps: [(CGFloat, CGFloat, CGFloat)] = [
            (24, 58, 11), (36, 63, 12), (50, 64, 12), (62, 59, 11),
            (66, 46, 11), (60, 34, 10), (46, 31, 11), (32, 33, 10), (20, 44, 11),
        ]
        for (x, y, r) in bumps {
            path.appendOval(in: NSRect(x: x - r, y: y - r, width: r * 2, height: r * 2))
        }
        return path
    }

    /// Four dangling legs when airborne; tucked stubs when the sheep has landed.
    private static func drawLegs(mood: Mood, alpha: CGFloat) {
        skin.withAlphaComponent(alpha).setFill()
        let landed = (mood == .spent)
        let length: CGFloat = landed ? 5 : 10
        let tops: [CGFloat] = [31, 39, 49, 57]
        for (index, x) in tops.enumerated() {
            let stagger: CGFloat = landed ? 0 : (index % 2 == 0 ? 1.5 : 0)
            let top: CGFloat = 33
            let rect = NSRect(x: x, y: top - length - stagger, width: 3.6, height: length + 3)
            NSBezierPath(roundedRect: rect, xRadius: 1.8, yRadius: 1.8).fill()
        }
        // Hooves: a slightly darker cap so the legs end somewhere.
        NSColor.black.withAlphaComponent(0.45 * alpha).setFill()
        for (index, x) in tops.enumerated() {
            let stagger: CGFloat = landed ? 0 : (index % 2 == 0 ? 1.5 : 0)
            let rect = NSRect(x: x - 0.4, y: 33 - length - stagger, width: 4.4, height: 3)
            NSBezierPath(roundedRect: rect, xRadius: 1.5, yRadius: 1.5).fill()
        }
    }

    /// Head, ears, forelock, eyes and mouth. The eyes carry most of the mood.
    private static func drawHead(mood: Mood, phase: CGFloat, alpha: CGFloat) {
        // Ears first so they sit behind the face.
        skinLight.withAlphaComponent(alpha).setFill()
        for (x, y, angle) in [(CGFloat(58), CGFloat(56), CGFloat(28)), (CGFloat(84), CGFloat(56), CGFloat(-28))] {
            NSGraphicsContext.saveGraphicsState()
            let t = NSAffineTransform()
            t.translateX(by: x, yBy: y)
            t.rotate(byDegrees: angle)
            t.concat()
            NSBezierPath(ovalIn: NSRect(x: -8, y: -4, width: 16, height: 8)).fill()
            NSGraphicsContext.restoreGraphicsState()
        }

        // Face.
        skin.withAlphaComponent(alpha).setFill()
        NSBezierPath(ovalIn: NSRect(x: 58, y: 38, width: 26, height: 24)).fill()

        // Forelock: a tuft of fleece over the brow, which is what sells "sheep".
        fleece.withAlphaComponent(alpha).setFill()
        let tuft = NSBezierPath()
        tuft.appendOval(in: NSRect(x: 60, y: 54, width: 13, height: 12))
        tuft.appendOval(in: NSRect(x: 69, y: 56, width: 13, height: 12))
        tuft.appendOval(in: NSRect(x: 65, y: 58, width: 12, height: 11))
        tuft.fill()

        drawEyes(mood: mood, phase: phase, alpha: alpha)

        // Muzzle.
        skinLight.withAlphaComponent(alpha).setFill()
        NSBezierPath(ovalIn: NSRect(x: 65, y: 39, width: 12, height: 8)).fill()

        // Mouth: a small smile, a flat line when tired, nothing when asleep.
        if mood != .spent {
            let mouth = NSBezierPath()
            mouth.lineWidth = 1.2
            mouth.lineCapStyle = .round
            if mood <= .content {
                mouth.appendArc(withCenter: NSPoint(x: 71, y: 45), radius: 3.2,
                                startAngle: 210, endAngle: 330, clockwise: true)
            } else {
                mouth.move(to: NSPoint(x: 68.5, y: 42.6))
                mouth.line(to: NSPoint(x: 73.5, y: 42.6))
            }
            NSColor.black.withAlphaComponent(0.55 * alpha).setStroke()
            mouth.stroke()
        }
    }

    private static func drawEyes(mood: Mood, phase: CGFloat, alpha: CGFloat) {
        let centers = [NSPoint(x: 65.5, y: 50), NSPoint(x: 76.5, y: 50)]

        // Asleep: two closed arcs, no whites at all.
        if mood == .spent {
            NSColor.black.withAlphaComponent(0.7 * alpha).setStroke()
            for c in centers {
                let lid = NSBezierPath()
                lid.lineWidth = 1.4
                lid.lineCapStyle = .round
                lid.appendArc(withCenter: c, radius: 3.2, startAngle: 200, endAngle: 340, clockwise: true)
                lid.stroke()
            }
            return
        }

        // A slow blink keeps an awake sheep from looking like a statue.
        let blinking = mood != .unknown && sin(phase * 0.9) > 0.985

        for c in centers {
            let eyeRect = NSRect(x: c.x - 3.4, y: c.y - 3.4, width: 6.8, height: 6.8)
            NSColor.white.withAlphaComponent(alpha).setFill()
            NSBezierPath(ovalIn: eyeRect).fill()

            if !blinking {
                NSColor.black.withAlphaComponent(0.85 * alpha).setFill()
                NSBezierPath(ovalIn: NSRect(x: c.x - 1.7, y: c.y - 2.0, width: 3.4, height: 3.6)).fill()
                NSColor.white.withAlphaComponent(0.9 * alpha).setFill()
                NSBezierPath(ovalIn: NSRect(x: c.x - 0.2, y: c.y + 0.2, width: 1.5, height: 1.5)).fill()
            }

            // Tired: a heavy lid covering the top half of each eye.
            if mood == .tired || blinking {
                skin.withAlphaComponent(alpha).setFill()
                let lidHeight: CGFloat = blinking ? 6.8 : 3.6
                NSBezierPath(ovalIn: NSRect(x: c.x - 3.6, y: c.y + 3.4 - lidHeight,
                                            width: 7.2, height: lidHeight)).fill()
            }
        }
    }

    /// The provider's colour, worn as a collar with an initialled tag. This is
    /// what tells three otherwise identical sheep apart at a glance.
    private static func drawCollar(brand: NSColor, letter: String, alpha: CGFloat) {
        let band = NSBezierPath()
        band.lineWidth = 4.0
        band.lineCapStyle = .round
        band.appendArc(withCenter: NSPoint(x: 71, y: 45), radius: 13.0,
                       startAngle: 218, endAngle: 292, clockwise: false)
        brand.withAlphaComponent(alpha).setStroke()
        band.stroke()

        let tagCenter = NSPoint(x: 68.0, y: 30.5)
        let tag = NSRect(x: tagCenter.x - 7, y: tagCenter.y - 7, width: 14, height: 14)
        brand.withAlphaComponent(alpha).setFill()
        NSBezierPath(ovalIn: tag).fill()
        NSColor.white.withAlphaComponent(0.9 * alpha).setStroke()
        let ring = NSBezierPath(ovalIn: tag.insetBy(dx: 1.4, dy: 1.4))
        ring.lineWidth = 1
        ring.stroke()

        let attrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: 9, weight: .bold),
            .foregroundColor: NSColor.white.withAlphaComponent(alpha),
        ]
        let text = NSAttributedString(string: letter, attributes: attrs)
        let size = text.size()
        text.draw(at: NSPoint(x: tagCenter.x - size.width / 2, y: tagCenter.y - size.height / 2))
    }

    /// One wing, built as a fan of four overlapping feathers rather than a
    /// single blade, because a blade at this size just reads as a leaf. The far wing
    /// is drawn behind the fleece in a cooler tint and lags the near one, which
    /// is what gives the pair depth. Both pivot from the same shoulder point.
    private static func drawWing(angle: CGFloat, isFar: Bool, alpha: CGFloat) {
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }

        let pivot = NSPoint(x: 41, y: 55)
        let t = NSAffineTransform()
        t.translateX(by: pivot.x, yBy: pivot.y)
        t.rotate(byDegrees: isFar ? angle - 20 : angle)
        if isFar {
            t.translateX(by: -5, yBy: -9)
            t.scaleX(by: 0.84, yBy: 0.84)
        }
        t.concat()

        let fill = (isFar ? wingShade : wing).withAlphaComponent(alpha)
        let stroke = wingLine.withAlphaComponent((isFar ? 0.55 : 0.9) * alpha)

        // Back feather first so the fan layers front-over-back.
        for feather in featherLayout {
            NSGraphicsContext.saveGraphicsState()
            let ft = NSAffineTransform()
            ft.rotate(byDegrees: feather.angle)
            ft.concat()

            let rect = NSRect(x: 1, y: -feather.width / 2,
                              width: feather.length, height: feather.width)
            let path = NSBezierPath(roundedRect: rect,
                                    xRadius: feather.width / 2,
                                    yRadius: feather.width / 2)
            fill.setFill()
            path.fill()
            stroke.setStroke()
            path.lineWidth = isFar ? 0.9 : 1.2
            path.stroke()
            NSGraphicsContext.restoreGraphicsState()
        }
    }

    /// The feather fan, back to front. Angles are measured counter-clockwise
    /// from the sheep's nose, so these sweep up and back over the shoulder.
    private static let featherLayout: [(angle: CGFloat, length: CGFloat, width: CGFloat)] = [
        (angle: 168, length: 27, width: 10),
        (angle: 148, length: 32, width: 11),
        (angle: 128, length: 33, width: 11.5),
        (angle: 108, length: 28, width: 10.5),
    ]

    /// Three "z"s drifting up from a sleeping sheep, staggered so they rise in
    /// sequence rather than as a block.
    private static func drawSleepMarks(phase: CGFloat) {
        for index in 0..<3 {
            let offset = CGFloat(index) * 0.9
            let cycle = (phase * 0.55 + offset).truncatingRemainder(dividingBy: 2.7) / 2.7
            let alpha = sin(cycle * .pi)
            guard alpha > 0.03 else { continue }
            let size = 8 + CGFloat(index) * 1.5
            let attrs: [NSAttributedString.Key: Any] = [
                .font: NSFont.systemFont(ofSize: size, weight: .semibold),
                .foregroundColor: NSColor.white.withAlphaComponent(alpha),
                .strokeColor: NSColor.black.withAlphaComponent(alpha * 0.5),
                .strokeWidth: -3.0,
            ]
            let text = NSAttributedString(string: "z", attributes: attrs)
            text.draw(at: NSPoint(x: 84 + cycle * 5, y: 58 + cycle * 18))
        }
    }

    /// Shown instead of a number when the collector has nothing usable, so
    /// "I don't know" never looks like "you have plenty left".
    private static func drawQuestionMark() {
        let attrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: 17, weight: .bold),
            .foregroundColor: NSColor.white.withAlphaComponent(0.92),
            .strokeColor: NSColor.black.withAlphaComponent(0.55),
            .strokeWidth: -3.0,
        ]
        NSAttributedString(string: "?", attributes: attrs).draw(at: NSPoint(x: 84, y: 60))
    }
}
