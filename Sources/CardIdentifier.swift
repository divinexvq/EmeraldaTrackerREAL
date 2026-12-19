import Darwin
import Foundation
import ImageIO
import UniformTypeIdentifiers

// Photo ID asks the card identifier (a webhook) what the card is, then searches TCGPlayer
// with that name, number, set, and rarity — the same search Research uses.
//
// The webhook address and key live in Application Support, not in the app source.
// The photo is uploaded to imgdb.io when that host answers, otherwise it is sent as base64.
// The result is posted back to a short-lived public address on this Mac.
// A low-confidence result is marked for review.
// No callback after 15 minutes is a timeout. A repeated callback for the same job is ignored.

final class CardIdentifier: @unchecked Sendable {
    static let shared = CardIdentifier()

    struct ParsedCard: Sendable {
        var imageIndex = 0
        var position = ""
        var name = ""
        var nameOriginal = ""
        var setName = ""
        var setCode = ""
        var number = ""
        var rarity = ""
        var language = ""
        var variant = ""
        var hp: Int?
        var confidence = ""
        var notes = ""

        var needsReview: Bool { confidence.caseInsensitiveCompare("low") == .orderedSame }

        func asReading() -> CardReading {
            var reading = CardReading()
            let english = name.trimmingCharacters(in: .whitespacesAndNewlines)
            let original = nameOriginal.trimmingCharacters(in: .whitespacesAndNewlines)
            var spoken = language.trimmingCharacters(in: .whitespacesAndNewlines)
            if spoken.isEmpty, original.contains(where: { !$0.isASCII }) { spoken = "Japanese" }
            reading.language = spoken
            if spoken.isEmpty || spoken.caseInsensitiveCompare("English") == .orderedSame {
                reading.name = english.isEmpty ? original : english
                reading.englishName = reading.name
            } else {
                reading.englishName = english
                reading.name = original.isEmpty ? english : original
                reading.englishNameSource = "from the card identifier"
            }
            reading.number = number.trimmingCharacters(in: .whitespacesAndNewlines)
            reading.setCode = setCode.trimmingCharacters(in: .whitespacesAndNewlines)
            reading.setName = setName.trimmingCharacters(in: .whitespacesAndNewlines)
            reading.rarity = rarity.trimmingCharacters(in: .whitespacesAndNewlines)
            reading.hp = hp.map(String.init) ?? ""
            reading.finish = variant.trimmingCharacters(in: .whitespacesAndNewlines)
            if reading.finish.localizedCaseInsensitiveContains("1st") {
                reading.stamps = ["1st Edition"]
            }
            return reading
        }

        func reviewNote(partial: Bool) -> String? {
            var parts: [String] = []
            if partial { parts.append("Part of the photo could not be identified.") }
            if needsReview { parts.append("Needs a look. The identifier was not sure.") }
            if !position.isEmpty { parts.append(position) }
            if !variant.isEmpty { parts.append(variant) }
            if !notes.isEmpty { parts.append(notes) }
            return parts.isEmpty ? nil : parts.joined(separator: " ")
        }
    }

    struct ParsedResult: Sendable {
        var jobID = ""
        var status = ""
        var cards: [ParsedCard] = []
        var error = ""

        /// The card for this photo. One photo is one image, so index 0 wins, then the surest card.
        var primary: ParsedCard? {
            let mine = cards.filter { $0.imageIndex == 0 }
            let pool = mine.isEmpty ? cards : mine
            return pool.min { Self.rank($0.confidence) < Self.rank($1.confidence) }
        }

        private static func rank(_ confidence: String) -> Int {
            switch confidence.lowercased() {
            case "high": 0
            case "medium": 1
            case "low": 2
            default: 3
            }
        }
    }

    enum Decision {
        case unknown, reject, duplicate, accept
    }

    static func isConfigured() -> Bool { config() != nil }

    var failure: String { lastFailure }

    /// Wrong token is rejected. A second delivery of a job already accepted is a duplicate, not a new search.
    static func decide(storedToken: String?, providedToken: String?, pending: Bool) -> Decision {
        guard let storedToken else { return .unknown }
        guard let providedToken, !providedToken.isEmpty, providedToken == storedToken else { return .reject }
        return pending ? .accept : .duplicate
    }

    static func timedOut(since: Date, now: Date = .now) -> Bool {
        now.timeIntervalSince(since) >= 15 * 60
    }

    static func parse(_ data: Data) -> ParsedResult? {
        guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        var result = ParsedResult()
        result.jobID = text(json["job_id"])
        result.status = text(json["status"])
        result.cards = (json["cards"] as? [Any])?.compactMap { item -> ParsedCard? in
            guard let fields = item as? [String: Any] else { return nil }
            var card = ParsedCard()
            card.imageIndex = int(fields["image_index"]) ?? 0
            card.position = text(fields["position"])
            card.name = text(fields["name"])
            card.nameOriginal = text(fields["name_original"])
            card.setName = text(fields["set"])
            card.setCode = text(fields["set_code"])
            card.number = text(fields["number"])
            card.rarity = text(fields["rarity"])
            card.language = text(fields["language"])
            card.variant = text(fields["variant"])
            card.hp = int(fields["hp"])
            card.confidence = text(fields["confidence"])
            card.notes = text(fields["notes"])
            return card
        } ?? []
        if let errors = json["errors"] as? [Any] {
            result.error = errors.compactMap { item -> String? in
                guard let fields = item as? [String: Any] else { return nil }
                let message = text(fields["message"])
                return message.isEmpty ? nil : message
            }.first ?? ""
        }
        guard !result.jobID.isEmpty || !result.cards.isEmpty else { return nil }
        return result
    }

    /// The direct link from an imgdb upload. Anything else is ignored.
    static func hostedURL(from data: Data) -> String? {
        guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        let url = text(json["url"]).trimmingCharacters(in: .whitespacesAndNewlines)
        guard url.hasPrefix("https://"), URL(string: url) != nil else { return nil }
        return url
    }

    static func logicCheck() -> String? {
        if decide(storedToken: "abc", providedToken: "nope", pending: true) != .reject { return "A wrong callback token was accepted." }
        if decide(storedToken: nil, providedToken: "abc", pending: true) != .unknown { return "An unknown job was accepted." }
        if decide(storedToken: "abc", providedToken: "abc", pending: true) != .accept { return "A matching callback token was rejected." }
        if decide(storedToken: "abc", providedToken: "abc", pending: false) != .duplicate { return "A repeated callback was treated as a new result." }
        let sample = """
        {"job_id":"job-1","status":"completed","cards":[{"image_index":0,"position":"top row, 1st from left","name":"Snorlax GX","name_original":"カビゴンGX","set":"SM Promo","set_code":"SM-P","number":"173/165","rarity":"Promo","language":"Japanese","variant":"holo","hp":190,"confidence":"low","notes":"stamp"}],"errors":[]}
        """
        guard let parsed = parse(Data(sample.utf8)), let card = parsed.primary else { return "The identifier result did not parse." }
        guard card.needsReview, card.hp == 190, card.setCode == "SM-P" else { return "The identifier fields were not kept." }
        let reading = card.asReading()
        let queries = CardMatcher().searchQueries(reading)
        guard queries.contains(where: { $0.contains("Snorlax") && $0.contains("173/165") }),
              reading.language == "Japanese", reading.englishName == "Snorlax GX" else {
            return "The identifier result was not turned into a TCGPlayer search."
        }
        let empty = parse(Data("{\"job_id\":\"job-2\",\"status\":\"completed\",\"cards\":[{\"name\":null,\"confidence\":\"high\",\"hp\":\"60\"}]}".utf8))
        guard empty?.cards.first?.name.isEmpty == true, empty?.cards.first?.hp == 60, empty?.cards.first?.needsReview == false else {
            return "A null identifier field was not ignored."
        }
        let now = Date()
        if timedOut(since: now.addingTimeInterval(-14 * 60), now: now) { return "A fresh job was marked timed out." }
        if !timedOut(since: now.addingTimeInterval(-16 * 60), now: now) { return "An old job was not marked timed out." }
        guard let image = sampleImage(), let jpeg = jpeg(image), jpeg.count <= 400_000 else {
            return "The photo sent to the identifier is too large."
        }
        let hosted = hostedURL(from: Data("{\"url\":\"https://imgdb.io/i/Ym5TEo4.jpg\",\"id\":\"Ym5TEo4.jpg\"}".utf8))
        if hosted != "https://imgdb.io/i/Ym5TEo4.jpg" { return "The photo link was not read." }
        if hostedURL(from: Data("{\"error\":\"no file\"}".utf8)) != nil { return "A failed photo upload was treated as a link." }
        return nil
    }

    /// Hidden check. Logic always runs. A live post runs only when the webhook file is present.
    static func check() async -> Int32 {
        if let reason = logicCheck() {
            print("CARD_ID_FAIL \(reason)")
            return 1
        }
        print("CARD_ID_LOGIC_OK")
        guard config() != nil else {
            print("CARD_ID_SKIP no webhook file")
            return 0
        }
        let code = await shared.liveProbe()
        shared.stop()
        return code
    }

    // MARK: Submit

    func submit(itemID: UUID, generation: Int, image: CGImage, language: String, expectsList: Bool = false) async -> Bool {
        guard let config = Self.config(), let jpeg = Self.jpeg(image) else {
            lastFailure = "photo"
            return false
        }
        report(itemID, .sending)
        async let hosted = Self.upload(jpeg)
        async let ready = prepare()
        guard await ready, let base = publicBase else { return false }
        let imageURL = await hosted
        let jobID = UUID().uuidString.lowercased()
        let callbackToken = Self.makeToken()
        store(Job(id: jobID, token: callbackToken, itemID: itemID, generation: generation, created: Date(), phase: .pending, expectsList: expectsList))
        var hints: [String: String] = ["game": "Pokemon TCG"]
        let spoken = language.trimmingCharacters(in: .whitespacesAndNewlines)
        if !spoken.isEmpty { hints["language"] = spoken }
        var payload: [String: Any] = [
            "job_id": jobID,
            "callback_url": "\(base)/api/card-result",
            "callback_token": callbackToken,
            "hints": hints
        ]
        if let imageURL {
            payload["image_url"] = imageURL
        } else {
            payload["image_base64"] = jpeg.base64EncodedString()
        }
        guard let body = try? JSONSerialization.data(withJSONObject: payload) else {
            lastFailure = "payload"
            forget(jobID)
            return false
        }
        var request = URLRequest(url: config.url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(config.key)", forHTTPHeaderField: "Authorization")
        request.httpBody = body
        request.timeoutInterval = 60
        do {
            let (_, response) = try await URLSession.shared.data(for: request)
            guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
                let code = (response as? HTTPURLResponse)?.statusCode ?? 0
                lastFailure = "webhook \(code)"
                forget(jobID)
                return false
            }
            report(itemID, .waiting)
        } catch {
            lastFailure = "webhook unreachable"
            forget(jobID)
            return false
        }
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: 15 * 60 * 1_000_000_000)
            self?.expire(jobID)
        }
        return true
    }

    // MARK: Callback

    private struct Job {
        var id: String
        var token: String
        var itemID: UUID
        var generation: Int
        var created: Date
        var phase: Phase
        /// Auto sent one photo and wants every card in the reply, not a single crop.
        var expectsList = false
    }

    private enum Phase { case pending, running, done }

    private struct Config {
        var url: URL
        var key: String
    }

    private let lock = NSLock()
    private var jobs: [String: Job] = [:]
    private var source: DispatchSourceRead?
    private var port: UInt16 = 0
    private var publicBase: String?
    private var prepareTask: Task<Bool, Never>?
    private var tunnel: Process?
    private var lastFailure = ""
    private var wantsTunnel = false
    private var maintaining = false
    private var reviving = false
    private var tunnelReadyAt: Date?
    private let connections = DispatchQueue(label: "card-identifier-connections", attributes: .concurrent)

    private init() {}

    private func prepare() async -> Bool {
        let task: Task<Bool, Never>? = {
            lock.lock()
            defer { lock.unlock() }
            if publicBase != nil { return nil }
            if let prepareTask { return prepareTask }
            let task = Task { await self.boot() }
            prepareTask = task
            return task
        }()
        if let task { return await task.value }
        return publicBase != nil
    }

    private func boot() async -> Bool {
        do {
            if port == 0 { port = try listen() }
            guard let binary = await Self.cloudflared(), let base = await openTunnel(binary: binary, port: port) else {
                lastFailure = "tunnel"
                failPrepare()
                return false
            }
            publicBase = base
            guard await callbackReady(base) else {
                lastFailure = lastFailure.isEmpty ? "callback unreachable" : lastFailure
                tunnel?.terminationHandler = nil
                tunnel?.terminate()
                tunnel = nil
                publicBase = nil
                failPrepare()
                return false
            }
            tunnelReadyAt = Date()
            writeCallbackFile()
            return true
        } catch {
            lastFailure = "tunnel"
            failPrepare()
            return false
        }
    }

    /// Keeps a public return address open while the app is open, and replaces it if Cloudflare drops the name.
    func maintain() async {
        if maintaining { return }
        maintaining = true
        wantsTunnel = true
        while wantsTunnel {
            if publicBase == nil {
                _ = await prepare()
            } else if await tunnelDead() {
                await revive()
            }
            try? await Task.sleep(nanoseconds: 20_000_000_000)
        }
    }

    private func tunnelDead() async -> Bool {
        if tunnel?.isRunning != true { return true }
        guard let host = URL(string: publicBase ?? "")?.host else { return true }
        guard let tunnelReadyAt, Date().timeIntervalSince(tunnelReadyAt) > 30 else { return false }
        return await Self.lookup(host) == 3
    }

    private func revive() async {
        let go: Bool = {
            lock.lock()
            defer { lock.unlock() }
            if !wantsTunnel || reviving { return false }
            reviving = true
            return true
        }()
        guard go else { return }
        defer {
            lock.lock()
            reviving = false
            lock.unlock()
        }
        tunnel?.terminationHandler = nil
        tunnel?.terminate()
        tunnel = nil
        publicBase = nil
        prepareTask = nil
        tunnelReadyAt = nil
        guard await prepare() else { return }
        await PhotoIDStore.shared.resendIdentifying()
    }

    private func failPrepare() {
        lock.lock()
        prepareTask = nil
        lock.unlock()
    }

    private func writeCallbackFile() {
        guard let publicBase else { return }
        let file = Self.supportDirectory().appendingPathComponent("card-callback.txt")
        try? Data("\(publicBase)/api/card-result\n".utf8).write(to: file)
    }

    /// Cloudflare’s public DNS status for this name. 0 is found, 3 is gone. -1 means the lookup itself failed.
    private static func lookup(_ host: String) async -> Int {
        var allowed = CharacterSet.urlQueryAllowed
        allowed.remove(charactersIn: "&=?")
        guard let escaped = host.addingPercentEncoding(withAllowedCharacters: allowed),
              let endpoint = URL(string: "https://cloudflare-dns.com/dns-query?name=\(escaped)&type=A") else { return -1 }
        var request = URLRequest(url: endpoint)
        request.setValue("application/dns-json", forHTTPHeaderField: "Accept")
        request.timeoutInterval = 8
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              let http = response as? HTTPURLResponse, http.statusCode == 200,
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return -1 }
        return int(json["Status"]) ?? -1
    }

    private func store(_ job: Job) {
        lock.lock()
        jobs[job.id] = job
        lock.unlock()
    }

    private func forget(_ id: String) {
        lock.lock()
        jobs[id] = nil
        lock.unlock()
    }

    private func expire(_ id: String) {
        lock.lock()
        guard var job = jobs[id], job.phase == .pending else { lock.unlock(); return }
        job.phase = .done
        jobs[id] = job
        let itemID = job.itemID
        let generation = job.generation
        let expectsList = job.expectsList
        lock.unlock()
        Task { @MainActor in
            await PhotoIDStore.shared.identifierMissed(itemID, generation: generation, reason: "Identification timed out.", scanLocally: !expectsList)
        }
    }

    /// Decides under the lock, then the HTTP thread answers before any TCGPlayer search starts.
    private func take(_ header: String, body: Data) -> (Int, Work?) {
        guard let result = Self.parse(body) else { return (400, nil) }
        lock.lock()
        guard var job = jobs[result.jobID] else {
            lock.unlock()
            // The return address may have changed after this result was saved.
            // A photo that is still waiting can take it.
            let work = Work(itemID: UUID(), generation: 0, result: result, jobID: result.jobID, expectsList: true, unmatched: true)
            return (200, work)
        }
        switch Self.decide(storedToken: job.token, providedToken: header, pending: job.phase == .pending) {
        case .unknown:
            lock.unlock()
            return (404, nil)
        case .reject:
            lock.unlock()
            return (401, nil)
        case .duplicate:
            lock.unlock()
            return (200, nil)
        case .accept:
            job.phase = .running
            jobs[result.jobID] = job
            let work = Work(itemID: job.itemID, generation: job.generation, result: result, jobID: result.jobID, expectsList: job.expectsList, unmatched: false)
            lock.unlock()
            return (200, work)
        }
    }

    private struct Work {
        var itemID: UUID
        var generation: Int
        var result: ParsedResult
        var jobID: String
        var expectsList: Bool
        var unmatched = false
    }

    private func finish(_ work: Work) {
        lock.lock()
        if var job = jobs[work.jobID] {
            job.phase = .done
            jobs[work.jobID] = job
        }
        lock.unlock()
        let result = work.result
        let itemID = work.itemID
        let generation = work.generation
        Task { @MainActor in
            if !work.unmatched {
                PhotoIDStore.shared.setIdentifyStage(itemID, .received)
            }
            if work.unmatched {
                await PhotoIDStore.shared.finishUnmatched(cards: result.cards, partial: result.status == "partial", error: result.error)
            } else if work.expectsList {
                if result.cards.isEmpty {
                    let reason = result.error.isEmpty ? "The identifier could not read this photo." : result.error
                    await PhotoIDStore.shared.identifierMissed(itemID, generation: generation, reason: reason, scanLocally: false)
                } else {
                    await PhotoIDStore.shared.finishIdentifierList(itemID, generation: generation, cards: result.cards, partial: result.status == "partial", error: result.error)
                }
            } else if result.status == "failed" || result.primary == nil {
                let reason = result.error.isEmpty ? "The identifier could not read this photo." : result.error
                await PhotoIDStore.shared.identifierMissed(itemID, generation: generation, reason: reason)
            } else if let card = result.primary {
                await PhotoIDStore.shared.finishIdentifier(itemID, generation: generation, card: card, partial: result.status == "partial")
            }
        }
    }

    // MARK: Local page

    private func listen() throws -> UInt16 {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { throw URLError(.cannotConnectToHost) }
        var yes: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))
        var address = sockaddr_in()
        address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        address.sin_family = sa_family_t(AF_INET)
        address.sin_port = 0
        address.sin_addr = in_addr(s_addr: UInt32(0x7f000001).bigEndian)
        let bound = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
        }
        guard bound == 0, Darwin.listen(fd, 8) == 0 else {
            close(fd)
            throw URLError(.cannotConnectToHost)
        }
        var boundAddress = sockaddr_in()
        var length = socklen_t(MemoryLayout<sockaddr_in>.size)
        let named = withUnsafeMutablePointer(to: &boundAddress) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(fd, $0, &length) }
        }
        guard named == 0 else {
            close(fd)
            throw URLError(.cannotConnectToHost)
        }
        let port = UInt16(bigEndian: boundAddress.sin_port)
        let source = DispatchSource.makeReadSource(fileDescriptor: fd, queue: DispatchQueue(label: "card-identifier-listen"))
        source.setEventHandler { [weak self] in
            let client = accept(fd, nil, nil)
            guard client >= 0 else { return }
            self?.connections.async { self?.serve(client) }
        }
        source.setCancelHandler { close(fd) }
        source.resume()
        self.source = source
        return port
    }

    private func serve(_ fd: Int32) {
        defer { close(fd) }
        var nosig: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &nosig, socklen_t(MemoryLayout<Int32>.size))
        var timeout = timeval(tv_sec: 20, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        var buffer = Data()
        var chunk = [UInt8](repeating: 0, count: 16 * 1024)
        while buffer.count < 1_000_000 {
            let count = chunk.withUnsafeMutableBytes { read(fd, $0.baseAddress, $0.count) }
            if count < 0 {
                if errno == EAGAIN || errno == EWOULDBLOCK { break }
                return
            }
            if count == 0 { break }
            buffer.append(chunk, count: count)
            if let request = Self.request(in: buffer, complete: false) {
                answer(fd, request)
                return
            }
        }
        if let request = Self.request(in: buffer, complete: true) { answer(fd, request) }
    }

    private func answer(_ fd: Int32, _ request: Request) {
        let path = request.path.split(separator: "?", maxSplits: 1).first.map(String.init) ?? request.path
        if request.method == "GET", path == "/health" {
            send(fd, status: 200, type: "text/plain", body: Data("ok".utf8))
            return
        }
        guard request.method == "POST", path == "/api/card-result" else {
            send(fd, status: 404, type: "text/plain", body: Data("Not found.".utf8))
            return
        }
        let (status, work) = take(request.headers["x-card-callback-token"] ?? "", body: request.body)
        send(fd, status: status, type: "application/json", body: Data(status == 200 ? "{\"ok\":true}".utf8 : "{}".utf8))
        if let work { finish(work) }
    }

    private func send(_ fd: Int32, status: Int, type: String, body: Data) {
        let reason = status == 200 ? "OK" : status == 400 ? "Bad Request" : status == 401 ? "Unauthorized" : status == 404 ? "Not Found" : "Error"
        let head = "HTTP/1.1 \(status) \(reason)\r\nContent-Type: \(type)\r\nContent-Length: \(body.count)\r\nConnection: close\r\n\r\n"
        var bytes = Data(head.utf8)
        bytes.append(body)
        bytes.withUnsafeBytes { raw in
            guard let base = raw.baseAddress else { return }
            var sent = 0
            while sent < raw.count {
                let count = write(fd, base.advanced(by: sent), raw.count - sent)
                if count <= 0 { return }
                sent += count
            }
        }
    }

    private struct Request {
        var method: String
        var path: String
        var headers: [String: String]
        var body: Data
    }

    private static func request(in buffer: Data, complete: Bool) -> Request? {
        let separator = Data("\r\n\r\n".utf8)
        guard let headerEnd = buffer.range(of: separator) else { return nil }
        guard let text = String(data: buffer.subdata(in: 0..<headerEnd.lowerBound), encoding: .isoLatin1) else { return nil }
        let lines = text.components(separatedBy: "\r\n")
        guard let start = lines.first else { return nil }
        let fields = start.split(separator: " ")
        guard fields.count >= 2 else { return nil }
        var headers: [String: String] = [:]
        for line in lines.dropFirst() {
            guard let colon = line.firstIndex(of: ":") else { continue }
            headers[line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()] = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
        }
        let method = String(fields[0])
        let body: Data?
        let bodyStart = headerEnd.upperBound
        if method == "GET" || method == "HEAD" {
            body = Data()
        } else if let raw = headers["content-length"], let length = Int(raw), length >= 0 {
            guard buffer.count >= bodyStart + length else { return nil }
            body = buffer.subdata(in: bodyStart..<(bodyStart + length))
        } else if complete {
            body = buffer.subdata(in: bodyStart..<buffer.count)
        } else {
            body = nil
        }
        guard let body else { return nil }
        return Request(method: method, path: String(fields[1]), headers: headers, body: body)
    }

    func stop() {
        wantsTunnel = false
        maintaining = false
        tunnel?.terminationHandler = nil
        tunnel?.terminate()
        tunnel = nil
        source?.cancel()
        source = nil
        publicBase = nil
        port = 0
        prepareTask = nil
        tunnelReadyAt = nil
    }

    // MARK: Tunnel

    private func openTunnel(binary: URL, port: UInt16) async -> String? {
        await withCheckedContinuation { continuation in
            let process = Process()
            process.executableURL = binary
            process.arguments = ["tunnel", "--url", "http://127.0.0.1:\(port)", "--no-autoupdate"]
            let pipe = Pipe()
            process.standardOutput = pipe
            process.standardError = pipe
            let once = Once()
            let buffer = Buffer()
            pipe.fileHandleForReading.readabilityHandler = { handle in
                let data = handle.availableData
                if data.isEmpty {
                    handle.readabilityHandler = nil
                    if once.claim() { continuation.resume(returning: nil) }
                    else { Task { await self.revive() } }
                    return
                }
                guard let chunk = String(data: data, encoding: .utf8) else { return }
                buffer.append(chunk)
                if let url = Self.tunnelURL(in: buffer.text), once.claim() {
                    continuation.resume(returning: url)
                }
            }
            self.tunnel = process
            process.terminationHandler = { [weak self] _ in
                Task { await self?.revive() }
            }
            do { try process.run() } catch {
                self.tunnel = nil
                if once.claim() { continuation.resume(returning: nil) }
                return
            }
            DispatchQueue.global().asyncAfter(deadline: .now() + 45) {
                if once.claim() { continuation.resume(returning: nil) }
            }
        }
    }

    private static func tunnelURL(in text: String) -> String? {
        // The address is printed before it exists in DNS. Looking it up too early
        // makes the Mac remember “no such host” and every retry fails the same way.
        guard text.contains("Registered tunnel connection") else { return nil }
        guard let match = text.range(of: #"https://[a-z0-9-]+\.trycloudflare\.com"#, options: .regularExpression) else { return nil }
        return String(text[match])
    }

    private static func cloudflared() async -> URL? {
        let folder = supportDirectory().appendingPathComponent("bin", isDirectory: true)
        let binary = folder.appendingPathComponent("cloudflared")
        if FileManager.default.isExecutableFile(atPath: binary.path) { return binary }
        #if arch(arm64)
        let archiveName = "cloudflared-darwin-arm64.tgz"
        #elseif arch(x86_64)
        let archiveName = "cloudflared-darwin-amd64.tgz"
        #else
        let archiveName = "cloudflared-darwin-arm64.tgz"
        #endif
        guard let remote = URL(string: "https://github.com/cloudflare/cloudflared/releases/latest/download/\(archiveName)") else { return nil }
        do {
            let (downloaded, response) = try await URLSession.shared.download(from: remote)
            guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) else { return nil }
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            let archive = folder.appendingPathComponent(archiveName)
            try? FileManager.default.removeItem(at: archive)
            try FileManager.default.moveItem(at: downloaded, to: archive)
            let extracted = await Task.detached {
                let tar = Process()
                tar.executableURL = URL(fileURLWithPath: "/usr/bin/tar")
                tar.arguments = ["-xzf", archive.path, "-C", folder.path]
                try? tar.run()
                tar.waitUntilExit()
                try? FileManager.default.removeItem(at: archive)
                let chmod = Process()
                chmod.executableURL = URL(fileURLWithPath: "/bin/chmod")
                chmod.arguments = ["+x", binary.path]
                try? chmod.run()
                chmod.waitUntilExit()
                let xattr = Process()
                xattr.executableURL = URL(fileURLWithPath: "/usr/bin/xattr")
                xattr.arguments = ["-dr", "com.apple.quarantine", folder.path]
                try? xattr.run()
                xattr.waitUntilExit()
                return FileManager.default.isExecutableFile(atPath: binary.path)
            }.value
            return extracted ? binary : nil
        } catch {
            return nil
        }
    }

    private func liveProbe() async -> Int32 {
        guard await prepare(), publicBase != nil else {
            print("CARD_ID_FAIL \(lastFailure.isEmpty ? "tunnel" : lastFailure)")
            return 1
        }
        guard let image = Self.sampleImage(), await submit(itemID: UUID(), generation: -1, image: image, language: "Japanese") else {
            print("CARD_ID_FAIL \(lastFailure.isEmpty ? "post" : lastFailure)")
            return 1
        }
        print("CARD_ID_POST_OK")
        return 0
    }

    // MARK: Small helpers

    private static func config() -> Config? {
        let shared = TrackerStore.dataDirectory().appendingPathComponent("card-webhook.json")
        let local = supportDirectory().appendingPathComponent("card-webhook.json")
        if let config = readConfig(shared) { return config }
        guard let config = readConfig(local) else { return nil }
        if !FileManager.default.fileExists(atPath: shared.path) {
            try? FileManager.default.copyItem(at: local, to: shared)
        }
        return config
    }

    private static func readConfig(_ file: URL) -> Config? {
        guard let data = try? Data(contentsOf: file),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: String],
              let urlText = json["url"], let url = URL(string: urlText),
              let key = json["key"], !key.isEmpty else { return nil }
        return Config(url: url, key: key)
    }

    private static func supportDirectory() -> URL {
        return TrackerStore.localDirectory()
    }

    /// The quick tunnel prints its address before DNS knows it. Asking too early makes the Mac remember “no such host”.
    private func callbackReady(_ base: String) async -> Bool {
        guard let url = URL(string: base + "/health"), let host = url.host else {
            lastFailure = "callback unreachable"
            return false
        }
        guard await Self.published(host) else {
            lastFailure = "callback dns \(host.count) \(Self.lastDNS)"
            return false
        }
        var detail = "callback unreachable"
        for attempt in 0..<4 {
            if attempt > 0 { try? await Task.sleep(nanoseconds: 2_000_000_000) }
            var request = URLRequest(url: url)
            request.timeoutInterval = 12
            do {
                let (data, response) = try await URLSession.shared.data(for: request)
                let code = (response as? HTTPURLResponse)?.statusCode ?? 0
                if code == 200, !data.isEmpty { return true }
                detail = "callback \(code)"
            } catch {
                detail = "callback \((error as NSError).code)"
            }
        }
        lastFailure = detail
        return false
    }

    private static var lastDNS = ""

    /// Asks a public DNS server, not the Mac’s cache, whether the tunnel name exists yet.
    private static func published(_ host: String) async -> Bool {
        var allowed = CharacterSet.urlQueryAllowed
        allowed.remove(charactersIn: "&=?")
        guard let escaped = host.addingPercentEncoding(withAllowedCharacters: allowed),
              let endpoint = URL(string: "https://cloudflare-dns.com/dns-query?name=\(escaped)&type=A") else {
            lastDNS = "url"
            return false
        }
        for _ in 0..<12 {
            var request = URLRequest(url: endpoint)
            request.setValue("application/dns-json", forHTTPHeaderField: "Accept")
            request.timeoutInterval = 8
            do {
                let (data, response) = try await URLSession.shared.data(for: request)
                let code = (response as? HTTPURLResponse)?.statusCode ?? 0
                guard code == 200, let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                    lastDNS = "http \(code)"
                    try? await Task.sleep(nanoseconds: 1_000_000_000)
                    continue
                }
                let answers = (json["Answer"] as? [Any])?.count ?? 0
                lastDNS = "status \(int(json["Status"]).map(String.init) ?? "-") answers \(answers)"
                if int(json["Status"]) == 0, answers > 0 { return true }
            } catch {
                lastDNS = "err \((error as NSError).code)"
            }
            try? await Task.sleep(nanoseconds: 1_000_000_000)
        }
        return false
    }

    /// Puts the JPEG on imgdb and returns a public link. The link lasts two hours.
    private static func upload(_ jpeg: Data) async -> String? {
        guard let endpoint = URL(string: "https://imgdb.io/api/v1/upload?ttl=7200") else { return nil }
        var request = URLRequest(url: endpoint)
        request.httpMethod = "POST"
        request.setValue("image/jpeg", forHTTPHeaderField: "Content-Type")
        request.httpBody = jpeg
        request.timeoutInterval = 60
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode),
                  let url = hostedURL(from: data), let listed = URL(string: url) else { return nil }
            var fetch = URLRequest(url: listed)
            fetch.timeoutInterval = 20
            let (body, seen) = try await URLSession.shared.data(for: fetch)
            guard let fetched = seen as? HTTPURLResponse, fetched.statusCode == 200, body.count > 20 else { return nil }
            return url
        } catch {
            return nil
        }
    }

    private func report(_ itemID: UUID, _ stage: IdentifyStage) {
        Task { @MainActor in
            PhotoIDStore.shared.setIdentifyStage(itemID, stage)
        }
    }

    private static func makeToken() -> String {
        UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
    }

    private static func text(_ value: Any?) -> String {
        if let text = value as? String { return text }
        if let number = value as? NSNumber { return number.stringValue }
        return ""
    }

    private static func int(_ value: Any?) -> Int? {
        if value is NSNull || value == nil { return nil }
        if let number = value as? Int { return number }
        if let number = value as? NSNumber { return number.intValue }
        if let text = value as? String { return Int(text.filter(\.isNumber)) }
        return nil
    }

    /// A few hundred KB. Larger photos are scaled down so the webhook request stays small.
    private static func jpeg(_ image: CGImage) -> Data? {
        let limit = 400_000
        var current = image
        var quality: CGFloat = 0.72
        for _ in 0..<6 {
            if let data = encode(current, quality: quality), data.count <= limit { return data }
            if quality > 0.45 {
                quality = 0.45
                continue
            }
            let longest = max(current.width, current.height)
            let next = longest > 1400 ? 1400 : max(800, longest * 3 / 4)
            guard next < longest, let smaller = scale(current, longest: next) else { break }
            current = smaller
            quality = 0.6
        }
        return encode(current, quality: 0.4)
    }

    private static func encode(_ image: CGImage, quality: CGFloat) -> Data? {
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        guard CGImageDestinationFinalize(destination) else { return nil }
        return data as Data
    }

    private static func scale(_ image: CGImage, longest: Int) -> CGImage? {
        let width = image.width
        let height = image.height
        let longestNow = max(width, height)
        guard longestNow > longest, longest > 0 else { return image }
        let ratio = Double(longest) / Double(longestNow)
        let w = max(1, Int((Double(width) * ratio).rounded()))
        let h = max(1, Int((Double(height) * ratio).rounded()))
        guard let context = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        context.interpolationQuality = .high
        context.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
        return context.makeImage()
    }

    private static func sampleImage() -> CGImage? {
        let space = CGColorSpaceCreateDeviceRGB()
        guard let context = CGContext(data: nil, width: 40, height: 56, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        context.setFillColor(CGColor(gray: 0.2, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: 40, height: 56))
        return context.makeImage()
    }
}

private final class Once: @unchecked Sendable {
    private let lock = NSLock()
    private var done = false
    func claim() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if done { return false }
        done = true
        return true
    }
}

private final class Buffer: @unchecked Sendable {
    private let lock = NSLock()
    private var stored = ""
    var text: String {
        lock.lock()
        defer { lock.unlock() }
        return stored
    }
    func append(_ chunk: String) {
        lock.lock()
        if stored.count < 16_000 { stored += chunk }
        lock.unlock()
    }
}
