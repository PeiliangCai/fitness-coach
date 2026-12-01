import Capacitor
import Foundation
import StoreKit

@objc(FitnessPurchasesPlugin)
public final class FitnessPurchasesPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "FitnessPurchasesPlugin"
    public let jsName = "FitnessPurchases"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "listProducts", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "purchase", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "unfinished", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "finish", returnType: CAPPluginReturnPromise)
    ]

    private var updates: Task<Void, Never>?

    public override func load() {
        updates = Task { [weak self] in
            for await result in StoreKit.Transaction.updates {
                guard case .verified(let transaction) = result,
                      transaction.productType == .consumable,
                      transaction.revocationDate == nil,
                      let userId = transaction.appAccountToken else { continue }
                await MainActor.run { [weak self] in
                    self?.notifyListeners("transactionAvailable", data: ["userId": userId.uuidString.lowercased()])
                }
            }
        }
    }

    deinit {
        updates?.cancel()
    }

    @objc public func listProducts(_ call: CAPPluginCall) {
        let productIds = call.getArray("productIds", String.self) ?? []
        guard AppStore.canMakePayments, !productIds.isEmpty else {
            call.resolve(["products": []])
            return
        }
        Task {
            do {
                let products = try await Product.products(for: productIds)
                call.resolve(["products": products.filter { $0.type == .consumable }.map { product in
                    ["id": product.id, "name": product.displayName, "displayPrice": product.displayPrice]
                }])
            } catch {
                call.reject("App Store 充值商品暂时无法加载。", "STORE_PRODUCTS_UNAVAILABLE")
            }
        }
    }

    @objc public func purchase(_ call: CAPPluginCall) {
        guard let productId = call.getString("productId"),
              let userId = accountToken(call) else {
            call.reject("充值账号或商品不正确。", "INVALID_PURCHASE")
            return
        }
        guard AppStore.canMakePayments else {
            call.reject("当前设备的 App Store 购买受限。", "PURCHASE_NOT_ALLOWED")
            return
        }
        Task { @MainActor in
            do {
                guard let product = try await Product.products(for: [productId]).first,
                      product.type == .consumable else {
                    call.reject("此充值商品暂不可用。", "PURCHASE_NOT_CONFIGURED")
                    return
                }
                switch try await product.purchase(options: [.appAccountToken(userId)]) {
                case .success(let result):
                    guard let receipt = self.receipt(from: result, for: userId) else {
                        call.reject("App Store 暂未确认此交易与当前账号匹配。", "STORE_TRANSACTION_UNVERIFIED")
                        return
                    }
                    call.resolve(["status": "approved", "receipt": receipt])
                case .pending:
                    call.resolve(["status": "pending"])
                case .userCancelled:
                    call.resolve(["status": "cancelled"])
                @unknown default:
                    call.resolve(["status": "pending"])
                }
            } catch {
                call.reject("App Store 暂时无法完成购买。", "STORE_PURCHASE_FAILED")
            }
        }
    }

    @objc public func unfinished(_ call: CAPPluginCall) {
        guard let userId = accountToken(call) else {
            call.reject("当前账号无法查询 App Store 订单。", "INVALID_PURCHASE_ACCOUNT")
            return
        }
        Task {
            var receipts: [[String: String]] = []
            for await result in StoreKit.Transaction.unfinished {
                if let receipt = self.receipt(from: result, for: userId) { receipts.append(receipt) }
            }
            call.resolve(["receipts": receipts])
        }
    }

    @objc public func finish(_ call: CAPPluginCall) {
        guard let userId = accountToken(call), let transactionId = call.getString("transactionId") else {
            call.reject("交易信息不完整。", "INVALID_PURCHASE")
            return
        }
        Task {
            for await result in StoreKit.Transaction.unfinished {
                guard case .verified(let transaction) = result,
                      transaction.appAccountToken == userId,
                      String(transaction.id) == transactionId else { continue }
                await transaction.finish()
                break
            }
            call.resolve()
        }
    }

    private func accountToken(_ call: CAPPluginCall) -> UUID? {
        call.getString("userId").flatMap { UUID(uuidString: $0) }
    }

    private func receipt(from result: VerificationResult<StoreKit.Transaction>, for userId: UUID) -> [String: String]? {
        guard case .verified(let transaction) = result,
              transaction.appAccountToken == userId,
              transaction.productType == .consumable,
              transaction.revocationDate == nil else { return nil }
        return ["transactionId": String(transaction.id), "signedTransaction": result.jwsRepresentation]
    }
}
