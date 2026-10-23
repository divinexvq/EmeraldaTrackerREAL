import SwiftUI

struct BundleColumn: View {
    @Environment(Library.self) private var library
    @Environment(Session.self) private var session
    @State private var collectionID: UUID?
    @State private var newCollectionName = ""
    @State private var acquiredAt = Date()

    var body: some View {
        @Bindable var session = session
        let allocation = costShares.flatMap { BundleCost.allocate(lines: $0, paid: session.bundlePaid) }
        let ready = allocation != nil && !session.bundleLines.isEmpty
        let marketTotal = session.bundleLines.reduce(0.0) { total, line in
            total + (basis(line) ?? 0) * Double(line.quantity)
        }
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Bundle")
                    .font(.system(size: 20, weight: .semibold))
                    .foregroundStyle(Theme.text)
                Text("Each card’s cost is its market value divided by the bundle’s market value, then multiplied by what you paid. Change a card’s market and its cost and list price follow.")
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }

            CurrencyAmountField(title: "Paid for the bundle", usd: $session.bundlePaid)
            HStack {
                Text("Market value")
                    .foregroundStyle(Theme.muted)
                Spacer()
                Text(marketTotal > 0 ? Money.usd(marketTotal) : "—")
                    .figure(14, weight: .semibold)
            }
            .font(.system(size: 12))

            if session.bundleLines.isEmpty {
                Text("Search for a card, then choose Add to bundle.")
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
            } else {
                ScrollView {
                    VStack(spacing: 8) {
                        ForEach(session.bundleLines) { line in
                            lineRow(line, allocation: allocation?.first { $0.id == line.id })
                        }
                    }
                }
            }

            if let reason = blockReason(ready: ready) {
                Text(reason)
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.gold)
                    .fixedSize(horizontal: false, vertical: true)
            }

            Picker("Collection", selection: collectionBinding) {
                ForEach(library.collections) { collection in
                    Text(collection.name).tag(collection.id)
                }
            }
            TextField("Or create a collection", text: $newCollectionName)
                .textFieldStyle(.roundedBorder)
            DatePicker("Acquired", selection: $acquiredAt, displayedComponents: .date)

            if let show = library.activeShow {
                Text("This buy is logged on \(show.name).")
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.gold)
            }

            HStack {
                Button("Cancel") { session.closeBundle() }
                    .buttonStyle(QuietButtonStyle())
                Spacer()
                Button("Save bundle") { save(allocation) }
                    .buttonStyle(GoldButtonStyle(enabled: ready))
                    .disabled(!ready)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(Theme.sidebar)
        .onAppear {
            if collectionID == nil {
                collectionID = library.defaultCollectionID(preferring: session.collectionFilter)
            }
        }
        .task(id: session.bundleLines.map(\.card.id).joined(separator: "|")) {
            for id in Set(session.bundleLines.map(\.card.id)) {
                await session.ensureConditions(cardID: id, language: session.listingLanguage(cardID: id))
            }
        }
    }

    private var costShares: [BundleCost.Share]? {
        var shares: [BundleCost.Share] = []
        for line in session.bundleLines {
            guard let market = basis(line) else { return nil }
            shares.append(BundleCost.Share(id: line.id, quantity: line.quantity, marketEach: market))
        }
        return shares
    }

    private var collectionBinding: Binding<UUID> {
        Binding(
            get: { collectionID ?? library.collections.first?.id ?? UUID() },
            set: { collectionID = $0 }
        )
    }

    private func blockReason(ready: Bool) -> String? {
        if session.bundleLines.isEmpty { return nil }
        if session.bundleLines.contains(where: { basis($0) == nil }) {
            return "Type a market value for every card. A number you type replaces the TCGPlayer price for this split."
        }
        if ready { return nil }
        return "Add the cards and the price you paid for the bundle."
    }

    private func lineRow(_ line: BundleLine, allocation: BundleCost.Result?) -> some View {
        let variants = VariantName.sorted(Array(line.card.priceMap.keys))
        let choices = variants.isEmpty ? ["normal"] : variants
        return VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 8) {
                CardThumb(urlString: line.card.images?.small, width: 36)
                VStack(alignment: .leading, spacing: 2) {
                    Text(line.card.name)
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Theme.text)
                        .lineLimit(2)
                    Text(line.card.subtitle)
                        .font(.system(size: 11))
                        .foregroundStyle(Theme.faint)
                        .lineLimit(2)
                }
                Spacer(minLength: 4)
                Button("Remove") {
                    session.bundleLines.removeAll { $0.id == line.id }
                }
                .buttonStyle(.plain)
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(Theme.faint)
            }

            if choices.count > 1 {
                Picker("Printing", selection: Binding(
                    get: { line.variant },
                    set: { newValue in
                        session.updateBundleLine(line.id) { item in
                            item.variant = newValue
                            if (item.card.priceMap[newValue]?.market ?? 0) > 0 {
                                item.estimate = nil
                            }
                        }
                    }
                )) {
                    ForEach(choices, id: \.self) { key in
                        Text(printingLabel(key, card: line.card)).tag(key)
                    }
                }
                .labelsHidden()
            }

            HStack(spacing: 8) {
                Stepper(value: Binding(
                    get: { line.quantity },
                    set: { quantity in
                        session.updateBundleLine(line.id) { $0.quantity = quantity }
                    }
                ), in: 1...500) {
                    Text("Qty \(line.quantity)")
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.muted)
                }
                Spacer(minLength: 4)
                VStack(alignment: .trailing, spacing: 2) {
                    Text(basis(line).map { Money.usd($0 * Double(line.quantity)) } ?? "No market")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(line.estimate == nil ? Theme.text : Theme.gold)
                    Text(listLabel(line))
                        .font(.system(size: 11))
                        .foregroundStyle(Theme.text)
                    Text(allocation.map { "Paid \(Money.usd($0.lineCost))" } ?? "Paid —")
                        .font(.system(size: 11))
                        .foregroundStyle(Theme.gold)
                }
            }

            Picker("Condition", selection: Binding(
                get: { CardCondition.resolve(line.condition) },
                set: { condition in
                    session.updateBundleLine(line.id) { $0.condition = condition.stored }
                }
            )) {
                ForEach(CardCondition.allCases) { condition in
                    Text(condition.shortName).tag(condition)
                }
            }
            .pickerStyle(.segmented)

            CurrencyAmountField(
                title: line.publishedMarket == nil ? "Market" : "Market override",
                usd: Binding(
                    get: { basis(line) ?? 0 },
                    set: { value in
                        session.updateBundleLine(line.id) { item in
                            let automatic = ConditionPrice.value(
                                nmMarket: item.publishedMarket,
                                condition: CardCondition.resolve(item.condition),
                                listing: session.conditionListing(cardID: item.card.id, condition: CardCondition.resolve(item.condition))
                            )
                            if let automatic, abs(value - automatic) < 0.02 {
                                item.estimate = nil
                            } else {
                                item.estimate = value > 0 ? value : nil
                            }
                        }
                    }
                )
            )
        }
        .padding(10)
        .background(Theme.surface)
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    private func basis(_ line: BundleLine) -> Double? {
        if let estimate = line.estimate, estimate > 0 { return estimate }
        return ConditionPrice.value(
            nmMarket: line.publishedMarket,
            condition: CardCondition.resolve(line.condition),
            listing: session.conditionListing(cardID: line.card.id, condition: CardCondition.resolve(line.condition))
        )
    }

    private func listLabel(_ line: BundleLine) -> String {
        guard let each = ListPrice.displayAmount(
            listPriceUSD: nil,
            marketUSD: basis(line),
            markupPercent: ListSettings.shared.markupPercent
        ) else { return "List —" }
        return "List \(ListPrice.format(each * Double(line.quantity)))"
    }

    private func printingLabel(_ key: String, card: RemoteCard) -> String {
        let name = VariantName.display(key)
        if let market = card.priceMap[key]?.market, market > 0 {
            return "\(name) · \(Money.usd(market))"
        }
        return name
    }

    private func save(_ allocation: [BundleCost.Result]?) {
        guard let allocation, allocation.count == session.bundleLines.count else { return }
        var destination = collectionBinding.wrappedValue
        let typed = newCollectionName.trimmingCharacters(in: .whitespacesAndNewlines)
        if !typed.isEmpty, let created = library.createCollection(name: typed) {
            destination = created
        }
        let byID = Dictionary(uniqueKeysWithValues: allocation.map { ($0.id, $0) })
        let markup = ListSettings.shared.markupPercent
        let lines = session.bundleLines.compactMap { line -> (card: RemoteCard, variant: String, quantity: Int, unitCost: Double, listPrice: Double?, condition: String?)? in
            guard let cost = byID[line.id] else { return nil }
            let list = line.estimate == nil ? nil : ListPrice.storedUSD(listPriceUSD: nil, marketUSD: basis(line), markupPercent: markup)
            return (line.card, line.variant, line.quantity, cost.unitCost, list, line.condition)
        }
        guard lines.count == session.bundleLines.count,
              let message = library.addBundle(lines: lines, collectionID: destination, acquiredAt: acquiredAt) else { return }
        session.closeBundle()
        session.section = .inventory
        session.showBanner(message)
    }
}
