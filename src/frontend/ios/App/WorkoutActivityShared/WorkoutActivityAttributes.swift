import ActivityKit
import Foundation

struct WorkoutActivityContent: Codable, Hashable {
    enum Phase: String, Codable {
        case set
        case rest
    }

    let phase: Phase
    let exerciseName: String
    let setNumber: Int
    let weightKg: Double?
    let reps: Int?
    let repsMin: Int?
    let repsMax: Int?
    let targetSets: Int?
    let startedAt: Date
    let dueAt: Date?

    var staleAt: Date {
        dueAt ?? startedAt.addingTimeInterval(2 * 60 * 60)
    }

    var expiresAt: Date {
        phase == .rest ? staleAt.addingTimeInterval(10 * 60) : staleAt
    }
}

@available(iOS 16.1, *)
struct WorkoutActivityAttributes: ActivityAttributes {
    typealias ContentState = WorkoutActivityContent

    // The widget receives a local random token. Account and workout IDs stay in the app.
    let routeToken: UUID
}

enum WorkoutActivityLink {
    static let scheme = "fitnesscoach-workout"
    private static let host = "training"

    static func url(for token: UUID) -> URL? {
        var components = URLComponents()
        components.scheme = scheme
        components.host = host
        components.path = "/\(token.uuidString.lowercased())"
        return components.url
    }

    static func token(in url: URL) -> UUID? {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              components.scheme?.lowercased() == scheme,
              components.host?.lowercased() == host,
              components.user == nil, components.password == nil, components.port == nil,
              components.query == nil, components.fragment == nil,
              components.percentEncodedPath.count == 37,
              components.percentEncodedPath.hasPrefix("/") else { return nil }
        return UUID(uuidString: String(components.percentEncodedPath.dropFirst()))
    }
}
