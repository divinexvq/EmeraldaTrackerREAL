import AppKit
import CoreImage
import Darwin
import Foundation

// A page on this Mac that a phone on the same Wi-Fi can open by scanning a QR code.
// The phone takes a photo and sends it here. Photo ID then reads it like any other photo.
// The address includes a short code so another device that guesses the port cannot upload.

struct PhonePhotoLink: Sendable {
    var url: URL
    var qr: CGImage
}

enum PhonePhotoError: LocalizedError {
    case noWiFi
    case couldNotListen

    var errorDescription: String? {
        switch self {
        case .noWiFi:
            return "This Mac doesn’t seem to be on Wi-Fi. Join the same network as your phone, then try again."
        case .couldNotListen:
            return "Couldn’t open a page for your phone."
        }
    }
}

final class PhonePhotoServer: @unchecked Sendable {
    static let shared = PhonePhotoServer()

    private let listenerQueue = DispatchQueue(label: "photo-phone-listen")
    private let connectionQueue = DispatchQueue(label: "photo-phone-conn")
    private var source: DispatchSourceRead?
    private var token = ""
    private var link: PhonePhotoLink?
    private var folder = FileManager.default.temporaryDirectory.appendingPathComponent("PhotoID", isDirectory: true)
    private var onPhoto: (@Sendable (URL) -> Void)?

    private init() {}

    func start(host: String? = nil, folder: URL? = nil, onPhoto: @escaping @Sendable (URL) -> Void) async throws -> PhonePhotoLink {
        let address = host ?? Self.lanAddress()
        guard let address, !address.isEmpty else { throw PhonePhotoError.noWiFi }
        self.onPhoto = onPhoto
        if let link, source != nil, link.url.host == address {
            return link
        }
        stop()
        self.onPhoto = onPhoto
        let token = Self.makeToken()
        let directory = folder ?? FileManager.default.temporaryDirectory.appendingPathComponent("PhotoID", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        self.token = token
        self.folder = directory
        self.onPhoto = onPhoto
        let port: UInt16
        do {
            port = try listen()
        } catch {
            stop()
            throw error
        }
        guard let url = URL(string: "http://\(address):\(port)/p/\(token)"), let qr = Self.qrCode(url.absoluteString) else {
            stop()
            throw PhonePhotoError.couldNotListen
        }
        let link = PhonePhotoLink(url: url, qr: qr)
        self.link = link
        return link
    }

    func stop() {
        source?.cancel()
        source = nil
        onPhoto = nil
        token = ""
        link = nil
    }

    private func listen() throws -> UInt16 {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { throw PhonePhotoError.couldNotListen }
        var yes: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))
        var address = sockaddr_in()
        address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        address.sin_family = sa_family_t(AF_INET)
        address.sin_port = 0
        address.sin_addr = in_addr(s_addr: in_addr_t(0))
        let bound = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        guard bound == 0, Darwin.listen(fd, 8) == 0 else {
            close(fd)
            throw PhonePhotoError.couldNotListen
        }
        var boundAddress = sockaddr_in()
        var length = socklen_t(MemoryLayout<sockaddr_in>.size)
        let named = withUnsafeMutablePointer(to: &boundAddress) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                getsockname(fd, $0, &length)
            }
        }
        guard named == 0 else {
            close(fd)
            throw PhonePhotoError.couldNotListen
        }
        let port = UInt16(bigEndian: boundAddress.sin_port)
        let source = DispatchSource.makeReadSource(fileDescriptor: fd, queue: listenerQueue)
        source.setEventHandler { [weak self] in
            let client = accept(fd, nil, nil)
            guard client >= 0 else { return }
            self?.connectionQueue.async { self?.serve(client) }
        }
        source.setCancelHandler { close(fd) }
        source.resume()
        self.source = source
        return port
    }

    /// Hidden check: serves the page on this Mac and accepts one uploaded photo. Does not touch the library.
    static func check() async -> Int32 {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("phone-photo-check-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        final class Box: @unchecked Sendable { var url: URL? }
        let box = Box()
        let image = Data([0xFF, 0xD8, 0xFF, 0xD9])
        do {
            let link = try await shared.start(host: "127.0.0.1", folder: directory) { url in
                box.url = url
            }
            let page = try await fetch(link.url)
            guard page.status == 200, page.text.contains("Take photo") else {
                print("PHONE_PHOTO_FAIL page")
                shared.stop()
                return 1
            }
            let uploaded = try await fetch(link.url, method: "POST", contentType: "image/jpeg", body: image)
            guard uploaded.status == 204, let saved = box.url, (try? Data(contentsOf: saved)) == image else {
                print("PHONE_PHOTO_FAIL upload")
                shared.stop()
                return 1
            }
            let again = try await shared.start(host: "127.0.0.1", folder: directory) { url in
                box.url = url
            }
            guard again.url == link.url else {
                print("PHONE_PHOTO_FAIL reuse")
                shared.stop()
                return 1
            }
            let denied = try await fetch(link.url.deletingLastPathComponent().appendingPathComponent("nope"))
            guard denied.status == 404 else {
                print("PHONE_PHOTO_FAIL token")
                shared.stop()
                return 1
            }
            shared.stop()
            print("PHONE_PHOTO_OK")
            return 0
        } catch {
            print("PHONE_PHOTO_FAIL \(error.localizedDescription)")
            shared.stop()
            return 1
        }
    }

    // MARK: HTTP

    private func serve(_ fd: Int32) {
        defer { close(fd) }
        var nosig: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &nosig, socklen_t(MemoryLayout<Int32>.size))
        var timeout = timeval(tv_sec: 20, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        var buffer = Data()
        var chunk = [UInt8](repeating: 0, count: 64 * 1024)
        while buffer.count < 32_000_000 {
            let count = chunk.withUnsafeMutableBytes { read(fd, $0.baseAddress, $0.count) }
            if count < 0 {
                if errno == EAGAIN || errno == EWOULDBLOCK { break }
                return
            }
            if count == 0 { break }
            buffer.append(chunk, count: count)
            if let request = Self.request(in: buffer, complete: false) {
                answer(fd, request: request)
                return
            }
        }
        if let request = Self.request(in: buffer, complete: true) {
            answer(fd, request: request)
        }
    }

    private func answer(_ fd: Int32, request: Request) {
        let path = request.path.split(separator: "?", maxSplits: 1).first.map(String.init) ?? request.path
        let parts = path.split(separator: "/").map(String.init)
        guard parts.count == 2, parts[0] == "p", parts[1] == token else {
            send(fd, status: 404, type: "text/plain", body: Data("This page is closed.".utf8))
            return
        }
        if request.method == "GET" {
            send(fd, status: 200, type: "text/html; charset=utf-8", body: Data(Self.page.utf8))
            return
        }
        guard request.method == "POST" else {
            send(fd, status: 405, type: "text/plain", body: Data("Use the page to send a photo.".utf8))
            return
        }
        let type = request.headers["content-type"] ?? ""
        guard !request.body.isEmpty, type.hasPrefix("image/") || type == "application/octet-stream" else {
            send(fd, status: 415, type: "text/plain", body: Data("Send a photo.".utf8))
            return
        }
        let name = "Phone photo \(Self.stamp())-\(UUID().uuidString.prefix(4)).\(Self.fileExtension(type))"
        let url = folder.appendingPathComponent(name)
        do {
            try request.body.write(to: url, options: .atomic)
        } catch {
            send(fd, status: 500, type: "text/plain", body: Data("Couldn’t save the photo.".utf8))
            return
        }
        onPhoto?(url)
        send(fd, status: 204, type: "text/plain", body: Data())
    }

    private func send(_ fd: Int32, status: Int, type: String, body: Data) {
        let reason = status == 200 ? "OK" : status == 204 ? "No Content" : status == 404 ? "Not Found" : status == 405 ? "Method Not Allowed" : status == 413 ? "Payload Too Large" : status == 415 ? "Unsupported Media Type" : "Error"
        let head = "HTTP/1.1 \(status) \(reason)\r\nContent-Type: \(type)\r\nContent-Length: \(body.count)\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n"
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
            let key = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
            let value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            headers[key] = value
        }
        let bodyStart = headerEnd.upperBound
        let method = String(fields[0])
        let body: Data?
        if method == "GET" || method == "HEAD" {
            body = Data()
        } else if let raw = headers["content-length"], let length = Int(raw), length >= 0 {
            guard buffer.count >= bodyStart + length else { return nil }
            body = buffer.subdata(in: bodyStart..<(bodyStart + length))
        } else if headers["transfer-encoding"]?.lowercased().contains("chunked") == true {
            body = chunks(buffer.subdata(in: bodyStart..<buffer.count))
        } else if complete {
            body = buffer.subdata(in: bodyStart..<buffer.count)
        } else {
            body = nil
        }
        guard let body else { return nil }
        return Request(method: method, path: String(fields[1]), headers: headers, body: body)
    }

    /// nil until the last chunk has arrived.
    private static func chunks(_ data: Data) -> Data? {
        let bytes = [UInt8](data)
        var output = Data()
        var index = 0
        while index < bytes.count {
            guard let lineEnd = bytes[index...].firstIndex(of: 10) else { return nil }
            let text = String(bytes: bytes[index..<lineEnd].filter { $0 != 13 }, encoding: .utf8) ?? ""
            let sizeText = text.split(separator: ";").first.map(String.init) ?? ""
            guard let size = Int(sizeText, radix: 16) else { return nil }
            index = lineEnd + 1
            if size == 0 { return output }
            guard index + size <= bytes.count else { return nil }
            output.append(contentsOf: bytes[index..<(index + size)])
            index += size
            if index < bytes.count, bytes[index] == 13 { index += 1 }
            if index < bytes.count, bytes[index] == 10 { index += 1 }
        }
        return nil
    }

    private struct Reply {
        var status: Int
        var text: String
    }

    private static func fetch(_ url: URL, method: String = "GET", contentType: String? = nil, body: Data? = nil) async throws -> Reply {
        var request = URLRequest(url: url)
        request.timeoutInterval = 8
        request.httpMethod = method
        if let contentType { request.setValue(contentType, forHTTPHeaderField: "Content-Type") }
        request.httpBody = body
        let configuration = URLSessionConfiguration.ephemeral
        configuration.connectionProxyDictionary = [:]
        configuration.timeoutIntervalForRequest = 8
        let (data, response) = try await URLSession(configuration: configuration).data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        return Reply(status: status, text: String(data: data, encoding: .utf8) ?? "")
    }

    // MARK: Address and QR

    private static func lanAddress() -> String? {
        var en0: String?
        var other: String?
        var pointer: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&pointer) == 0, let first = pointer else { return nil }
        defer { freeifaddrs(first) }
        var cursor: UnsafeMutablePointer<ifaddrs>? = first
        while let current = cursor {
            defer { cursor = current.pointee.ifa_next }
            let flags = Int32(current.pointee.ifa_flags)
            guard (flags & IFF_UP) != 0, (flags & IFF_LOOPBACK) == 0, let address = current.pointee.ifa_addr else { continue }
            guard address.pointee.sa_family == UInt8(AF_INET) else { continue }
            var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            guard getnameinfo(address, socklen_t(address.pointee.sa_len), &host, socklen_t(host.count), nil, 0, NI_NUMERICHOST) == 0 else { continue }
            let ip = String(cString: host)
            guard !ip.hasPrefix("169.254.") else { continue }
            let name = String(cString: current.pointee.ifa_name)
            if name == "en0" { en0 = ip }
            else if name.hasPrefix("en"), other == nil { other = ip }
        }
        return en0 ?? other
    }

    static func qrCode(_ text: String) -> CGImage? {
        guard let data = text.data(using: .utf8), let filter = CIFilter(name: "CIQRCodeGenerator") else { return nil }
        filter.setValue(data, forKey: "inputMessage")
        filter.setValue("M", forKey: "inputCorrectionLevel")
        guard let raw = filter.outputImage else { return nil }
        let paint = CIFilter(name: "CIFalseColor")
        paint?.setValue(raw, forKey: kCIInputImageKey)
        paint?.setValue(CIColor.black, forKey: "inputColor0")
        paint?.setValue(CIColor.white, forKey: "inputColor1")
        guard let painted = paint?.outputImage else { return nil }
        let scaled = painted.transformed(by: CGAffineTransform(scaleX: 12, y: 12))
        return CIContext().createCGImage(scaled, from: scaled.extent)
    }

    private static func makeToken() -> String {
        UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(16).lowercased()
    }

    private static func stamp() -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd HH-mm-ss"
        return formatter.string(from: .now)
    }

    private static func fileExtension(_ type: String) -> String {
        let lower = type.lowercased()
        if lower.contains("png") { return "png" }
        if lower.contains("webp") { return "webp" }
        if lower.contains("gif") { return "gif" }
        if lower.contains("heic") || lower.contains("heif") { return "heic" }
        return "jpg"
    }

    private static let page = """
    <!doctype html>
    <html>
    <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Photo ID</title>
    <style>
    body { margin: 0; background: #1b2e1c; color: #f4f7ef; font-family: -apple-system, BlinkMacSystemFont, sans-serif; }
    main { max-width: 420px; margin: 0 auto; padding: 32px 20px 48px; }
    h1 { font-size: 24px; font-weight: 650; margin: 0 0 8px; }
    p { color: #d5e0cc; font-size: 16px; line-height: 1.45; }
    label { display: block; text-align: center; font-size: 17px; font-weight: 650; border-radius: 12px; padding: 16px; margin: 14px 0; }
    .shot { background: #d4e3b4; color: #1a2618; }
    .pick { background: transparent; color: #f4f7ef; border: 1px solid #6d8666; }
    input { display: none; }
    #status { min-height: 1.4em; }
    </style>
    </head>
    <body>
    <main>
    <h1>Send a photo</h1>
    <p>Take a photo of one card, or of several cards together. It is added to Photo ID on your Mac.</p>
    <label class="shot">Take photo<input id="cam" type="file" accept="image/*" capture="environment"></label>
    <label class="pick">Choose a photo<input id="lib" type="file" accept="image/*" multiple></label>
    <p id="status"></p>
    </main>
    <script>
    async function send(file) {
      const status = document.getElementById("status");
      status.textContent = "Sending…";
      const response = await fetch(location.pathname, {
        method: "POST",
        headers: { "Content-Type": file.type || "image/jpeg" },
        body: file
      });
      if (!response.ok) throw new Error(String(response.status));
      status.textContent = "Added to Photo ID. You can send another.";
    }
    async function take(input) {
      const files = Array.from(input.files || []);
      input.value = "";
      for (const file of files) {
        try { await send(file); }
        catch (e) {
          document.getElementById("status").textContent = "Couldn’t send. Leave the QR code open on your Mac and try again.";
          break;
        }
      }
    }
    document.getElementById("cam").addEventListener("change", (event) => take(event.target));
    document.getElementById("lib").addEventListener("change", (event) => take(event.target));
    </script>
    </body>
    </html>
    """
}
