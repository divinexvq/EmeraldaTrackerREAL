import AppKit
import AVFoundation
import CoreImage
import ImageIO
import SwiftUI
import UniformTypeIdentifiers

// Live camera on the Mac (built-in camera, a webcam or an iPhone through Continuity Camera), with the
// card outline drawn as it's found, and the scanner panel.

/// The newest camera frame, written on the camera queue and read when capturing.
final class FrameBox: @unchecked Sendable {
    var latest: CGImage?
    var lastCheck = Date.distantPast
}

@MainActor
@Observable
final class CardCamera: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
    let session = AVCaptureSession()
    private(set) var devices: [AVCaptureDevice] = []
    private(set) var outline: [CGPoint]? // normalised 0…1, top-left origin
    private(set) var steady = 0
    private(set) var error: String?
    private(set) var taken = 0
    var auto = UserDefaults.standard.bool(forKey: "Emeralda.cameraAuto") { didSet { UserDefaults.standard.set(auto, forKey: "Emeralda.cameraAuto") } }
    var deviceID = UserDefaults.standard.string(forKey: "Emeralda.camera") ?? "" { didSet { UserDefaults.standard.set(deviceID, forKey: "Emeralda.camera"); configure() } }

    @ObservationIgnored private let queue = DispatchQueue(label: "camera")
    private let frames = FrameBox()
    @ObservationIgnored private var armed = true
    @ObservationIgnored private let context = CIContext()

    func start() async {
        let granted = await AVCaptureDevice.requestAccess(for: .video)
        guard granted else { error = "Camera access is off. Allow Emeralda Tracker in System Settings → Privacy & Security → Camera."; return }
        devices = AVCaptureDevice.DiscoverySession(deviceTypes: [.builtInWideAngleCamera, .external, .continuityCamera], mediaType: .video, position: .unspecified).devices
        configure()
    }

    func stop() { queue.async { [session] in session.stopRunning() } }

    private func configure() {
        guard let device = devices.first(where: { $0.uniqueID == deviceID }) ?? devices.first else { error = "No camera found."; return }
        session.beginConfiguration()
        session.inputs.forEach { session.removeInput($0) }
        session.outputs.forEach { session.removeOutput($0) }
        session.sessionPreset = .high
        if let input = try? AVCaptureDeviceInput(device: device), session.canAddInput(input) { session.addInput(input) }
        let output = AVCaptureVideoDataOutput()
        output.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]
        output.alwaysDiscardsLateVideoFrames = true
        output.setSampleBufferDelegate(self, queue: queue)
        if session.canAddOutput(output) { session.addOutput(output) }
        session.commitConfiguration()
        error = nil
        queue.async { [session] in if !session.isRunning { session.startRunning() } }
    }

    nonisolated func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard let buffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        let image = CIImage(cvPixelBuffer: buffer)
        guard let cg = CIContext().createCGImage(image, from: image.extent) else { return }
        frames.latest = cg
        guard Date().timeIntervalSince(frames.lastCheck) > 0.3 else { return }
        frames.lastCheck = Date()
        let quads = CardRecognizer.findCards(in: cg, maximum: 3, minimumSize: 0.15)
        let best = CardRecognizer.group(quads).first?.first
        let w = CGFloat(cg.width), h = CGFloat(cg.height)
        let normalised = best?.map { CGPoint(x: $0.x / w, y: $0.y / h) }
        Task { @MainActor in self.track(normalised) }
    }

    private func track(_ quad: [CGPoint]?) {
        if let quad {
            let moved = outline.map { old in zip(old, quad).map { hypot($0.x - $1.x, $0.y - $1.y) }.max() ?? 1 } ?? 1
            steady = moved < 0.015 ? steady + 1 : 0
            outline = quad
            if auto, armed, steady >= 3 { armed = false; capture() }
        } else {
            outline = nil
            steady = 0
            armed = true
        }
    }

    func capture() {
        guard let image = frames.latest else { return }
        let url = CardScanStore.tempFolder.appendingPathComponent("Camera \(Date().formatted(.dateTime.hour().minute().second())) \(taken + 1).jpg")
        guard let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else { return }
        CGImageDestinationAddImage(dest, image, [kCGImageDestinationLossyCompressionQuality: 0.92] as CFDictionary)
        guard CGImageDestinationFinalize(dest) else { return }
        CardScanStore.shared.add([url])
        taken += 1
        SoundFX.shared.play(.pop)
    }
}

private struct CameraPreview: NSViewRepresentable {
    let session: AVCaptureSession

    func makeNSView(context: Context) -> NSView {
        let view = NSView()
        let layer = AVCaptureVideoPreviewLayer(session: session)
        layer.videoGravity = .resizeAspect
        view.layer = layer
        view.wantsLayer = true
        return view
    }

    func updateNSView(_ nsView: NSView, context: Context) {}
}

struct CameraCaptureSheet: View {
    var onClose: () -> Void
    @State private var camera = CardCamera()

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text("Camera").font(.system(size: 18, weight: .semibold, design: .rounded)).foregroundStyle(Theme.text)
                Spacer()
                if camera.devices.count > 1 {
                    Picker("", selection: $camera.deviceID) {
                        ForEach(camera.devices, id: \.uniqueID) { Text($0.localizedName).tag($0.uniqueID) }
                    }
                    .labelsHidden().fixedSize()
                }
            }
            if let error = camera.error {
                Text(error).font(.system(size: 13)).foregroundStyle(Theme.down)
            } else {
                GeometryReader { geo in
                    ZStack {
                        Color.black
                        CameraPreview(session: camera.session)
                        if let quad = camera.outline {
                            // The preview keeps the camera's aspect ratio inside the frame (16:9 here).
                            let size = fitted(geo.size)
                            let ox = (geo.size.width - size.width) / 2, oy = (geo.size.height - size.height) / 2
                            Path { p in
                                for (i, pt) in quad.enumerated() {
                                    let q = CGPoint(x: ox + pt.x * size.width, y: oy + pt.y * size.height)
                                    if i == 0 { p.move(to: q) } else { p.addLine(to: q) }
                                }
                                p.closeSubpath()
                            }
                            .stroke(camera.steady >= 3 ? Theme.up : Theme.premium, lineWidth: 3)
                        }
                    }
                }
                .aspectRatio(16 / 9, contentMode: .fit)
                .clipShape(RoundedRectangle(cornerRadius: 12))
            }
            Text("Hold one card flat on a plain, darker surface. The outline turns green when it’s steady. With auto capture on, each new card is taken as soon as it’s steady — swap cards and keep going. An iPhone nearby can be used as the camera (Continuity Camera).")
                .font(.system(size: 12)).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
            HStack {
                Toggle("Auto capture", isOn: $camera.auto)
                if camera.taken > 0 { Text("\(camera.taken) taken").foregroundStyle(Theme.faint) }
                Spacer()
                Button("Done") { camera.stop(); onClose() }.buttonStyle(QuietButtonStyle())
                Button { camera.capture() } label: { Label("Capture", systemImage: "camera") }
                    .buttonStyle(GoldButtonStyle(enabled: camera.error == nil))
                    .keyboardShortcut(.space, modifiers: [])
            }
            .font(.system(size: 13))
        }
        .padding(22)
        .frame(width: 720)
        .background(ScreenBackground())
        .task { await camera.start() }
        .onDisappear { camera.stop() }
    }

    private func fitted(_ box: CGSize) -> CGSize {
        let aspect: CGFloat = 16 / 9
        return box.width / box.height > aspect ? CGSize(width: box.height * aspect, height: box.height) : CGSize(width: box.width, height: box.width / aspect)
    }
}

struct ScannerSheet: View {
    var onClose: () -> Void
    @State private var scanner = ScannerStore.shared

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Scanner").font(.system(size: 18, weight: .semibold, design: .rounded)).foregroundStyle(Theme.text)
            Text("Scans every sheet in the feeder (or the glass) through macOS. Each card on a page is recognised, cut out with a \(Int(scanner.borderMM)) mm border and saved under its name, ready to be eBay listing photos.")
                .font(.system(size: 12)).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
            Picker("Scanner", selection: $scanner.selectedName) {
                if scanner.scanners.isEmpty { Text("None found yet").tag(scanner.selectedName) }
                ForEach(scanner.scanners, id: \.self) { Text($0.name ?? "Scanner").tag($0.name ?? "") }
            }
            Picker("Resolution", selection: $scanner.dpi) { Text("200 dpi").tag(200); Text("300 dpi").tag(300); Text("600 dpi").tag(600) }
            Picker("Sides", selection: $scanner.sides) { ForEach(ScannerStore.Sides.allCases) { Text($0.title).tag($0) } }
            Toggle("Use the document feeder", isOn: $scanner.useFeeder)
            Picker("Border around each card", selection: $scanner.borderMM) { ForEach([0.0, 1, 2, 3, 5, 8], id: \.self) { Text("\(Int($0)) mm").tag($0) } }
            HStack {
                Text("Save scans in").foregroundStyle(Theme.muted)
                Text(scanner.folder.path).lineLimit(1).truncationMode(.middle).foregroundStyle(Theme.faint)
                Spacer()
                Button("Change…") {
                    let panel = NSOpenPanel()
                    panel.canChooseDirectories = true
                    panel.canChooseFiles = false
                    panel.canCreateDirectories = true
                    if panel.runModal() == .OK, let url = panel.url { scanner.folder = url }
                }
                Button("Open") {
                    try? FileManager.default.createDirectory(at: scanner.folder, withIntermediateDirectories: true)
                    NSWorkspace.shared.open(scanner.folder)
                }
            }
            if !scanner.message.isEmpty { Text(scanner.message).font(.system(size: 12)).foregroundStyle(Theme.muted) }
            Eyebrow(text: "Next card number \(String(format: "%03d", scanner.nextNumber))")
            HStack {
                Spacer()
                Button("Close", action: onClose).buttonStyle(QuietButtonStyle())
                if scanner.scanning {
                    Button { scanner.stop() } label: { Label("Stop", systemImage: "stop.fill") }.buttonStyle(QuietButtonStyle())
                } else {
                    Button { scanner.scan() } label: { Label("Scan", systemImage: "scanner") }
                        .buttonStyle(GoldButtonStyle(enabled: !scanner.scanners.isEmpty))
                        .disabled(scanner.scanners.isEmpty)
                }
            }
        }
        .font(.system(size: 13))
        .foregroundStyle(Theme.text)
        .padding(22)
        .frame(width: 520)
        .background(ScreenBackground())
        .onAppear { scanner.browse() }
    }
}
