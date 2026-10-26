import AppKit
import Foundation

// Hidden test command: PokemonTracker --identify-photo photo1.jpg photo2.jpg
// Prints what was read and the top matches without opening the library.

enum PhotoIDCommand {
    static func run(paths: [String]) async -> Int32 {
        guard !paths.isEmpty else {
            print("PHOTO_ID_FAIL no photos given")
            return 1
        }
        let matcher = CardMatcher()
        for path in paths {
            print("\n==== \(URL(fileURLWithPath: path).lastPathComponent)")
            let url = URL(fileURLWithPath: path)
            let loaded = await Task.detached(priority: .userInitiated, operation: { PhotoReader.loadImage(url) }).value
            guard let image = loaded else {
                print("Couldn’t open this file as an image.")
                continue
            }
            let search = await Task.detached(priority: .userInitiated, operation: { CardFinder.findCards(in: image) }).value
            if search.cards.count >= 2 {
                print("bulk: \(search.summary)")
                for (index, card) in search.cards.enumerated() {
                    print("\n---- card \(index + 1) of \(search.cards.count)")
                    await identify(card.crop, alreadyCropped: true, debugName: url.deletingPathExtension().lastPathComponent + "-\(index + 1)", matcher: matcher)
                }
                continue
            }
            await identify(image, alreadyCropped: false, debugName: url.deletingPathExtension().lastPathComponent, matcher: matcher)
        }
        print("\nPHOTO_ID_DONE")
        return 0
    }

    /// Hidden: PokemonTracker --find-cards photo.jpg
    /// Prints how many cards were cut out of each photo, including filled sleeve pockets. No prices.
    static func find(paths: [String]) async -> Int32 {
        guard !paths.isEmpty else {
            print("FIND_CARDS_FAIL no photos given")
            return 1
        }
        for path in paths {
            let url = URL(fileURLWithPath: path)
            print("\n==== \(url.lastPathComponent)")
            let found = await Task.detached(priority: .userInitiated) { () -> (CardSearch, CardSearch)? in
                guard let image = PhotoReader.loadImage(url) else { return nil }
                return (CardFinder.findCards(in: image, keepBorderline: false), CardFinder.findCards(in: image, keepBorderline: true))
            }.value
            guard let found else {
                print("Couldn’t open this file as an image.")
                continue
            }
            print("auto count: \(found.0.cards.count)")
            print("auto summary: \(found.0.summary)")
            print("several count: \(found.1.cards.count)")
            print("several summary: \(found.1.summary)")
            for (index, card) in found.1.cards.enumerated() {
                let box = card.box
                print(String(format: "box %d: x=%.3f y=%.3f w=%.3f h=%.3f", index + 1, box.minX, box.minY, box.width, box.height))
            }
        }
        print("\nFIND_CARDS_DONE")
        return 0
    }

    /// Hidden: PokemonTracker --photo-memory
    /// Checks the saved-photo rules against a temp library path. Refuses to run on the real collection.
    static func memoryCheck() -> Int32 {
        guard let override = ProcessInfo.processInfo.environment["POKEMON_TRACKER_LIBRARY"], !override.isEmpty else {
            print("PHOTO_MEMORY_FAIL set POKEMON_TRACKER_LIBRARY to a temp file first")
            return 1
        }
        let parent = URL(fileURLWithPath: override).deletingLastPathComponent().standardizedFileURL.path
        let tmp = URL(fileURLWithPath: "/tmp").standardizedFileURL.path
        guard parent == tmp || parent.hasPrefix(tmp + "/") else {
            print("PHOTO_MEMORY_FAIL refusing to test outside a temp folder")
            return 1
        }
        if let failure = runMemoryCheck() {
            print("PHOTO_MEMORY_FAIL \(failure)")
            return 1
        }
        print("PHOTO_MEMORY_OK count=\(CardMemory.shared.count)")
        return 0
    }

    private static func identify(_ image: CGImage, alreadyCropped: Bool, debugName: String, matcher: CardMatcher) async {
        let analysis = await Task.detached(priority: .userInitiated) {
            PhotoReader.analyze(image: image, alreadyCropped: alreadyCropped)
        }.value
        let metrics = analysis.metrics.sorted { $0.key < $1.key }.map { "\($0.key)=\(String(format: "%.3f", $0.value))" }
        print("metrics: \(metrics.joined(separator: " "))")
        for issue in analysis.issues {
            print("issue [\(issue.kind.rawValue)]: \(issue.message)")
        }
        var reading = analysis.reading
        if let crop = analysis.crop, let vector = CardIndex.shared?.embed(crop) {
            let applied = CardMemory.shared.apply(to: reading, vector: vector)
            reading = applied.reading
            if let note = applied.note { print("memory: \(note)") }
        }
        print("read: name=\(reading.name) | type=\(reading.cardType) \(reading.subtypes.joined(separator: ",")) | hp=\(reading.hp) | number=\(reading.number) | set code=\(reading.setCode) | rarity=\(reading.rarity) | mark=\(reading.regulationMark)")
        print("      illus=\(reading.illustrator) | ©=\(reading.copyrightYear) wizards=\(reading.mentionsWizards) | language=\(reading.language) | stamps=\(reading.stamps.joined(separator: ",")) | attacks=\(reading.attacks.joined(separator: ",")) | abilities=\(reading.abilities.joined(separator: ","))")
        if let folder = ProcessInfo.processInfo.environment["PHOTO_ID_DEBUG"] {
            print("text: \(reading.rawText.joined(separator: " ¦ "))")
            if let crop = analysis.crop {
                let out = URL(fileURLWithPath: folder).appendingPathComponent("crop-" + debugName + ".png")
                if let data = NSBitmapImageRep(cgImage: crop).representation(using: .png, properties: [:]) {
                    try? data.write(to: out)
                }
            }
        }
        if let condition = analysis.condition {
            print("condition: \(condition.centering) | \(condition.edges) | \(condition.corners)")
        }
        guard analysis.foundCard || analysis.crop != nil else { return }
        let outcome = await matcher.match(reading: reading, art: analysis.art, photo: analysis.crop)
        if let message = outcome.message { print("message: \(message)") }
        let english = reading.englishName.isEmpty ? outcome.englishName : reading.englishName
        if !english.isEmpty {
            print("english name: \(english) (\(reading.englishName.isEmpty ? outcome.englishNameSource : reading.englishNameSource)) dex=\(reading.dexNumber)")
        }
        let labelled = outcome.matches.map { ("", $0) } + outcome.equivalents.map { ("English version ", $0) }
        for (index, (label, match)) in labelled.enumerated() {
            if !label.isEmpty { print("-- \(label)") }
            let card = match.card
            let scoreText = match.badge ?? "\(match.score)/100"
            print("#\(index + 1) \(scoreText) \(card.name) | \(card.set.name) | \(card.numberLabel) | \(card.rarity ?? "") | \(match.url)")
            print("   reason: \(match.reason)")
            for clue in match.clues { print("   · \(clue)") }
            for version in match.versions {
                let market = version.market.map { String(format: "$%.2f", $0) } ?? "—"
                let mid = version.mid.map { String(format: "$%.2f", $0) } ?? "—"
                let low = version.low.map { String(format: "$%.2f", $0) } ?? "—"
                let chosen = version.printing == match.suggestedVersion ? " (suggested)" : ""
                let updated = version.marketUpdated.map { $0.formatted(date: .abbreviated, time: .shortened) } ?? "no date"
                print("   version \(version.printing)\(chosen): market \(market) (updated \(updated)) mid \(mid) low \(low) from \(version.listings) NM listings")
            }
            for note in match.unverified { print("   ? \(note)") }
        }
    }

    /// Rules for saved photos, using made-up embeddings. Touches only the temp folder from POKEMON_TRACKER_LIBRARY.
    private static func runMemoryCheck() -> String? {
        let memory = CardMemory.shared
        memory.forgetAll()
        memory.reloadFromDisk()
        if memory.count != 0 { return "store was not empty after forget" }

        func angled(_ cosine: Float) -> [Float] {
            var vector = [Float](repeating: 0, count: CardMemory.dimension)
            vector[0] = cosine
            vector[1] = sqrt(max(0, 1 - cosine * cosine))
            return vector
        }
        let same = angled(1)
        let far = angled(0)

        let blank = CardReading()
        var typed = CardReading()
        typed.number = "19/50"
        typed.name = "Mesprit"
        let fills = CardMemory.fieldChanges(before: blank, after: typed)
        if fills["number"]?.filledEmpty != true || fills["name"]?.filledEmpty != true {
            return "typed blanks were not marked as filled in"
        }
        var predicted = CardReading()
        predicted.name = "Emolga"
        predicted.number = "4/102"
        var corrected = predicted
        corrected.name = "Mesprit"
        corrected.setCode = "SV8a"
        corrected.stamps = ["1st Edition"]
        let changes = CardMemory.fieldChanges(before: predicted, after: corrected)
        if changes["name"]?.filledEmpty != false { return "a changed name was marked as a blank" }
        if changes["setCode"]?.filledEmpty != true { return "a new set code was not marked as a blank" }
        if changes["firstEdition"]?.value != "yes" { return "1st Edition change was not saved" }
        if CardMemory.fieldChanges(before: predicted, after: predicted).isEmpty == false { return "an unchanged read was saved" }

        memory.rememberFields(["number": CardMemory.FieldNote(value: "19/50", filledEmpty: true)], fromBulk: true, embedding: same)
        let filled = memory.apply(to: CardReading(), vector: same)
        if filled.reading.number != "19/50" || filled.note?.contains("typed") != true { return "the same photo did not reuse the typed number" }
        let different = memory.apply(to: CardReading(), vector: far)
        if !different.reading.number.isEmpty || different.note != nil { return "a different photo reused the number" }
        if !memory.apply(to: CardReading(), vector: angled(0.90)).reading.number.isEmpty { return "a lookalike filled the number" }
        if memory.apply(to: CardReading(), vector: angled(0.92)).reading.number != "19/50" { return "a close photo did not fill the number" }

        memory.rememberFields(["name": CardMemory.FieldNote(value: "Mesprit", filledEmpty: false)], fromBulk: false, embedding: same)
        var wrong = CardReading()
        wrong.name = "Emolga"
        let replaced = memory.apply(to: wrong, vector: same)
        if replaced.reading.name != "Mesprit" || replaced.note?.contains("corrected") != true { return "the same photo did not use the corrected name" }
        var keep = CardReading()
        keep.name = "Emolga"
        let partial = memory.apply(to: keep, vector: angled(0.92))
        if partial.reading.name != "Emolga" { return "a less similar photo overwrote the name" }
        if partial.reading.number != "19/50" { return "a close photo dropped the typed number" }
        if memory.apply(to: keep, vector: angled(0.96)).reading.name != "Mesprit" { return "a very close photo did not use the corrected name" }
        if memory.bestCard(for: same, libraryBest: 0.5) != nil { return "text with no card was treated as a card" }

        memory.rememberCard(
            libraryID: nil, productID: "555001", name: "Mesprit", setName: "Ultra Force", number: "19/50",
            printing: "Holofoil", fromBulk: true, pickedFromSearch: true, embedding: same
        )
        guard let won = memory.bestCard(for: same, libraryBest: 0.80) else { return "saved photo did not beat a weak library match" }
        if won.example.productID != "555001" || won.example.printing != "Holofoil" { return "saved card details did not stick" }
        if !won.sentence.contains("picked before") || !won.sentence.contains("1.00") { return "picked sentence did not include similarity" }
        if memory.bestCard(for: same, libraryBest: 0.99) != nil { return "saved photo outranked a nearer official image" }
        if memory.bestCard(for: angled(0.90), libraryBest: 0.80)?.example.productID != "555001" { return "saved photo lost to a weak official image" }
        if memory.bestCard(for: angled(0.87), libraryBest: 0.85) != nil { return "an unsure photo beat the library" }

        memory.rememberCard(
            libraryID: "lib-1", productID: "555001", name: "Mesprit", setName: "Ultra Force", number: "19/50",
            printing: nil, fromBulk: true, pickedFromSearch: false, embedding: same
        )
        guard let confirmed = memory.bestCard(for: same, libraryBest: 0.80) else { return "confirmed card was not saved" }
        if confirmed.example.pickedFromSearch || confirmed.example.libraryID != "lib-1" || !confirmed.sentence.contains("confirmed before") {
            return "confirming the card did not update the saved photo"
        }

        memory.reloadFromDisk()
        guard memory.bestCard(for: same, libraryBest: 0.80)?.example.productID == "555001" else { return "saved photo did not reload" }
        let restored = memory.apply(to: CardReading(), vector: same)
        if restored.reading.number != "19/50" || restored.reading.name != "Mesprit" { return "corrections did not reload" }

        memory.forgetAll()
        let extra = CardMemory.cap + 5
        for index in 0..<extra {
            var vector = [Float](repeating: 0, count: CardMemory.dimension)
            let primary = index % CardMemory.dimension
            let secondary = (index / CardMemory.dimension + 7) % CardMemory.dimension
            vector[primary] = 1
            if secondary != primary { vector[secondary] = 0.5 }
            let norm = sqrt(vector.reduce(0) { $0 + $1 * $1 })
            memory.rememberCard(
                libraryID: nil, productID: "cap-\(index)", name: "Card", setName: "Set", number: "\(index)",
                printing: nil, fromBulk: false, pickedFromSearch: false, embedding: vector.map { $0 / norm }
            )
        }
        if memory.count != CardMemory.cap { return "cap kept \(memory.count) photos" }
        var oldest = [Float](repeating: 0, count: CardMemory.dimension)
        oldest[0] = 1
        oldest[7] = 0.5
        let oldestNorm = sqrt(oldest.reduce(0) { $0 + $1 * $1 })
        if memory.bestCard(for: oldest.map { $0 / oldestNorm }, libraryBest: 0.2) != nil { return "oldest photo was kept past the cap" }
        var newest = [Float](repeating: 0, count: CardMemory.dimension)
        let last = extra - 1
        newest[last % CardMemory.dimension] = 1
        let newestSecondary = (last / CardMemory.dimension + 7) % CardMemory.dimension
        if newestSecondary != last % CardMemory.dimension { newest[newestSecondary] = 0.5 }
        let newestNorm = sqrt(newest.reduce(0) { $0 + $1 * $1 })
        if memory.bestCard(for: newest.map { $0 / newestNorm }, libraryBest: 0.2)?.example.productID != "cap-\(last)" {
            return "newest photo was dropped"
        }

        memory.forgetAll()
        memory.reloadFromDisk()
        if memory.count != 0 { return "forget left photos behind" }
        if FileManager.default.fileExists(atPath: CardMemory.jsonURL().path) || FileManager.default.fileExists(atPath: CardMemory.vectorURL().path) {
            return "forget left the saved files in place"
        }
        return nil
    }
}
