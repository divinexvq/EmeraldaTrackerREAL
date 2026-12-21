import SwiftUI

struct InventoryView: View {
    @Environment(Library.self) private var library
    @Environment(Session.self) private var session
    @State private var creatingCollection = false
    @State private var renamingCollection = false
    @State private var deletingCollection = false
    @State private var collectionName = ""
    @State private var selectingBundle = false
    @State private var bundleIDs: Set<UUID> = []
    @State private var sellingBundle = false
    @State private var removingChosen = false
    @State private var store = PriceHistoryStore.shared
    @State private var contentWidth: CGFloat = 1200

    /// Which optional columns fit. Narrow windows, or a trade or bundle panel beside the list,
    /// drop the less important columns instead of squashing the card name off the row.
    private var showsTrend: Bool { contentWidth >= 1010 }
    private var showsList: Bool { contentWidth >= 1010 }
    private var showsPaid: Bool { contentWidth >= 850 }
    private var showsGain: Bool { contentWidth >= 720 }

    private var removeTitle: String {
        let units = library.lots.filter { bundleIDs.contains($0.id) }.reduce(0) { $0 + $1.quantity }
        return "Remove \(units) \(units == 1 ? "card" : "cards") without selling?"
    }

    var body: some View {
        @Bindable var session = session
        let rows = visibleLots
        let units = rows.reduce(0) { $0 + $1.quantity }
        let visibleIDs = Set(rows.map(\.id))
        let allVisibleSelected = !visibleIDs.isEmpty && visibleIDs.isSubset(of: bundleIDs)
        let selectedCollection = library.collections.first { $0.id.uuidString == session.collectionFilter }

        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 14) {
                HStack(alignment: .firstTextBaseline) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Inventory")
                            .font(.system(size: 30, weight: .bold, design: .rounded))
                            .foregroundStyle(Theme.text)
                        HStack(spacing: 6) {
                            Text("\(units) on hand · \(rows.count) \(rows.count == 1 ? "lot" : "lots") ·")
                                .foregroundStyle(Theme.muted)
                            Text(Money.usd(rows.reduce(0) { $0 + PortfolioMath.value($1, quote: session.price(for: $1)) }))
                                .foregroundStyle(Theme.text)
                                .fontWeight(.semibold)
                                .contentTransition(.numericText())
                        }
                        .font(.system(size: 13, design: .rounded))
                    }
                    Spacer()
                    if session.tradeOpen {
                        Button("Choose cards to take") { session.section = .research }
                            .buttonStyle(GoldButtonStyle())
                    } else if selectingBundle {
                        Text("\(bundleIDs.count) selected")
                            .font(.system(size: 12))
                            .foregroundStyle(Theme.muted)
                        Button(allVisibleSelected ? "Deselect" : "Select all") {
                            if allVisibleSelected {
                                bundleIDs.subtract(visibleIDs)
                            } else {
                                bundleIDs.formUnion(visibleIDs)
                            }
                        }
                        .buttonStyle(QuietButtonStyle())
                        .disabled(rows.isEmpty)
                        Button("Cancel") {
                            selectingBundle = false
                            bundleIDs.removeAll()
                        }
                        .buttonStyle(QuietButtonStyle())
                        Button("Price labels") {
                            let lots = library.lots.filter { bundleIDs.contains($0.id) }
                            LabelStore.shared.request = PriceLabelRequest(items: lots.map { lot in
                                PriceLabelItem(title: "\(lot.name) · \(lot.setName)", fields: LabelStore.fields(lot: lot, market: PortfolioMath.unitMarket(lot, quote: session.price(for: lot))))
                            })
                        }
                        .buttonStyle(QuietButtonStyle())
                        .disabled(bundleIDs.isEmpty)
                        Button("List on eBay") {
                            let lots = library.lots.filter { bundleIDs.contains($0.id) }
                            for lot in lots { ListingStore.shared.add(lot: lot, market: PortfolioMath.unitMarket(lot, quote: session.price(for: lot))) }
                            session.showBanner("Added \(lots.count) \(lots.count == 1 ? "card" : "cards") to the eBay list.", sound: .coin)
                        }
                        .buttonStyle(QuietButtonStyle())
                        .disabled(bundleIDs.isEmpty)
                        Button("Remove") { removingChosen = true }
                            .buttonStyle(QuietButtonStyle())
                            .disabled(bundleIDs.isEmpty)
                        Button("Sell as bundle") { sellingBundle = true }
                            .buttonStyle(GoldButtonStyle(enabled: bundleIDs.count >= 2))
                            .disabled(bundleIDs.count < 2)
                    } else {
                        Button("Select") { selectingBundle = true }
                            .buttonStyle(QuietButtonStyle())
                        Button("Take trade") {
                            selectingBundle = false
                            bundleIDs.removeAll()
                            session.openTrade()
                        }
                        .buttonStyle(QuietButtonStyle())
                        Button("Add cards") { session.section = .research }
                            .buttonStyle(GoldButtonStyle())
                    }
                }

                HStack(spacing: 10) {
                    HStack(spacing: 8) {
                        Image(systemName: "magnifyingglass")
                            .foregroundStyle(Theme.faint)
                        TextField("Filter inventory", text: $session.inventoryQuery)
                            .textFieldStyle(.plain)
                            .foregroundStyle(Theme.text)
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 9)
                    .background(Theme.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Theme.lineStrong, lineWidth: 1))

                    Picker("Collection", selection: $session.collectionFilter) {
                        Text("All collections").tag("all")
                        ForEach(library.collections) { collection in
                            Text(collection.name).tag(collection.id.uuidString)
                        }
                    }
                    .pickerStyle(.menu)
                    .frame(width: 180)

                    Picker("Sort", selection: $session.inventorySort) {
                        ForEach(InventorySort.allCases) { sort in
                            Text(sort.title).tag(sort)
                        }
                    }
                    .pickerStyle(.menu)
                    .frame(width: 130)

                    Stepper(value: Binding(
                        get: { ListSettings.shared.markupPercent },
                        set: { ListSettings.shared.setMarkup($0) }
                    ), in: 0...100, step: 5) {
                        Text("List +\(Int(ListSettings.shared.markupPercent.rounded()))%")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(Theme.muted)
                    }
                    .help("Listing prices start this far above the market price, in the currency you are viewing. At $5 and under they step up to $1, $1.50, $2.50, $3.50, $4.50, or $5. Up to $50 they round to the nearest dollar. Over $50 they round to the nearest $5. A price you type on a card replaces it.")

                    Menu {
                        Button("New collection…") {
                            collectionName = ""
                            creatingCollection = true
                        }
                        if let selectedCollection {
                            Button("Rename \(selectedCollection.name)…") {
                                collectionName = selectedCollection.name
                                renamingCollection = true
                            }
                            if library.collections.count > 1 {
                                Button("Delete \(selectedCollection.name)", role: .destructive) {
                                    deletingCollection = true
                                }
                            }
                        }
                    } label: {
                        Image(systemName: "folder.badge.plus")
                            .frame(width: 28, height: 28)
                    }
                    .menuStyle(.borderlessButton)
                    .frame(width: 36)
                }
                if session.tradeOpen {
                    Text("Click a card to give it in this trade. Click it again to take it off. Switch to Research and choose Take this for the cards you are receiving.")
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                } else if selectingBundle {
                    Text("Select the cards in the bundle. Each card’s sale price is its share of the TCGPlayer market value, multiplied by what you sold the bundle for.")
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(28)
            .padding(.bottom, 0)

            if library.lots.isEmpty {
                EmptyState(
                    title: "No cards yet",
                    message: "Research a card and add it to a collection. Each purchase stays as its own lot, so a sale uses the cost of that lot.",
                    button: "Research cards"
                ) {
                    session.section = .research
                }
                .padding(28)
                Spacer()
            } else if rows.isEmpty {
                Text("Nothing in inventory matches this filter.")
                    .font(.system(size: 14))
                    .foregroundStyle(Theme.muted)
                    .padding(28)
                Spacer()
            } else {
                columnHeader
                    .padding(.horizontal, 28)
                    .padding(.top, 16)
                List(selection: Binding(
                    get: { session.selectedLotID },
                    set: { id in
                        if id != session.selectedLotID { SoundFX.shared.play(.select) }
                        withAnimation(Motion.smooth) { session.selectedLotID = id }
                    }
                )) {
                    ForEach(Array(rows.enumerated()), id: \.element.id) { index, lot in
                        inventoryRow(lot)
                            .appear(index < 14 ? index : 99, step: 0.015)
                            .tag(lot.id)
                            .listRowInsets(EdgeInsets(top: 2, leading: 20, bottom: 2, trailing: 20))
                            .listRowSeparator(.hidden)
                            .listRowBackground(Color.clear)
                    }
                }
                .listStyle(.plain)
                .scrollContentBackground(.hidden)
            }
        }
        .onGeometryChange(for: CGFloat.self) { proxy in
            proxy.size.width
        } action: { width in
            contentWidth = width
        }
        .background(ScreenBackground())
        .task(id: Set(library.lots.map(\.cardID)).sorted().joined(separator: ",")) {
            let ids = library.lots.filter(PortfolioHistory.traceable).map(\.cardID)
            await store.loadMany(ids, .month, concurrency: 3)
        }
        .task(id: library.lots.map { "\($0.id.uuidString):\($0.condition ?? "NM")" }.joined(separator: "|")) {
            let pending = Set(library.lots.compactMap { lot -> String? in
                guard (lot.marketPrice ?? 0) <= 0 else { return nil }
                return lot.cardID
            })
            for id in pending {
                await session.ensureCard(id: id, using: library)
                try? await Task.sleep(for: .milliseconds(80))
            }
            if !pending.isEmpty {
                library.captureSnapshot()
            }
        }
        .alert("New collection", isPresented: $creatingCollection) {
            TextField("Name", text: $collectionName)
            Button("Create") {
                if let id = library.createCollection(name: collectionName) {
                    session.collectionFilter = id.uuidString
                }
            }
            Button("Cancel", role: .cancel) {}
        }
        .alert("Rename collection", isPresented: $renamingCollection) {
            TextField("Name", text: $collectionName)
            Button("Rename") {
                if let selectedCollection {
                    library.renameCollection(id: selectedCollection.id, name: collectionName)
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Lots in this collection keep their place.")
        }
        .confirmationDialog(
            "Delete \(selectedCollection?.name ?? "this collection")?",
            isPresented: $deletingCollection,
            titleVisibility: .visible
        ) {
            Button("Delete collection", role: .destructive) {
                if let selectedCollection {
                    library.deleteCollection(id: selectedCollection.id)
                    session.collectionFilter = "all"
                    if let selected = session.selectedLotID, !library.lots.contains(where: { $0.id == selected }) {
                        session.selectedLotID = nil
                    }
                    bundleIDs.formIntersection(Set(library.lots.map(\.id)))
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Cards in this collection are removed from inventory. This is not a sale. Sales history stays as it is.")
        }
        .alert(removeTitle, isPresented: $removingChosen) {
            Button("Cancel", role: .cancel) {}
            Button("Remove", role: .destructive) {
                if let message = library.removeLots(ids: bundleIDs) {
                    SoundFX.shared.play(.whoosh)
                    session.showBanner(message)
                }
                bundleIDs.removeAll()
                selectingBundle = false
            }
        } message: {
            Text("They’ll be taken out of your inventory. No sales are recorded, so they won’t count towards revenue or profit. Use this for cards that were lost, given away or added by mistake.")
        }
        .sheet(isPresented: $sellingBundle) {
            SellBundleSheet(lotIDs: Array(bundleIDs), lots: library.lots) {
                bundleIDs.removeAll()
                selectingBundle = false
            }
        }
    }

    private var visibleLots: [Lot] {
        let query = session.inventoryQuery.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        var rows = library.lots
        if let id = UUID(uuidString: session.collectionFilter) {
            rows = rows.filter { $0.collectionID == id }
        }
        if !query.isEmpty {
            rows = rows.filter { lot in
                lot.name.lowercased().contains(query)
                    || lot.setName.lowercased().contains(query)
                    || lot.number.lowercased().contains(query)
                    || VariantName.display(lot.variant).lowercased().contains(query)
                    || library.collectionName(for: lot.collectionID).lowercased().contains(query)
            }
        }
        return PortfolioMath.sorted(rows, by: session.inventorySort, quote: session.price(for:))
    }

    private var columnHeader: some View {
        HStack(spacing: 12) {
            Text("Card")
                .frame(minWidth: 120, maxWidth: .infinity, alignment: .leading)
            Text("Qty").frame(width: 40, alignment: .trailing)
            if showsPaid { Text("Paid").frame(width: 84, alignment: .trailing) }
            Text("Market").frame(width: 84, alignment: .trailing)
            if showsTrend { Text("30D").frame(width: 64, alignment: .center) }
            if showsList { Text("List").frame(width: 76, alignment: .trailing) }
            Text("Value").frame(width: 92, alignment: .trailing)
            if showsGain { Text("Gain").frame(width: 92, alignment: .trailing) }
            Color.clear.frame(width: 84, height: 1)
        }
        .font(.system(size: 10.5, weight: .bold))
        .tracking(0.6)
        .foregroundStyle(Theme.faint)
        .padding(.horizontal, 8)
    }

    @ViewBuilder
    private func inventoryRow(_ lot: Lot) -> some View {
        if session.tradeOpen {
            Button {
                toggleOutgoing(lot)
            } label: {
                lotRow(lot)
            }
            .buttonStyle(.plain)
        } else {
            lotRow(lot)
        }
    }

    private func toggleOutgoing(_ lot: Lot) {
        if session.tradeOffers.contains(where: { $0.id == lot.id }) {
            session.tradeOffers.removeAll { $0.id == lot.id }
        } else {
            session.addTradeOffer(lot.id, available: lot.quantity)
        }
    }

    private func lotRow(_ lot: Lot) -> some View {
        let selected = session.selectedLotID == lot.id
        let quote = session.price(for: lot)
        let market = PortfolioMath.unitMarket(lot, quote: quote)
        let chosen = bundleIDs.contains(lot.id)
        let giving = session.tradeOffers.contains { $0.id == lot.id }
        return HStack(spacing: 12) {
            HStack(spacing: 10) {
                if session.tradeOpen {
                    Image(systemName: giving ? "checkmark.circle.fill" : "circle")
                        .font(.system(size: 16))
                        .foregroundStyle(giving ? Theme.gold : Theme.faint)
                } else if selectingBundle {
                    Button {
                        if chosen {
                            bundleIDs.remove(lot.id)
                        } else {
                            bundleIDs.insert(lot.id)
                        }
                    } label: {
                        Image(systemName: chosen ? "checkmark.circle.fill" : "circle")
                            .font(.system(size: 16))
                            .foregroundStyle(chosen ? Theme.gold : Theme.faint)
                    }
                    .buttonStyle(.plain)
                }
                CardThumb(urlString: lot.imageSmall, width: 36, grade: lot.grade)
                VStack(alignment: .leading, spacing: 2) {
                    Text(lot.name)
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Theme.text)
                        .lineLimit(1)
                    Text(subtitle(for: lot))
                        .font(.system(size: 11))
                        .foregroundStyle(Theme.faint)
                        .lineLimit(1)
                }
                .layoutPriority(1)
            }
            .frame(minWidth: 120, maxWidth: .infinity, alignment: .leading)
            Text("\(lot.quantity)")
                .figure(13)
                .foregroundStyle(Theme.text)
                .frame(width: 40, alignment: .trailing)
            if showsPaid {
                Text(Money.usd(lot.averageCost))
                    .figure(13)
                    .foregroundStyle(Theme.muted)
                    .lineLimit(1)
                    .minimumScaleFactor(0.75)
                    .frame(width: 84, alignment: .trailing)
            }
            Text(market.map(Money.usd) ?? "—")
                .figure(13)
                .foregroundStyle(lot.priceOverride == nil ? Theme.text : Theme.gold)
                .lineLimit(1)
                .minimumScaleFactor(0.75)
                .frame(width: 84, alignment: .trailing)
            if showsTrend {
                Sparkline(values: PortfolioHistory.sparkline(for: lot, history: store.cached(lot.cardID, .month), japanese: nil))
                    .frame(width: 64, height: 24)
                    .opacity(PortfolioHistory.traceable(lot) ? 1 : 0.3)
            }
            if showsList {
                Text(listLabel(lot, market: market))
                    .figure(13, weight: lot.listPrice == nil ? .regular : .semibold)
                    .foregroundStyle(lot.listPrice == nil ? Theme.text : Theme.gold)
                    .lineLimit(1)
                    .minimumScaleFactor(0.75)
                    .frame(width: 76, alignment: .trailing)
            }
            Text(Money.usd(PortfolioMath.value(lot, quote: quote)))
                .figure(13, weight: .semibold)
                .foregroundStyle(Theme.text)
                .lineLimit(1)
                .minimumScaleFactor(0.75)
                .frame(width: 92, alignment: .trailing)
            if showsGain {
                GainText(amount: PortfolioMath.gainAmount(lot, quote: quote), ratio: PortfolioMath.gainRatio(lot, quote: quote))
                    .figure(12)
                    .lineLimit(1)
                    .minimumScaleFactor(0.75)
                    .frame(width: 92, alignment: .trailing)
            }
            if session.tradeOpen {
                Text(giving ? "Giving" : "Give this")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(Theme.ink)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(Theme.accentGradient, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .frame(width: 84, alignment: .trailing)
            } else {
                RowActions(
                    sell: { session.sellRequest = SellRequest(lotID: lot.id) },
                    remove: { session.removeRequest = RemoveRequest(lotID: lot.id) },
                    label: {
                        LabelStore.shared.request = PriceLabelRequest(items: [PriceLabelItem(title: "\(lot.name) · \(lot.setName)", fields: LabelStore.fields(lot: lot, market: PortfolioMath.unitMarket(lot, quote: session.price(for: lot))), copies: lot.quantity)])
                    },
                    list: {
                        ListingStore.shared.add(lot: lot, market: PortfolioMath.unitMarket(lot, quote: session.price(for: lot)))
                        session.showBanner("Added \(lot.name) to the eBay list.", sound: .coin)
                    }
                )
                .frame(width: 84, alignment: .trailing)
            }
        }
        .padding(.vertical, 7)
        .padding(.horizontal, 10)
        .background(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill((session.tradeOpen ? giving : (chosen || selected)) ? Theme.goldDim : Color.clear)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder((session.tradeOpen ? giving : selected) ? Theme.gold.opacity(0.55) : Color.clear, lineWidth: 1)
        )
        .hoverHighlight(radius: 12)
        .contentShape(Rectangle())
    }

    private func listLabel(_ lot: Lot, market: Double?) -> String {
        guard let display = ListPrice.displayAmount(
            listPriceUSD: lot.listPrice,
            marketUSD: market,
            markupPercent: ListSettings.shared.markupPercent
        ) else { return "—" }
        return ListPrice.format(display)
    }

    private func subtitle(for lot: Lot) -> String {
        var parts = [lot.setName, lot.numberLabel, VariantName.display(lot.variant)]
        if library.collections.count > 1 {
            parts.insert(library.collectionName(for: lot.collectionID), at: 0)
        }
        if let grade = lot.grade, !grade.isEmpty {
            parts.append(grade)
        } else if lot.priceOverride != nil {
            parts.append("Manual price")
        }
        let condition = CardCondition.resolve(lot.condition)
        if SlabGrade.resolve(lot.grade) == .raw, condition != .nearMint {
            parts.append(condition.shortName)
        }
        return parts.joined(separator: " · ")
    }
}

/// Sell and remove buttons that brighten when the row is hovered.
private struct RowActions: View {
    var sell: () -> Void
    var remove: () -> Void
    var label: () -> Void = {}
    var list: () -> Void = {}
    @State private var hovering = false

    var body: some View {
        HStack(spacing: 6) {
            Button {
                SoundFX.shared.play(.press)
                sell()
            } label: {
                Text("Sell")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(hovering ? Theme.ink : Theme.gold)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background {
                        if hovering {
                            Capsule().fill(Theme.accentGradient)
                        } else {
                            Capsule().strokeBorder(Theme.gold.opacity(0.45), lineWidth: 1)
                        }
                    }
            }
            .buttonStyle(TapButtonStyle(sound: nil))
            Menu {
                Button("Sell…", action: sell)
                Button("Print price label…", action: label)
                Button("List on eBay", action: list)
                Button("Remove without selling", role: .destructive, action: remove)
            } label: {
                Image(systemName: "ellipsis")
                    .font(.system(size: 12, weight: .bold))
                    .foregroundStyle(Theme.muted)
            }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .frame(width: 22)
            .help("More. Remove without selling does not count as a sale.")
        }
        .onHover { inside in withAnimation(Motion.quick) { hovering = inside } }
    }
}
