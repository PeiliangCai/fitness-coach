import Foundation

struct FitnessRunIdentity: Equatable {
    let owner: String
    let id: String

    init?(owner: String, id: String) {
        guard Self.validOwner(owner), let uuid = UUID(uuidString: id),
              uuid.uuidString.lowercased() == id.lowercased() else { return nil }
        self.owner = owner
        self.id = id
    }

    static func validOwner(_ owner: String) -> Bool {
        owner.utf8.count == 64 && owner.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }
}

enum FitnessRunError: String, Error {
    case denied, approximate, disabled, unavailable, weak, busy, failed

    var message: String {
        switch self {
        case .denied: return "请在系统设置中允许修身录使用定位。"
        case .approximate: return "户外跑步需要精确定位，请开启精确位置后重试。"
        case .disabled: return "请在系统设置中打开定位服务。"
        case .unavailable: return "暂时无法使用定位，请返回跑步页面重试。"
        case .weak: return "定位信号较弱，请到开阔处重试。"
        case .busy: return "请先处理当前的跑步记录。"
        case .failed: return "暂时无法处理跑步记录，请重试。"
        }
    }
}

enum FitnessRunState: String, Codable {
    case locating, running, paused, finished
}

struct FitnessRunSession: Codable {
    let id: String
    var state: FitnessRunState
    var startedAt: Int64? = nil
    var endedAt: Int64? = nil
    var elapsedMs: Int64 = 0
    var interrupted: Bool = false
    var segment: Int = 0

    var bridgeData: [String: Any] {
        var result: [String: Any] = ["id": id, "state": state.rawValue, "elapsedMs": elapsedMs]
        if let startedAt { result["startedAt"] = startedAt }
        if let endedAt { result["endedAt"] = endedAt }
        if interrupted { result["interrupted"] = true }
        return result
    }
}

struct FitnessRunPoint: Codable {
    let lat: Double
    let lon: Double
    let accuracy: Double
    let t: Int64
    let segment: Int
    let speed: Double?

    var bridgeData: [String: Any] {
        var result: [String: Any] = ["lat": lat, "lon": lon, "accuracy": accuracy, "t": t, "segment": segment]
        if let speed { result["speed"] = speed }
        return result
    }
}

final class FitnessRunArchive {
    fileprivate(set) var session: FitnessRunSession
    fileprivate(set) var points: [FitnessRunPoint]

    fileprivate init(session: FitnessRunSession, points: [FitnessRunPoint]) {
        self.session = session
        self.points = points
    }
}

final class FitnessRunStore {
    private struct Entry: Codable {
        let session: FitnessRunSession
        let point: FitnessRunPoint?
    }

    static let routeSizeLimit = 16 * 1024 * 1024

    private let files = FileManager.default
    private var archives: [String: FitnessRunArchive] = [:]
    private var storageDirectory: URL?

    func archive(owner: String) throws -> FitnessRunArchive? {
        if let cached = archives[owner] { return cached }
        let path = try draftPath(owner: owner)
        let data: Data
        do {
            data = try Data(contentsOf: path)
        } catch let error as NSError where error.domain == NSCocoaErrorDomain && error.code == NSFileReadNoSuchFileError {
            return nil
        }

        let decoder = JSONDecoder()
        var session: FitnessRunSession?
        var points: [FitnessRunPoint] = []
        var start = data.startIndex
        // Only complete newline-terminated entries were committed. Drop a torn trailing write.
        while let end = data[start...].firstIndex(of: 10) {
            let entry = try decoder.decode(Entry.self, from: data[start..<end])
            session = entry.session
            if let point = entry.point { points.append(point) }
            start = data.index(after: end)
        }
        guard var session else { throw FitnessRunError.failed }

        if start != data.endIndex {
            let file = try FileHandle(forWritingTo: path)
            defer { try? file.close() }
            try file.truncate(atOffset: UInt64(start))
            try file.synchronize()
        }
        let archive = FitnessRunArchive(session: session, points: points)
        if session.state == .running {
            session.state = .paused
            session.interrupted = true
            try append(owner: owner, archive: archive, session: session)
        }
        archives[owner] = archive
        return archive
    }

    func create(owner: String, session: FitnessRunSession, point: FitnessRunPoint) throws -> FitnessRunArchive {
        let data = try encode(Entry(session: session, point: point))
        let path = try draftPath(owner: owner)
        try data.write(to: path, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        let archive = FitnessRunArchive(session: session, points: [point])
        archives[owner] = archive
        return archive
    }

    func append(owner: String, archive: FitnessRunArchive, session: FitnessRunSession,
                point: FitnessRunPoint? = nil) throws {
        let data = try encode(Entry(session: session, point: point))
        let file = try FileHandle(forWritingTo: draftPath(owner: owner))
        defer { try? file.close() }
        let end = try file.seekToEnd()
        do {
            try file.write(contentsOf: data)
            try file.synchronize()
        } catch {
            try? file.truncate(atOffset: end)
            try? file.synchronize()
            throw error
        }
        archive.session = session
        if let point { archive.points.append(point) }
    }

    func clear(owner: String) throws {
        try remove(draftPath(owner: owner))
        invalidate(owner: owner)
    }

    func invalidate(owner: String) {
        archives.removeValue(forKey: owner)
    }

    func saveRoute(_ text: String, identity: FitnessRunIdentity) throws {
        let data = Data(text.utf8)
        guard !data.isEmpty, data.count <= Self.routeSizeLimit else { throw FitnessRunError.failed }
        try data.write(to: routePath(identity), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    func loadRoute(_ identity: FitnessRunIdentity) throws -> String? {
        let path = try routePath(identity)
        let data: Data
        do {
            data = try Data(contentsOf: path)
        } catch let error as NSError where error.domain == NSCocoaErrorDomain && error.code == NSFileReadNoSuchFileError {
            return nil
        }
        guard data.count <= Self.routeSizeLimit, let text = String(data: data, encoding: .utf8) else {
            throw FitnessRunError.failed
        }
        return text
    }

    func deleteRoute(_ identity: FitnessRunIdentity) throws {
        try remove(routePath(identity))
    }

    private func encode(_ entry: Entry) throws -> Data {
        var data = try JSONEncoder().encode(entry)
        data.append(10)
        return data
    }

    private func remove(_ path: URL) throws {
        do {
            try files.removeItem(at: path)
        } catch let error as NSError where error.domain == NSCocoaErrorDomain &&
            (error.code == NSFileNoSuchFileError || error.code == NSFileReadNoSuchFileError) {
        }
    }

    private func directory() throws -> URL {
        if let storageDirectory { return storageDirectory }
        var url = try files.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                appropriateFor: nil, create: true)
            .appendingPathComponent("FitnessRun", isDirectory: true)
        if !files.fileExists(atPath: url.path) {
            try files.createDirectory(at: url, withIntermediateDirectories: true)
        }
        var resources = URLResourceValues()
        resources.isExcludedFromBackup = true
        try url.setResourceValues(resources)
        storageDirectory = url
        return url
    }

    private func draftPath(owner: String) throws -> URL {
        try directory().appendingPathComponent(owner + ".run")
    }

    private func routePath(_ identity: FitnessRunIdentity) throws -> URL {
        try directory().appendingPathComponent(identity.owner + "-" + identity.id.lowercased() + ".route")
    }
}
