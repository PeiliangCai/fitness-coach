import CoreLocation
import Darwin
import UIKit

@MainActor
final class FitnessRunRecorder: NSObject, @preconcurrency CLLocationManagerDelegate {
    enum Action: String {
        case prepare, start, pause, resume, finish, clear
    }

    typealias Completion = (Result<Void, FitnessRunError>) -> Void

    private enum Intent {
        case prepare, resume
    }

    private final class Attempt {
        let identity: FitnessRunIdentity
        let intent: Intent
        let completion: Completion
        var checkedAvailability = false
        var askedPermission = false
        var askingPrecision = false
        var askedPrecision = false
        var samplingSince: Date?

        init(identity: FitnessRunIdentity, intent: Intent, completion: @escaping Completion) {
            self.identity = identity
            self.intent = intent
            self.completion = completion
        }
    }

    private struct Fix {
        let location: CLLocation
        let monotonicMs: Int64

        func point(t: Int64, segment: Int) -> FitnessRunPoint {
            let speed = location.speed
            let uncertainty = location.speedAccuracy
            return FitnessRunPoint(
                lat: location.coordinate.latitude, lon: location.coordinate.longitude,
                accuracy: location.horizontalAccuracy, t: t, segment: segment,
                speed: speed.isFinite && speed >= 0 && (0...2).contains(uncertainty) ? speed : nil
            )
        }
    }

    private struct Warmup {
        let identity: FitnessRunIdentity
        let since: Date
        let token = UUID()
    }

    private final class Recording {
        let identity: FitnessRunIdentity
        let archive: FitnessRunArchive
        let anchorMs: Int64
        let baseElapsedMs: Int64
        var lastFixMs: Int64

        init(identity: FitnessRunIdentity, archive: FitnessRunArchive, anchorMs: Int64, fixMs: Int64) {
            self.identity = identity
            self.archive = archive
            self.anchorMs = anchorMs
            self.baseElapsedMs = archive.session.elapsedMs
            self.lastFixMs = fixMs
        }

        func elapsed(at monotonicMs: Int64) -> Int64 {
            baseElapsedMs + max(0, monotonicMs - anchorMs)
        }
    }

    static let shared = FitnessRunRecorder(manager: CLLocationManager())
    private static let maxFixAgeMs: Int64 = 5_000
    private static let targetAccuracy: Double = 20
    private static let maximumRecordableAccuracy: Double = 50
    private static let warmupTimeout: TimeInterval = 60
    private static let resumeTimeout: TimeInterval = 20

    let store = FitnessRunStore()
    private let manager: CLLocationManager
    private var recording: Recording?
    private var warmup: Warmup?
    private var attempt: Attempt?
    private var latestFix: Fix?
    private var warmupFailure: (identity: FitnessRunIdentity, error: FitnessRunError)?

    private var activeIdentity: FitnessRunIdentity? {
        recording?.identity ?? warmup?.identity ?? attempt?.identity
    }

    private init(manager: CLLocationManager) {
        self.manager = manager
        super.init()
        manager.delegate = self
        manager.activityType = .fitness
        manager.desiredAccuracy = kCLLocationAccuracyBest
        manager.distanceFilter = kCLDistanceFilterNone
        manager.pausesLocationUpdatesAutomatically = false
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(enteredBackground),
                           name: UIApplication.didEnterBackgroundNotification, object: nil)
        center.addObserver(self, selector: #selector(becameActive),
                           name: UIApplication.didBecomeActiveNotification, object: nil)
    }

    func snapshot(owner: String, id: String?, offset: Int) throws -> [String: Any] {
        if let failure = warmupFailure, failure.identity.owner == owner,
           id == nil || id == failure.identity.id {
            warmupFailure = nil
            throw failure.error
        }

        var points: [FitnessRunPoint] = []
        var session: FitnessRunSession?
        if let warmup, warmup.identity.owner == owner {
            session = FitnessRunSession(id: warmup.identity.id, state: .locating)
        } else if let archive = try store.archive(owner: owner) {
            points = archive.points
            session = archive.session
        }
        var data = session?.bridgeData
        if let recording, recording.identity.owner == owner {
            data?["elapsedMs"] = recording.elapsed(at: Self.monotonicMs())
        }
        if activeIdentity?.owner == owner, let latestFix {
            data?["accuracy"] = latestFix.location.horizontalAccuracy
            data?["fixAgeMs"] = max(0, Self.monotonicMs() - latestFix.monotonicMs)
        }
        let start = id != nil && id == session?.id && (0...points.count).contains(offset) ? offset : 0
        let end = min(start + 1_000, points.count)
        var result: [String: Any] = [
            "points": points[start..<end].map(\.bridgeData), "offset": start, "total": points.count,
        ]
        if let data { result["session"] = data }
        return result
    }

    func command(_ action: Action, identity: FitnessRunIdentity, completion: @escaping Completion) {
        do {
            switch action {
            case .prepare:
                try requireForeground()
                if warmup?.identity != identity {
                    guard activeIdentity == nil, try store.archive(owner: identity.owner) == nil else {
                        throw FitnessRunError.busy
                    }
                    warmupFailure = nil
                    beginAttempt(identity, intent: .prepare, completion: completion)
                    return
                }
            case .start:
                try requireForeground()
                try start(identity)
            case .pause:
                try pause(identity)
            case .resume:
                try requireForeground()
                if recording?.identity != identity {
                    guard activeIdentity == nil, try archive(identity).session.state == .paused else {
                        throw FitnessRunError.busy
                    }
                    beginAttempt(identity, intent: .resume, completion: completion)
                    return
                }
            case .finish:
                try finish(identity)
            case .clear:
                try clear(identity)
            }
            completion(.success(()))
        } catch {
            completion(.failure(error as? FitnessRunError ?? .failed))
        }
    }

    private func archive(_ identity: FitnessRunIdentity) throws -> FitnessRunArchive {
        guard let archive = try store.archive(owner: identity.owner), archive.session.id == identity.id else {
            throw FitnessRunError.failed
        }
        return archive
    }

    private func requireForeground() throws {
        guard UIApplication.shared.applicationState == .active else { throw FitnessRunError.unavailable }
    }

    private func beginAttempt(_ identity: FitnessRunIdentity, intent: Intent, completion: @escaping Completion) {
        let pending = Attempt(identity: identity, intent: intent, completion: completion)
        attempt = pending
        DispatchQueue.global(qos: .userInitiated).async {
            let enabled = CLLocationManager.locationServicesEnabled()
            DispatchQueue.main.async {
                guard self.attempt === pending else { return }
                guard enabled else {
                    self.failAttempt(.disabled)
                    return
                }
                pending.checkedAvailability = true
                self.advanceAuthorization()
            }
        }
    }

    private func advanceAuthorization() {
        guard let attempt, attempt.checkedAvailability else { return }
        switch manager.authorizationStatus {
        case .notDetermined:
            guard UIApplication.shared.applicationState == .active, !attempt.askedPermission else { return }
            attempt.askedPermission = true
            manager.requestWhenInUseAuthorization()
        case .restricted, .denied:
            failAttempt(.denied)
        case .authorizedAlways, .authorizedWhenInUse:
            guard UIApplication.shared.applicationState == .active else { return }
            if manager.accuracyAuthorization == .fullAccuracy {
                beginSampling(attempt)
                return
            }
            guard !attempt.askingPrecision else { return }
            guard !attempt.askedPrecision else {
                failAttempt(.approximate)
                return
            }
            attempt.askingPrecision = true
            attempt.askedPrecision = true
            manager.requestTemporaryFullAccuracyAuthorization(withPurposeKey: "OutdoorRun") { [weak self, weak attempt] _ in
                guard let self, let attempt, self.attempt === attempt else { return }
                attempt.askingPrecision = false
                self.advanceAuthorization()
            }
        @unknown default:
            failAttempt(.unavailable)
        }
    }

    private func beginSampling(_ attempt: Attempt) {
        guard attempt.samplingSince == nil else { return }
        let since = Date()
        latestFix = nil
        switch attempt.intent {
        case .prepare:
            let warmup = Warmup(identity: attempt.identity, since: since)
            self.warmup = warmup
            self.attempt = nil
            manager.startUpdatingLocation()
            attempt.completion(.success(()))
            DispatchQueue.main.asyncAfter(deadline: .now() + Self.warmupTimeout) { [weak self] in
                guard let self, self.warmup?.token == warmup.token else { return }
                self.failWarmup(.weak)
            }
        case .resume:
            attempt.samplingSince = since
            manager.startUpdatingLocation()
            DispatchQueue.main.asyncAfter(deadline: .now() + Self.resumeTimeout) { [weak self, weak attempt] in
                guard let self, let attempt, self.attempt === attempt else { return }
                self.failAttempt(.weak)
            }
        }
    }

    private func readyFix() -> Fix? {
        guard let latestFix, latestFix.location.horizontalAccuracy <= Self.targetAccuracy,
              Self.monotonicMs() - latestFix.monotonicMs <= Self.maxFixAgeMs else { return nil }
        return latestFix
    }

    private func start(_ identity: FitnessRunIdentity) throws {
        if recording?.identity == identity { return }
        guard warmup?.identity == identity else {
            if let failure = warmupFailure, failure.identity == identity { throw failure.error }
            throw activeIdentity == nil ? FitnessRunError.weak : FitnessRunError.busy
        }
        try requirePrecise()
        guard let fix = readyFix() else { throw FitnessRunError.weak }
        let session = FitnessRunSession(id: identity.id, state: .running, startedAt: Self.wallMs())
        let archive = try store.create(owner: identity.owner, session: session, point: fix.point(t: 0, segment: 0))
        warmup = nil
        startRecording(identity: identity, archive: archive, anchor: Self.monotonicMs(), fix: fix)
    }

    private func completeResume(_ attempt: Attempt, fix: Fix) {
        guard UIApplication.shared.applicationState == .active else { return }
        do {
            try requirePrecise()
            let archive = try archive(attempt.identity)
            var session = archive.session
            session.state = .running
            session.interrupted = false
            session.segment += 1
            try store.append(owner: attempt.identity.owner, archive: archive, session: session,
                             point: fix.point(t: session.elapsedMs, segment: session.segment))
            self.attempt = nil
            startRecording(identity: attempt.identity, archive: archive, anchor: fix.monotonicMs, fix: fix)
            attempt.completion(.success(()))
        } catch {
            failAttempt(error as? FitnessRunError ?? .failed)
        }
    }

    private func startRecording(identity: FitnessRunIdentity, archive: FitnessRunArchive, anchor: Int64, fix: Fix) {
        recording = Recording(identity: identity, archive: archive, anchorMs: anchor, fixMs: fix.monotonicMs)
        manager.stopUpdatingLocation()
        manager.allowsBackgroundLocationUpdates = true
        manager.showsBackgroundLocationIndicator = true
        manager.startUpdatingLocation()
    }

    private func requirePrecise() throws {
        switch manager.authorizationStatus {
        case .authorizedAlways, .authorizedWhenInUse:
            guard manager.accuracyAuthorization == .fullAccuracy else { throw FitnessRunError.approximate }
        default:
            throw FitnessRunError.denied
        }
    }

    private func pause(_ identity: FitnessRunIdentity) throws {
        if attempt?.identity == identity { failAttempt(.unavailable) }
        if warmup?.identity == identity {
            stopSampling()
            warmup = nil
            return
        }
        if let recording, recording.identity == identity {
            try closeRecording(recording, state: .paused)
            return
        }
        guard try archive(identity).session.state != .running else { throw FitnessRunError.busy }
    }

    private func finish(_ identity: FitnessRunIdentity) throws {
        let archive = try archive(identity)
        if archive.session.state == .finished { return }
        if attempt?.identity == identity { failAttempt(.unavailable) }
        if let recording, recording.identity == identity {
            try closeRecording(recording, state: .finished)
            return
        }
        guard archive.session.state == .paused else { throw FitnessRunError.busy }
        var session = archive.session
        session.state = .finished
        session.endedAt = Self.wallMs()
        try store.append(owner: identity.owner, archive: archive, session: session)
    }

    private func closeRecording(_ recording: Recording, state: FitnessRunState) throws {
        stopSampling()
        self.recording = nil
        var session = recording.archive.session
        session.elapsedMs = recording.elapsed(at: Self.monotonicMs())
        session.state = state
        if state == .finished { session.endedAt = Self.wallMs() }
        do {
            try store.append(owner: recording.identity.owner, archive: recording.archive, session: session)
        } catch {
            store.invalidate(owner: recording.identity.owner)
            throw error
        }
    }

    private func clear(_ identity: FitnessRunIdentity) throws {
        if warmup?.identity == identity {
            stopSampling()
            warmup = nil
        }
        if let attempt, attempt.identity == identity, attempt.intent == .prepare {
            failAttempt(.unavailable)
        }
        if warmupFailure?.identity == identity { warmupFailure = nil }
        guard let archive = try store.archive(owner: identity.owner) else { return }
        guard archive.session.id == identity.id, archive.session.state == .finished else {
            throw FitnessRunError.busy
        }
        try store.clear(owner: identity.owner)
    }

    private func failAttempt(_ error: FitnessRunError) {
        guard let attempt else { return }
        self.attempt = nil
        stopSampling()
        attempt.completion(.failure(error))
    }

    private func failWarmup(_ error: FitnessRunError) {
        guard let warmup else { return }
        self.warmup = nil
        warmupFailure = (warmup.identity, error)
        stopSampling()
    }

    private func interrupt(_ recording: Recording) {
        stopSampling()
        self.recording = nil
        var session = recording.archive.session
        session.state = .paused
        session.interrupted = true
        do {
            try store.append(owner: recording.identity.owner, archive: recording.archive, session: session)
        } catch {
            store.invalidate(owner: recording.identity.owner)
        }
    }

    private func stopSampling() {
        manager.stopUpdatingLocation()
        manager.allowsBackgroundLocationUpdates = false
        manager.showsBackgroundLocationIndicator = false
        latestFix = nil
    }

    @objc private func enteredBackground() {
        if warmup != nil {
            stopSampling()
            warmup = nil
        }
        if attempt != nil { failAttempt(.unavailable) }
    }

    @objc private func becameActive() {
        advanceAuthorization()
        if let attempt, attempt.samplingSince != nil, let fix = readyFix() {
            completeResume(attempt, fix: fix)
        }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        advanceAuthorization()
        guard recording != nil || warmup != nil else { return }
        do {
            try requirePrecise()
        } catch {
            if let recording { interrupt(recording) }
            if warmup != nil { failWarmup(error as? FitnessRunError ?? .unavailable) }
        }
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard (try? requirePrecise()) != nil else { return }
        let wall = Date()
        let now = Self.monotonicMs()
        for location in locations {
            let age = wall.timeIntervalSince(location.timestamp)
            guard age >= 0, age <= Double(Self.maxFixAgeMs) / 1_000,
                  location.horizontalAccuracy.isFinite, location.horizontalAccuracy >= 0,
                  CLLocationCoordinate2DIsValid(location.coordinate) else { continue }
            let fix = Fix(location: location, monotonicMs: now - Int64(age * 1_000))
            if let latestFix, latestFix.monotonicMs >= fix.monotonicMs { continue }
            if let recording {
                guard fix.monotonicMs >= recording.anchorMs, fix.monotonicMs > recording.lastFixMs else { continue }
                latestFix = fix
                if location.horizontalAccuracy <= Self.maximumRecordableAccuracy { record(fix, recording: recording) }
            } else if let warmup, location.timestamp >= warmup.since {
                latestFix = fix
            } else if let attempt, let since = attempt.samplingSince, location.timestamp >= since {
                latestFix = fix
                if let ready = readyFix() { completeResume(attempt, fix: ready) }
            }
        }
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        let errorCode = (error as? CLError)?.code
        if errorCode == .locationUnknown { return }
        let failure: FitnessRunError = errorCode == .denied ? .denied : .unavailable
        if let recording { interrupt(recording) }
        if warmup != nil { failWarmup(failure) }
        if attempt != nil { failAttempt(failure) }
    }

    func locationManagerDidPauseLocationUpdates(_ manager: CLLocationManager) {
        if let recording { interrupt(recording) }
        if warmup != nil { failWarmup(.unavailable) }
        if attempt != nil { failAttempt(.unavailable) }
    }

    private func record(_ fix: Fix, recording: Recording) {
        var session = recording.archive.session
        let elapsed = recording.elapsed(at: fix.monotonicMs)
        guard elapsed > session.elapsedMs else { return }
        session.elapsedMs = elapsed
        do {
            try store.append(owner: recording.identity.owner, archive: recording.archive, session: session,
                             point: fix.point(t: elapsed, segment: session.segment))
            recording.lastFixMs = fix.monotonicMs
        } catch {
            interrupt(recording)
        }
    }

    private static func monotonicMs() -> Int64 {
        Int64(clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW) / 1_000_000)
    }

    private static func wallMs() -> Int64 {
        Int64(Date().timeIntervalSince1970 * 1_000)
    }
}
