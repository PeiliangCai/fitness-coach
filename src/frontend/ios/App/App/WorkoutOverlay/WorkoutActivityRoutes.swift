import Foundation

@MainActor
final class WorkoutActivityRoutes {
    struct Registration: Codable, Equatable {
        let token: UUID
        let identity: WorkoutOverlayIdentity
        let phase: WorkoutActivityContent.Phase
        let startedAt: Date
        let expiresAt: Date

        init(token: UUID, session: WorkoutOverlaySession) {
            self.token = token
            identity = session.identity
            phase = session.content.phase
            startedAt = session.content.startedAt
            expiresAt = session.content.expiresAt
        }
    }

    static let shared = WorkoutActivityRoutes()

    private let registrationFile: URL?
    private(set) var registration: Registration?
    private var pendingOpen: WorkoutOverlayIdentity?
    private weak var plugin: FitnessWorkoutOverlayPlugin?

    private init() {
        let directory = try? FileManager.default.url(for: .applicationSupportDirectory,
                                                     in: .userDomainMask, appropriateFor: nil, create: true)
        registrationFile = directory?.appendingPathComponent("workout-live-activity.json")
        if let file = registrationFile, let data = try? Data(contentsOf: file) {
            registration = try? JSONDecoder().decode(Registration.self, from: data)
        }
    }

    func attach(_ plugin: FitnessWorkoutOverlayPlugin) {
        self.plugin = plugin
        if let pendingOpen {
            self.pendingOpen = nil
            plugin.receiveOpen(pendingOpen)
        }
    }

    func open(_ url: URL) -> Bool {
        guard url.scheme?.lowercased() == WorkoutActivityLink.scheme else { return false }
        guard let registration, registration.expiresAt > Date(),
              WorkoutActivityLink.token(in: url) == registration.token else { return true }

        if let plugin {
            plugin.receiveOpen(registration.identity)
        } else {
            pendingOpen = registration.identity
        }
        return true
    }

    func setRegistration(_ value: Registration) {
        guard registration != value else { return }
        registration = value
        guard var file = registrationFile, let data = try? JSONEncoder().encode(value) else { return }
        do {
            try data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            var resources = URLResourceValues()
            resources.isExcludedFromBackup = true
            try file.setResourceValues(resources)
        } catch {
            // The open action can still be handled for the lifetime of this process.
        }
    }

    func clear() {
        registration = nil
        pendingOpen = nil
        plugin?.clearPendingOpen()
        if let file = registrationFile { try? FileManager.default.removeItem(at: file) }
    }
}
