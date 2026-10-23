import AppKit
import SwiftUI
import WebKit

struct EbayFetch: Sendable {
    var sales: [AuctionSale]
    var needsSignIn: Bool
}

enum EbayListingParser {
    static func sale(id: String, text: String, image: String, cardName: String) -> AuctionSale? {
        let cleaned = text
            .replacingOccurrences(of: "Opens in a new window or tab", with: "\n")
            .replacingOccurrences(of: "derosnopS", with: "")
        let lines = cleaned
            .components(separatedBy: .newlines)
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        guard let title = lines.first(where: { !isMeta($0) && $0.count > 6 }) else { return nil }
        guard title.range(of: "shop on ebay", options: .caseInsensitive) == nil else { return nil }
        guard title.range(of: cardName, options: .caseInsensitive) != nil else { return nil }
        guard isSingle(title), let price = firstPrice(in: lines) else { return nil }
        let blob = lines.joined(separator: "\n")
        let classified = MarketFeeds.classify(service: "", title: title)
        let seller = lines.first { isSeller($0) }
        let source = seller.map { "eBay - \($0)" } ?? "eBay"
        return AuctionSale(
            id: "ebay-\(id)",
            source: source,
            title: title,
            price: price,
            date: soldDate(in: blob),
            slab: classified.slab,
            grade: classified.label,
            saleType: saleType(in: blob),
            imageURL: image.isEmpty ? nil : image,
            url: URL(string: "https://www.ebay.com/itm/\(id)")
        )
    }

    private static func isMeta(_ line: String) -> Bool {
        let value = line.lowercased()
        if value.hasPrefix("sold") || value.hasPrefix("$") || value.hasPrefix("+$") { return true }
        if value.hasPrefix("us $") || value.hasPrefix("au $") { return true }
        let exact = ["buy it now", "or best offer", "best offer", "auction", "new (other)", "brand new", "pre-owned", "sponsored", "shop on ebay"]
        if exact.contains(value) { return true }
        if value.contains("delivery") || value.contains("located in") || value.contains("watcher") { return true }
        if value.contains("out of 5 stars") || value.contains("product rating") { return true }
        if value.contains("opens in a new window") { return true }
        return value.range(of: #"^\d+\s+bids?$"#, options: .regularExpression) != nil
    }

    private static func isSeller(_ line: String) -> Bool {
        let value = line.lowercased()
        guard value.hasPrefix("ebay - ") || value.hasPrefix("seller ") else { return false }
        return value.count < 40
    }

    private static func isSingle(_ title: String) -> Bool {
        let value = title.lowercased()
        let lotWords = ["lot of", "collection", "assorted", "cards including", "different cards"]
        return !lotWords.contains { value.contains($0) }
    }

    private static func firstPrice(in lines: [String]) -> Double? {
        for line in lines where !line.hasPrefix("+") {
            guard let match = line.range(of: #"\$\s*[0-9][0-9,]*(?:\.[0-9]{2})?"#, options: .regularExpression) else { continue }
            let digits = line[match]
                .replacingOccurrences(of: "$", with: "")
                .replacingOccurrences(of: ",", with: "")
                .trimmingCharacters(in: .whitespaces)
            if let value = Double(digits), value > 0 { return value }
        }
        return nil
    }

    private static func saleType(in blob: String) -> String {
        let value = blob.lowercased()
        if value.contains("best offer") { return "Best Offer" }
        if value.contains("auction") || value.contains("bid") { return "Auction" }
        return "Fixed Price"
    }

    private static func soldDate(in blob: String) -> Date? {
        let patterns = [
            (#"Sold\s+([A-Za-z]{3,9}\s+\d{1,2},\s+\d{4})"#, "MMM d, yyyy"),
            (#"Sold\s+(\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})"#, "d MMM yyyy")
        ]
        for (pattern, format) in patterns {
            guard let match = blob.range(of: pattern, options: .regularExpression) else { continue }
            let phrase = String(blob[match])
            let dateText = phrase.replacingOccurrences(of: "Sold", with: "", options: .caseInsensitive)
                .trimmingCharacters(in: .whitespaces)
            let formatter = DateFormatter()
            formatter.calendar = Calendar(identifier: .gregorian)
            formatter.locale = Locale(identifier: "en_US_POSIX")
            formatter.timeZone = TimeZone(secondsFromGMT: 0)
            formatter.dateFormat = format
            if let date = formatter.date(from: dateText) { return date }
        }
        return nil
    }
}

@MainActor
final class EbaySoldSearch: NSObject, WKNavigationDelegate {
    static let shared = EbaySoldSearch()

    let webView: WKWebView

    private var cardName = ""
    private var pageToken = 0
    private var interactive = false
    private var collected: [AuctionSale] = []
    private var pendingKeywords: [String] = []
    private var onInteractive: (([AuctionSale]) -> Void)?
    private var waiter: CheckedContinuation<EbayFetch, Never>?
    private var timeout: Task<Void, Never>?

    private override init() {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 1100, height: 760), configuration: configuration)
        super.init()
        webView.navigationDelegate = self
        webView.customUserAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15"
    }

    func fetch(keyword: String, cardName: String) async -> EbayFetch {
        if interactive { return EbayFetch(sales: [], needsSignIn: true) }
        let first = await load(keyword: keyword, cardName: cardName)
        if first.needsSignIn { return first }
        let graded = await load(keyword: keyword + " PSA", cardName: cardName)
        if graded.needsSignIn { return first }
        return EbayFetch(sales: dedupe(first.sales + graded.sales), needsSignIn: false)
    }

    func startSignIn(keyword: String, cardName: String, onSales: @escaping ([AuctionSale]) -> Void) {
        cancelWaiter()
        pageToken += 1
        interactive = true
        self.cardName = cardName
        collected = []
        pendingKeywords = [keyword + " PSA"]
        onInteractive = onSales
        webView.load(URLRequest(url: soldURL(keyword)))
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        let token = pageToken
        let url = webView.url?.absoluteString.lowercased() ?? ""
        if url.contains("signin.ebay") || url.contains("splashui") || url.contains("/challenge") {
            guard token == pageToken, !interactive else { return }
            deliver(EbayFetch(sales: [], needsSignIn: true))
            return
        }
        guard url.contains("/sch/") else { return }
        Task { @MainActor in
            let sales = await self.readSales()
            guard token == self.pageToken else { return }
            if self.interactive {
                self.collected.append(contentsOf: sales)
                if self.pendingKeywords.isEmpty {
                    let done = self.dedupe(self.collected)
                    let callback = self.onInteractive
                    self.onInteractive = nil
                    self.interactive = false
                    callback?(done)
                } else {
                    let next = self.pendingKeywords.removeFirst()
                    self.pageToken += 1
                    self.webView.load(URLRequest(url: self.soldURL(next)))
                }
            } else {
                self.deliver(EbayFetch(sales: sales, needsSignIn: false))
            }
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        deliver(EbayFetch(sales: [], needsSignIn: false))
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        deliver(EbayFetch(sales: [], needsSignIn: false))
    }

    private func load(keyword: String, cardName: String) async -> EbayFetch {
        cancelWaiter()
        pageToken += 1
        self.cardName = cardName
        interactive = false
        return await withCheckedContinuation { continuation in
            waiter = continuation
            timeout = Task { @MainActor in
                try? await Task.sleep(for: .seconds(22))
                self.deliver(EbayFetch(sales: [], needsSignIn: true))
            }
            webView.load(URLRequest(url: soldURL(keyword)))
        }
    }

    private func readSales() async -> [AuctionSale] {
        let script = """
        (() => {
          const cards = Array.from(document.querySelectorAll('li.s-card'));
          return JSON.stringify(cards.map(card => ({
            id: card.getAttribute('data-listingid') || '',
            text: card.innerText || '',
            img: (card.querySelector('img') || {}).currentSrc || (card.querySelector('img') || {}).src || ''
          })).filter(card => card.id && !/shop on ebay/i.test(card.text)));
        })()
        """
        guard let json = try? await webView.evaluateJavaScript(script) as? String,
              let data = json.data(using: .utf8),
              let rows = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else { return [] }
        return rows.compactMap { row in
            guard let id = row["id"] as? String, let text = row["text"] as? String else { return nil }
            return EbayListingParser.sale(id: id, text: text, image: row["img"] as? String ?? "", cardName: cardName)
        }
    }

    private func deliver(_ value: EbayFetch) {
        timeout?.cancel()
        timeout = nil
        let continuation = waiter
        waiter = nil
        continuation?.resume(returning: value)
    }

    private func cancelWaiter() {
        deliver(EbayFetch(sales: [], needsSignIn: false))
    }

    private func soldURL(_ keyword: String) -> URL {
        let stored = UserDefaults.standard.string(forKey: BrowserCookies.ebayHostKey) ?? "www.ebay.com"
        let host = stored == "www.ebay.com.au" ? stored : "www.ebay.com"
        var components = URLComponents(string: "https://\(host)/sch/i.html")!
        components.queryItems = [
            URLQueryItem(name: "_nkw", value: keyword),
            URLQueryItem(name: "LH_Sold", value: "1"),
            URLQueryItem(name: "LH_Complete", value: "1"),
            URLQueryItem(name: "_sop", value: "13"),
            URLQueryItem(name: "rt", value: "nc"),
            URLQueryItem(name: "_ipg", value: "60")
        ]
        return components.url!
    }

    private func dedupe(_ sales: [AuctionSale]) -> [AuctionSale] {
        var seen = Set<String>()
        return sales.filter { seen.insert($0.id).inserted }
    }
}

struct EbayLoginSheet: View {
    var keyword: String
    var cardName: String
    var onSales: ([AuctionSale]) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("eBay sold listings")
                .font(.system(size: 18, weight: .semibold))
                .foregroundStyle(Theme.text)
            Text("Sign in here, or paste the eBay cookie header in Settings. Sold listings, including PSA 10s, load after that.")
                .font(.system(size: 12))
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
            EbayWebRepresentable()
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            HStack {
                Spacer()
                Button("Close") { dismiss() }
                    .buttonStyle(QuietButtonStyle())
            }
        }
        .padding(16)
        .frame(width: 920, height: 700)
        .preferredColorScheme(.dark)
        .onAppear {
            EbaySoldSearch.shared.startSignIn(keyword: keyword, cardName: cardName) { sales in
                onSales(sales)
                dismiss()
            }
        }
    }
}

private struct EbayWebRepresentable: NSViewRepresentable {
    func makeNSView(context: Context) -> WKWebView {
        EbaySoldSearch.shared.webView
    }

    func updateNSView(_ nsView: WKWebView, context: Context) {}
}
