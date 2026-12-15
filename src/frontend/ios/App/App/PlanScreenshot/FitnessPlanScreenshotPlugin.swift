import Capacitor
import CoreImage
import PhotosUI
import UIKit
import UniformTypeIdentifiers
import Vision

final class FitnessPlanScreenshotPlugin: CAPPlugin, CAPBridgedPlugin, PHPickerViewControllerDelegate, UIAdaptivePresentationControllerDelegate {
    let identifier = "FitnessPlanScreenshotPlugin"
    let jsName = "FitnessPlanScreenshot"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "choose", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise),
    ]

    private var pending: CAPPluginCall?
    private weak var currentPicker: PHPickerViewController?
    private var fileRequest: Progress?
    private var recognition: Progress?

    @objc func choose(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard self.pending == nil else {
                call.reject("正在读取截图。", "OCR_BUSY")
                return
            }
            guard let controller = self.bridge?.viewController,
                  controller.viewIfLoaded?.window != nil, controller.presentedViewController == nil else {
                call.reject("无法打开系统相册。", "PICKER_UNAVAILABLE")
                return
            }
            var settings = PHPickerConfiguration()
            settings.filter = .images
            settings.selectionLimit = 1
            settings.preferredAssetRepresentationMode = .current
            let picker = PHPickerViewController(configuration: settings)
            picker.delegate = self
            self.pending = call
            self.currentPicker = picker
            controller.present(picker, animated: true)
            picker.presentationController?.delegate = self
        }
    }

    @objc func cancel(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.currentPicker?.dismiss(animated: true)
            self.cancelCurrent()
            call.resolve()
        }
    }

    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        picker.dismiss(animated: true)
        guard currentPicker === picker, let call = pending else { return }
        currentPicker = nil
        guard let provider = results.first?.itemProvider else {
            pending = nil
            call.resolve(["cancelled": true])
            return
        }
        guard let imageType = provider.registeredTypeIdentifiers.first(where: { UTType($0)?.conforms(to: .image) == true }) else {
            pending = nil
            call.reject("无法读取所选图片。", "IMAGE_UNREADABLE")
            return
        }
        let progress = Progress(totalUnitCount: 1)
        recognition = progress
        fileRequest = provider.loadFileRepresentation(forTypeIdentifier: imageType) { [weak self] url, _ in
            // The picker removes its file when this callback returns. OCR reads it within that lifetime.
            let outcome = Result { () throws -> [JSObject] in
                guard let url else { throw PlanScreenshotText.Failure.unreadable }
                return try PlanScreenshotText.recognize(url, progress)
            }
            DispatchQueue.main.async {
                guard let self, self.pending === call else { return }
                self.pending = nil
                self.fileRequest = nil
                self.recognition = nil
                switch outcome {
                case .success(let tiles): call.resolve(["tiles": tiles])
                case .failure(let failure as PlanScreenshotText.Failure):
                    switch failure {
                    case .tooLarge: call.reject("截图过长或文件过大。", "IMAGE_TOO_LARGE")
                    case .unreadable: call.reject("无法读取所选图片。", "IMAGE_UNREADABLE")
                    case .unsupported: call.reject("此系统的 Vision 无法识别中文。", "OCR_UNAVAILABLE")
                    case .cancelled: call.resolve(["cancelled": true])
                    }
                case .failure: call.reject("设备未能完成文字识别。", "OCR_FAILED")
                }
            }
        }
    }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        if presentationController.presentedViewController === currentPicker { cancelCurrent() }
    }

    private func cancelCurrent() {
        let call = pending
        pending = nil
        currentPicker = nil
        recognition?.cancel()
        fileRequest?.cancel()
        recognition = nil
        fileRequest = nil
        call?.resolve(["cancelled": true])
    }
}

private enum PlanScreenshotText {
    enum Failure: Error { case tooLarge, unreadable, unsupported, cancelled }

    private static let tileHeight: CGFloat = 1440
    private static let overlap: CGFloat = 240
    private static let maxTiles: CGFloat = 30
    private static let maxWidth: CGFloat = 2160
    private static let maxPixels: CGFloat = 60_000_000
    private static let maxFileBytes = 32 * 1024 * 1024

    static func recognize(_ url: URL, _ progress: Progress) throws -> [JSObject] {
        if progress.isCancelled { throw Failure.cancelled }
        if let bytes = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize, bytes > maxFileBytes {
            throw Failure.tooLarge
        }
        guard let image = CIImage(contentsOf: url, options: [.applyOrientationProperty: true]) else {
            throw Failure.unreadable
        }
        let bounds = image.extent
        guard bounds.width > 0, bounds.height > 0, bounds.width.isFinite, bounds.height.isFinite else {
            throw Failure.unreadable
        }
        let scale = min(1, maxWidth / bounds.width)
        let stripHeight = ceil(tileHeight / scale)
        let stride = floor((tileHeight - overlap) / scale)
        guard bounds.width * bounds.height <= maxPixels,
              bounds.height <= (maxTiles - 1) * stride + stripHeight else { throw Failure.tooLarge }

        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = false
        request.minimumTextHeight = 0.006
        let supported = try request.supportedRecognitionLanguages()
        guard supported.contains("zh-Hans") else { throw Failure.unsupported }
        let languages = ["zh-Hans", "zh-Hant", "en-US"].filter { supported.contains($0) }
        request.recognitionLanguages = languages
        let context = CIContext(options: [.cacheIntermediates: false])

        var tiles: [JSObject] = []
        var top: CGFloat = 0
        while top < bounds.height {
            if progress.isCancelled { throw Failure.cancelled }
            let bottom = min(bounds.height, top + stripHeight)
            let lines = try autoreleasepool { () -> [JSObject] in
                let rect = CGRect(x: bounds.minX, y: bounds.maxY - bottom, width: bounds.width, height: bottom - top)
                let tile = image.cropped(to: rect)
                    .transformed(by: CGAffineTransform(translationX: -rect.minX, y: -rect.minY))
                    .transformed(by: CGAffineTransform(scaleX: scale, y: scale))
                guard let crop = context.createCGImage(tile, from: tile.extent) else { throw Failure.unreadable }
                try VNImageRequestHandler(cgImage: crop, orientation: .up).perform([request])
                return (request.results ?? []).compactMap { observation in
                    guard let text = observation.topCandidates(1).first?.string, !text.isEmpty else { return nil }
                    let box = observation.boundingBox
                    return ["text": text, "left": Double(box.minX * bounds.width), "right": Double(box.maxX * bounds.width),
                            "top": Double(top + (1 - box.maxY) * (bottom - top)),
                            "bottom": Double(top + (1 - box.minY) * (bottom - top))]
                }
            }
            tiles.append(["top": Double(top), "bottom": Double(bottom), "lines": lines])
            if bottom == bounds.height { break }
            top += stride
        }
        return tiles
    }
}
