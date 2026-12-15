import Capacitor
import UIKit

@objc(FitnessPlanClipboardPlugin)
final class FitnessPlanClipboardPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "FitnessPlanClipboardPlugin"
    let jsName = "FitnessPlanClipboard"
    let pluginMethods = [CAPPluginMethod(name: "readPlanCode", returnType: CAPPluginReturnPromise)]
    private var checkedChange = -1

    @objc func readPlanCode(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard UIApplication.shared.applicationState == .active else {
                call.resolve()
                return
            }
            let clipboard = UIPasteboard.general
            let change = clipboard.changeCount
            guard call.getBool("userInitiated") == true || change != self.checkedChange else {
                call.resolve()
                return
            }
            self.checkedChange = change
            guard clipboard.hasStrings else {
                call.resolve(["checked": true])
                return
            }
            guard let text = clipboard.string else {
                call.resolve(["blocked": true])
                return
            }
            var result = Self.identify(text)
            result["checked"] = true
            call.resolve(result)
        }
    }

    private static let codePattern = try! NSRegularExpression(
        pattern: "(?:^|[^A-Za-z0-9_-])([2-9A-HJ-NP-Za-hj-np-z]{10})(?=$|[^A-Za-z0-9_-])"
    )
    private static let standalone = try! NSRegularExpression(pattern: "^[2-9A-HJ-NP-Za-hj-np-z]{10}$")
    private static let shareContext = try! NSRegularExpression(
        pattern: #"修身录|训练搭档|分享码|计划码|训练码|训练计划|健身计划|\bshare code\b"#,
        options: .caseInsensitive
    )
    private static let linksAndMail = try! NSRegularExpression(
        pattern: #"(?:[A-Za-z][A-Za-z0-9+.-]*://|www\.)[^\s，。！？；（）、]+|[A-Za-z0-9_.+-]+@[A-Za-z0-9.-]+|[A-Za-z0-9.-]+\.[A-Za-z]{2,}(?:[/?#][^\s，。！？；（）、]*)?"#
    )
    private static let codeLabel = try! NSRegularExpression(
        pattern: #"(?:分享码|计划码|训练码|share code)(?:\s*(?:是|为))?[\s=:【〔「("'‘“‘]*$"#,
        options: .caseInsensitive
    )

    private static func identify(_ text: String) -> [String: Any] {
        guard text.utf16.count <= 4096 else { return [:] }
        let normalized = text.precomposedStringWithCompatibilityMapping.trimmingCharacters(in: .whitespacesAndNewlines)
        let normalizedRange = NSRange(normalized.startIndex..., in: normalized)
        if standalone.firstMatch(in: normalized, range: normalizedRange) != nil {
            return ["code": normalized.uppercased()]
        }
        let content = linksAndMail.stringByReplacingMatches(in: normalized, range: normalizedRange, withTemplate: " ")
        let range = NSRange(content.startIndex..., in: content)
        guard shareContext.firstMatch(in: content, range: range) != nil else { return [:] }
        var code: String?
        for match in codePattern.matches(in: content, range: range) {
            guard let captured = Range(match.range(at: 1), in: content) else { continue }
            let token = content[captured]
            let candidate = token.uppercased()
            let before = NSRange(content.startIndex..<captured.lowerBound, in: content)
            let containsDigit = token.utf8.contains { (50...57).contains($0) }
            guard containsDigit || String(token) == candidate || codeLabel.firstMatch(in: content, range: before) != nil else { continue }
            if let code, code != candidate { return ["ambiguous": true] }
            code = candidate
        }
        if let code { return ["code": code] }
        return [:]
    }
}
