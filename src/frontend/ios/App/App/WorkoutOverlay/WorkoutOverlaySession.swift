import Foundation

struct WorkoutOverlayIdentity: Codable, Equatable {
    let workoutId: String
    let ownerScope: String

    var bridgeData: [String: String] {
        ["workoutId": workoutId, "ownerScope": ownerScope]
    }
}

struct WorkoutOverlaySession: Decodable {
    let identity: WorkoutOverlayIdentity
    let content: WorkoutActivityContent

    init(from decoder: Decoder) throws {
        let input = try Payload(from: decoder)
        let name = input.exerciseName.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard !input.workoutId.isEmpty, input.workoutId.utf8.count <= 512,
              !input.ownerScope.isEmpty, input.ownerScope.utf8.count <= 1024,
              !name.isEmpty, input.setNumber > 0,
              let startedAt = Self.date(milliseconds: input.startedAt) else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath,
                                                    debugDescription: "Invalid workout activity state"))
        }

        let dueAt: Date?
        if input.phase == .rest {
            guard let deadline = input.dueAt.flatMap(Self.date(milliseconds:)), deadline > startedAt else {
                throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath,
                                                        debugDescription: "Invalid workout rest deadline"))
            }
            dueAt = deadline
        } else {
            dueAt = nil
        }

        let reps = input.reps.flatMap { $0 >= 0 ? $0 : nil }
        let minReps = input.repsMin.flatMap { $0 >= 0 ? $0 : nil }
        let validRange = minReps.map { (input.repsMax ?? -1) >= $0 } ?? false
        identity = WorkoutOverlayIdentity(workoutId: input.workoutId, ownerScope: input.ownerScope)
        content = WorkoutActivityContent(
            phase: input.phase,
            exerciseName: String(decoding: name.prefix(80).utf8.prefix(512), as: UTF8.self),
            setNumber: input.setNumber,
            weightKg: input.weightKg.flatMap { $0.isFinite && $0 >= 0 ? $0 : nil },
            reps: reps,
            repsMin: reps == nil && validRange ? minReps : nil,
            repsMax: reps == nil && validRange ? input.repsMax : nil,
            targetSets: input.targetSets.flatMap { $0 >= input.setNumber ? $0 : nil },
            startedAt: startedAt,
            dueAt: dueAt
        )
    }

    private static func date(milliseconds: Double) -> Date? {
        guard milliseconds.isFinite, milliseconds > 0, milliseconds <= 8_640_000_000_000_000 else { return nil }
        return Date(timeIntervalSince1970: milliseconds / 1000)
    }

    private struct Payload: Decodable {
        let workoutId: String
        let ownerScope: String
        let phase: WorkoutActivityContent.Phase
        let exerciseName: String
        let setNumber: Int
        let weightKg: Double?
        let reps: Int?
        let repsMin: Int?
        let repsMax: Int?
        let targetSets: Int?
        let startedAt: Double
        let dueAt: Double?
    }
}
