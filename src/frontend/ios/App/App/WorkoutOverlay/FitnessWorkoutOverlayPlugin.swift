import Capacitor
import UIKit

@objc(FitnessWorkoutOverlayPlugin)
final class FitnessWorkoutOverlayPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "FitnessWorkoutOverlayPlugin"
    let jsName = "FitnessWorkoutOverlay"
    let pluginMethods = [
        CAPPluginMethod(name: "getStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestPermission", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "sync", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getPendingOpen", returnType: CAPPluginReturnPromise),
    ]

    private static let openEvent = "openWorkout"
    private var pendingOpen: WorkoutOverlayIdentity?

    override func load() {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            WorkoutActivityRoutes.shared.attach(self)
        }
    }

    @objc func getStatus(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let activities = WorkoutLiveActivities.shared
            call.resolve(["supported": activities.isSupported, "granted": activities.isEnabled])
        }
    }

    @objc func requestPermission(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let activities = WorkoutLiveActivities.shared
            let supported = activities.isSupported
            let granted = activities.isEnabled
            if supported, !granted, UIApplication.shared.applicationState == .active,
               let settings = URL(string: UIApplication.openSettingsURLString) {
                UIApplication.shared.open(settings)
            }
            call.resolve(["supported": supported, "granted": granted])
        }
    }

    @objc func sync(_ call: CAPPluginCall) {
        guard call.getValue("session") != nil, let update = try? call.decode(Update.self) else {
            call.reject("训练实时活动数据无效。", "INVALID_WORKOUT_ACTIVITY")
            return
        }
        DispatchQueue.main.async {
            WorkoutLiveActivities.shared.enqueue(update.session) { result in
                switch result {
                case .success:
                    call.resolve()
                case .failure:
                    call.reject("系统暂时无法显示训练实时活动。", "WORKOUT_ACTIVITY_UNAVAILABLE")
                }
            }
        }
    }

    @objc func getPendingOpen(_ call: CAPPluginCall) {
        let route = pendingOpen
        pendingOpen = nil
        call.resolve(route?.bridgeData ?? [:])
    }

    override func addListener(_ call: CAPPluginCall) {
        super.addListener(call)
        if call.getString("eventName") == Self.openEvent, let pendingOpen {
            self.pendingOpen = nil
            notifyListeners(Self.openEvent, data: pendingOpen.bridgeData)
        }
    }

    func receiveOpen(_ route: WorkoutOverlayIdentity) {
        // Capacitor also adds/removes JavaScript listeners on this queue.
        (bridge as? CapacitorBridge)?.dispatchQueue.async { [weak self] in
            guard let self else { return }
            if self.hasListeners(Self.openEvent) {
                self.pendingOpen = nil
                self.notifyListeners(Self.openEvent, data: route.bridgeData)
            } else {
                self.pendingOpen = route
            }
        }
    }

    func clearPendingOpen() {
        (bridge as? CapacitorBridge)?.dispatchQueue.async { [weak self] in self?.pendingOpen = nil }
    }

    private struct Update: Decodable {
        let session: WorkoutOverlaySession?
    }
}
