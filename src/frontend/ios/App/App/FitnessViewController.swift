import Capacitor
import UIKit

class FitnessViewController: CAPBridgeViewController {
    private static var openedInProcess = false
    private static let ink = UIColor(red: 33.0 / 255, green: 30.0 / 255, blue: 27.0 / 255, alpha: 1)
    private static let paper = UIColor(red: 247.0 / 255, green: 244.0 / 255, blue: 237.0 / 255, alpha: 1)
    private var launchCover: UIView?
    private var coldLaunch = false

    override func viewDidLoad() {
        super.viewDidLoad()
        guard !Self.openedInProcess else { return }
        Self.openedInProcess = true
        coldLaunch = true

        let cover = UIView()
        cover.backgroundColor = Self.ink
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
            self?.removeLaunchCover()
        }
    }

    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(FitnessPurchasesPlugin())
        bridge?.registerPluginInstance(FitnessPlanClipboardPlugin())
        bridge?.registerPluginInstance(FitnessPlanScreenshotPlugin())
        bridge?.registerPluginInstance(FitnessWorkoutOverlayPlugin())
        bridge?.registerPluginInstance(FitnessRunPlugin())
        bridge?.registerPluginInstance(BrandLaunchPlugin(
            reveal: { [weak self] in self?.presentBrandFrame() ?? false },
            pageTheme: { [weak self] in
                guard let self else { return }
                self.applyPageTheme()
            }
        ))
    }

    private func presentBrandFrame() -> Bool {
        let animate = coldLaunch && !UIAccessibility.isReduceMotionEnabled
        coldLaunch = false
        removeLaunchCover()
        return animate
    }

    private func removeLaunchCover() {
        launchCover?.removeFromSuperview()
        launchCover = nil
    }

    private func applyPageTheme() {
        let background = UIColor { traits in
            traits.userInterfaceStyle == .dark ? FitnessViewController.ink : FitnessViewController.paper
        }
        webView?.backgroundColor = background
        webView?.scrollView.backgroundColor = background
    }
}

@objc(BrandLaunchPlugin)
final class BrandLaunchPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "BrandLaunchPlugin"
    let jsName = "BrandLaunch"
    let pluginMethods = [
        CAPPluginMethod(name: "presentWebFrame", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "applyPageTheme", returnType: CAPPluginReturnPromise),
    ]
    private let reveal: () -> Bool
    private let pageTheme: () -> Void

    init(reveal: @escaping () -> Bool, pageTheme: @escaping () -> Void) {
        self.reveal = reveal
        self.pageTheme = pageTheme
        super.init()
    }

    @objc func presentWebFrame(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            call.resolve(["animate": self.reveal()])
        }
    }

    @objc func applyPageTheme(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.pageTheme()
            call.resolve()
        }
    }
}
