import AppKit
import ImageIO
import Observation
import SwiftUI
import UniformTypeIdentifiers

// MARK: - Model

struct ScanPhoto: Identifiable {
    enum Status: Equatable {
        case queued
        case looking
        case reading
        case matching
        case done
        case failed(String)

        var label: String {
            switch self {
            case .queued: "Waiting"
            case .looking: "Recognising cards…"
            case .reading: "Claude is reading…"
            case .matching: "Finding on TCGplayer…"
            case .done: "Done"
            case .failed(let message): message
            }
        }

        var busy: Bool { self == .queued || self == .looking || self == .reading || self == .matching }
    }

    enum Method { case offline, claude }

    /// A scanned page: where its cards are saved, and whether it holds fronts or backs.
    struct ScanPage {
        enum Side { case front, back, detect }
        var folder: URL
        var borderMM: Double
        var dpi: Double
        var side: Side
    }

    let id = UUID()
    var url: URL
    var name: String
    var preview: NSImage?
    var full: CGImage?
    var status: Status = .queued
    var cardIDs: [UUID] = []
    var notes: String?
    var tokens = 0
    var addedAt = Date()
    var method: Method?
    var scan: ScanPage?
    var pairedWith: UUID?
}

struct ScanCard: Identifiable {
    let id = UUID()
    var photoID: UUID
    var read: CardRead
    var crop: NSImage?
    var candidates: [RemoteCard] = []
    var chosenID: String?
    var matching = true
    var actions: Set<String> = []
    var matches: [CardRecognizer.Match]?
    var corners: CardQuad?
    var photoPaths: [String] = []
    var backCrop: NSImage?

    var chosen: RemoteCard? {
        guard let chosenID else { return nil }
        return candidates.first { $0.id == chosenID }
    }

    var price: Double? {
        guard let chosen else { return nil }
        let variant = read.variantKey.flatMap { chosen.priceMap[$0] != nil ? $0 : nil }
            ?? VariantName.preferred(in: chosen.priceMap, rarity: chosen.rarity)
        return variant.flatMap { chosen.priceMap[$0]?.best }
    }
}

enum ScanSelection: Hashable {
    case photo(UUID)
    case card(UUID)
}

@MainActor
@Observable
final class CardScanStore {
    static let shared = CardScanStore()

    var photos: [ScanPhoto] = []
    var cards: [UUID: ScanCard] = [:]
    var selection: ScanSelection?

    @ObservationIgnored private var running = 0
    @ObservationIgnored private let api = PokemonAPI()
    private let concurrency = 2

    private init() {}

    var allCards: [ScanCard] {
        photos.flatMap { photo in photo.cardIDs.compactMap { cards[$0] } }
    }

    var busy: Bool { photos.contains { $0.status.busy } }

    var selectedCard: ScanCard? {
        if case .card(let id) = selection { return cards[id] }
        return nil
    }

    var selectedPhoto: ScanPhoto? {
        switch selection {
        case .photo(let id): photos.first { $0.id == id }
        case .card(let id): cards[id].flatMap { card in photos.first { $0.id == card.photoID } }
        case nil: nil
        }
    }

    // MARK: Adding photos

    func add(_ urls: [URL], scan: ScanPhoto.ScanPage? = nil) {
        let images = urls.filter { url in
            let type = UTType(filenameExtension: url.pathExtension.lowercased())
            return type?.conforms(to: .image) ?? false
        }
        guard !images.isEmpty else { return }
        for url in images {
            var photo = ScanPhoto(url: url, name: url.deletingPathExtension().lastPathComponent)
            photo.scan = scan
            if let thumb = ClaudeCardID.loadImage(url, maxPixel: 240) {
                photo.preview = NSImage(cgImage: thumb, size: NSSize(width: thumb.width, height: thumb.height))
            }
            photos.insert(photo, at: 0)
            if selection == nil { selection = .photo(photo.id) }
        }
        SoundFX.shared.play(.whoosh)
        pump()
    }

    /// Images or image files on the clipboard.
    func paste() {
        let board = NSPasteboard.general
        if let urls = board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL], !urls.isEmpty {
            add(urls)
            return
        }
        guard let image = NSImage(pasteboard: board),
              let tiff = image.tiffRepresentation,
              let bitmap = NSBitmapImageRep(data: tiff),
              let data = bitmap.representation(using: .jpeg, properties: [.compressionFactor: 0.92]) else { return }
        let url = Self.tempFolder.appendingPathComponent("Pasted \(Date().formatted(.dateTime.hour().minute().second())).jpg")
        if (try? data.write(to: url)) != nil { add([url]) }
    }

    static let tempFolder: URL = {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("PhotoID", isDirectory: true)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder
    }()

    func retry(_ photoID: UUID, method: ScanPhoto.Method? = nil) {
        guard let index = photos.firstIndex(where: { $0.id == photoID }) else { return }
        for id in photos[index].cardIDs { cards[id] = nil }
        photos[index].cardIDs = []
        photos[index].notes = nil
        photos[index].method = method
        photos[index].status = .queued
        pump()
    }

    /// Sends one photo to Claude whatever the offline recognizer thought.
    func askClaude(_ photoID: UUID) { retry(photoID, method: .claude) }

    func remove(_ photoID: UUID) {
        guard let index = photos.firstIndex(where: { $0.id == photoID }) else { return }
        for id in photos[index].cardIDs { cards[id] = nil }
        photos.remove(at: index)
        if selectedPhoto == nil {
            selection = photos.first.map { .photo($0.id) }
        }
    }

    func clear() {
        photos.removeAll { !$0.status.busy }
        let keep = Set(photos.flatMap(\.cardIDs))
        cards = cards.filter { keep.contains($0.key) }
        selection = photos.first.map { .photo($0.id) }
    }

    // MARK: Identify

    private func pump() {
        while running < concurrency, let index = photos.lastIndex(where: { $0.status == .queued }) {
            // Scanned pages go one at a time, in order, so backs can be paired with the page before them.
            if photos[index].scan != nil, photos.contains(where: { $0.scan != nil && $0.id != photos[index].id && $0.status.busy && $0.status != .queued }) { break }
            let id = photos[index].id
            photos[index].status = photos[index].method == .claude ? .reading : .looking
            running += 1
            Task {
                await identify(id)
                running -= 1
                pump()
            }
        }
    }

    private func identify(_ photoID: UUID) async {
        guard let photo = photos.first(where: { $0.id == photoID }) else { return }
        if photo.scan?.side == .back {
            if !(await pairBacks(photoID)) { finish(photoID, note: "Card backs: there was no page of fronts before this one to pair them with.") }
            return
        }
        var offlineNote: String?
        if photo.method != .claude {
            if await identifyOffline(photoID) { return }
            offlineNote = CardIndexStore.shared.state == .failed ? "Offline recognizer: \(CardIndexStore.shared.message)" : "The offline recognizer wasn’t sure about this photo."
        }
        guard ClaudeCardID.shared.hasKey else {
            if let index = photos.firstIndex(where: { $0.id == photoID }), photos[index].cardIDs.isEmpty {
                photos[index].status = .failed("\(offlineNote ?? "No cards recognised.") Add a Claude API key in Settings to ask Claude about hard photos.")
                SoundFX.shared.play(.error)
            }
            return
        }
        if let index = photos.firstIndex(where: { $0.id == photoID }) {
            for id in photos[index].cardIDs { cards[id] = nil }
            photos[index].cardIDs = []
            photos[index].method = .claude
            photos[index].status = .reading
        }
        await identifyWithClaude(photoID)
    }

    private func finish(_ photoID: UUID, note: String? = nil) {
        guard let index = photos.firstIndex(where: { $0.id == photoID }) else { return }
        if let note { photos[index].notes = note }
        photos[index].status = .done
    }

    // MARK: Offline (the Card Identifier's way)

    /// Finds each card, fingerprints it and checks it against TCGplayer's pictures.
    /// Returns true when the results are worth keeping (at least one card it's reasonably sure of).
    private func identifyOffline(_ photoID: UUID) async -> Bool {
        guard let photo = photos.first(where: { $0.id == photoID }) else { return true }
        let store = CardIndexStore.shared
        await store.load()
        guard let data = store.data, let index = photos.firstIndex(where: { $0.id == photoID }) else { return false }
        photos[index].status = .looking
        photos[index].method = .offline
        let url = photo.url
        let result: (CGImage, [CardRecognizer.FoundCard])? = await Task.detached(priority: .userInitiated) {
            guard let image = ClaudeCardID.loadImage(url, maxPixel: 2000) else { return nil }
            return (image, await CardRecognizer.identify(photo: image, index: data))
        }.value
        guard let (image, found) = result, let i = photos.firstIndex(where: { $0.id == photoID }) else { return false }
        photos[i].full = image
        let fronts = found.filter { !$0.isBack && !$0.matches.isEmpty }
        let sure = fronts.filter { $0.matches[0].confidence == .high || $0.matches[0].confidence == .medium }
        if photo.scan?.side == .detect, fronts.isEmpty, found.contains(where: \.isBack) {
            photos[i].scan?.side = .back
            if await pairBacks(photoID) { return true }
        }
        if sure.isEmpty && (ClaudeCardID.shared.hasKey || fronts.isEmpty) { return false }
        var ids: [UUID] = []
        let w = Double(image.width), h = Double(image.height)
        for f in fronts {
            let m = f.matches[0]
            let box = f.corners.map { q -> CardRead.Box in
                let xs = q.map { Double($0.x) / w }, ys = q.map { Double($0.y) / h }
                return CardRead.Box(x: max(0, xs.min()!), y: max(0, ys.min()!), width: min(1, xs.max()!) - max(0, xs.min()!), height: min(1, ys.max()!) - max(0, ys.min()!))
            }
            let read = CardRead(name: m.card.name, language: m.card.japanese ? "Japanese" : "English", setName: m.card.set, number: m.card.number, rarity: m.card.rarity,
                                confidence: m.confidence == .alternative ? "low" : m.confidence.rawValue, box: box,
                                notes: "Recognised offline\(m.featureDistance.map { String(format: " (picture distance %.2f)", $0) } ?? "").")
            var card = ScanCard(photoID: photoID, read: read, crop: f.view.cgImage().map { NSImage(cgImage: $0, size: NSSize(width: $0.width, height: $0.height)) })
            card.matches = f.matches
            card.corners = f.corners
            cards[card.id] = card
            ids.append(card.id)
        }
        photos[i].cardIDs = ids
        photos[i].status = .matching
        let skipped = found.count - fronts.count
        if skipped > 0 { photos[i].notes = "\(skipped) card \(skipped == 1 ? "back" : "backs") skipped." }
        if ids.count == 1, selection == .photo(photoID) { selection = .card(ids[0]) }
        await withTaskGroup(of: Void.self) { group in
            for id in ids { group.addTask { @MainActor in await self.matchOffline(id) } }
        }
        await saveScanCrops(photoID)
        finish(photoID)
        SoundFX.shared.play(.success)
        return true
    }

    /// TCGplayer details for the recognised card and its look-alikes (the index uses the same product IDs).
    private func matchOffline(_ cardID: UUID) async {
        guard let matches = cards[cardID]?.matches else { return }
        var found: [RemoteCard] = []
        await withTaskGroup(of: (Int, RemoteCard?).self) { group in
            for (i, m) in matches.prefix(6).enumerated() {
                group.addTask { (i, try? await PokemonAPI().card(id: m.card.id)) }
            }
            var got: [(Int, RemoteCard)] = []
            for await (i, card) in group { if let card { got.append((i, card)) } }
            found = got.sorted { $0.0 < $1.0 }.map(\.1)
        }
        guard cards[cardID] != nil else { return }
        if found.isEmpty { await match(cardID); return }
        cards[cardID]?.candidates = found
        cards[cardID]?.chosenID = found[0].id
        cards[cardID]?.matching = false
        ImageCache.shared.prefetch(found.prefix(4).compactMap { URL(string: $0.images?.large ?? "") })
    }

    /// Scans: each card cut out with a border of the scanner's backing and saved under its name.
    private func saveScanCrops(_ photoID: UUID) async {
        guard let photo = photos.first(where: { $0.id == photoID }), let scan = photo.scan,
              let source = CGImageSourceCreateWithURL(photo.url as CFURL, nil), let full = CGImageSourceCreateImageAtIndex(source, 0, nil), let shown = photo.full else { return }
        let k = Double(full.width) / Double(shown.width)
        let border = scan.borderMM * scan.dpi / 25.4
        for id in photo.cardIDs {
            guard let card = cards[id], let q = card.corners else { continue }
            let pts = q.map { CGPoint(x: Double($0.x) * k, y: Double($0.y) * k) }
            let chosen = card.chosen
            let seq = ScannerStore.shared.takeNumber()
            let stem = "\(String(format: "%03d", seq)) \(chosen?.name ?? card.read.name) - \(chosen?.set.name ?? card.read.setName ?? "") \(card.read.number ?? "")"
            if let path = ScanCrop.save(full, corners: pts, border: border, folder: scan.folder, stem: stem) {
                cards[id]?.photoPaths = [path]
            }
        }
    }

    /// A page of card backs: pair them, by position, with the cards on the page scanned before it.
    private func pairBacks(_ photoID: UUID) async -> Bool {
        guard let index = photos.firstIndex(where: { $0.id == photoID }), let scan = photos[index].scan else { return false }
        guard let fronts = photos[(index + 1)...].first(where: { $0.scan != nil && $0.scan?.side != .back && $0.pairedWith == nil && !$0.cardIDs.isEmpty }) else { return false }
        photos[index].status = .looking
        photos[index].pairedWith = fronts.id
        let url = photos[index].url
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil), let full = CGImageSourceCreateImageAtIndex(source, 0, nil) else { return false }
        let outlines = CardRecognizer.group(CardRecognizer.findCards(in: full, maximum: 18)).map { $0[0] }
        // The back page is the front page turned over: mirror the order within each row.
        let mirrored = outlines.sorted { a, b in
            let ca = CardRecognizer.centre(a), cb = CardRecognizer.centre(b)
            let tall = abs(a[3].y - a[0].y)
            return abs(ca.y - cb.y) > tall * 0.5 ? ca.y < cb.y : ca.x > cb.x
        }
        let border = scan.borderMM * scan.dpi / 25.4
        var saved = 0
        for (i, id) in fronts.cardIDs.enumerated() where i < mirrored.count {
            guard let front = cards[id] else { continue }
            if let crop = ScanCrop.crop(full, corners: mirrored[i], border: border) {
                cards[id]?.backCrop = NSImage(cgImage: crop, size: NSSize(width: crop.width, height: crop.height))
                if let first = front.photoPaths.first {
                    let stem = ((first as NSString).lastPathComponent as NSString).deletingPathExtension + " back"
                    if let path = ScanCrop.write(crop, folder: scan.folder, stem: stem) { cards[id]?.photoPaths = [first, path]; saved += 1 }
                }
            }
        }
        if let f = photos.firstIndex(where: { $0.id == fronts.id }) { photos[f].pairedWith = photoID }
        finish(photoID, note: "Backs of “\(fronts.name)” (\(saved) saved).")
        return true
    }

    // MARK: Claude

    private func identifyWithClaude(_ photoID: UUID) async {
        guard let photo = photos.first(where: { $0.id == photoID }) else { return }
        do {
            let url = photo.url
            let (result, image) = try await Task.detached(priority: .userInitiated) {
                try await ClaudeCardID.shared.identify(photo: url)
            }.value
            guard let index = photos.firstIndex(where: { $0.id == photoID }) else { return }
            photos[index].full = image
            photos[index].notes = result.photoNotes
            photos[index].tokens = result.inputTokens + result.outputTokens
            if result.cards.isEmpty {
                photos[index].status = .failed(result.photoNotes?.isEmpty == false ? "No cards found: \(result.photoNotes!)" : "No Pokémon cards found in this photo.")
                SoundFX.shared.play(.error)
                return
            }
            photos[index].status = .matching
            var ids: [UUID] = []
            for read in result.cards {
                let crop = ClaudeCardID.crop(image, box: read.box).map { NSImage(cgImage: $0, size: NSSize(width: $0.width, height: $0.height)) }
                let card = ScanCard(photoID: photoID, read: read, crop: crop)

                cards[card.id] = card
                ids.append(card.id)
            }
            photos[index].cardIDs = ids
            if ids.count == 1, selection == .photo(photoID) { selection = .card(ids[0]) }

            await withTaskGroup(of: Void.self) { group in
                for id in ids {
                    group.addTask { @MainActor in await self.match(id) }
                }
            }
            if let index = photos.firstIndex(where: { $0.id == photoID }) {
                photos[index].status = .done
            }
            SoundFX.shared.play(.success)
        } catch {
            if let index = photos.firstIndex(where: { $0.id == photoID }) {
                photos[index].status = .failed((error as? LocalizedError)?.errorDescription ?? error.localizedDescription)
            }
            SoundFX.shared.play(.error)
        }
    }

    // MARK: Matching

    func match(_ cardID: UUID, query override: String? = nil) async {
        guard let scan = cards[cardID] else { return }
        cards[cardID]?.matching = true
        let read = scan.read
        var options = SearchOptions.standard
        if read.isJapanese {
            options.language = .japanese
        } else if (read.language ?? "").localizedCaseInsensitiveContains("english") {
            options.language = .english
        }
        options.kind = read.isSealed == true ? .sealed : .cards

        var queries: [String] = []
        if let override, !override.trimmingCharacters(in: .whitespaces).isEmpty {
            queries = [override]
            options = SearchOptions.standard
        } else {
            let number = (read.number ?? "").trimmingCharacters(in: .whitespaces)
            queries = [read.searchQuery ?? "", number.isEmpty ? "" : "\(read.name) \(number)", read.name]
        }
        var seen = Set<String>()
        queries = queries.map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty && seen.insert($0.lowercased()).inserted }

        var pool: [RemoteCard] = []
        for query in queries {
            guard let (_, page) = try? await api.search(query: query, limit: 36, options: options) else { continue }
            for card in page.data where !pool.contains(where: { $0.id == card.id }) {
                pool.append(card)
            }
            if let best = pool.map({ Self.score($0, read: read) }).max(), best >= 18, override == nil { break }
        }
        let ranked = override == nil
            ? pool.enumerated()
                .sorted { Self.score($0.element, read: read) - Double($0.offset) * 0.01 > Self.score($1.element, read: read) - Double($1.offset) * 0.01 }
                .map(\.element)
            : pool
        guard cards[cardID] != nil else { return }
        cards[cardID]?.candidates = Array(ranked.prefix(18))
        cards[cardID]?.chosenID = ranked.first?.id
        cards[cardID]?.matching = false
        ImageCache.shared.prefetch(ranked.prefix(8).compactMap { URL(string: $0.images?.large ?? "") })
    }

    func choose(_ remote: RemoteCard, for cardID: UUID) {
        guard cards[cardID] != nil else { return }
        if !(cards[cardID]?.candidates.contains(where: { $0.id == remote.id }) ?? false) {
            cards[cardID]?.candidates.insert(remote, at: 0)
        }
        cards[cardID]?.chosenID = remote.id
        SoundFX.shared.play(.select)
    }

    func mark(_ cardID: UUID, _ action: String) {
        cards[cardID]?.actions.insert(action)
    }

    /// How well a TCGplayer product fits what Claude read.
    static func score(_ card: RemoteCard, read: CardRead) -> Double {
        var score = 0.0
        if let wanted = read.number, !wanted.isEmpty {
            let a = numberParts(wanted)
            let b = numberParts(card.number ?? "")
            if !a.head.isEmpty && a.head == b.head {
                score += 12
                if !a.total.isEmpty && a.total == b.total { score += 3 }
            } else if !a.head.isEmpty && !b.head.isEmpty {
                score -= 4
            }
        }
        if let code = read.setCode?.lowercased().filter({ $0.isLetter || $0.isNumber }), !code.isEmpty {
            let mine = (card.set.code ?? "").lowercased().filter { $0.isLetter || $0.isNumber }
            let setName = card.set.name.lowercased().filter { $0.isLetter || $0.isNumber }
            if mine == code || setName.hasPrefix(code) { score += 8 }
        }
        if let setName = read.setName, !setName.isEmpty {
            let wanted = Set(SetIndex.tokens(SetIndex.coreName(setName))).subtracting(SetIndex.stopwords)
            let have = Set(SetIndex.tokens(card.set.name))
            if !wanted.isEmpty {
                score += 6 * Double(wanted.intersection(have).count) / Double(wanted.count)
            }
        }
        let nameTokens = SetIndex.tokens(read.name).filter { $0.count > 1 || $0 == "v" }
        if !nameTokens.isEmpty {
            let have = Set(SetIndex.tokens(card.name))
            let hit = nameTokens.filter { have.contains($0) }.count
            score += 6 * Double(hit) / Double(nameTokens.count)
        }
        if let rarity = read.rarity, !rarity.isEmpty, let mine = card.rarity,
           mine.localizedCaseInsensitiveContains(rarity) || rarity.localizedCaseInsensitiveContains(mine) {
            score += 2
        }
        if read.isJapanese == (card.set.series == "Japan") { score += 1.5 }
        return score
    }

    static func numberParts(_ text: String) -> (head: String, total: String) {
        let cleaned = text.lowercased().replacingOccurrences(of: " ", with: "")
        let pieces = cleaned.split(separator: "/", maxSplits: 1).map(String.init)
        func strip(_ part: String) -> String {
            var out = ""
            var digits = ""
            for character in part {
                if character.isNumber {
                    digits.append(character)
                } else {
                    if !digits.isEmpty { out += String(Int(digits) ?? 0); digits = "" }
                    if character.isLetter { out.append(character) }
                }
            }
            if !digits.isEmpty { out += String(Int(digits) ?? 0) }
            return out
        }
        return (strip(pieces.first ?? ""), pieces.count > 1 ? strip(pieces[1]) : "")
    }

    // MARK: Export

    func spreadsheet() -> String {
        func cell(_ text: String?) -> String {
            let value = text ?? ""
            return "\"" + value.replacingOccurrences(of: "\"", with: "\"\"") + "\""
        }
        var lines = ["Photo,Position,Name,Printed name,Language,Set,Set code,Number,Rarity,Finish,Condition,Graded,Confidence,TCGplayer product,TCGplayer name,Market USD,Link"]
        for photo in photos {
            for id in photo.cardIDs {
                guard let card = cards[id] else { continue }
                let read = card.read
                let graded = read.graded.map { [$0.company, $0.grade].compactMap { $0 }.joined(separator: " ") }
                lines.append([
                    cell(photo.name), cell(read.position), cell(read.name), cell(read.namePrinted), cell(read.language),
                    cell(read.setName), cell(read.setCode), cell(read.number), cell(read.rarity), cell(read.variant),
                    cell(read.condition?.grade), cell(graded), cell(read.confidence),
                    cell(card.chosen?.id), cell(card.chosen?.name), cell(card.price.map { String(format: "%.2f", $0) }),
                    cell(card.chosen?.tcgplayer?.url)
                ].joined(separator: ","))
            }
        }
        return lines.joined(separator: "\n")
    }
}

// MARK: - Phone

@MainActor
@Observable
final class PhoneLinkState {
    static let shared = PhoneLinkState()
    var url: URL?
    var count = 0
    private init() {}
}

struct PhoneQRSheet: View {
    var onClose: () -> Void
    @State private var image: CGImage?
    @State private var url: URL?
    @State private var message: String?
    private var link = PhoneLinkState.shared

    init(onClose: @escaping () -> Void) {
        self.onClose = onClose
    }

    var body: some View {
        let count = link.count
        VStack(alignment: .leading, spacing: 14) {
            Text("Photo from your phone")
                .font(.system(size: 18, weight: .semibold, design: .rounded))
                .foregroundStyle(Theme.text)
            Text("Scan this code with your phone’s camera. Take a photo, or choose one, and it’s sent straight to Photo ID. Closing this keeps the code active, so you can keep sending photos.")
                .font(.system(size: 13))
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
            Group {
                if let image {
                    Image(decorative: image, scale: 1)
                        .interpolation(.none)
                        .resizable()
                        .scaledToFit()
                } else if let message {
                    Text(message)
                        .font(.system(size: 13))
                        .foregroundStyle(Theme.down)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    ProgressView()
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .frame(width: 220, height: 220)
            .frame(maxWidth: .infinity)
            .background(Color.white)
            .clipShape(RoundedRectangle(cornerRadius: 10))
            if let url {
                Text(url.absoluteString)
                    .font(.system(size: 12, design: .monospaced))
                    .foregroundStyle(Theme.faint)
                    .textSelection(.enabled)
            }
            Text(count == 0 ? "No photos yet." : "\(count) photo\(count == 1 ? "" : "s") added.")
                .font(.system(size: 13, weight: .medium))
                .foregroundStyle(Theme.text)
                .contentTransition(.numericText())
            Text("Your phone and this Mac need to be on the same Wi-Fi. If the Mac asks to allow incoming connections, choose Allow.")
                .font(.system(size: 12))
                .foregroundStyle(Theme.faint)
                .fixedSize(horizontal: false, vertical: true)
            HStack {
                Spacer()
                Button("Done", action: onClose)
                    .buttonStyle(GoldButtonStyle())
            }
        }
        .padding(22)
        .frame(width: 420)
        .background(ScreenBackground())
        .task { await load() }
    }

    private func load() async {
        do {
            let result = try await PhonePhotoServer.shared.start { fileURL in
                Task { @MainActor in
                    CardScanStore.shared.add([fileURL])
                    PhoneLinkState.shared.count += 1
                }
            }
            if link.url != result.url {
                link.count = 0
                link.url = result.url
            }
            image = PhonePhotoServer.qrCode(result.url.absoluteString) ?? result.qr
            url = result.url
            message = nil
        } catch {
            message = error.localizedDescription
        }
    }
}

// MARK: - Page

struct PhotoIDView: View {
    @Environment(Library.self) private var library
    @Environment(Session.self) private var session
    @State private var store = CardScanStore.shared
    @State private var showingPhone = false
    @State private var showingCamera = false
    @State private var showingScanner = false
    @State private var index = CardIndexStore.shared
    @State private var dropTargeted = false
    @State private var hasKey = ClaudeCardID.shared.hasKey

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
                .padding(.horizontal, 28)
                .padding(.top, 26)
                .padding(.bottom, 16)
            if index.state == .loading || index.state == .failed {
                HStack(spacing: 8) {
                    if index.state == .loading { ProgressView().controlSize(.small) } else { Image(systemName: "exclamationmark.triangle").foregroundStyle(Theme.down) }
                    Text(index.state == .loading ? index.message : "The offline card index couldn’t load: \(index.message)")
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.muted)
                    if index.state == .failed {
                        Button("Try again") { Task { await index.load(force: true) } }.buttonStyle(QuietButtonStyle())
                    }
                }
                .padding(.horizontal, 28)
                .padding(.bottom, 12)
            }
            if !hasKey && index.state == .failed {
                keyBanner
                    .padding(.horizontal, 28)
                    .padding(.bottom, 14)
            }
            if store.photos.isEmpty {
                dropZone
                    .padding(.horizontal, 28)
                    .padding(.bottom, 28)
            } else {
                HStack(spacing: 0) {
                    PhotoList(store: store)
                        .frame(width: 320)
                    Rectangle().fill(Theme.line).frame(width: 1)
                    detail
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
                .overlay(Rectangle().fill(Theme.line).frame(height: 1), alignment: .top)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(ScreenBackground())
        .overlay {
            if dropTargeted {
                RoundedRectangle(cornerRadius: 20, style: .continuous)
                    .strokeBorder(Theme.gold, style: StrokeStyle(lineWidth: 2, dash: [8, 6]))
                    .background(Theme.goldDim.opacity(0.5), in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                    .padding(14)
                    .allowsHitTesting(false)
                    .transition(.opacity)
            }
        }
        .animation(Motion.quick, value: dropTargeted)
        .dropDestination(for: URL.self) { urls, _ in
            store.add(urls)
            return true
        } isTargeted: { dropTargeted = $0 }
        .importsItemProviders([.image]) { providers in
            importFromDevice(providers)
            return true
        }
        .onPasteCommand(of: [.image, .fileURL, .png, .jpeg, .tiff]) { _ in
            store.paste()
        }
        .sheet(isPresented: $showingPhone) {
            PhoneQRSheet { showingPhone = false }
        }
        .sheet(isPresented: $showingCamera) {
            CameraCaptureSheet { showingCamera = false }
        }
        .sheet(isPresented: $showingScanner) {
            ScannerSheet { showingScanner = false }
        }
        .task { await CardIndexStore.shared.load() }
        .onAppear { hasKey = ClaudeCardID.shared.hasKey }
        .onReceive(NotificationCenter.default.publisher(for: .claudeKeyChanged)) { _ in
            hasKey = ClaudeCardID.shared.hasKey
        }
    }

    private var header: some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Photo ID")
                    .font(.system(size: 30, weight: .bold, design: .rounded))
                    .foregroundStyle(Theme.text)
                Text("Drop in photos, use the camera or scan. Cards are recognised on this Mac against every card on TCGplayer; Claude helps with the hard ones.")
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 8)
            if !store.photos.isEmpty {
                Menu {
                    Button("Paste photo  ⌘V") { store.paste() }
                    Button("Save spreadsheet…", action: exportSpreadsheet)
                    Divider()
                    Button("Clear finished photos") {
                        withAnimation(Motion.smooth) { store.clear() }
                    }
                } label: {
                    Image(systemName: "ellipsis.circle")
                        .font(.system(size: 16))
                        .foregroundStyle(Theme.muted)
                }
                .menuStyle(.borderlessButton)
                .menuIndicator(.hidden)
                .fixedSize()
            }
            Button {
                showingScanner = true
            } label: {
                Label("Scanner", systemImage: "scanner")
            }
            .buttonStyle(QuietButtonStyle())
            Button {
                showingCamera = true
            } label: {
                Label("Camera", systemImage: "camera")
            }
            .buttonStyle(QuietButtonStyle())
            Button {
                showingPhone = true
            } label: {
                Label("Phone", systemImage: "qrcode")
            }
            .buttonStyle(QuietButtonStyle())
            Button(action: choosePhotos) {
                Label("Add photos", systemImage: "photo.badge.plus")
            }
            .buttonStyle(GoldButtonStyle())
            .keyboardShortcut("o", modifiers: .command)
        }
    }

    private var keyBanner: some View {
        HStack(spacing: 12) {
            Image(systemName: "key.fill")
                .foregroundStyle(Theme.premium)
            VStack(alignment: .leading, spacing: 2) {
                Text("Add your Claude API key to identify photos")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.text)
                Text("Get one at console.anthropic.com, then paste it in Settings → Photo ID. It’s stored in your Mac’s Keychain.")
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.muted)
            }
            Spacer()
            SettingsLink {
                Text("Open Settings")
            }
            .buttonStyle(QuietButtonStyle())
        }
        .padding(12)
        .background(Theme.premium.opacity(0.08), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Theme.premium.opacity(0.3), lineWidth: 1))
    }

    private var dropZone: some View {
        VStack(spacing: 16) {
            Image(systemName: "camera.viewfinder")
                .font(.system(size: 46, weight: .light))
                .foregroundStyle(Theme.accentGradient)
                .symbolEffect(.pulse)
            Text("Drop photos here")
                .font(.system(size: 20, weight: .semibold, design: .rounded))
                .foregroundStyle(Theme.text)
            Text("One card, a whole binder page, or graded slabs. English and Japanese.\nYou can also paste with ⌘V, use your iPhone’s camera from the File menu, or send photos from your phone.")
                .font(.system(size: 13))
                .foregroundStyle(Theme.muted)
                .multilineTextAlignment(.center)
            HStack(spacing: 10) {
                Button(action: choosePhotos) {
                    Label("Choose photos", systemImage: "photo.on.rectangle")
                }
                .buttonStyle(GoldButtonStyle())
                Button {
                    showingPhone = true
                } label: {
                    Label("Send from phone", systemImage: "qrcode")
                }
                .buttonStyle(QuietButtonStyle())
            }
            .padding(.top, 4)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .strokeBorder(Theme.lineStrong, style: StrokeStyle(lineWidth: 1.5, dash: [8, 7]))
        )
        .background(Theme.surface.opacity(0.4), in: RoundedRectangle(cornerRadius: 22, style: .continuous))
    }

    @ViewBuilder
    private var detail: some View {
        if let card = store.selectedCard {
            ScanCardDetail(store: store, scan: card)
                .id(card.id)
                .transition(.opacity)
        } else if let photo = store.selectedPhoto {
            ScanPhotoDetail(store: store, photo: photo)
                .id(photo.id)
                .transition(.opacity)
        } else {
            Text("Pick a photo or card on the left.")
                .font(.system(size: 13))
                .foregroundStyle(Theme.muted)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private func choosePhotos() {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = true
        panel.canChooseDirectories = false
        panel.allowedContentTypes = [.image]
        panel.prompt = "Identify"
        if panel.runModal() == .OK { store.add(panel.urls) }
    }

    private func exportSpreadsheet() {
        let panel = NSSavePanel()
        panel.allowedContentTypes = [.commaSeparatedText]
        panel.nameFieldStringValue = "Photo ID results.csv"
        guard panel.runModal() == .OK, let url = panel.url else { return }
        do {
            try store.spreadsheet().write(to: url, atomically: true, encoding: .utf8)
            session.showBanner("Saved \(url.lastPathComponent).", sound: .success)
        } catch {
            session.showBanner("Couldn’t save the spreadsheet: \(error.localizedDescription)", error: true)
        }
    }

    private func importFromDevice(_ providers: [NSItemProvider]) {
        for provider in providers {
            _ = provider.loadDataRepresentation(for: .image) { data, _ in
                guard let data else { return }
                let url = CardScanStore.tempFolder.appendingPathComponent("iPhone photo \(UUID().uuidString.prefix(6)).jpg")
                guard (try? data.write(to: url)) != nil else { return }
                Task { @MainActor in CardScanStore.shared.add([url]) }
            }
        }
    }
}

extension Notification.Name {
    static let claudeKeyChanged = Notification.Name("PokemonTracker.claudeKeyChanged")
}

// MARK: - Left list

private struct PhotoList: View {
    var store: CardScanStore

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 6) {
                ForEach(store.photos) { photo in
                    VStack(alignment: .leading, spacing: 2) {
                        photoRow(photo)
                        ForEach(photo.cardIDs, id: \.self) { id in
                            if let card = store.cards[id] {
                                cardRow(card)
                                    .padding(.leading, 18)
                                    .transition(.opacity.combined(with: .move(edge: .top)))
                            }
                        }
                    }
                    .appear(0)
                }
            }
            .padding(12)
            .animation(Motion.smooth, value: store.photos.map(\.cardIDs.count))
        }
        .background(Theme.sidebar.opacity(0.55))
    }

    private func photoRow(_ photo: ScanPhoto) -> some View {
        let selected = store.selection == .photo(photo.id)
        return Button {
            SoundFX.shared.play(.select)
            withAnimation(Motion.snappy) { store.selection = .photo(photo.id) }
        } label: {
            HStack(spacing: 10) {
                Group {
                    if let preview = photo.preview {
                        Image(nsImage: preview).resizable().scaledToFill()
                    } else {
                        Theme.surface2
                    }
                }
                .frame(width: 44, height: 44)
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay {
                    if photo.status.busy {
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .fill(Color.black.opacity(0.35))
                        ProgressView().controlSize(.small)
                    }
                }
                VStack(alignment: .leading, spacing: 3) {
                    Text(photo.name)
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(Theme.text)
                        .lineLimit(1)
                    Text(statusLine(photo))
                        .font(.system(size: 11))
                        .foregroundStyle(statusColor(photo))
                        .lineLimit(2)
                }
                Spacer(minLength: 0)
            }
            .padding(6)
            .background(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(selected ? Theme.goldDim : Color.clear)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .hoverHighlight(radius: 10)
        .contextMenu {
            Button("Identify again") { store.retry(photo.id) }
                .disabled(photo.status.busy)
            Button("Remove photo", role: .destructive) { store.remove(photo.id) }
        }
    }

    private func cardRow(_ card: ScanCard) -> some View {
        let selected = store.selection == .card(card.id)
        return Button {
            SoundFX.shared.play(.select)
            withAnimation(Motion.snappy) { store.selection = .card(card.id) }
        } label: {
            HStack(spacing: 9) {
                ZStack {
                    if let crop = card.crop {
                        Image(nsImage: crop).resizable().scaledToFill()
                    } else {
                        CardThumb(urlString: card.chosen?.images?.small, width: 28)
                    }
                }
                .frame(width: 28, height: 39)
                .clipShape(RoundedRectangle(cornerRadius: 4, style: .continuous))
                VStack(alignment: .leading, spacing: 2) {
                    Text(card.chosen?.name ?? card.read.name)
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(Theme.text)
                        .lineLimit(1)
                    Text([card.read.number, card.read.setCode].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "))
                        .font(.system(size: 10.5))
                        .foregroundStyle(Theme.faint)
                        .lineLimit(1)
                }
                Spacer(minLength: 4)
                if card.matching {
                    ProgressView().controlSize(.mini)
                } else if let price = card.price {
                    Text(Money.usd(price))
                        .figure(12, weight: .semibold)
                        .foregroundStyle(Theme.text)
                } else {
                    Text("No match")
                        .font(.system(size: 10.5))
                        .foregroundStyle(Theme.down)
                }
                Circle()
                    .fill(confidenceColor(card.read.confidence))
                    .frame(width: 6, height: 6)
                    .help("Claude’s confidence: \(card.read.confidence ?? "unknown")")
            }
            .padding(.vertical, 5)
            .padding(.horizontal, 6)
            .background(
                RoundedRectangle(cornerRadius: 9, style: .continuous)
                    .fill(selected ? Theme.goldDim : Color.clear)
            )
            .overlay(alignment: .trailing) {
                if !card.actions.isEmpty {
                    Image(systemName: "checkmark.circle.fill")
                        .font(.system(size: 10))
                        .foregroundStyle(Theme.gold)
                        .offset(x: 4, y: -12)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .hoverHighlight(radius: 9)
    }

    private func statusLine(_ photo: ScanPhoto) -> String {
        switch photo.status {
        case .done:
            let count = photo.cardIDs.count
            let total = photo.cardIDs.compactMap { store.cards[$0]?.price }.reduce(0, +)
            return "\(count) \(count == 1 ? "card" : "cards") · \(Money.usd(total))"
        default:
            return photo.status.label
        }
    }

    private func statusColor(_ photo: ScanPhoto) -> Color {
        if case .failed = photo.status { return Theme.down }
        return photo.status.busy ? Theme.gold : Theme.faint
    }
}

func confidenceColor(_ confidence: String?) -> Color {
    switch (confidence ?? "").lowercased() {
    case "high": Theme.up
    case "medium": Theme.premium
    default: Theme.down
    }
}

// MARK: - Photo detail

private struct ScanPhotoDetail: View {
    var store: CardScanStore
    var photo: ScanPhoto
    @Environment(Session.self) private var session
    @State private var hoveredCard: UUID?

    var body: some View {
        let cards = photo.cardIDs.compactMap { store.cards[$0] }
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                HStack {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(photo.name)
                            .font(.system(size: 20, weight: .bold, design: .rounded))
                            .foregroundStyle(Theme.text)
                        Text(photo.status == .done ? "\(cards.count) \(cards.count == 1 ? "card" : "cards") found" : photo.status.label)
                            .font(.system(size: 12))
                            .foregroundStyle(photo.status.busy ? Theme.gold : Theme.muted)
                    }
                    Spacer()
                    if !photo.status.busy, photo.method == .offline, ClaudeCardID.shared.hasKey {
                        Button {
                            store.askClaude(photo.id)
                        } label: {
                            Label("Ask Claude", systemImage: "sparkles")
                        }
                        .buttonStyle(QuietButtonStyle())
                    }
                    if !photo.status.busy {
                        Button {
                            store.retry(photo.id)
                        } label: {
                            Label("Identify again", systemImage: "arrow.clockwise")
                        }
                        .buttonStyle(QuietButtonStyle())
                    }
                    if cards.contains(where: { $0.chosen != nil }) {
                        Menu {
                            Button("Print price labels…") {
                                LabelStore.shared.request = PriceLabelRequest(items: cards.compactMap { card in
                                    card.chosen.map { PriceLabelItem(title: "\($0.name) · \($0.set.name)", fields: LabelStore.fields(card: $0, variant: card.read.variantKey)) }
                                })
                            }
                            Button("List all on eBay") {
                                var added = 0
                                for card in cards {
                                    guard let chosen = card.chosen else { continue }
                                    ListingStore.shared.add(card: chosen, variant: card.read.variantKey, condition: card.read.slab == .raw ? card.read.conditionEstimate.rawValue : nil, photoPaths: card.photoPaths.isEmpty ? ListingPhotos.save(card.crop?.cg, name: chosen.name) : card.photoPaths)
                                    store.mark(card.id, "ebay")
                                    added += 1
                                }
                                session.showBanner("Added \(added) \(added == 1 ? "card" : "cards") to the eBay list.", sound: .coin)
                            }
                        } label: {
                            Label("Labels & eBay", systemImage: "tag")
                        }
                        .menuStyle(.borderlessButton)
                        .fixedSize()
                    }
                    if cards.count > 1 {
                        Button {
                            var added = 0
                            for card in cards {
                                if let chosen = card.chosen {
                                    session.addToBundle(chosen, variant: card.read.variantKey.flatMap { chosen.priceMap[$0] != nil ? $0 : nil })
                                    store.mark(card.id, "bundle")
                                    added += 1
                                }
                            }
                            session.showBanner("Added \(added) \(added == 1 ? "card" : "cards") to the bundle.", sound: .coin)
                        } label: {
                            Label("Add all to bundle", systemImage: "square.stack.3d.up")
                        }
                        .buttonStyle(GoldButtonStyle(enabled: cards.contains { $0.chosen != nil }))
                        .disabled(!cards.contains { $0.chosen != nil })
                    }
                }

                photoWithBoxes(cards)

                if let notes = photo.notes, !notes.isEmpty {
                    Label(notes, systemImage: "text.bubble")
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.muted)
                }

                if !cards.isEmpty {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 12)], spacing: 12) {
                        ForEach(Array(cards.enumerated()), id: \.element.id) { index, card in
                            Button {
                                SoundFX.shared.play(.select)
                                withAnimation(Motion.snappy) { store.selection = .card(card.id) }
                            } label: {
                                VStack(alignment: .leading, spacing: 6) {
                                    CardThumb(urlString: card.chosen?.images?.large ?? card.chosen?.images?.small, width: 134)
                                        .frame(maxWidth: .infinity)
                                    Text(card.chosen?.name ?? card.read.name)
                                        .font(.system(size: 12, weight: .semibold))
                                        .foregroundStyle(Theme.text)
                                        .lineLimit(1)
                                    HStack {
                                        Text(card.price.map(Money.usd) ?? (card.matching ? "…" : "No match"))
                                            .figure(13, weight: .bold)
                                            .foregroundStyle(card.price == nil ? Theme.faint : Theme.text)
                                        Spacer()
                                        Circle().fill(confidenceColor(card.read.confidence)).frame(width: 6, height: 6)
                                    }
                                }
                                .padding(8)
                                .background(
                                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                                        .fill(hoveredCard == card.id ? Theme.goldDim : Color.white.opacity(0.03))
                                )
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .onHover { hoveredCard = $0 ? card.id : (hoveredCard == card.id ? nil : hoveredCard) }
                            .appear(index, step: 0.03)
                        }
                    }
                }
            }
            .padding(22)
        }
    }

    @ViewBuilder
    private func photoWithBoxes(_ cards: [ScanCard]) -> some View {
        if let full = photo.full {
            let aspect = CGFloat(full.width) / CGFloat(max(full.height, 1))
            Image(decorative: full, scale: 1)
                .resizable()
                .aspectRatio(aspect, contentMode: .fit)
                .frame(maxHeight: 420)
                .overlay {
                    GeometryReader { geometry in
                        ForEach(cards) { card in
                            if let box = card.read.box {
                                let highlighted = hoveredCard == card.id
                                RoundedRectangle(cornerRadius: 6)
                                    .strokeBorder(highlighted ? Theme.gold : Theme.gold.opacity(0.55), lineWidth: highlighted ? 3 : 1.5)
                                    .background(highlighted ? Theme.gold.opacity(0.12) : Color.clear)
                                    .frame(width: box.width * geometry.size.width, height: box.height * geometry.size.height)
                                    .position(
                                        x: (box.x + box.width / 2) * geometry.size.width,
                                        y: (box.y + box.height / 2) * geometry.size.height
                                    )
                                    .onTapGesture {
                                        SoundFX.shared.play(.select)
                                        store.selection = .card(card.id)
                                    }
                                    .onHover { hoveredCard = $0 ? card.id : nil }
                            }
                        }
                    }
                }
                .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                .frame(maxWidth: .infinity)
                .animation(Motion.quick, value: hoveredCard)
        } else if let preview = photo.preview {
            Image(nsImage: preview)
                .resizable()
                .scaledToFit()
                .frame(maxHeight: 320)
                .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                .overlay {
                    if photo.status.busy {
                        ZStack {
                            RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color.black.opacity(0.4))
                            VStack(spacing: 10) {
                                ProgressView()
                                Text(photo.status.label)
                                    .font(.system(size: 13, weight: .medium))
                                    .foregroundStyle(Theme.text)
                            }
                        }
                    }
                }
                .frame(maxWidth: .infinity)
        }
    }
}

// MARK: - Card detail

private struct ScanCardDetail: View {
    var store: CardScanStore
    var scan: ScanCard
    @Environment(Session.self) private var session
    @State private var variant: String?
    @State private var query = ""

    var body: some View {
        let chosen = scan.chosen
        let read = scan.read
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                HStack(alignment: .center, spacing: 18) {
                    VStack(spacing: 6) {
                        Group {
                            if let crop = scan.crop {
                                Image(nsImage: crop).resizable().scaledToFit()
                            } else if let photo = store.photos.first(where: { $0.id == scan.photoID })?.preview {
                                Image(nsImage: photo).resizable().scaledToFit()
                            } else {
                                Theme.surface2
                            }
                        }
                        .frame(width: 150, height: 210)
                        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                        Text("Your photo")
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundStyle(Theme.faint)
                        if let back = scan.backCrop {
                            Image(nsImage: back).resizable().scaledToFit().frame(width: 60, height: 84).clipShape(RoundedRectangle(cornerRadius: 6))
                        }
                        if let path = scan.photoPaths.first {
                            Button("Show scan") { NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)]) }
                                .buttonStyle(.link)
                                .font(.system(size: 11))
                        }
                    }
                    Image(systemName: "arrow.right")
                        .font(.system(size: 16, weight: .bold))
                        .foregroundStyle(Theme.faint)
                    VStack(spacing: 6) {
                        if let chosen {
                            HoloCard(maxTilt: 10) {
                                RemoteImage(url: URL(string: chosen.images?.large ?? chosen.images?.small ?? "")) {
                                    RoundedRectangle(cornerRadius: 10).fill(Theme.surface2).shimmer()
                                }
                            }
                            .frame(width: 150, height: 210)
                        } else {
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .fill(Theme.surface2)
                                .frame(width: 150, height: 210)
                                .overlay {
                                    if scan.matching { ProgressView() } else {
                                        Text("No match").font(.system(size: 12)).foregroundStyle(Theme.faint)
                                    }
                                }
                        }
                        Text("TCGplayer")
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundStyle(Theme.faint)
                    }
                    Spacer(minLength: 0)
                }

                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 8) {
                        Text(chosen?.name ?? read.name)
                            .font(.system(size: 22, weight: .bold, design: .rounded))
                            .foregroundStyle(Theme.text)
                        Tag(text: "\((read.confidence ?? "unknown").capitalized) confidence", color: confidenceColor(read.confidence))
                    }
                    if let chosen {
                        Text(chosen.subtitle)
                            .font(.system(size: 12))
                            .foregroundStyle(Theme.muted)
                    }
                    if read.needsReview {
                        Label("Claude wasn’t sure about this one. Check the match below.", systemImage: "exclamationmark.triangle.fill")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(Theme.premium)
                    }
                }

                if let chosen {
                    pricesAndActions(chosen, read: read)
                }

                readPanel(read)

                alternatives

                if let chosen, Int(chosen.id) != nil {
                    PriceHistoryPanel(
                        cardID: chosen.id,
                        variantKey: currentVariant(chosen, read: read),
                        condition: read.conditionEstimate,
                        japanese: chosen.set.series == "Japan",
                        currentPrice: currentVariant(chosen, read: read).flatMap { chosen.priceMap[$0]?.best }
                    )
                }
            }
            .padding(22)
        }
        .onAppear { query = read.searchQuery ?? read.name }
    }

    private func currentVariant(_ card: RemoteCard, read: CardRead) -> String? {
        if let variant, card.priceMap[variant] != nil { return variant }
        if let key = read.variantKey, card.priceMap[key] != nil { return key }
        return VariantName.preferred(in: card.priceMap, rarity: card.rarity) ?? VariantName.sorted(Array(card.priceMap.keys)).first
    }

    private func pricesAndActions(_ card: RemoteCard, read: CardRead) -> some View {
        let selected = currentVariant(card, read: read)
        return VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                ForEach(VariantName.sorted(Array(card.priceMap.keys)), id: \.self) { key in
                    let active = key == selected
                    Button {
                        SoundFX.shared.play(.select)
                        withAnimation(Motion.snappy) { variant = key }
                    } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(VariantName.display(key))
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(active ? Theme.ink : Theme.muted)
                            Text(card.priceMap[key]?.best.map(Money.usd) ?? "—")
                                .figure(15, weight: .bold)
                                .foregroundStyle(active ? Theme.ink : Theme.text)
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .background {
                            if active {
                                RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Theme.accentGradient)
                            } else {
                                RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Theme.surface2)
                            }
                        }
                    }
                    .buttonStyle(TapButtonStyle(sound: nil))
                }
            }
            HStack(spacing: 8) {
                Button {
                    var request = AddRequest(card: card, variant: selected ?? "normal")
                    request.condition = read.conditionEstimate
                    request.grade = read.slab
                    session.detailCache[card.id] = card
                    session.addRequest = request
                    store.mark(scan.id, "collection")
                } label: {
                    Label("Add to collection…", systemImage: "plus")
                }
                .buttonStyle(GoldButtonStyle())
                Button {
                    session.addToBundle(card, variant: selected)
                    store.mark(scan.id, "bundle")
                    session.showBanner("Added \(card.name) to the bundle.", sound: .coin)
                } label: {
                    Label("Add to bundle", systemImage: "square.stack.3d.up")
                }
                .buttonStyle(QuietButtonStyle())
                Button {
                    LabelStore.shared.request = PriceLabelRequest(items: [PriceLabelItem(title: "\(card.name) · \(card.set.name)", fields: LabelStore.fields(card: card, variant: selected))])
                } label: {
                    Label("Price label", systemImage: "printer")
                }
                .buttonStyle(QuietButtonStyle())
                Button {
                    ListingStore.shared.add(card: card, variant: selected, condition: read.slab == .raw ? read.conditionEstimate.rawValue : nil, photoPaths: scan.photoPaths.isEmpty ? ListingPhotos.save(scan.crop?.cg, name: card.name) : scan.photoPaths)
                    store.mark(scan.id, "ebay")
                    session.showBanner("Added \(card.name) to the eBay list.", sound: .coin)
                } label: {
                    Label(scan.actions.contains("ebay") ? "On eBay list" : "List on eBay", systemImage: "bag")
                }
                .buttonStyle(QuietButtonStyle())
                Button {
                    session.addToTrade(card)
                    store.mark(scan.id, "trade")
                } label: {
                    Label("Take in trade", systemImage: "arrow.left.arrow.right")
                }
                .buttonStyle(QuietButtonStyle())
                if let raw = card.tcgplayer?.url, let url = URL(string: raw) {
                    Link(destination: url) {
                        Image(systemName: "arrow.up.right.square")
                            .font(.system(size: 15))
                            .foregroundStyle(Theme.muted)
                    }
                    .help("Open on TCGplayer")
                }
            }
            if !scan.actions.isEmpty {
                Text("Already used: " + scan.actions.sorted().map { $0 == "collection" ? "added to collection" : ($0 == "bundle" ? "added to bundle" : "taken in trade") }.joined(separator: ", "))
                    .font(.system(size: 11))
                    .foregroundStyle(Theme.faint)
            }
        }
    }

    private func readPanel(_ read: CardRead) -> some View {
        let graded = read.graded.flatMap { grading -> String? in
            let text = [grading.company, grading.grade].compactMap { $0 }.joined(separator: " ")
            guard !text.isEmpty else { return nil }
            return grading.certNumber.map { "\(text) · cert \($0)" } ?? text
        }
        let rows: [(String, String?)] = [
            ("Name", read.name),
            ("Printed", read.namePrinted),
            ("Language", read.language),
            ("Set", read.setName),
            ("Set code", read.setCode),
            ("Number", read.number),
            ("Rarity", read.rarity),
            ("Finish", read.variant),
            ("Graded", graded),
            ("Position", read.position)
        ]
        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Eyebrow(text: (read.notes ?? "").hasPrefix("Recognised offline") ? "Recognised on this Mac" : "What Claude read")
                Spacer()
                Text((read.notes ?? "").hasPrefix("Recognised offline") ? "Offline" : ClaudeCardID.shared.model.title.components(separatedBy: " — ").first ?? "")
                    .font(.system(size: 10.5, weight: .medium))
                    .foregroundStyle(Theme.faint)
            }
            Grid(alignment: .leading, horizontalSpacing: 14, verticalSpacing: 6) {
                ForEach(rows.filter { !($0.1 ?? "").isEmpty }, id: \.0) { row in
                    GridRow {
                        Text(row.0)
                            .font(.system(size: 12))
                            .foregroundStyle(Theme.faint)
                        Text(row.1 ?? "")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(Theme.text)
                            .textSelection(.enabled)
                    }
                }
            }
            if let condition = read.condition, read.graded == nil {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Tag(text: condition.grade ?? "NM", color: Theme.gold)
                    Text(condition.notes ?? "Condition estimate from the photo.")
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            if let notes = read.notes, !notes.isEmpty {
                Text(notes)
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .cardSurface(padding: 14, radius: 16)
    }

    private var alternatives: some View {
        VStack(alignment: .leading, spacing: 10) {
            Eyebrow(text: "Not the right card?")
            HStack(spacing: 8) {
                TextField("Search TCGplayer", text: $query)
                    .textFieldStyle(.roundedBorder)
                    .onSubmit(research)
                Button("Search", action: research)
                    .buttonStyle(QuietButtonStyle())
            }
            if scan.matching {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text("Searching…").font(.system(size: 12)).foregroundStyle(Theme.faint)
                }
            } else if scan.candidates.count > 1 {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 10) {
                        ForEach(scan.candidates) { candidate in
                            let active = candidate.id == scan.chosenID
                            Button {
                                withAnimation(Motion.snappy) {
                                    store.choose(candidate, for: scan.id)
                                    variant = nil
                                }
                            } label: {
                                VStack(alignment: .leading, spacing: 4) {
                                    CardThumb(urlString: candidate.images?.small, width: 76)
                                    Text(candidate.name)
                                        .font(.system(size: 10.5, weight: .semibold))
                                        .foregroundStyle(Theme.text)
                                        .lineLimit(1)
                                    Text("\(candidate.numberLabel) · \(candidate.set.code ?? "")")
                                        .font(.system(size: 9.5))
                                        .foregroundStyle(Theme.faint)
                                        .lineLimit(1)
                                }
                                .frame(width: 84)
                                .padding(6)
                                .background(
                                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                                        .fill(active ? Theme.goldDim : Color.white.opacity(0.03))
                                )
                                .overlay(
                                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                                        .strokeBorder(active ? Theme.gold.opacity(0.7) : Color.clear, lineWidth: 1.2)
                                )
                            }
                            .buttonStyle(.plain)
                            .hoverLift(scale: 1.04, lift: 2)
                        }
                    }
                    .padding(.vertical, 4)
                }
            } else if !scan.matching && scan.candidates.isEmpty {
                Text("Nothing on TCGplayer matched. Try searching with the name and number.")
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.muted)
            }
        }
        .cardSurface(padding: 14, radius: 16)
    }

    private func research() {
        let text = query.trimmingCharacters(in: .whitespaces)
        guard !text.isEmpty else { return }
        SoundFX.shared.play(.press)
        Task { await store.match(scan.id, query: text) }
    }
}

// MARK: - Checks

extension SelfCheck {
    /// Offline checks of the Photo ID plumbing: the skill's schema parses, Claude's answer
    /// decodes even with odd fields, and card numbers compare the way TCGplayer prints them.
    @MainActor
    static func photoIDCheck() -> String? {
        guard let tool = CardIDSkill.tool as? [String: Any], tool["name"] as? String == CardIDSkill.toolName,
              tool["input_schema"] is [String: Any] else {
            return "Photo ID skill schema did not parse"
        }
        let sample = """
        {"name":"Charizard ex","language":"English","set_code":"MEW","number":"199/165","variant":"holofoil",
         "condition":{"grade":"LP","notes":"edge wear"},"confidence":"high","search_query":"Charizard ex 199/165",
         "bounding_box":{"x":0.1,"y":0.1,"width":0.5,"height":0.7},"graded":{"company":"PSA","grade":"10","cert_number":"123"}}
        """
        guard let read = try? JSONDecoder().decode(CardRead.self, from: Data(sample.utf8)) else {
            return "Photo ID could not decode a sample card"
        }
        guard read.variantKey == "holofoil", read.conditionEstimate == .lightlyPlayed, read.slab == .psa10, !read.needsReview else {
            return "Photo ID read the sample card's finish, condition or grade wrong"
        }
        let a = CardScanStore.numberParts("004/102")
        let b = CardScanStore.numberParts("4/102")
        let c = CardScanStore.numberParts("TG05/TG30")
        guard a.head == "4", a.head == b.head, a.total == "102", c.head == "tg5", c.total == "tg30" else {
            return "Photo ID number comparison is wrong"
        }
        return nil
    }
}

/// `--identify-photo path…` identifies photos from the command line (needs ANTHROPIC_API_KEY
/// or a key saved in Settings) and prints what Claude read and the TCGplayer match.
enum PhotoIDCommand {
    @MainActor
    static func run(paths: [String]) async -> Int32 {
        var code: Int32 = 0
        for path in paths {
            let url = URL(fileURLWithPath: path)
            do {
                let (result, _) = try await ClaudeCardID.shared.identify(photo: url)
                print("\(url.lastPathComponent): \(result.cards.count) card(s), \(result.inputTokens + result.outputTokens) tokens")
                for read in result.cards {
                    let options: SearchOptions = {
                        var options = SearchOptions.standard
                        if read.isJapanese { options.language = .japanese }
                        return options
                    }()
                    let query = read.searchQuery ?? read.name
                    let page = try? await PokemonAPI().search(query: query, limit: 36, options: options).1
                    let best = page?.data.max { CardScanStore.score($0, read: read) < CardScanStore.score($1, read: read) }
                    print("  \(read.name) \(read.number ?? "") [\(read.setCode ?? "")] \(read.confidence ?? "") → \(best.map { "\($0.name) · \($0.set.name) · \($0.numberLabel) · id \($0.id)" } ?? "no match")")
                }
            } catch {
                print("\(url.lastPathComponent): \((error as? LocalizedError)?.errorDescription ?? error.localizedDescription)")
                code = 1
            }
        }
        return code
    }
}
