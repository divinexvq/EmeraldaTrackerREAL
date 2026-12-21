// The iPhone app has this in Platform.swift; shared views use it to size things for each device.
enum Device {
    static var isPhone: Bool { false }
}

import AppKit

extension NSImage {
    var cg: CGImage? { cgImage(forProposedRect: nil, context: nil, hints: nil) }
}
