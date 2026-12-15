import ActivityKit
import UIKit

@MainActor
final class WorkoutLiveActivities {
    static let shared = WorkoutLiveActivities()

    private var operation: Task<Void, Never>?

    private enum SyncError: Error {
        case unavailable
    }

    var isSupported: Bool {
        guard #available(iOS 16.1, *) else { return false }
        return UIDevice.current.userInterfaceIdiom == .phone
    }

    var isEnabled: Bool {
        guard #available(iOS 16.1, *), isSupported else { return false }
        return ActivityAuthorizationInfo().areActivitiesEnabled
    }

    func enqueue(_ session: WorkoutOverlaySession?, completion: @escaping (Result<Void, Error>) -> Void) {
        // Capacitor calls arrive in order. Keep that order across ActivityKit's async update and end calls.
        let previous = operation
        operation = Task {
            await previous?.value
            do {
                if #available(iOS 16.1, *), isSupported {
                    try await apply(session)
                }
                completion(.success(()))
            } catch {
                completion(.failure(error))
            }
        }
    }

    @available(iOS 16.1, *)
    private func apply(_ session: WorkoutOverlaySession?) async throws {
        let routes = WorkoutActivityRoutes.shared
        let activities = Activity<WorkoutActivityAttributes>.activities
        guard let session else {
            routes.clear()
            await end(activities)
            return
        }
        guard isEnabled else {
            routes.clear()
            await end(activities)
            throw SyncError.unavailable
        }

        let registration = routes.registration
        let sameWorkout = registration?.identity == session.identity
        if session.content.expiresAt <= Date() {
            if sameWorkout || registration == nil {
                routes.clear()
                await end(activities)
            }
            return
        }
        guard UIApplication.shared.applicationState == .active else { throw SyncError.unavailable }

        let match = sameWorkout ? activities.first {
            guard $0.attributes.routeToken == registration?.token else { return false }
            if #available(iOS 16.2, *), $0.activityState == .stale { return true }
            return $0.activityState == .active
        } : nil
        if !sameWorkout { routes.clear() }
        await end(activities.filter { $0.id != match?.id })
        guard UIApplication.shared.applicationState == .active, isEnabled else { throw SyncError.unavailable }

        let state = session.content
        if let match {
            if #available(iOS 16.2, *) {
                if match.content.state != state { await match.update(activityContent(for: state)) }
            } else if match.contentState != state {
                await match.update(using: state)
            }
            routes.setRegistration(.init(token: match.attributes.routeToken, session: session))
        } else {
            // Swiping the activity away suppresses re-creation for the current phase.
            if sameWorkout, registration?.phase == state.phase, registration?.startedAt == state.startedAt { return }
            let attributes = WorkoutActivityAttributes(routeToken: UUID())
            if #available(iOS 16.2, *) {
                _ = try Activity.request(attributes: attributes, content: activityContent(for: state), pushType: nil)
            } else {
                _ = try Activity.request(attributes: attributes, contentState: state, pushType: nil)
            }
            routes.setRegistration(.init(token: attributes.routeToken, session: session))
        }
    }

    @available(iOS 16.2, *)
    private func activityContent(for state: WorkoutActivityContent) -> ActivityContent<WorkoutActivityContent> {
        ActivityContent(state: state, staleDate: state.staleAt > Date() ? state.staleAt : nil)
    }

    @available(iOS 16.1, *)
    private func end(_ activities: [Activity<WorkoutActivityAttributes>]) async {
        for activity in activities {
            if #available(iOS 16.2, *) {
                await activity.end(nil, dismissalPolicy: .immediate)
            } else {
                await activity.end(using: nil, dismissalPolicy: .immediate)
            }
        }
    }
}
