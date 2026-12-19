import SwiftUI

@main
struct PokemonTrackerApp: App {
    @State private var library: Library
    @State private var session: Session
    @State private var currency: CurrencyStore

    init() {
        let library = Library()
        _library = State(initialValue: library)
        _session = State(initialValue: Session())
        _currency = State(initialValue: CurrencyStore.shared)
        if let flag = CommandLine.arguments.firstIndex(of: "--import-ebay-cookies"),
           CommandLine.arguments.indices.contains(CommandLine.arguments.index(after: flag)) {
            let path = CommandLine.arguments[CommandLine.arguments.index(after: flag)]
            Task { @MainActor in
                let text = (try? String(contentsOfFile: path, encoding: .utf8)) ?? ""
                let saved = await SessionCookies.shared.saveEbay(text)
                let names = Set(await BrowserCookies.installedNames(domainContains: "ebay"))
                let missing = ["ebay", "nonsession", "ebaysid"].filter { !names.contains($0) }
                if saved && missing.isEmpty {
                    print("EBAY_COOKIES_SAVED \(SessionCookies.shared.ebayStatus)")
                } else {
                    print("EBAY_COOKIES_FAIL missing=\(missing.joined(separator: ","))")
                }
                exit(saved && missing.isEmpty ? 0 : 1)
            }
        }
        if let flag = CommandLine.arguments.firstIndex(of: "--translate-names") {
            // Each argument is a printed name, optionally with "@year" for the copyright year.
            for argument in CommandLine.arguments[CommandLine.arguments.index(after: flag)...] {
                let parts = argument.split(separator: "@", maxSplits: 1).map(String.init)
                let year = parts.count > 1 ? Int(parts[1]) : nil
                print("\(argument) → \(PokemonNames.english(fromPrinted: parts[0], copyrightYear: year) ?? "?")")
            }
            exit(0)
        }
        if let flag = CommandLine.arguments.firstIndex(of: "--find-cards") {
            let paths = Array(CommandLine.arguments[CommandLine.arguments.index(after: flag)...])
            Task { @MainActor in
                exit(await PhotoIDCommand.find(paths: paths))
            }
        }
        if let flag = CommandLine.arguments.firstIndex(of: "--photo-memory") {
            _ = flag
            Task { @MainActor in
                exit(PhotoIDCommand.memoryCheck())
            }
        }
        if let flag = CommandLine.arguments.firstIndex(of: "--identify-photo") {
            let paths = Array(CommandLine.arguments[CommandLine.arguments.index(after: flag)...])
            Task { @MainActor in
                exit(await PhotoIDCommand.run(paths: paths))
            }
        }
        if CommandLine.arguments.contains("--card-identifier-check") {
            Task { @MainActor in
                exit(await CardIdentifier.check())
            }
        }
        if CommandLine.arguments.contains("--phone-photo-check") {
            Task { @MainActor in
                exit(await PhonePhotoServer.check())
            }
        }
        if CommandLine.arguments.contains("--self-check") {
            Task { @MainActor in
                let code = await SelfCheck.run(library: library)
                exit(code)
            }
        }
    }

    var body: some Scene {
        WindowGroup("Pokémon Tracker") {
            RootView()
                .environment(library)
                .environment(session)
                .environment(currency)
                .frame(minWidth: 1280, minHeight: 700)
        }
        .defaultSize(width: 1500, height: 900)
        .windowStyle(.hiddenTitleBar)
        .commands {
            CommandGroup(replacing: .newItem) {}
            ImportFromDevicesCommands()
            CommandMenu("Go") {
                ForEach(Array(AppSection.allCases.enumerated()), id: \.element.id) { index, section in
                    Button(section.title) {
                        SoundFX.shared.play(.select)
                        withAnimation(Motion.snappy) { session.section = section }
                    }
                    .keyboardShortcut(KeyEquivalent(Character(String(index + 1))), modifiers: .command)
                }
                Divider()
                Button("Search Cards") {
                    withAnimation(Motion.snappy) { session.section = .research }
                    session.focusSearchToken += 1
                }
                .keyboardShortcut("f", modifiers: .command)
                Button(SoundFX.shared.enabled ? "Turn Sounds Off" : "Turn Sounds On") {
                    SoundFX.shared.setEnabled(!SoundFX.shared.enabled)
                }
                .keyboardShortcut("m", modifiers: [.command, .shift])
            }
            CommandMenu("Library") {
                Button("Refresh Market Prices") {
                    Task { await session.refreshAll(using: library) }
                }
                .keyboardShortcut("r", modifiers: .command)
                .disabled(session.isRefreshing || library.lots.isEmpty)
            }
        }

        Settings {
            SettingsView(libraryPath: library.fileURL.path)
                .environment(currency)
        }
    }
}
