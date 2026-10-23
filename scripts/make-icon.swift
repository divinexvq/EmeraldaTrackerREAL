import AppKit
import Foundation

let destination = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "icon.png"
let size = CGFloat(1024)
let image = NSImage(size: NSSize(width: size, height: size))
image.lockFocus()

NSColor(calibratedRed: 0.055, green: 0.058, blue: 0.068, alpha: 1).setFill()
NSBezierPath(rect: NSRect(x: 0, y: 0, width: size, height: size)).fill()

let card = NSRect(x: 212, y: 150, width: 600, height: 724)
let cardPath = NSBezierPath(roundedRect: card, xRadius: 76, yRadius: 76)
NSColor(calibratedRed: 0.93, green: 0.76, blue: 0.34, alpha: 1).setFill()
cardPath.fill()

let inner = NSInsetRect(card, 58, 70)
let innerPath = NSBezierPath(roundedRect: inner, xRadius: 40, yRadius: 40)
NSColor(calibratedRed: 0.07, green: 0.075, blue: 0.09, alpha: 1).setFill()
innerPath.fill()

let paragraph = NSMutableParagraphStyle()
paragraph.alignment = .center
let attributes: [NSAttributedString.Key: Any] = [
    .font: NSFont.systemFont(ofSize: 300, weight: .bold),
    .foregroundColor: NSColor(calibratedRed: 0.93, green: 0.76, blue: 0.34, alpha: 1),
    .paragraphStyle: paragraph
]
let text = "P" as NSString
text.draw(in: NSRect(x: inner.minX, y: inner.midY - 130, width: inner.width, height: 320), withAttributes: attributes)
image.unlockFocus()

guard
    let tiff = image.tiffRepresentation,
    let rep = NSBitmapImageRep(data: tiff),
    let png = rep.representation(using: .png, properties: [:])
else {
    fputs("Could not draw the app icon\n", stderr)
    exit(1)
}

do {
    try png.write(to: URL(fileURLWithPath: destination))
} catch {
    fputs("Could not write the app icon: \(error)\n", stderr)
    exit(1)
}
