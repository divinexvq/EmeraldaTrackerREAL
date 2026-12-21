import CoreGraphics
import Foundation
import ImageIO

// Checks for the Card Identifier features: the fingerprint, labels and eBay rows must match the
// Python originals, and (in CI) the recognizer is run on test photos against the real index.

enum CardToolsCheck {
    static func offline() -> String? {
        guard let url = Bundle.main.url(forResource: "FingerprintVectors", withExtension: "json"), let data = try? Data(contentsOf: url) else {
            return "Fingerprint vectors missing from the app"
        }
        if let problem = CardFingerprint.selfCheck(vectorsJSON: data) { return problem }
        if let problem = LabelPrinter.selfCheck() { return problem }
        let item = EbayCSV.Item(name: "Charizard ex", set: "Obsidian Flames", number: "125/197", rarity: "Double Rare", year: "2023", japanese: false,
                                variant: "holofoil", price: 12, quantity: 1, condition: "Near Mint", photos: ["https://files.catbox.moe/a.jpg"])
        let row = EbayCSV.row(item, options: EbayOptions(), sku: "B11-0001")
        guard row.count == 81, row[4] == "Pokemon Charizard ex 125/197 Obsidian Flames English Double Rare", row[10] == "12",
              row[18] == "Near mint or better - (ID: 400010)" else { return "eBay listing row differs from the Card Identifier" }
        let label = LabelRenderer.render(.priceTemplate, fields: LabelSample.fields)
        guard label.width == 208, label.bits.contains(1) else { return "Price label didn't render" }
        print("CARD_TOOLS_OK fingerprint labels ebay")
        return nil
    }

    /// --card-check <folder>: folder holds card-index.bin.deflate, card-catalog.json.deflate and test photos (*.jpg).
    @MainActor
    static func recognize(folder: String) async -> Int32 {
        let dir = URL(fileURLWithPath: folder)
        let store = CardIndexStore.shared
        do {
            try store.load(indexFile: dir.appendingPathComponent("card-index.bin.deflate"), catalogFile: dir.appendingPathComponent("card-catalog.json.deflate"))
        } catch {
            print("CARD_CHECK_FAIL index: \(error)")
            return 1
        }
        guard let data = store.data else { return 1 }
        setvbuf(stdout, nil, _IOLBF, 0)
        CardRecognizer.debugLog = true
        print("index: \(data.ids.count) cards")
        let photos = ((try? FileManager.default.contentsOfDirectory(atPath: folder)) ?? []).filter { $0.hasSuffix(".jpg") }.sorted()
        for name in photos {
            guard let source = CGImageSourceCreateWithURL(dir.appendingPathComponent(name) as CFURL, nil),
                  let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { continue }
            var start = Date()
            let quick = await CardRecognizer.identify(photo: image, index: data, check: false)
            print("\(name) fingerprints only (\(String(format: "%.1f", Date().timeIntervalSince(start)))s): " + quick.map { $0.matches.first.map { "\($0.card.name) \($0.card.number) [\($0.card.set)] \(Int($0.hash)) \($0.confidence.rawValue)" } ?? ($0.isBack ? "back" : "none") }.joined(separator: " | "))
            start = Date()
            let found = await CardRecognizer.identify(photo: image, index: data)
            let summary = found.map { f -> String in
                if f.isBack { return "back" }
                guard let m = f.matches.first else { return "none" }
                return "\(m.card.name) \(m.card.number) [\(m.card.set)] hash \(Int(m.hash))\(m.featureDistance.map { String(format: " pic %.3f", $0) } ?? "") \(m.confidence.rawValue)"
            }
            print("\(name): \(found.count) cards in \(String(format: "%.1f", Date().timeIntervalSince(start)))s — \(summary.joined(separator: " | "))")
        }
        print("CARD_CHECK_DONE")
        return 0
    }
}
