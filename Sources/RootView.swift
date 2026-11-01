import SwiftUI

struct RootView: View {
    @Environment(Library.self) private var library
    @Environment(Session.self) private var session

    var body: some View {
        @Bindable var session = session
        ZStack(alignment: .trailing) {
            HStack(spacing: 0) {
                SidebarView()
                Rectangle().fill(Theme.line).frame(width: 1)
                if showsTradeColumn {
                    TradeColumn()
                        .frame(width: 440)
                    Rectangle().fill(Theme.line).frame(width: 1)
                }
                ZStack(alignment: .topLeading) {
                    section
                    if let banner = session.banner {
                        BannerBar(banner: banner)
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                .clipped()
                if session.bundleOpen && session.section == .research && !session.tradeOpen {
                    Rectangle().fill(Theme.line).frame(width: 1)
                    BundleColumn()
                        .frame(width: 440)
                } else if showsDockedInspector {
                    Rectangle().fill(Theme.line).frame(width: 1)
                    InspectorView()
                        .frame(width: 680)
                }
            }
            if showsInventoryPreview {
                InspectorView(floating: true)
                    .frame(width: 680)
                    .frame(maxHeight: .infinity)
                    .background(
                LinearGradient(
                            colors: [Theme.sidebar, Theme.sidebar.opacity(0.8)],
                            startPoint: .leading,
                            endPoint: .trailing
                        )
                    )
                    .overlay(alignment: .leading) {
                        Rectangle().fill(Theme.line).frame(width: 1)
                    }
                    .contentShape(Rectangle())
            }
        }
        .background(Theme.bg)
        .preferredColorScheme(.dark)
        .sheet(item: $session.addRequest) { request in
            AddLotSheet(
                request: request,
                initialCollectionID: library.defaultCollectionID(preferring: session.collectionFilter)
            )
        }
        .sheet(item: $session.sellRequest) { request in
            if let lot = library.lots.first(where: { $0.id == request.lotID }) {
                SellSheet(
                    lot: lot,
                    asking: ListPrice.storedUSD(
                        listPriceUSD: lot.listPrice,
                        marketUSD: PortfolioMath.unitMarket(lot, quote: session.price(for: lot)),
                        markupPercent: ListSettings.shared.markupPercent
                    )
                )
            }
        }
        .sheet(item: $session.removeRequest) { request in
            if let lot = library.lots.first(where: { $0.id == request.lotID }) {
                RemoveSheet(lot: lot)
            }
        }
        .sheet(isPresented: $session.startShowSheet) {
            StartShowSheet()
        }
        .task {
            guard !CommandLine.arguments.contains("--self-check") else { return }
            await CurrencyStore.shared.refresh()
        }
        .task {
            guard !CommandLine.arguments.contains(where: { $0.hasPrefix("--") }) else { return }
            await CardIdentifier.shared.maintain()
        }
        .onAppear {
            library.quoteFor = { lot in
                session.price(for: lot)
            }
            library.captureSnapshot()
            if let loadError = library.loadError {
                session.showBanner(loadError, error: true)
            }
        }
        .onChange(of: library.saveError) { _, message in
            if let message {
                session.showBanner(message, error: true)
            }
        }
    }

    @ViewBuilder
    private var section: some View {
        switch session.section {
        case .portfolio:
            PortfolioView()
        case .inventory:
            InventoryView()
        case .sold:
            SalesView()
        case .research:
            ResearchView()
        case .shows:
            ShowsView()
        case .photo:
            PhotoIDView()
        }
    }

    private var showsTradeColumn: Bool {
        session.tradeOpen && (session.section == .inventory || session.section == .research)
    }

    private var showsInventoryPreview: Bool {
        guard !showsTradeColumn else { return false }
        return session.section == .inventory && session.selectedLotID.flatMap { id in library.lots.first { $0.id == id } } != nil
    }

    private var showsDockedInspector: Bool {
        guard !showsTradeColumn else { return false }
        switch session.section {
        case .sold:
            return session.selectedSaleID.flatMap { id in library.sales.first { $0.id == id } } != nil
        case .research:
            return session.selectedCard != nil
        case .portfolio, .inventory, .shows, .photo:
            return false
        }
    }
}
