import AppKit
import SwiftUI

struct SidebarView: View {
    @Environment(Library.self) private var library
    @Environment(Session.self) private var session

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            BrandLogo()
                .padding(.horizontal, 4)
                .padding(.top, 4)

            VStack(spacing: 4) {
                ForEach(AppSection.allCases) { section in
                    Button {
                        session.section = section
                    } label: {
                        HStack(spacing: 10) {
                            Image(systemName: section.symbol)
                                .frame(width: 18)
                            Text(section.title)
                            Spacer()
                        }
                        .font(.system(size: 13, weight: session.section == section ? .semibold : .medium))
                        .foregroundStyle(session.section == section ? Color.white : Theme.muted)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 8)
                        .background(session.section == section ? Theme.surface2 : Color.clear)
                        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                    }
                    .buttonStyle(.plain)
                }
            }

            Spacer()

            VStack(alignment: .leading, spacing: 8) {
                Button {
                    if let ended = library.endShow() {
                        session.selectedShowID = ended.id
                        session.section = .shows
                        let review = ShowMath.combined(library.sales.filter { $0.showID == ended.id })
                        session.showBanner("Ended \(ended.name). Sold \(Money.usd(review.revenue)), made \(Money.signedUSD(review.profit)).")
                    } else {
                        session.section = .shows
                        session.startShowSheet = true
                    }
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: library.activeShow == nil ? "play.fill" : "stop.fill")
                        Text(library.activeShow.map { "End \($0.name)" } ?? "Start session")
                            .lineLimit(1)
                        Spacer(minLength: 0)
                    }
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(library.activeShow == nil ? Theme.text : Theme.gold)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 8)
                }
                .buttonStyle(.plain)

                Button {
                    session.openBundle()
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "square.stack.3d.up")
                        Text(session.bundleOpen ? "Bundle open" : "Add bundle")
                        Spacer(minLength: 0)
                    }
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(Theme.text)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 8)
                }
                .buttonStyle(.plain)

                Button {
                    Task { await session.refreshAll(using: library) }
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "arrow.clockwise")
                        Text(session.isRefreshing ? (session.refreshLabel ?? "Refreshing…") : "Refresh prices")
                            .lineLimit(1)
                        Spacer(minLength: 0)
                    }
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(library.lots.isEmpty ? Theme.faint : Theme.text)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 8)
                }
                .buttonStyle(.plain)
                .disabled(session.isRefreshing || library.lots.isEmpty)

                SettingsLink {
                    HStack(spacing: 8) {
                        Image(systemName: "gearshape")
                        Text("Settings")
                        Spacer()
                    }
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(Theme.muted)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 8)
                }
                .buttonStyle(.plain)

                HStack {
                    Text("Currency")
                    Spacer()
                    Picker("Currency", selection: Binding(
                        get: { CurrencyStore.shared.code },
                        set: { CurrencyStore.shared.code = $0 }
                    )) {
                        ForEach(CurrencyStore.choices) { choice in
                            Text(choice.code).tag(choice.code)
                        }
                    }
                    .labelsHidden()
                    .frame(width: 78)
                }
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(Theme.muted)
                .padding(.horizontal, 10)
                if let warning = CurrencyStore.shared.warning {
                    Text(warning)
                        .font(.system(size: 10))
                        .foregroundStyle(Theme.faint)
                        .padding(.horizontal, 10)
                        .fixedSize(horizontal: false, vertical: true)
                }

                Text("TCGPlayer market prices")
                    .font(.system(size: 11))
                    .foregroundStyle(Theme.faint)
                    .padding(.horizontal, 10)
            }
        }
        .padding(12)
        .frame(width: 256, alignment: .topLeading)
        .frame(maxHeight: .infinity, alignment: .top)
        .background(Theme.sidebar)
        .clipped()
    }
}

private struct BrandLogo: View {
    var body: some View {
        if let image = Self.image {
            Image(nsImage: image)
                .resizable()
                .interpolation(.high)
                .aspectRatio(contentMode: .fit)
                .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
                .accessibilityLabel("Emeralda Emporium")
        }
    }

    private static let image: NSImage? = {
        guard let url = Bundle.main.url(forResource: "EmeraldaEmporium", withExtension: "png") else { return nil }
        return NSImage(contentsOf: url)
    }()
}
