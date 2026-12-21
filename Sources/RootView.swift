import SwiftUI

struct RootView: View {
    @Environment(Library.self) private var library
    @Environment(Session.self) private var session

    @State private var labelStore = LabelStore.shared

    var body: some View {
        @Bindable var session = session
        @Bindable var labels = labelStore
        ZStack(alignment: .trailing) {
            HStack(spacing: 0) {
                SidebarView()
                Rectangle().fill(Theme.line).frame(width: 1)
                if showsTradeColumn {
                    TradeColumn()
                        .frame(width: 440)
                    Rectangle().fill(Theme.line).frame(width: 1)
                }
                ZStack(alignment: .top) {
                    section
                        .id(session.section)
                        .transition(.asymmetric(
                            insertion: .opacity.combined(with: .offset(y: 10)).combined(with: .scale(scale: 0.995, anchor: .top)),
                            removal: .opacity
                        ))
                    if let banner = session.banner {
                        BannerBar(banner: banner)
                            .id(banner.text)
                            .transition(.move(edge: .top).combined(with: .opacity).combined(with: .scale(scale: 0.9, anchor: .top)))
                            .zIndex(20)
                            .onTapGesture { withAnimation(Motion.snappy) { session.banner = nil } }
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                .clipped()
                .animation(Motion.smooth, value: session.section)
                .animation(Motion.bouncy, value: session.banner)
                if session.bundleOpen && session.section == .research && !session.tradeOpen {
                    Rectangle().fill(Theme.line).frame(width: 1)
                    BundleColumn()
                        .frame(width: 440)
                        .transition(.move(edge: .trailing).combined(with: .opacity))
                } else if showsDockedInspector {
                    Rectangle().fill(Theme.line).frame(width: 1)
                    InspectorView()
                        .frame(width: inspectorWidth)
                        .transition(.move(edge: .trailing).combined(with: .opacity))
                }
            }
            .animation(Motion.smooth, value: showsDockedInspector)
            .animation(Motion.smooth, value: session.bundleOpen)
            .animation(Motion.smooth, value: showsTradeColumn)
            if showsInventoryPreview {
                InspectorView(floating: true)
                    .frame(width: inspectorWidth)
                    .frame(maxHeight: .infinity)
                    .background(
                        LinearGradient(
                            colors: [Theme.sidebar, Theme.sidebar],
                            startPoint: .leading,
                            endPoint: .trailing
                        )
                    )
                    .overlay(alignment: .leading) {
                        Rectangle().fill(Theme.lineStrong).frame(width: 1)
                    }
                    .shadow(color: .black.opacity(0.5), radius: 30, x: -10)
                    .contentShape(Rectangle())
                    .transition(.move(edge: .trailing).combined(with: .opacity))
            }
        }
        .animation(Motion.smooth, value: showsInventoryPreview)
        .background(Theme.bg.ignoresSafeArea())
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
        .sheet(item: $labels.request) { request in
            PriceLabelSheet(request: request)
        }
        .task {
            guard !CommandLine.arguments.contains("--self-check") else { return }
            await CurrencyStore.shared.refresh()
        }
        .task {
            Updater.shared.start()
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
        case .labels:
            LabelsView()
        case .listings:
            ListingsView()
        }
    }

    private var inspectorWidth: CGFloat { 600 }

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
        case .portfolio, .inventory, .shows, .photo, .labels, .listings:
            return false
        }
    }
}
