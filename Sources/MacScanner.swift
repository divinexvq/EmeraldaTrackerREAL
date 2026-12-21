import AppKit
import CoreGraphics
import Foundation
import ImageCaptureCore
import ImageIO
import Observation
import UniformTypeIdentifiers

// ScanJet (or any scanner macOS can see) through Image Capture. Each page goes to Photo ID, where its
// cards are recognised and saved as separate pictures named after the card, like the Card Identifier.

enum ScanCrop {
    /// Median colour of a thin ring round the edge of the scan (the scanner's backing).
    private static func background(_ image: CGImage) -> CGColor {
        guard let rgb = RGBImage(image, width: min(image.width, 400), height: min(image.height, Int(Double(min(image.width, 400)) * Double(image.height) / Double(image.width)))) else {
            return CGColor(red: 1, green: 1, blue: 1, alpha: 1)
        }
        let w = rgb.width, h = rgb.height, m = max(2, min(w, h) / 100)
        var channels: [[UInt8]] = [[], [], []]
        for y in 0..<h { for x in 0..<w where y < m || y >= h - m || x < m || x >= w - m { for c in 0..<3 { channels[c].append(rgb.data[(y * w + x) * 3 + c]) } } }
        let med = channels.map { $0.sorted()[$0.count / 2] }
        return CGColor(red: CGFloat(med[0]) / 255, green: CGFloat(med[1]) / 255, blue: CGFloat(med[2]) / 255, alpha: 1)
    }

    /// The card plus an even border of scanner background, never reshaped (cardvision.crop_with_border).
    static func crop(_ image: CGImage, corners: [CGPoint], border: Double) -> CGImage? {
        let x0 = Int((corners.map(\.x).min()! - border).rounded(.down)), y0 = Int((corners.map(\.y).min()! - border).rounded(.down))
        let x1 = Int((corners.map(\.x).max()! + border).rounded(.up)), y1 = Int((corners.map(\.y).max()! + border).rounded(.up))
        let w = x1 - x0, h = y1 - y0
        guard w > 10, h > 10, let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                                  bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        ctx.setFillColor(background(image))
        ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
        // Core Graphics is y-up: place the whole scan so the crop window lands on the canvas.
        ctx.draw(image, in: CGRect(x: -x0, y: y1 - image.height, width: image.width, height: image.height))
        return ctx.makeImage()
    }

    static func write(_ image: CGImage, folder: URL, stem: String) -> String? {
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let clean = String(stem.replacingOccurrences(of: #"[/:\\\u{0}-\u{1f}]+"#, with: " ", options: .regularExpression)
            .split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(120))
        var url = folder.appendingPathComponent("\(clean.isEmpty ? "card" : clean).jpg")
        var k = 2
        while FileManager.default.fileExists(atPath: url.path) { url = folder.appendingPathComponent("\(clean) (\(k)).jpg"); k += 1 }
        guard let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(dest, image, [kCGImageDestinationLossyCompressionQuality: 0.92] as CFDictionary)
        return CGImageDestinationFinalize(dest) ? url.path : nil
    }

    static func save(_ image: CGImage, corners: [CGPoint], border: Double, folder: URL, stem: String) -> String? {
        guard let cropped = crop(image, corners: corners, border: border) else { return nil }
        return write(cropped, folder: folder, stem: stem)
    }
}

@MainActor
@Observable
final class ScannerStore: NSObject, ICDeviceBrowserDelegate, ICScannerDeviceDelegate {
    static let shared = ScannerStore()

    enum Sides: String, CaseIterable, Identifiable {
        case fronts, alternate, detect
        var id: String { rawValue }
        var title: String {
            switch self {
            case .fronts: "Fronts only"
            case .alternate: "Fronts and backs (front page, then back page)"
            case .detect: "Fronts and backs (work out which pages are backs)"
            }
        }
    }

    private(set) var scanners: [ICScannerDevice] = []
    var selectedName = UserDefaults.standard.string(forKey: "Emeralda.scanner.name") ?? "" { didSet { UserDefaults.standard.set(selectedName, forKey: "Emeralda.scanner.name") } }
    var dpi = UserDefaults.standard.object(forKey: "Emeralda.scanner.dpi") as? Int ?? 300 { didSet { UserDefaults.standard.set(dpi, forKey: "Emeralda.scanner.dpi") } }
    var sides = Sides(rawValue: UserDefaults.standard.string(forKey: "Emeralda.scanner.sides") ?? "") ?? .fronts { didSet { UserDefaults.standard.set(sides.rawValue, forKey: "Emeralda.scanner.sides") } }
    var borderMM = UserDefaults.standard.object(forKey: "Emeralda.scanner.border") as? Double ?? 3 { didSet { UserDefaults.standard.set(borderMM, forKey: "Emeralda.scanner.border") } }
    var useFeeder = UserDefaults.standard.object(forKey: "Emeralda.scanner.feeder") as? Bool ?? true { didSet { UserDefaults.standard.set(useFeeder, forKey: "Emeralda.scanner.feeder") } }
    var folder: URL = UserDefaults.standard.url(forKey: "Emeralda.scanner.folder")
        ?? FileManager.default.urls(for: .picturesDirectory, in: .userDomainMask)[0].appendingPathComponent("Card scans", isDirectory: true) {
        didSet { UserDefaults.standard.set(folder, forKey: "Emeralda.scanner.folder") }
    }
    private(set) var scanning = false
    private(set) var message = ""
    private(set) var nextNumber = 1
    private var pages = 0

    @ObservationIgnored private var browser: ICDeviceBrowser?
    @ObservationIgnored private var active: ICScannerDevice?

    func takeNumber() -> Int { defer { nextNumber += 1 }; return nextNumber }

    func browse() {
        guard browser == nil else { return }
        let b = ICDeviceBrowser()
        b.delegate = self
        b.browsedDeviceTypeMask = ICDeviceTypeMask(rawValue: ICDeviceTypeMask.scanner.rawValue | ICDeviceLocationTypeMask.local.rawValue | ICDeviceLocationTypeMask.shared.rawValue | ICDeviceLocationTypeMask.bonjour.rawValue)!
        browser = b
        b.start()
        message = "Looking for scanners…"
    }

    var selected: ICScannerDevice? { scanners.first { $0.name == selectedName } ?? scanners.first }

    func scan() {
        guard let device = selected else { message = "No scanner found. Check the scanner is on and shows in System Settings → Printers & Scanners."; return }
        active = device
        device.delegate = self
        scanning = true
        pages = 0
        message = "Opening \(device.name ?? "the scanner")…"
        if device.hasOpenSession { configureAndScan(device) } else { device.requestOpenSession() }
    }

    func stop() {
        active?.cancelScan()
        scanning = false
        message = "Stopped."
    }

    private func configureAndScan(_ device: ICScannerDevice) {
        let wanted: ICScannerFunctionalUnitType = useFeeder && device.availableFunctionalUnitTypes.contains(NSNumber(value: ICScannerFunctionalUnitType.documentFeeder.rawValue)) ? .documentFeeder : .flatbed
        if device.selectedFunctionalUnit.type != wanted {
            device.requestSelect(wanted)
            return // continues in didSelect
        }
        let unit = device.selectedFunctionalUnit
        unit.resolution = unit.supportedResolutions.integerGreaterThanOrEqualTo(dpi) ?? dpi
        unit.pixelDataType = .RGB
        unit.bitDepth = .depth8Bits
        if let feeder = unit as? ICScannerFunctionalUnitDocumentFeeder {
            feeder.documentType = .typeA4
        } else {
            unit.scanArea = NSRect(origin: .zero, size: unit.physicalSize)
        }
        device.transferMode = .fileBased
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("Emeralda scans", isDirectory: true)
        try? FileManager.default.createDirectory(at: temp, withIntermediateDirectories: true)
        device.downloadsDirectory = temp
        device.documentName = "Scan \(Int(Date().timeIntervalSince1970))"
        device.documentUTI = UTType.jpeg.identifier
        message = "Scanning…"
        device.requestScan()
    }

    private func side(forPage n: Int) -> ScanPhoto.ScanPage.Side {
        switch sides {
        case .fronts: .front
        case .alternate: n % 2 == 1 ? .front : .back
        case .detect: .detect
        }
    }

    // MARK: ICDeviceBrowserDelegate

    nonisolated func deviceBrowser(_ browser: ICDeviceBrowser, didAdd device: ICDevice, moreComing: Bool) {
        MainActor.assumeIsolated {
            if let scanner = device as? ICScannerDevice, !scanners.contains(scanner) { scanners.append(scanner) }
            message = scanners.isEmpty ? "No scanner found yet." : ""
        }
    }

    nonisolated func deviceBrowser(_ browser: ICDeviceBrowser, didRemove device: ICDevice, moreGoing: Bool) {
        MainActor.assumeIsolated { scanners.removeAll { $0 == device } }
    }

    // MARK: ICDeviceDelegate / ICScannerDeviceDelegate

    nonisolated func device(_ device: ICDevice, didCloseSessionWithError error: Error?) {}
    nonisolated func didRemove(_ device: ICDevice) {}

    nonisolated func device(_ device: ICDevice, didOpenSessionWithError error: Error?) {
        MainActor.assumeIsolated {
            guard let scanner = device as? ICScannerDevice else { return }
            if let error { scanning = false; message = "Couldn’t open the scanner: \(error.localizedDescription)"; return }
            configureAndScan(scanner)
        }
    }

    nonisolated func scannerDevice(_ scanner: ICScannerDevice, didSelect functionalUnit: ICScannerFunctionalUnit, error: Error?) {
        MainActor.assumeIsolated {
            guard scanning else { return }
            if let error { scanning = false; message = "The scanner refused that setting: \(error.localizedDescription)"; return }
            configureAndScan(scanner)
        }
    }

    nonisolated func scannerDevice(_ scanner: ICScannerDevice, didScanTo url: URL) {
        MainActor.assumeIsolated {
            pages += 1
            let page = ScanPhoto.ScanPage(folder: folder, borderMM: borderMM, dpi: Double(dpi), side: side(forPage: pages))
            CardScanStore.shared.add([url], scan: page)
            message = "Scanned \(pages) \(pages == 1 ? "page" : "pages")…"
        }
    }

    nonisolated func scannerDevice(_ scanner: ICScannerDevice, didCompleteScanWithError error: Error?) {
        MainActor.assumeIsolated {
            scanning = false
            if let error { message = pages > 0 ? "\(error.localizedDescription) (\(pages) pages were scanned before this.)" : error.localizedDescription }
            else { message = "Scanned \(pages) \(pages == 1 ? "page" : "pages")." }
        }
    }
}
