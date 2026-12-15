import ActivityKit
import SwiftUI
import WidgetKit

@main
struct WorkoutLiveActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: WorkoutActivityAttributes.self) { context in
            let display = WorkoutActivityDisplay(context)
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    display.phaseLabel
                    Spacer(minLength: 8)
                    display.clock(width: 86, font: .title3.weight(.semibold))
                }
                display.details
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .foregroundStyle(WorkoutActivityColors.text)
            .activityBackgroundTint(WorkoutActivityColors.background)
            .activitySystemActionForegroundColor(WorkoutActivityColors.text)
            .widgetURL(WorkoutActivityLink.url(for: context.attributes.routeToken))
            .accessibilityHint("打开修身录，返回本次训练")
        } dynamicIsland: { context in
            let display = WorkoutActivityDisplay(context)
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    display.phaseLabel
                }
                DynamicIslandExpandedRegion(.trailing) {
                    display.clock(width: 74, font: .headline)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    display.details
                        .foregroundStyle(WorkoutActivityColors.text)
                        .padding(.top, 4)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            } compactLeading: {
                display.icon
                    .accessibilityLabel(display.title)
            } compactTrailing: {
                if display.state.phase == .set && display.isStale {
                    Text("返回").font(.caption.weight(.semibold)).foregroundStyle(display.tint)
                } else {
                    display.clock(width: 51, font: .caption.weight(.semibold))
                }
            } minimal: {
                display.icon
                    .accessibilityLabel(display.title)
            }
            .widgetURL(WorkoutActivityLink.url(for: context.attributes.routeToken))
            .keylineTint(display.tint)
        }
    }
}

@MainActor
private struct WorkoutActivityDisplay {
    let state: WorkoutActivityContent
    let isStale: Bool

    init(_ context: ActivityViewContext<WorkoutActivityAttributes>) {
        state = context.state
        if #available(iOS 16.2, *), context.isStale {
            isStale = true
        } else {
            isStale = state.staleAt <= Date()
        }
    }

    var isRestReady: Bool { state.phase == .rest && isStale }

    var title: String {
        if state.phase == .rest { return isRestReady ? "休息结束" : "组间休息" }
        return isStale ? "返回训练" : "本组进行中"
    }

    var tint: Color {
        if isRestReady { return WorkoutActivityColors.ready }
        return state.phase == .rest ? WorkoutActivityColors.text : WorkoutActivityColors.training
    }

    var icon: some View {
        let symbol = isRestReady ? "checkmark" : (state.phase == .rest ? "hourglass" : "dumbbell.fill")
        return Image(systemName: symbol).font(.caption.weight(.semibold)).foregroundStyle(tint)
    }

    var phaseLabel: some View {
        HStack(spacing: 5) {
            icon.accessibilityHidden(true)
            Text(title)
                .font(.caption.weight(.semibold))
                .lineLimit(1)
                .minimumScaleFactor(0.75)
        }
        .foregroundStyle(tint)
    }

    var details: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(state.exerciseName)
                .font(.headline)
                .lineLimit(1)
            Text(metrics)
                .font(.caption)
                .foregroundStyle(WorkoutActivityColors.secondary)
                .lineLimit(1)
                .minimumScaleFactor(0.75)
            if state.phase == .rest {
                Text(isRestReady ? "可开始下一组" : "归零后可继续")
                    .font(.caption)
                    .foregroundStyle(isRestReady ? WorkoutActivityColors.ready : WorkoutActivityColors.secondary)
            }
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    func clock(width: CGFloat, font: Font) -> some View {
        if state.phase == .rest || !isStale {
            // The system renders both timers while the extension and app are suspended.
            let timer = isRestReady ? Text("0:00") : Text(
                timerInterval: state.startedAt...state.staleAt,
                pauseTime: state.staleAt,
                countsDown: state.phase == .rest,
                showsHours: true
            )
            timer
                .font(font)
                .monospacedDigit()
                .lineLimit(1)
                .minimumScaleFactor(0.72)
                .multilineTextAlignment(.trailing)
                .frame(width: width, alignment: .trailing)
                .foregroundStyle(tint)
                .accessibilityHint(state.phase == .rest ? "休息剩余时间" : "本组已用时长")
        }
    }

    private var metrics: String {
        var values = [state.targetSets.map { "第 \(state.setNumber) / \($0) 组" } ?? "第 \(state.setNumber) 组"]
        if let weight = state.weightKg {
            values.append("\(weight.formatted(.number.precision(.fractionLength(0...3)))) kg")
        }
        if let reps = state.reps {
            values.append("\(reps) 次")
        } else if let minimum = state.repsMin, let maximum = state.repsMax {
            values.append(minimum == maximum ? "\(minimum) 次" : "\(minimum)–\(maximum) 次")
        }
        return values.joined(separator: " · ")
    }
}

private enum WorkoutActivityColors {
    static let background = Color(red: 33.0 / 255, green: 30.0 / 255, blue: 27.0 / 255)
    static let text = Color(red: 247.0 / 255, green: 244.0 / 255, blue: 237.0 / 255)
    static let secondary = Color(red: 216.0 / 255, green: 208.0 / 255, blue: 198.0 / 255)
    static let training = Color(red: 255.0 / 255, green: 156.0 / 255, blue: 118.0 / 255)
    static let ready = Color(red: 161.0 / 255, green: 214.0 / 255, blue: 173.0 / 255)
}
