import Capacitor
import UIKit

@objc(FitnessRunPlugin)
final class FitnessRunPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "FitnessRunPlugin"
    let jsName = "FitnessRun"
    let pluginMethods = [
        CAPPluginMethod(name: "snapshot", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "command", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "saveRoute", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "loadRoute", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deleteRoute", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openMusicApp", returnType: CAPPluginReturnPromise),
    ]

    private static let routeQueue = DispatchQueue(label: "app.fitnesscoach.run.routes")
    private static let routeStore = FitnessRunStore()
    private static let musicURLs: [String: [String]] = [
        "kugou": ["kugouurl://"],
        "qq": ["qqmusic://"],
        "netease": ["orpheus://", "neteasemusic://"],
        "kuwo": ["kuwomusic://"],
        "apple": ["music://"],
    ]

    @objc func snapshot(_ call: CAPPluginCall) {
        guard let owner = call.getString("owner"), FitnessRunIdentity.validOwner(owner) else {
            Self.reject(.failed, call)
            return
        }
        let id = call.getString("id")
        let offset = call.getInt("offset") ?? 0
        DispatchQueue.main.async {
            do {
                call.resolve(try FitnessRunRecorder.shared.snapshot(owner: owner, id: id, offset: offset))
            } catch {
                Self.reject(error, call)
            }
        }
    }

    @objc func command(_ call: CAPPluginCall) {
        guard let identity = Self.identity(call), let name = call.getString("action"),
              let action = FitnessRunRecorder.Action(rawValue: name) else {
            Self.reject(.failed, call)
            return
        }
        DispatchQueue.main.async {
            FitnessRunRecorder.shared.command(action, identity: identity) { result in
                switch result {
                case .success: call.resolve()
                case .failure(let error): Self.reject(error, call)
                }
            }
        }
    }

    @objc func saveRoute(_ call: CAPPluginCall) {
        guard let identity = Self.identity(call), let data = call.getString("data"),
              !data.isEmpty, data.utf8.count <= FitnessRunStore.routeSizeLimit else {
            Self.reject(.failed, call)
            return
        }
        DispatchQueue.main.async {
            do {
                let archive = try FitnessRunRecorder.shared.store.archive(owner: identity.owner)
                guard archive?.session.id == identity.id, archive?.session.state == .finished else {
                    throw FitnessRunError.busy
                }
                Self.routeQueue.async {
                    do {
                        try Self.routeStore.saveRoute(data, identity: identity)
                        call.resolve()
                    } catch {
                        Self.reject(error, call)
                    }
                }
            } catch {
                Self.reject(error, call)
            }
        }
    }

    @objc func loadRoute(_ call: CAPPluginCall) {
        guard let identity = Self.identity(call) else {
            Self.reject(.failed, call)
            return
        }
        Self.routeQueue.async {
            do {
                if let data = try Self.routeStore.loadRoute(identity) {
                    call.resolve(["data": data])
                } else {
                    call.resolve([:])
                }
            } catch {
                Self.reject(error, call)
            }
        }
    }

    @objc func deleteRoute(_ call: CAPPluginCall) {
        guard let identity = Self.identity(call) else {
            Self.reject(.failed, call)
            return
        }
        Self.routeQueue.async {
            do {
                try Self.routeStore.deleteRoute(identity)
                call.resolve()
            } catch {
                Self.reject(error, call)
            }
        }
    }

    @objc func openMusicApp(_ call: CAPPluginCall) {
        guard let app = call.getString("app"), let links = Self.musicURLs[app] else {
            Self.rejectMusic(call)
            return
        }
        DispatchQueue.main.async {
            Self.openMusicLink(links[...], call: call)
        }
    }

    @MainActor
    private static func openMusicLink(_ links: ArraySlice<String>, call: CAPPluginCall) {
        guard UIApplication.shared.applicationState == .active,
              let link = links.first, let url = URL(string: link) else {
            rejectMusic(call)
            return
        }
        UIApplication.shared.open(url, options: [:]) { opened in
            if opened {
                call.resolve()
            } else {
                DispatchQueue.main.async {
                    openMusicLink(links.dropFirst(), call: call)
                }
            }
        }
    }

    private static func rejectMusic(_ call: CAPPluginCall) {
        call.reject("无法打开所选音乐应用，请确认已安装。", FitnessRunError.unavailable.rawValue)
    }

    private static func identity(_ call: CAPPluginCall) -> FitnessRunIdentity? {
        guard let owner = call.getString("owner"), let id = call.getString("id") else { return nil }
        return FitnessRunIdentity(owner: owner, id: id)
    }

    private static func reject(_ error: Error, _ call: CAPPluginCall) {
        reject(error as? FitnessRunError ?? .failed, call)
    }

    private static func reject(_ error: FitnessRunError, _ call: CAPPluginCall) {
        call.reject(error.message, error.rawValue)
    }
}
