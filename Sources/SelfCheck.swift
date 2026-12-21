import Foundation

enum SelfCheck {
    @MainActor
    static func run(library: Library) async -> Int32 {
        if let reason = photoIDCheck() {
            return fail(reason)
        }
        if let reason = CardToolsCheck.offline() {
            return fail(reason)
        }
        let jsonPaste = BrowserCookies.pairs(from: "{\"token\":\"abc\",\"username\":\"me\"}", defaultName: "sessionToken")
        let ebayPaste = BrowserCookies.pairs(from: "cookie: ebay=ab=c; nonsession=two; Path=/; Secure\npriority\nu=0, i\nreferer\nhttps://www.ebay.com.au/sch/i.html", defaultName: nil)
        guard jsonPaste.count == 1,
              jsonPaste[0].name == "sessionToken",
              jsonPaste[0].value.contains("abc"),
              ebayPaste.count == 2,
              ebayPaste[0].value == "ab=c",
              ebayPaste[1].name == "nonsession" else {
            return fail("Browser cookie paste did not parse")
        }
        let expensive = UUID()
        let cheap = UUID()
        let split = BundleCost.allocate(
            lines: [
                BundleCost.Share(id: expensive, quantity: 1, marketEach: 60),
                BundleCost.Share(id: cheap, quantity: 1, marketEach: 40)
            ],
            paid: 50
        )
        let copies = BundleCost.allocate(
            lines: [
                BundleCost.Share(id: expensive, quantity: 2, marketEach: 10),
                BundleCost.Share(id: cheap, quantity: 1, marketEach: 30)
            ],
            paid: 25
        )
        let pennies = BundleCost.allocate(
            lines: (0..<3).map { _ in BundleCost.Share(id: UUID(), quantity: 1, marketEach: 1) },
            paid: 1
        )
        let mainID = UUID()
        let slabID = UUID()
        let showSales = [
            sampleSale(collectionID: mainID, collectionName: "Main", quantity: 2, unitCost: 5, unitPrice: 12),
            sampleSale(collectionID: slabID, collectionName: "Slabs", quantity: 1, unitCost: 20, unitPrice: 30)
        ]
        let combined = ShowMath.combined(showSales)
        let byCollection = ShowMath.byCollection(showSales)
        guard let split,
              let copies,
              let pennies,
              cents(split.first { $0.id == expensive }?.lineCost) == 3000,
              cents(split.first { $0.id == cheap }?.lineCost) == 2000,
              cents(copies.first { $0.id == expensive }?.unitCost) == 500,
              cents(copies.first { $0.id == cheap }?.lineCost) == 1500,
              pennies.map({ cents($0.lineCost) }).sorted() == [33, 33, 34],
              cents(BundlePay.amount(market: 17.27, percent: 80)) == 1382,
              cents(BundlePay.amount(market: 10, percent: 100)) == 1000,
              cents(BundlePay.amount(market: 0, percent: 80)) == 0,
              BundleCost.allocate(lines: [BundleCost.Share(id: cheap, quantity: 1, marketEach: 0)], paid: 10) == nil else {
            return fail("Bundle cost was not split by market value")
        }
        let mainBucket = byCollection.first { $0.name == "Main" }
        let slabBucket = byCollection.first { $0.name == "Slabs" }
        guard combined.units == 3,
              cents(combined.revenue) == 5400,
              cents(combined.profit) == 2400,
              byCollection.count == 2,
              cents(mainBucket?.revenue) == 2400,
              cents(slabBucket?.profit) == 1000 else {
            return fail("Show review did not total collections")
        }
        let oldLibrary = #"{"version":1,"collections":[],"lots":[],"sales":[],"snapshots":[],"pricePoints":[]}"#
        guard let oldDocument = try? JSONDecoder().decode(LibraryDocument.self, from: Data(oldLibrary.utf8)),
              oldDocument.shows.isEmpty,
              oldDocument.events.isEmpty else {
            return fail("An older library could not be read")
        }
        guard cents(ListPrice.suggestion(market: 10, markupPercent: 10)) == 1100,
              cents(ListPrice.suggestion(market: 9.5, markupPercent: 10)) == 1000,
              cents(ListPrice.suggestion(market: 27.38, markupPercent: 10)) == 3000,
              cents(ListPrice.suggestion(market: 45, markupPercent: 10)) == 5000,
              cents(ListPrice.suggestion(market: 48, markupPercent: 10)) == 5500,
              cents(ListPrice.suggestion(market: 91, markupPercent: 10)) == 10000,
              cents(ListPrice.suggestion(market: 206.94, markupPercent: 10)) == 23000,
              cents(ListPrice.asking(listPrice: nil, market: 10, markupPercent: 10)) == 1100,
              cents(ListPrice.asking(listPrice: 15.4, market: 10, markupPercent: 10)) == 1500,
              cents(ListPrice.asking(listPrice: 29.95, market: 27.38, markupPercent: 10)) == 3000,
              cents(ListPrice.asking(listPrice: 228.18, market: 206.94, markupPercent: 10)) == 23000,
              cents(ListPrice.asking(listPrice: 0.4, market: nil, markupPercent: 10)) == 100,
              cents(ListPrice.asking(listPrice: 0.75, market: nil, markupPercent: 10)) == 150,
              cents(ListPrice.asking(listPrice: 1.4, market: nil, markupPercent: 10)) == 250,
              cents(ListPrice.asking(listPrice: 2.2, market: nil, markupPercent: 10)) == 350,
              cents(ListPrice.asking(listPrice: 3.4, market: nil, markupPercent: 10)) == 450,
              cents(ListPrice.asking(listPrice: 4.6, market: nil, markupPercent: 10)) == 500,
              ConditionPrice.value(nmMarket: 10, condition: .nearMint, listing: 6) == 10,
              ConditionPrice.value(nmMarket: 10, condition: .lightlyPlayed, listing: 6) == 6,
              ConditionPrice.value(nmMarket: 10, condition: .damaged, listing: nil) == 10,
              cents(ListPrice.suggestion(market: ConditionPrice.value(nmMarket: 10, condition: .lightlyPlayed, listing: 6), markupPercent: 10)) == 700,
              cents(TradeCost.unitCost(market: 10, percent: 80)) == 800,
              cents(TradeCost.unitCost(market: 20, percent: 80)) == 1600,
              cents(TradeCost.unitCost(market: 1.2, percent: 50)) == 60 else {
            return fail("Listing price was not set above market")
        }
        guard let mainID = library.collections.first?.id,
              let binder = library.createCollection(name: "Binder") else {
            return fail("Could not create a collection")
        }
        let sampleCard = RemoteCard(
            id: "self-check-card",
            name: "Binder Card",
            number: "1",
            rarity: nil,
            set: RemoteSet(id: "self", name: "Self", series: nil, releaseDate: nil, printedTotal: 1, images: nil),
            images: nil,
            tcgplayer: nil,
            cardmarket: nil
        )
        guard library.addLot(card: sampleCard, variant: "normal", quantity: 1, unitCost: 4, collectionID: mainID, acquiredAt: .now, notes: "") != nil,
              library.addLot(card: sampleCard, variant: "normal", quantity: 2, unitCost: 3, collectionID: binder, acquiredAt: .now, notes: "") != nil else {
            return fail("Could not add cards to collections")
        }
        library.deleteCollection(id: binder)
        guard !library.collections.contains(where: { $0.id == binder }),
              library.collections.contains(where: { $0.id == mainID }),
              library.lots.allSatisfy({ $0.collectionID == mainID }),
              library.lots.count == 1,
              library.sales.isEmpty else {
            return fail("Deleting a collection kept its cards")
        }
        if let kept = library.lots.first {
            _ = library.removeCopies(id: kept.id, quantity: kept.quantity)
        }
        guard library.lots.isEmpty else { return fail("Collection delete test left cards behind") }
        guard library.addLot(
            card: sampleCard,
            variant: "normal",
            quantity: 1,
            unitCost: 4,
            collectionID: mainID,
            acquiredAt: .now,
            notes: "",
            condition: .lightlyPlayed,
            market: 6
        ) != nil,
              let played = library.lots.first,
              played.condition == CardCondition.lightlyPlayed.rawValue,
              played.marketPrice == 6,
              played.lowPrice == nil,
              played.grade == nil else {
            return fail("A played card did not keep its condition price")
        }
        _ = library.removeCopies(id: played.id, quantity: played.quantity)
        guard library.lots.isEmpty else { return fail("Condition price test left a card behind") }
        let calendar = Calendar.current
        let today = calendar.startOfDay(for: .now)
        let older = calendar.date(byAdding: .day, value: -10, to: today) ?? today
        let series = PortfolioMath.dailySeries(
            [
                PortfolioSnapshot(id: UUID(), date: older, marketValue: 5, costBasis: 4, units: 1, realizedProfit: 0),
                PortfolioSnapshot(id: UUID(), date: today, marketValue: 8, costBasis: 4, units: 2, realizedProfit: 0)
            ],
            in: .d7,
            now: today
        )
        guard series.count == 7,
              series.first?.marketValue == 5,
              series.last?.marketValue == 8,
              series.last?.units == 2 else {
            return fail("Daily portfolio chart did not fill the last 7 days")
        }
        let overrideCard = RemoteCard(
            id: "override",
            name: "Override",
            number: "1",
            rarity: nil,
            set: RemoteSet(id: "base", name: "Base", series: nil, releaseDate: nil, printedTotal: nil, images: nil),
            images: nil,
            tcgplayer: RemoteTCGPlayer(
                url: nil,
                updatedAt: nil,
                prices: ["normal": TCGPrice(low: nil, mid: nil, high: nil, market: 10, directLow: nil)]
            ),
            cardmarket: nil
        )
        let overridden = BundleLine(card: overrideCard, variant: "normal", quantity: 1, estimate: 20)
        let overrideSplit = BundleCost.allocate(
            lines: [
                BundleCost.Share(id: overridden.id, quantity: 1, marketEach: overridden.marketEach ?? 0),
                BundleCost.Share(id: UUID(), quantity: 1, marketEach: 10)
            ],
            paid: 30
        )
        guard overridden.publishedMarket == 10,
              overridden.marketEach == 20,
              cents(overrideSplit?.first { $0.id == overridden.id }?.lineCost) == 2000,
              cents(ListPrice.suggestion(market: overridden.marketEach, markupPercent: 10)) == 2200 else {
            return fail("A bundle market override did not change the paid share or list price")
        }
        let api = PokemonAPI()
        let graded = MarketFeeds.classify(service: "", title: "HOLO PSA10 GEM MINT Dark Gyarados")
        guard graded.slab == "PSA", graded.label.contains("10") else {
            return fail("PSA10 was read as \(graded.slab) \(graded.label)")
        }
        let sample = """
        PSA 10 DARK GYARADOS HOLO 8 | Rocket WOTC Prerelease Pokemon Card
        Sold Oct 21, 2026
        $141.57
        Auction
        """
        guard let parsed = EbayListingParser.sale(id: "1", text: sample, image: "", cardName: "Dark Gyarados"),
              parsed.slab == "PSA",
              parsed.grade.contains("10"),
              abs(parsed.price - 141.57) < 0.001,
              parsed.saleType == "Auction" else {
            return fail("eBay sold row did not parse")
        }
        let wrapped = """
        Pokemon
        Lillies Ribombee 105/100 Stellar Crown
        AU $4.50
        Sold 11 Oct 2026
        """
        guard let named = EbayListingParser.sale(id: "2", text: wrapped, image: "", cardName: "Lillie's Ribombee"),
              named.slab == "Raw",
              abs(named.price - 4.50) < 0.001 else {
            return fail("eBay sold row skipped the card name")
        }
        let gradedLater = """
        Charizard 4/102 Base Set Holo
        PSA10
        $400.00
        """
        guard let slabbed = EbayListingParser.sale(id: "3", text: gradedLater, image: "", cardName: "Charizard"),
              slabbed.slab == "PSA",
              slabbed.grade.contains("10") else {
            return fail("A PSA grade on a later line was missed")
        }
        do {
            let (plan, page) = try await api.search(query: "charizard")
            guard page.data.count <= 100, page.data.count >= 50, page.totalCount > page.data.count else {
                return fail("Expected the first 100 hits, got \(page.data.count) of \(page.totalCount)")
            }
            guard page.data.first?.name.localizedCaseInsensitiveContains("charizard") == true else {
                return fail("Closest hit was \(page.data.first?.name ?? "none")")
            }
            let more = try await api.search(query: "charizard", plan: plan, from: page.nextOffset)
            guard !more.1.data.isEmpty, more.1.data.count <= 100 else {
                return fail("Next page returned \(more.1.data.count)")
            }
            let firstIDs = Set(page.data.map(\.id))
            guard more.1.data.contains(where: { !firstIDs.contains($0.id) }) else {
                return fail("Scrolling loaded only cards already on screen")
            }
            print("page \(page.data.count) of \(page.totalCount), next \(more.1.data.count)")
            let (_, numbered) = try await api.search(query: "166/165")
            let japaneseNumber = numbered.data.contains { $0.set.series == "Japan" && $0.numberLabel == "166/165" }
            let englishNumber = numbered.data.contains { $0.set.series == nil && $0.numberLabel == "166/165" }
            guard numbered.data.count >= 2, japaneseNumber, englishNumber else {
                return fail("166/165 returned \(numbered.data.count) cards, japan=\(japaneseNumber) english=\(englishNumber)")
            }
            print("number 166/165 count=\(numbered.data.count)")
            let (_, art) = try await api.search(query: "bulbasaur 151 166/165 art rare")
            guard let artTop = art.data.first,
                  artTop.set.series == "Japan",
                  artTop.rarity == "Art Rare",
                  Int(artTop.number ?? "") == 166,
                  artTop.set.printedTotal == 165 else {
                return fail("Art rare search ranked \(art.data.first?.subtitle ?? "nothing")")
            }
            print("structured \(artTop.subtitle) count=\(art.data.count)")
            let (_, base) = try await api.search(query: "charizard base set 4/102")
            guard let baseTop = base.data.first,
                  baseTop.set.name == "Base Set",
                  baseTop.name.localizedCaseInsensitiveContains("charizard"),
                  Int(baseTop.number ?? "") == 4,
                  baseTop.set.printedTotal == 102 else {
                return fail("Base set search ranked \(base.data.first?.subtitle ?? "nothing") \(base.data.first?.name ?? "")")
            }
            print("structured \(baseTop.name) \(baseTop.numberLabel) \(baseTop.set.name)")
            guard let listed = page.data.first(where: { $0.name.localizedCaseInsensitiveContains("charizard") && $0.priceMap.values.contains { $0.best != nil } }) else {
                return fail("Search returned no priced Charizard")
            }
            print("search \(page.totalCount) first=\(listed.name) id=\(listed.id)")

            let card = try await api.card(id: listed.id)
            guard card.id == listed.id else {
                return fail("Product \(listed.id) resolved to \(card.id)")
            }
            guard card.priceMap.values.contains(where: { $0.best != nil }) else {
                return fail("\(card.name) has no TCGPlayer price")
            }
            print("card \(card.name) \(card.numberLabel) variants=\(card.priceMap.keys.sorted().joined(separator: ","))")

            guard let collectionID = library.collections.first?.id else {
                return fail("Missing default collection")
            }
            guard library.addLot(
                card: card,
                variant: VariantName.preferred(in: card.priceMap, rarity: card.rarity) ?? "holofoil",
                quantity: 2,
                unitCost: 10,
                collectionID: collectionID,
                acquiredAt: .now,
                notes: "self-check"
            ) != nil else {
                return fail("Could not add a lot")
            }
            guard let storedMarket = library.lots.first?.marketPrice, storedMarket > 0 else {
                return fail("Market price was not saved in the library")
            }
            let pricedLibrary = Library()
            guard pricedLibrary.lots.first?.marketPrice == storedMarket else {
                return fail("Saved market price did not reload")
            }
            guard library.totals.units == 2, abs(library.totals.costBasis - 20) < 0.01 else {
                return fail("Inventory total after add was \(library.totals.units) units / \(library.totals.costBasis) cost")
            }

            guard let lot = library.lots.first else { return fail("Lot missing after add") }
            guard library.sell(id: lot.id, quantity: 1, unitPrice: 40, date: .now, notes: "") != nil else {
                return fail("Sale failed")
            }
            let afterSale = library.totals
            guard afterSale.units == 1,
                  afterSale.soldUnits == 1,
                  abs(afterSale.revenue - 40) < 0.01,
                  abs(afterSale.realized - 30) < 0.01,
                  abs(afterSale.costBasis - 10) < 0.01 else {
                return fail("Totals after sale units=\(afterSale.units) sold=\(afterSale.soldUnits) revenue=\(afterSale.revenue) profit=\(afterSale.realized) cost=\(afterSale.costBasis)")
            }

            let growth = PortfolioMath.growth(of: library.snapshots)
            guard library.snapshots.count == 1,
                  library.snapshots[0].units == 1,
                  !growth.hasHistory else {
                return fail("Today's portfolio value was not kept as one daily number")
            }

            guard let sale = library.sales.first, library.undoSale(id: sale.id) != nil else {
                return fail("Undo failed")
            }
            guard library.sales.isEmpty, library.totals.units == 2, library.totals.soldUnits == 0 else {
                return fail("Undo did not restore inventory")
            }

            let leftovers = library.lots.map { ($0.id, $0.quantity) }
            for (id, quantity) in leftovers {
                guard library.removeCopies(id: id, quantity: quantity) != nil else {
                    return fail("Remove failed")
                }
            }
            guard library.lots.isEmpty, library.totals.units == 0 else {
                return fail("Inventory was not cleared")
            }

            let snapshotCount = library.snapshots.count
            let reloaded = Library()
            guard reloaded.lots.isEmpty,
                  reloaded.sales.isEmpty,
                  reloaded.snapshots.count == snapshotCount,
                  reloaded.collections.contains(where: { $0.name == "Main" }),
                  reloaded.shows.isEmpty else {
                return fail("Saved library did not reload (snapshots \(reloaded.snapshots.count) vs \(snapshotCount))")
            }
            guard let show = library.startShow(name: "Weekend show", notes: "Hall A") else {
                return fail("Could not start a show")
            }
            guard library.activeShow?.id == show.id else { return fail("Show did not stay open") }
            guard library.addLot(
                card: sampleCard,
                variant: "normal",
                quantity: 1,
                unitCost: 5,
                collectionID: mainID,
                acquiredAt: .now,
                notes: ""
            ) != nil,
                  library.events.contains(where: { $0.showID == show.id && $0.kind == "buy" }) else {
                return fail("A buy during a session was not logged")
            }
            guard let bought = library.lots.first(where: { $0.notes != "Trade" }),
                  library.sell(id: bought.id, quantity: 1, unitPrice: 9, date: .now, notes: "") != nil,
                  library.sales.contains(where: { $0.showID == show.id }) else {
                return fail("A sale during a session was not logged")
            }
            guard library.addLot(
                card: sampleCard,
                variant: "normal",
                quantity: 1,
                unitCost: 4,
                collectionID: mainID,
                acquiredAt: .now,
                notes: ""
            ) != nil,
                  let given = library.lots.first(where: { abs($0.averageCost - 4) < 0.001 }) else {
                return fail("Could not add the card being traded away")
            }
            guard library.addTrade(
                lines: [(card: sampleCard, variant: "normal", quantity: 1, unitCost: TradeCost.unitCost(market: 10, percent: 80), condition: nil, market: nil)],
                outgoing: [(id: given.id, quantity: 1, unitPrice: TradeCost.unitCost(market: 10, percent: 80))],
                collectionID: mainID,
                acquiredAt: .now,
                percent: 80
            ) != nil,
                  !library.lots.contains(where: { $0.id == given.id }),
                  library.lots.contains(where: { $0.notes == "Trade" && abs($0.averageCost - 8) < 0.001 }),
                  library.sales.contains(where: { $0.notes == "Trade" && $0.showID == show.id && abs($0.unitCost - 4) < 0.001 && abs($0.unitPrice - 8) < 0.001 }),
                  library.events.contains(where: { $0.showID == show.id && $0.kind == "trade" && abs($0.amount - 4) < 0.001 }),
                  cents(ShowMath.combined(library.sales.filter { $0.showID == show.id }).revenue) == 900 else {
                return fail("A trade during a session was not logged")
            }
            guard library.endShow()?.id == show.id, library.activeShow == nil else {
                return fail("Show did not end")
            }
            let saved = Library()
            guard saved.shows.count == 1,
                  saved.shows[0].name == "Weekend show",
                  saved.shows[0].endedAt != nil,
                  saved.events.contains(where: { $0.kind == "buy" }),
                  saved.events.contains(where: { $0.kind == "trade" }),
                  saved.sales.contains(where: { $0.showID == show.id }) else {
                return fail("Show log was not saved")
            }
            guard library.addLot(
                card: sampleCard,
                variant: "normal",
                quantity: 1,
                unitCost: 20,
                collectionID: mainID,
                acquiredAt: .now,
                notes: "",
                grade: .psa10,
                market: 80
            ) != nil,
                  let slab = library.lots.first(where: { $0.grade == "PSA 10" }),
                  slab.condition == nil,
                  cents(slab.priceOverride) == 8000,
                  cents(slab.marketPrice) == 8000,
                  cents(slab.averageCost) == 2000,
                  cents(PortfolioMath.unitMarket(slab, quote: TCGPrice(low: nil, mid: nil, high: nil, market: 1, directLow: nil))) == 8000
            else {
                return fail("A PSA card did not keep the typed market")
            }
            guard library.addLot(
                card: sampleCard,
                variant: "normal",
                quantity: 1,
                unitCost: 20,
                collectionID: mainID,
                acquiredAt: .now,
                notes: "",
                grade: .psa9,
                market: nil
            ) == nil else {
                return fail("A PSA card was added without a market")
            }
            let reloadedSlab = Library()
            guard reloadedSlab.lots.contains(where: { $0.grade == "PSA 10" && cents($0.priceOverride) == 8000 }) else {
                return fail("A PSA card did not reload with its typed market")
            }
            guard library.addBundle(
                lines: [(card: sampleCard, variant: "normal", quantity: 1, unitCost: 12, listPrice: nil, condition: nil, grade: "PSA 9", market: 40)],
                collectionID: mainID,
                acquiredAt: .now
            ) != nil,
                  library.lots.contains(where: { $0.grade == "PSA 9" && cents($0.priceOverride) == 4000 && cents($0.averageCost) == 1200 })
            else {
                return fail("A PSA card in a bundle did not keep the typed market")
            }
            guard library.removeCopies(id: slab.id, quantity: 1) != nil,
                  let bundled = library.lots.first(where: { $0.grade == "PSA 9" }),
                  library.removeCopies(id: bundled.id, quantity: 1) != nil,
                  !library.lots.contains(where: { $0.grade != nil })
            else {
                return fail("PSA test cards were not removed")
            }
            let oldLot = """
            {"id":"\(UUID().uuidString)","collectionID":"\(UUID().uuidString)","cardID":"c","name":"Old","setName":"Base","setID":"base","number":"1","rarity":"","imageSmall":"","imageLarge":"","variant":"normal","quantity":1,"averageCost":1,"acquiredAt":"2020-01-01T00:00:00Z","notes":""}
            """
            let oldDecoder = JSONDecoder()
            oldDecoder.dateDecodingStrategy = .iso8601
            let decodedLot = try oldDecoder.decode(Lot.self, from: Data(oldLot.utf8))
            guard decodedLot.grade == nil, decodedLot.name == "Old" else {
                return fail("An older card without a grade could not be read")
            }
            // Sync merge: a lot arrives, is edited on another device, then deleted there.
            let beforeSync = library.lots.count
            var synced = decodedLot
            synced.collectionID = library.collections.first?.id ?? synced.collectionID
            library.applySync(SyncChange(lots: [synced]), replacingBlankStart: false)
            var edited = synced
            edited.quantity = 3
            library.applySync(SyncChange(lots: [edited, edited]), replacingBlankStart: false)
            guard library.lots.count == beforeSync + 1,
                  library.lots.first(where: { $0.id == synced.id })?.quantity == 3 else {
                return fail("Sync did not merge an incoming card")
            }
            library.applySync(SyncChange(deleted: [.lot: [synced.id]]), replacingBlankStart: false)
            guard library.lots.count == beforeSync, !library.lots.contains(where: { $0.id == synced.id }) else {
                return fail("Sync did not remove a deleted card")
            }
            print("SELF_CHECK_OK value=\(library.totals.marketValue) snapshots=\(library.snapshots.count)")
            return 0
        } catch {
            return fail(error.localizedDescription)
        }
    }

    private static func sampleSale(collectionID: UUID, collectionName: String, quantity: Int, unitCost: Double, unitPrice: Double) -> SaleRecord {
        SaleRecord(
            id: UUID(),
            lotID: nil,
            collectionID: collectionID,
            collectionName: collectionName,
            cardID: "card",
            name: "Eevee",
            setName: "Jungle",
            number: "51",
            printedTotal: 64,
            imageSmall: "",
            variant: "normal",
            quantity: quantity,
            unitCost: unitCost,
            unitPrice: unitPrice,
            marketPrice: nil,
            soldAt: .now,
            notes: "",
            showID: nil
        )
    }

    private static func cents(_ value: Double?) -> Int {
        Int(((value ?? -1) * 100).rounded())
    }

    private static func fail(_ message: String) -> Int32 {
        fputs("SELF_CHECK_FAIL \(message)\n", stderr)
        return 1
    }
}
