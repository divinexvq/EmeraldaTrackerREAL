import AppKit
import SwiftUI

struct SidebarView: View {
    @Environment(Library.self) private var library
    @Environment(Session.self) private var session
    @Namespace private var selection
    @State private var sound = SoundFX.shared
    @State private var hovered: AppSection?

    var body: some View {
        let totals = PortfolioMath.totals(lots: library.lots, sales: library.sales, quote: session.price(for:))
        VStack(alignment: .leading, spacing: 16) {
            brand
                .padding(.top, 4)

            summary(totals)

            VStack(spacing: 3) {
                ForEach(Array(AppSection.allCases.enumerated()), id: \.element.id) { index, section in
                    navItem(section, shortcut: index + 1)
                }
            }

            Spacer(minLength: 8)

            UpdateReadyPill()

            if let show = library.activeShow {
                LiveShowPill(name: show.name)
                    .transition(.scale.combined(with: .opacity))
            }

            VStack(alignment: .leading, spacing: 2) {
                actionRow(
                    symbol: library.activeShow == nil ? "play.fill" : "stop.fill",
                    title: library.activeShow.map { "End \($0.name)" } ?? "Start show session",
                    tint: library.activeShow == nil ? Theme.text : Theme.premium
                ) {
                    if let ended = library.endShow() {
                        session.selectedShowID = ended.id
                        session.section = .shows
                        let review = ShowMath.combined(library.sales.filter { $0.showID == ended.id })
                        session.showBanner("Ended \(ended.name). Sold \(Money.usd(review.revenue)), made \(Money.signedUSD(review.profit)).", sound: .success)
                    } else {
                        session.section = .shows
                        session.startShowSheet = true
                    }
                }
                actionRow(symbol: "square.stack.3d.up", title: session.bundleOpen ? "Bundle open" : "Add bundle") {
                    SoundFX.shared.play(.whoosh)
                    session.openBundle()
                }
                actionRow(
                    symbol: "arrow.clockwise",
                    title: session.isRefreshing ? (session.refreshLabel ?? "Refreshing…") : "Refresh prices",
                    tint: library.lots.isEmpty ? Theme.faint : Theme.text,
                    spinning: session.isRefreshing
                ) {
                    Task { await session.refreshAll(using: library) }
                }
                .disabled(session.isRefreshing || library.lots.isEmpty)
            }

            footer
        }
        .padding(.horizontal, 12)
        .padding(.bottom, 12)
        .frame(width: 248, alignment: .topLeading)
        .frame(maxHeight: .infinity, alignment: .top)
        .background(
            ZStack {
                Theme.sidebar
                LinearGradient(colors: [Theme.gold.opacity(0.07), .clear], startPoint: .top, endPoint: .center)
            }
            .ignoresSafeArea()
        )
        .animation(Motion.snappy, value: library.activeShow?.id)
    }

    private var brand: some View {
        HStack(spacing: 10) {
            BrandLogo()
                .frame(width: 40, height: 40)
                .shadow(color: Theme.gold.opacity(0.35), radius: 10)
            VStack(alignment: .leading, spacing: 1) {
                Text("Emeralda")
                    .font(.system(size: 16, weight: .heavy, design: .rounded))
                    .foregroundStyle(Theme.accentGradient)
                Text("Emporium Tracker")
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(Theme.faint)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 6)
    }

    private func summary(_ totals: PortfolioTotals) -> some View {
        let calendar = Calendar.current
        let previous = library.snapshots
            .filter { !calendar.isDateInToday($0.date) }
            .max { $0.date < $1.date }
        let change = previous.map { totals.marketValue - $0.marketValue }
        let ratio = previous.flatMap { $0.marketValue > 0.009 ? (totals.marketValue - $0.marketValue) / $0.marketValue : nil }
        return Button {
            SoundFX.shared.play(.select)
            withAnimation(Motion.snappy) { session.section = .portfolio }
        } label: {
            VStack(alignment: .leading, spacing: 4) {
                Text("COLLECTION VALUE")
                    .font(.system(size: 9.5, weight: .bold))
                    .tracking(1.1)
                    .foregroundStyle(Theme.faint)
                RollingMoney(value: totals.marketValue, size: 22, weight: .bold)
                if let change {
                    HStack(spacing: 4) {
                        Image(systemName: change >= 0 ? "arrowtriangle.up.fill" : "arrowtriangle.down.fill")
                            .font(.system(size: 7))
                        Text(Money.signedUSD(change))
                        if let ratio { Text("(\(Money.signedPercent(ratio)))") }
                        Text("since last update")
                            .foregroundStyle(Theme.faint)
                    }
                    .font(.system(size: 10.5, weight: .semibold, design: .rounded))
                    .foregroundStyle(Theme.tone(change))
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
                } else {
                    Text("\(totals.units) cards")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(Theme.faint)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(12)
            .background(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .fill(LinearGradient(colors: [Theme.surface2, Theme.surface], startPoint: .topLeading, endPoint: .bottomTrailing))
            )
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(Theme.lineStrong, lineWidth: 1)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(TapButtonStyle(sound: nil))
        .hoverLift(scale: 1.015, lift: 1)
    }

    private func navItem(_ section: AppSection, shortcut: Int) -> some View {
        let selected = session.section == section
        let isHovered = hovered == section
        return Button {
            guard !selected else { return }
            SoundFX.shared.play(.select)
            withAnimation(Motion.snappy) { session.section = section }
        } label: {
            HStack(spacing: 10) {
                Image(systemName: section.symbol)
                    .font(.system(size: 13, weight: .semibold))
                    .frame(width: 20)
                    .foregroundStyle(selected ? AnyShapeStyle(Theme.accentGradient) : AnyShapeStyle(isHovered ? Theme.text : Theme.muted))
                    .symbolEffect(.bounce, value: selected)
                Text(section.title)
                    .font(.system(size: 13, weight: selected ? .semibold : .medium))
                    .foregroundStyle(selected ? Theme.text : (isHovered ? Theme.text : Theme.muted))
                Spacer()
                badge(for: section)
                Text("⌘\(shortcut)")
                    .font(.system(size: 10, weight: .medium, design: .rounded))
                    .foregroundStyle(Theme.faint)
                    .opacity(isHovered || selected ? 1 : 0)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .background {
                if selected {
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(Theme.goldDim)
                        .overlay(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .strokeBorder(Theme.gold.opacity(0.25), lineWidth: 1)
                        )
                        .overlay(alignment: .leading) {
                            Capsule()
                                .fill(Theme.accentGradient)
                                .frame(width: 3, height: 16)
                                .offset(x: -1)
                        }
                        .matchedGeometryEffect(id: "selection", in: selection)
                } else if isHovered {
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(Color.white.opacity(0.04))
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { inside in
            withAnimation(Motion.quick) { hovered = inside ? section : (hovered == section ? nil : hovered) }
        }
    }

    @ViewBuilder
    private func badge(for section: AppSection) -> some View {
        switch section {
        case .inventory where !library.lots.isEmpty:
            Text("\(library.lots.reduce(0) { $0 + $1.quantity })")
                .font(.system(size: 10, weight: .bold, design: .rounded))
                .foregroundStyle(Theme.muted)
                .padding(.horizontal, 6)
                .padding(.vertical, 1)
                .background(Color.white.opacity(0.07), in: Capsule())
                .contentTransition(.numericText())
        case .shows where library.activeShow != nil:
            Circle().fill(Theme.down).frame(width: 7, height: 7)
        default:
            EmptyView()
        }
    }

    private func actionRow(symbol: String, title: String, tint: Color = Theme.text, spinning: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 9) {
                Image(systemName: symbol)
                    .font(.system(size: 12, weight: .semibold))
                    .frame(width: 18)
                    .rotationEffect(.degrees(spinning ? 360 : 0))
                    .animation(spinning ? .linear(duration: 1).repeatForever(autoreverses: false) : .default, value: spinning)
                Text(title)
                    .lineLimit(1)
                Spacer(minLength: 0)
            }
            .font(.system(size: 12, weight: .medium))
            .foregroundStyle(tint)
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .contentShape(Rectangle())
        }
        .buttonStyle(TapButtonStyle())
        .hoverHighlight(radius: 9)
    }

    private var footer: some View {
        HStack(spacing: 8) {
            Button {
                sound.setEnabled(!sound.enabled)
            } label: {
                Image(systemName: sound.enabled ? "speaker.wave.2.fill" : "speaker.slash.fill")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(sound.enabled ? Theme.gold : Theme.faint)
                    .frame(width: 30, height: 28)
                    .background(Color.white.opacity(0.05), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .contentTransition(.symbolEffect(.replace))
            }
            .buttonStyle(TapButtonStyle(sound: nil))
            .help(sound.enabled ? "Turn sounds off" : "Turn sounds on")

            Picker("Currency", selection: Binding(
                get: { CurrencyStore.shared.code },
                set: { CurrencyStore.shared.code = $0; SoundFX.shared.play(.toggle) }
            )) {
                ForEach(CurrencyStore.choices) { choice in
                    Text(choice.code).tag(choice.code)
                }
            }
            .labelsHidden()
            .frame(width: 78)
            .help(CurrencyStore.shared.warning ?? "Show amounts in another currency")

            Spacer(minLength: 0)

            SettingsLink {
                Image(systemName: "gearshape.fill")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(Theme.muted)
                    .frame(width: 30, height: 28)
                    .background(Color.white.opacity(0.05), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            }
            .buttonStyle(TapButtonStyle())
            .help("Settings")
        }
        .padding(.top, 4)
    }
}

private struct LiveShowPill: View {
    var name: String
    @State private var pulse = false

    var body: some View {
        HStack(spacing: 8) {
            ZStack {
                Circle().fill(Theme.down.opacity(0.35)).frame(width: 14, height: 14).scaleEffect(pulse ? 1.5 : 0.8).opacity(pulse ? 0 : 1)
                Circle().fill(Theme.down).frame(width: 7, height: 7)
            }
            Text("LIVE")
                .font(.system(size: 10, weight: .heavy, design: .rounded))
                .foregroundStyle(Theme.down)
            Text(name)
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(Theme.text)
                .lineLimit(1)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .background(Theme.down.opacity(0.1), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Theme.down.opacity(0.3), lineWidth: 1))
        .onAppear {
            withAnimation(.easeOut(duration: 1.3).repeatForever(autoreverses: false)) { pulse = true }
        }
    }
}

private struct BrandLogo: View {
    var body: some View {
        if let image = Self.image {
            Image(nsImage: image)
                .resizable()
                .interpolation(.high)
                .aspectRatio(contentMode: .fill)
                .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).strokeBorder(Color.white.opacity(0.15), lineWidth: 1))
                .accessibilityLabel("Emeralda Emporium")
        } else {
            RoundedRectangle(cornerRadius: 11, style: .continuous)
                .fill(Theme.accentGradient)
                .overlay(Text("E").font(.system(size: 20, weight: .heavy, design: .rounded)).foregroundStyle(Theme.ink))
        }
    }

    private static let image: NSImage? = {
        guard let url = Bundle.main.url(forResource: "EmeraldaEmporium", withExtension: "png") else { return nil }
        return NSImage(contentsOf: url)
    }()
}
