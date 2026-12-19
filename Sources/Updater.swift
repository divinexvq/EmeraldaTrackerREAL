import AppKit
import Foundation
import Observation
import SwiftUI

/// Keeps the app up to date from the repo's GitHub releases. Every build GitHub makes is
/// published as a release "build-N"; when N is newer than this copy, the app downloads it
/// in the background and offers a one-click restart that swaps the app in place.
@MainActor
@Observable
final class Updater {
    static let shared = Updater()

    enum State: Equatable {
        case idle
        case checking
        case downloading(build: Int)
        case ready(build: Int, notes: String)
        case installing
        case upToDate
        case failed(String)
    }

    private(set) var state: State = .idle
    private(set) var lastChecked: Date?
    private(set) var installError: String?

    @ObservationIgnored private var stagedApp: URL?
    @ObservationIgnored private var timer: Timer?
    private let repo = "divinexvq/EmeraldaTrackerREAL"

    var currentBuild: Int {
        Int(Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "") ?? 0
    }

    var readyBuild: Int? {
        if case .ready(let build, _) = state { return build }
        return nil
    }

    private init() {}

    /// Checks now, then every three hours while the app is open.
    func start() {
        guard !CommandLine.arguments.contains(where: { $0.hasPrefix("--") }) else { return }
        Task { await check(userInitiated: false) }
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: 3 * 3600, repeats: true) { _ in
            Task { @MainActor in await Updater.shared.check(userInitiated: false) }
        }
    }

    func check(userInitiated: Bool) async {
        switch state {
        case .checking, .downloading, .installing: return
        case .ready: if !userInitiated { return }
        default: break
        }
        state = .checking
        lastChecked = .now
        do {
            guard let release = try await latestRelease() else {
                state = .upToDate
                return
            }
            guard release.build > currentBuild else {
                state = .upToDate
                if userInitiated { SoundFX.shared.play(.success) }
                return
            }
            state = .downloading(build: release.build)
            let app = try await download(release.zip)
            stagedApp = app
            state = .ready(build: release.build, notes: release.notes)
            SoundFX.shared.play(.notify)
        } catch {
            state = .failed(error.localizedDescription)
            if userInitiated { SoundFX.shared.play(.error) }
        }
    }

    /// Replaces this app with the downloaded one and opens it again.
    func installAndRelaunch() {
        guard let staged = stagedApp, FileManager.default.fileExists(atPath: staged.path) else {
            installError = ("The downloaded update is gone. Use Check for Updates to fetch it again.")
            return
        }
        let target = Bundle.main.bundleURL
        if target.path.contains("/AppTranslocation/") {
            installError = ("macOS is running this copy from a temporary location, so it can’t replace itself. Drag PokemonTracker into Applications, open it from there, then update.")
            return
        }
        let parent = target.deletingLastPathComponent()
        guard FileManager.default.isWritableFile(atPath: parent.path) else {
            installError = ("Can’t write to \(parent.path). Move the app to Applications and try again.")
            return
        }
        installError = nil
        state = .installing
        let log = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Logs/PokemonTracker-update.log")
        let pid = ProcessInfo.processInfo.processIdentifier
        let script = """
        exec >>"\(log.path)" 2>&1
        echo "--- $(date) updating \(target.path)"
        i=0
        while kill -0 \(pid) 2>/dev/null && [ $i -lt 100 ]; do sleep 0.2; i=$((i+1)); done
        kill -9 \(pid) 2>/dev/null
        rm -rf "\(target.path).old"
        if mv "\(target.path)" "\(target.path).old" && mv "\(staged.path)" "\(target.path)"; then
            rm -rf "\(target.path).old"
            xattr -dr com.apple.quarantine "\(target.path)"
            echo "installed"
        else
            echo "install failed, keeping the old copy"
            [ -d "\(target.path)" ] || mv "\(target.path).old" "\(target.path)"
        fi
        open "\(target.path)"
        """
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/nohup")
        process.arguments = ["/bin/sh", "-c", script]
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        do {
            try process.run()
        } catch {
            installError = ("Couldn’t start the installer: \(error.localizedDescription)")
            return
        }
        // Close any open sheets first; a sheet can stop the app from quitting.
        for window in NSApp.windows {
            if let sheet = window.attachedSheet { window.endSheet(sheet) }
        }
        NSApp.terminate(nil)
        // If something still refuses to quit, leave anyway so the installer can finish.
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
            exit(0)
        }
    }

    // MARK: GitHub

    private struct Release {
        var build: Int
        var zip: URL
        var notes: String
    }

    private struct ReleaseJSON: Decodable {
        struct Asset: Decodable {
            var name: String
            var browserDownloadURL: String
            enum CodingKeys: String, CodingKey {
                case name
                case browserDownloadURL = "browser_download_url"
            }
        }
        var tagName: String
        var body: String?
        var assets: [Asset]
        enum CodingKeys: String, CodingKey {
            case tagName = "tag_name"
            case body, assets
        }
    }

    private func latestRelease() async throws -> Release? {
        var request = URLRequest(url: URL(string: "https://api.github.com/repos/\(repo)/releases/latest")!)
        request.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        request.setValue("EmeraldaTracker", forHTTPHeaderField: "User-Agent")
        request.cachePolicy = .reloadIgnoringLocalCacheData
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? -1
        if status == 404 { return nil }
        guard (200..<300).contains(status) else { throw UpdateError.server(status) }
        let json = try JSONDecoder().decode(ReleaseJSON.self, from: data)
        guard json.tagName.hasPrefix("build-"), let build = Int(json.tagName.dropFirst("build-".count)),
              let asset = json.assets.first(where: { $0.name.hasSuffix(".zip") }),
              let url = URL(string: asset.browserDownloadURL) else { return nil }
        return Release(build: build, zip: url, notes: json.body ?? "")
    }

    private func download(_ url: URL) async throws -> URL {
        let (file, response) = try await URLSession.shared.download(from: url)
        let status = (response as? HTTPURLResponse)?.statusCode ?? -1
        guard (200..<300).contains(status) else { throw UpdateError.server(status) }
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("EmeraldaUpdate-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let zip = folder.appendingPathComponent("update.zip")
        try FileManager.default.moveItem(at: file, to: zip)
        let unzip = Process()
        unzip.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
        unzip.arguments = ["-x", "-k", zip.path, folder.path]
        try unzip.run()
        await Task.detached { unzip.waitUntilExit() }.value
        guard unzip.terminationStatus == 0 else { throw UpdateError.unzip }
        let app = folder.appendingPathComponent("PokemonTracker.app")
        guard FileManager.default.fileExists(atPath: app.appendingPathComponent("Contents/MacOS/PokemonTracker").path) else {
            throw UpdateError.unzip
        }
        return app
    }

    enum UpdateError: LocalizedError {
        case server(Int)
        case unzip

        var errorDescription: String? {
            switch self {
            case .server(let status): "GitHub answered \(status)."
            case .unzip: "The update download was damaged."
            }
        }
    }
}

/// Sidebar card that appears when a new build is downloaded and ready.
struct UpdateReadyPill: View {
    @State private var updater = Updater.shared
    @State private var glow = false

    var body: some View {
        if let build = updater.readyBuild {
            Button {
                SoundFX.shared.play(.press)
                updater.installAndRelaunch()
            } label: {
                HStack(spacing: 9) {
                    Image(systemName: "arrow.down.circle.fill")
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(Theme.ink)
                    VStack(alignment: .leading, spacing: 1) {
                        Text("Update ready")
                            .font(.system(size: 12, weight: .bold))
                        Text("Build \(build) · click to restart")
                            .font(.system(size: 10.5, weight: .medium))
                            .opacity(0.8)
                    }
                    .foregroundStyle(Theme.ink)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 8)
                .background(Theme.accentGradient, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .shadow(color: Theme.gold.opacity(glow ? 0.55 : 0.15), radius: glow ? 14 : 6)
            }
            .buttonStyle(TapButtonStyle(sound: nil))
            .help(updaterHelp)
            .transition(.scale.combined(with: .opacity))
            .onAppear {
                withAnimation(.easeInOut(duration: 1.4).repeatForever(autoreverses: true)) { glow = true }
            }
            if let problem = updater.installError {
                Text(problem)
                    .font(.system(size: 11))
                    .foregroundStyle(.orange)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 4)
            }
        } else if updater.state == .installing {
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text("Installing update…")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(Theme.muted)
            }
            .padding(.horizontal, 10)
        }
    }

    private var updaterHelp: String {
        if case .ready(_, let notes) = updater.state, !notes.isEmpty { return notes }
        return "Restart into the new version"
    }
}

/// "Check for Updates…" in the app menu.
struct UpdateCommands: Commands {
    var body: some Commands {
        CommandGroup(after: .appInfo) {
            Button("Check for Updates…") {
                Task { @MainActor in
                    await Updater.shared.check(userInitiated: true)
                    UpdateCommands.report()
                }
            }
        }
    }

    @MainActor
    static func report() {
        let updater = Updater.shared
        let alert = NSAlert()
        switch updater.state {
        case .ready(let build, _):
            alert.messageText = "Build \(build) is ready"
            alert.informativeText = "Restart now to switch to it. You’re on build \(updater.currentBuild)."
            alert.addButton(withTitle: "Restart Now")
            alert.addButton(withTitle: "Later")
            if alert.runModal() == .alertFirstButtonReturn { updater.installAndRelaunch() }
            return
        case .upToDate:
            alert.messageText = "You’re up to date"
            alert.informativeText = "Build \(updater.currentBuild) is the newest."
        case .failed(let message):
            alert.messageText = "Couldn’t check for updates"
            alert.informativeText = message
        default:
            return
        }
        alert.runModal()
    }
}
