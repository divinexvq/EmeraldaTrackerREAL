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
        .defaultSize(width: 1500, height: 860)
        .commands {
            CommandGroup(replacing: .newItem) {}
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
