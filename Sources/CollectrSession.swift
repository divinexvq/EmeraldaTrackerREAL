import AppKit
import SwiftUI
import WebKit

struct CollectrHit: Hashable, Sendable {
    var name: String
    var number: String
    var set: String
    var price: Double
}

enum CollectrQuote: Sendable {
    case price(Double)
    case signedOut
    case missing
}

enum CollectrPricePicker {
    static func pick(_ hits: [CollectrHit], name: String, number: String, setName: String) -> Double? {
        let named = hits.filter { $0.name.range(of: name, options: .caseInsensitive) != nil && $0.price > 0 }
        guard !named.isEmpty else { return nil }
        let wantedNumber = Self.number(number)
        let wantedSet = setName.trimmingCharacters(in: .whitespacesAndNewlines)
        let ranked = named.sorted { lhs, rhs in
            score(lhs, number: wantedNumber, setName: wantedSet) > score(rhs, number: wantedNumber, setName: wantedSet)
        }
        return ranked.first?.price
    }

    private static func score(_ hit: CollectrHit, number: String, setName: String) -> Int {
        var total = 0
        if !number.isEmpty, Self.number(hit.number) == number { total += 4 }
        if !setName.isEmpty {
            let set = hit.set
            if set.range(of: setName, options: .caseInsensitive) != nil || setName.range(of: set, options: .caseInsensitive) != nil {
                total += 2
            }
        }
        return total
    }

    private static func number(_ value: String) -> String {
        let head = value.split(separator: "/").first.map(String.init) ?? value
        let digits = head.filter(\.isNumber)
        guard let parsed = Int(digits) else { return "" }
        return String(parsed)
    }
}

@MainActor
final class CollectrSession: NSObject, WKNavigationDelegate {
    static let shared = CollectrSession()

    let webView: WKWebView
    private var pageWaiter: CheckedContinuation<URL?, Never>?
    private var signedIn: Bool?
    private var cache: [String: Double] = [:]
    private let appURL = URL(string: "https://app.getcollectr.com")!

    private override init() {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 1100, height: 760), configuration: configuration)
        super.init()
        webView.navigationDelegate = self
        webView.customUserAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15"
    }

    func quote(name: String, setName: String, number: String) async -> CollectrQuote {
        let key = [name, setName, number].joined(separator: "|").lowercased()
        if let price = cache[key] { return .price(price) }
        if signedIn == false { return .signedOut }
        guard let page = await ensureAppPage() else {
            signedIn = false
            return .signedOut
        }
        if isLogin(page) {
            signedIn = false
            return .signedOut
        }
        let query = [name, setName, number].filter { !$0.isEmpty }.joined(separator: " ")
        let lookup = await lookup(query)
        if lookup.status == 401 || lookup.status == 403 || lookup.status == 0 {
            signedIn = false
            return .signedOut
        }
        signedIn = true
        guard let price = CollectrPricePicker.pick(lookup.hits, name: name, number: number, setName: setName) else {
            return .missing
        }
        cache[key] = price
        return .price(price)
    }

    func beginSignIn() {
        signedIn = nil
        if let waiter = pageWaiter {
            pageWaiter = nil
            waiter.resume(returning: nil)
        }
        webView.load(URLRequest(url: appURL))
    }

    func markReady() {
        signedIn = nil
        cache.removeAll()
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        let waiter = pageWaiter
        pageWaiter = nil
        waiter?.resume(returning: webView.url)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        let waiter = pageWaiter
        pageWaiter = nil
        waiter?.resume(returning: nil)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let waiter = pageWaiter
        pageWaiter = nil
        waiter?.resume(returning: nil)
    }

    private func ensureAppPage() async -> URL? {
        if let url = webView.url, url.host == "app.getcollectr.com" { return url }
        return await withCheckedContinuation { continuation in
            pageWaiter = continuation
            webView.load(URLRequest(url: appURL))
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(20))
                guard let waiter = self.pageWaiter else { return }
                self.pageWaiter = nil
                waiter.resume(returning: self.webView.url)
            }
        }
    }

    private func isLogin(_ url: URL) -> Bool {
        let host = url.host?.lowercased() ?? ""
        let path = url.path.lowercased()
        return host.contains("auth.getcollectr") || path.contains("login") || path.contains("sign-in")
    }

    private func tokenPayload() async -> String {
        let cookies: [HTTPCookie] = await withCheckedContinuation { continuation in
            webView.configuration.websiteDataStore.httpCookieStore.getAllCookies { cookies in
                continuation.resume(returning: cookies)
            }
        }
        let match = cookies.first { $0.name == "collectrToken" && $0.domain.contains("getcollectr") }
        var value = match?.value ?? ""
        if !value.hasPrefix("{"), let decoded = value.removingPercentEncoding, decoded.contains("{") {
            value = decoded
        }
        return Data(value.utf8).base64EncodedString()
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction) async -> WKNavigationActionPolicy {
        let host = navigationAction.request.url?.host?.lowercased() ?? ""
        guard host.contains("auth.getcollectr"),
              navigationAction.navigationType != .linkActivated,
              await hasUsableToken() else { return .allow }
        return .cancel
    }

    private func hasUsableToken() async -> Bool {
        let payload = await tokenPayload()
        guard let data = Data(base64Encoded: payload),
              let raw = String(data: data, encoding: .utf8) else { return false }
        return raw.contains("\"token\"") && raw.count > 20
    }

    private func lookup(_ query: String) async -> (status: Int, hits: [CollectrHit]) {
        let escaped = query
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "'", with: "\\'")
        let session = await tokenPayload()
        let script = """
          const query = '\(escaped)';
          const saved = '\(session)';
          function readSession(raw) {
            const anon = '00000000-0000-0000-0000-000000000000';
            if (!raw) return { token: '', username: anon };
            try {
              const parsed = JSON.parse(raw);
              if (parsed && typeof parsed === 'object') {
                return { token: String(parsed.token || ''), username: String(parsed.username || anon) };
              }
            } catch (error) {}
            if (raw.split('.').length === 3) return { token: raw, username: anon };
            return { token: '', username: anon };
          }
          let raw = '';
          try { raw = atob(saved); } catch (error) { raw = ''; }
          if (!raw) {
            document.cookie.split(';').forEach(part => {
              const trimmed = part.trim();
              if (trimmed.startsWith('collectrToken=')) raw = decodeURIComponent(trimmed.slice(14));
            });
          }
          const session = readSession(raw);
          function amount(value) {
            if (typeof value === 'number') return value;
            if (typeof value !== 'string') return NaN;
            const cleaned = value.replace(/[^0-9.]/g, '');
            return cleaned ? Number(cleaned) : NaN;
          }
          function hitsFrom(value, found, depth) {
            if (!value || depth > 7 || found.length >= 12) return;
            if (Array.isArray(value)) {
              value.forEach(item => hitsFrom(item, found, depth + 1));
              return;
            }
            if (typeof value !== 'object') return;
            const name = value.product_name || value.productName || value.cardName || value.name || '';
            const number = String(value.card_number || value.cardNumber || value.number || value.collectorNumber || '');
            const setName = String(value.catalog_group || value.catalogGroup || value.setName || value.groupName || value.set || '');
            const price = amount(value.market_price ?? value.marketPrice ?? value.latest_price);
            if (name && Number.isFinite(price) && price > 0) {
              found.push({ name: String(name), number, set: setName, price });
            }
            Object.values(value).forEach(item => hitsFrom(item, found, depth + 1));
          }
          async function call(path) {
            const headers = { accept: 'application/json', 'x-collectr-username': session.username };
            if (session.token) headers.authorization = session.token;
            const response = await fetch('https://api-v2.getcollectr.com' + path, { credentials: 'include', headers });
            const text = await response.text();
            let payload = null;
            try { payload = JSON.parse(text); } catch (error) { payload = null; }
            const hits = [];
            hitsFrom(payload, hits, 0);
            return { status: response.status, hits: hits.slice(0, 12) };
          }
          const catalog = '/catalog?username=' + encodeURIComponent(session.username)
            + '&searchString=' + encodeURIComponent(query) + '&offset=0&limit=8';
          let result = await call(catalog);
          if (result.hits.length === 0 && result.status !== 401 && result.status !== 403) {
            const suggestions = '/catalog/suggestions?username=' + encodeURIComponent(session.username)
              + '&searchString=' + encodeURIComponent(query) + '&offset=0&limit=8';
            const more = await call(suggestions);
            if (more.hits.length > 0 || more.status === 200) result = more;
          }
          return JSON.stringify({ status: result.status, hits: result.hits });
        """
        let value = try? await webView.callAsyncJavaScript(script, arguments: [:], in: nil, contentWorld: .page)
        guard let json = value as? String,
              let data = json.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return (0, [])
        }
        let status = object["status"] as? Int ?? (object["status"] as? NSNumber)?.intValue ?? 0
        let rows = object["hits"] as? [[String: Any]] ?? []
        let hits = rows.compactMap { row -> CollectrHit? in
            guard let name = row["name"] as? String else { return nil }
            let price = (row["price"] as? NSNumber)?.doubleValue ?? (row["price"] as? Double)
            guard let price, price > 0 else { return nil }
            return CollectrHit(
                name: name,
                number: row["number"] as? String ?? "",
                set: row["set"] as? String ?? "",
                price: price
            )
        }
        return (status, hits)
    }
}

struct CollectrLoginSheet: View {
    var onDone: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var message = "Sign in here, or paste the collectrToken cookie in Settings."

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Collectr")
                .font(.system(size: 18, weight: .semibold))
                .foregroundStyle(Theme.text)
            Text(message)
                .font(.system(size: 12))
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
            CollectrWebRepresentable()
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            HStack {
                Spacer()
                Button("Close") { dismiss() }
                    .buttonStyle(QuietButtonStyle())
                Button("Done") {
                    CollectrSession.shared.markReady()
                    onDone()
                    dismiss()
                }
                .buttonStyle(GoldButtonStyle())
            }
        }
        .padding(16)
        .frame(width: 920, height: 700)
        .preferredColorScheme(.dark)
        .onAppear { CollectrSession.shared.beginSignIn() }
    }
}

private struct CollectrWebRepresentable: NSViewRepresentable {
    func makeNSView(context: Context) -> WKWebView {
        CollectrSession.shared.webView
    }

    func updateNSView(_ nsView: WKWebView, context: Context) {}
}
