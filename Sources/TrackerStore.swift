import Foundation

/// Collection data lives in iCloud Drive when that folder is available, so a phone
/// on the same Apple ID can open the same files. Webhook keys stay in Application Support.
enum TrackerStore {
    static let folderName = "PokemonTracker"
    private static let synced = ["library.json", "photo-examples.json", "photo-examples.f16", "card-webhook.json"]

    /// Folder for library.json and remembered photos. Self-check still uses POKEMON_TRACKER_LIBRARY.
    static func dataDirectory() -> URL {
        let fileManager = FileManager.default
        if let override = ProcessInfo.processInfo.environment["POKEMON_TRACKER_LIBRARY"], !override.isEmpty {
            let directory = URL(fileURLWithPath: override).deletingLastPathComponent()
            try? fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
            return directory
        }
        if let icloud = iCloudDirectory() {
            migrate(from: localDirectory(), to: icloud)
            return icloud
        }
        return localDirectory()
    }

    /// Webhook, tunnel binary, and callback file. Not synced.
    static func localDirectory() -> URL {
        let fileManager = FileManager.default
        let base = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? fileManager.temporaryDirectory
        let directory = base.appendingPathComponent(folderName, isDirectory: true)
        try? fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
        return directory
    }

    static func libraryURL() -> URL {
        dataDirectory().appendingPathComponent("library.json")
    }

    /// iCloud Drive → PokemonTracker, the same folder the Files app shows on iPhone.
    static func iCloudDirectory() -> URL? {
        let fileManager = FileManager.default
        let drive = fileManager.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Mobile Documents/com~apple~CloudDocs", isDirectory: true)
        var isDirectory: ObjCBool = false
        guard fileManager.fileExists(atPath: drive.path, isDirectory: &isDirectory), isDirectory.boolValue else {
            return nil
        }
        let directory = drive.appendingPathComponent(folderName, isDirectory: true)
        do {
            try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
        } catch {
            return nil
        }
        let marker = directory.appendingPathComponent(".emeralda-shared")
        if !fileManager.fileExists(atPath: marker.path) {
            try? Data("iCloud Drive/PokemonTracker".utf8).write(to: marker)
        }
        let webhook = directory.appendingPathComponent("card-webhook.json")
        let localWebhook = localDirectory().appendingPathComponent("card-webhook.json")
        if !fileManager.fileExists(atPath: webhook.path), fileManager.fileExists(atPath: localWebhook.path) {
            try? fileManager.copyItem(at: localWebhook, to: webhook)
        }
        return directory
    }

    private static func migrate(from source: URL, to destination: URL) {
        let fileManager = FileManager.default
        for name in synced {
            let to = destination.appendingPathComponent(name)
            let from = source.appendingPathComponent(name)
            guard !fileManager.fileExists(atPath: to.path), fileManager.fileExists(atPath: from.path) else { continue }
            try? fileManager.copyItem(at: from, to: to)
        }
        for name in synced {
            let file = destination.appendingPathComponent(name)
            guard fileManager.fileExists(atPath: file.path) else { continue }
            try? fileManager.startDownloadingUbiquitousItem(at: file)
        }
    }
}
