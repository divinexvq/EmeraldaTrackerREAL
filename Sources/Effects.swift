import Charts
import SwiftUI

// MARK: Loading shimmer

struct Shimmer: ViewModifier {
    var active: Bool = true
    @State private var phase: CGFloat = -1

    func body(content: Content) -> some View {
        content
            .overlay {
                if active {
                    GeometryReader { geometry in
                        LinearGradient(
                            colors: [.clear, Color.white.opacity(0.10), .clear],
                            startPoint: .leading,
                            endPoint: .trailing
                        )
                        .frame(width: geometry.size.width * 0.6)
                        .offset(x: phase * geometry.size.width * 1.6)
                    }
                    .allowsHitTesting(false)
                    .clipped()
                }
            }
            .onAppear {
                guard active else { return }
                withAnimation(.linear(duration: 1.25).repeatForever(autoreverses: false)) {
                    phase = 1
                }
            }
    }
}

/// Grey placeholder block that shimmers while content loads.
struct SkeletonBlock: View {
    var width: CGFloat? = nil
    var height: CGFloat
    var radius: CGFloat = 6

    var body: some View {
        RoundedRectangle(cornerRadius: radius, style: .continuous)
            .fill(Theme.surface2)
            .frame(width: width, height: height)
            .modifier(Shimmer())
            .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
    }
}

// MARK: Appear animation

/// Fades and slides a view up when it first appears, delayed by its position in a list.
struct StaggeredAppear: ViewModifier {
    var index: Int
    var step: Double = 0.025
    var cap: Int = 18
    @State private var shown = false

    func body(content: Content) -> some View {
        content
            .opacity(shown ? 1 : 0)
            .offset(y: shown ? 0 : 10)
            .scaleEffect(shown ? 1 : 0.985, anchor: .top)
            .onAppear {
                guard !shown else { return }
                let delay = Double(min(index, cap)) * step
                withAnimation(Motion.smooth.delay(delay)) { shown = true }
            }
    }
}

extension View {
    func shimmer(_ active: Bool = true) -> some View { modifier(Shimmer(active: active)) }

    func appear(_ index: Int = 0, step: Double = 0.025) -> some View {
        modifier(StaggeredAppear(index: index, step: step))
    }
}

// MARK: Animated money

/// A money amount that rolls its digits when it changes.
struct RollingMoney: View {
    var value: Double
    var size: CGFloat
    var weight: Font.Weight = .semibold
    var signed = false
    var color: Color = Theme.text

    var body: some View {
        Text(signed ? Money.signedUSD(value) : Money.usd(value))
            .figure(size, weight: weight)
            .foregroundStyle(color)
            .contentTransition(.numericText(value: value))
            .animation(Motion.smooth, value: value)
    }
}

/// A rounded pill showing an up or down change with an arrow.
struct ChangeBadge: View {
    var amount: Double
    var ratio: Double?
    var compact = false

    var body: some View {
        let color = Theme.tone(amount)
        HStack(spacing: 4) {
            Image(systemName: amount > 0.004 ? "arrow.up.right" : (amount < -0.004 ? "arrow.down.right" : "arrow.right"))
                .font(.system(size: compact ? 9 : 11, weight: .bold))
            Text(Money.signedUSD(amount))
                .contentTransition(.numericText(value: amount))
            if let ratio {
                Text("(\(Money.signedPercent(ratio)))")
                    .opacity(0.85)
            }
        }
        .figure(compact ? 11 : 13, weight: .semibold)
        .foregroundStyle(color)
        .padding(.horizontal, compact ? 6 : 9)
        .padding(.vertical, compact ? 2 : 4)
        .background(color.opacity(0.13), in: Capsule())
        .animation(Motion.smooth, value: amount)
    }
}

// MARK: Segmented pills with a sliding thumb

struct SlidingPills<Item: Hashable & Identifiable>: View {
    var items: [Item]
    var selection: Item
    var title: (Item) -> String
    var onSelect: (Item) -> Void
    @Namespace private var thumb

    var body: some View {
        HStack(spacing: 2) {
            ForEach(items) { item in
                let selected = item == selection
                Button {
                    guard !selected else { return }
                    SoundFX.shared.play(.select)
                    withAnimation(Motion.snappy) { onSelect(item) }
                } label: {
                    Text(title(item))
                        .font(.system(size: 12, weight: .semibold, design: .rounded))
                        .foregroundStyle(selected ? Theme.ink : Theme.muted)
                        .padding(.horizontal, 11)
                        .padding(.vertical, 5)
                        .background {
                            if selected {
                                Capsule()
                                    .fill(Theme.accentGradient)
                                    .matchedGeometryEffect(id: "thumb", in: thumb)
                                    .shadow(color: Theme.gold.opacity(0.35), radius: 6, y: 1)
                            }
                        }
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
            }
        }
        .padding(3)
        .background(Color.white.opacity(0.045), in: Capsule())
        .overlay(Capsule().strokeBorder(Theme.line, lineWidth: 1))
    }
}

// MARK: Holographic card

/// Large card art that tilts toward the pointer with a moving holo sheen, like holding the card.
struct HoloCard<Content: View>: View {
    var maxTilt: Double = 11
    @ViewBuilder var content: () -> Content
    @State private var point = CGPoint(x: 0.5, y: 0.5)
    @State private var hovering = false

    var body: some View {
        GeometryReader { geometry in
            let size = geometry.size
            content()
                .frame(width: size.width, height: size.height)
                .overlay {
                    ZStack {
                        LinearGradient(
                            colors: [
                                .clear,
                                Color(red: 0.6, green: 1.0, blue: 0.9).opacity(0.22),
                                Color(red: 1.0, green: 0.7, blue: 0.95).opacity(0.18),
                                Color(red: 0.7, green: 0.8, blue: 1.0).opacity(0.2),
                                .clear
                            ],
                            startPoint: UnitPoint(x: point.x - 0.6, y: point.y - 0.6),
                            endPoint: UnitPoint(x: point.x + 0.6, y: point.y + 0.6)
                        )
                        .blendMode(.colorDodge)
                        RadialGradient(
                            colors: [Color.white.opacity(0.28), .clear],
                            center: UnitPoint(x: point.x, y: point.y),
                            startRadius: 2,
                            endRadius: max(size.width, size.height) * 0.6
                        )
                        .blendMode(.overlay)
                    }
                    .opacity(hovering ? 1 : 0)
                    .allowsHitTesting(false)
                }
                .clipShape(RoundedRectangle(cornerRadius: size.width * 0.045, style: .continuous))
                .rotation3DEffect(
                    .degrees(hovering ? (0.5 - point.y) * maxTilt * 2 : 0),
                    axis: (x: 1, y: 0, z: 0),
                    perspective: 0.6
                )
                .rotation3DEffect(
                    .degrees(hovering ? (point.x - 0.5) * maxTilt * 2 : 0),
                    axis: (x: 0, y: 1, z: 0),
                    perspective: 0.6
                )
                .scaleEffect(hovering ? 1.03 : 1)
                .shadow(color: .black.opacity(hovering ? 0.55 : 0.35), radius: hovering ? 26 : 14, x: (0.5 - point.x) * 18, y: hovering ? 18 : 8)
                .shadow(color: Theme.gold.opacity(hovering ? 0.18 : 0), radius: 30)
                .onContinuousHover { phase in
                    switch phase {
                    case .active(let location):
                        let next = CGPoint(
                            x: min(1, max(0, location.x / max(size.width, 1))),
                            y: min(1, max(0, location.y / max(size.height, 1)))
                        )
                        withAnimation(.interactiveSpring(response: 0.25, dampingFraction: 0.8)) {
                            point = next
                            hovering = true
                        }
                    case .ended:
                        withAnimation(Motion.bouncy) {
                            point = CGPoint(x: 0.5, y: 0.5)
                            hovering = false
                        }
                    }
                }
        }
    }
}

// MARK: Sparkline

struct Sparkline: View {
    var values: [Double]
    var color: Color? = nil

    var body: some View {
        let first = values.first ?? 0
        let last = values.last ?? 0
        let tint = color ?? Theme.tone(last - first)
        if values.count < 2 {
            Rectangle().fill(Theme.line).frame(height: 1)
        } else {
            Chart {
                ForEach(Array(values.enumerated()), id: \.offset) { item in
                    AreaMark(x: .value("i", item.offset), y: .value("v", item.element))
                        .interpolationMethod(.monotone)
                        .foregroundStyle(LinearGradient(colors: [tint.opacity(0.28), tint.opacity(0)], startPoint: .top, endPoint: .bottom))
                    LineMark(x: .value("i", item.offset), y: .value("v", item.element))
                        .interpolationMethod(.monotone)
                        .foregroundStyle(tint)
                        .lineStyle(StrokeStyle(lineWidth: 1.5, lineCap: .round))
                }
            }
            .chartXAxis(.hidden)
            .chartYAxis(.hidden)
            .chartLegend(.hidden)
            .chartYScale(domain: .automatic(includesZero: false))
        }
    }
}

// MARK: Small badges

struct CountBadge: View {
    var count: Int

    var body: some View {
        Text("×\(count)")
            .font(.system(size: 10, weight: .bold, design: .rounded))
            .foregroundStyle(Theme.ink)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(Theme.accentGradient, in: Capsule())
            .shadow(color: .black.opacity(0.4), radius: 3, y: 1)
    }
}

struct Tag: View {
    var text: String
    var color: Color = Theme.muted

    var body: some View {
        Text(text)
            .font(.system(size: 10, weight: .semibold))
            .foregroundStyle(color)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(color.opacity(0.12), in: Capsule())
    }
}
