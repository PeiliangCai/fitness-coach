import Capacitor
import UIKit

class FitnessViewController: CAPBridgeViewController {
    private static var openedInProcess = false
    private var launchCover: UIView?

    override func viewDidLoad() {
        super.viewDidLoad()
        guard !Self.openedInProcess else { return }
        Self.openedInProcess = true

        let cover = UIView()
        cover.backgroundColor = UIColor(red: 11.0 / 255, green: 32.0 / 255, blue: 24.0 / 255, alpha: 1)
        cover.isUserInteractionEnabled = false
        cover.accessibilityElementsHidden = true
        cover.translatesAutoresizingMaskIntoConstraints = false
        let mark = UIImageView(image: UIImage(named: "Splash"))
        mark.contentMode = .scaleAspectFit
        mark.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(cover)
        cover.addSubview(mark)
        NSLayoutConstraint.activate([
            cover.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            cover.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            cover.topAnchor.constraint(equalTo: view.topAnchor),
            cover.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            mark.centerXAnchor.constraint(equalTo: cover.centerXAnchor),
            mark.centerYAnchor.constraint(equalTo: cover.centerYAnchor),
            mark.widthAnchor.constraint(equalToConstant: 288),
            mark.heightAnchor.constraint(equalToConstant: 288),
        ])
        launchCover = cover
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in
            _ = self?.presentBrandFrame()
        }
    }

    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(FitnessPurchasesPlugin())
        bridge?.registerPluginInstance(BrandLaunchPlugin { [weak self] in
            self?.presentBrandFrame() ?? false
        })
    }

    private func presentBrandFrame() -> Bool {
        let animate = launchCover != nil && !UIAccessibility.isReduceMotionEnabled
        launchCover?.removeFromSuperview()
        launchCover = nil
        return animate
    }
}

@objc(BrandLaunchPlugin)
final class BrandLaunchPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "BrandLaunchPlugin"
    let jsName = "BrandLaunch"
    let pluginMethods = [CAPPluginMethod(name: "presentWebFrame", returnType: CAPPluginReturnPromise)]
    private let reveal: () -> Bool

    init(reveal: @escaping () -> Bool) {
        self.reveal = reveal
        super.init()
    }

    @objc func presentWebFrame(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            call.resolve(["animate": self.reveal()])
        }
    }
}
