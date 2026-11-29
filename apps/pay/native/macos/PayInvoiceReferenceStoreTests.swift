import Foundation
@main struct PayInvoiceReferenceStoreTests {
    static func main() throws {
        if CommandLine.arguments.count == 3 {
            let suite = CommandLine.arguments[2]
            guard let defaults = UserDefaults(suiteName: suite) else { fatalError("isolated defaults unavailable") }
            let store = PayInvoiceReferenceStore(defaults: defaults)
            let order = PayOrderReferenceStore(defaults: defaults)
            let original = PayOrderReferenceStore.Reference(order: "order:original", nativeHash: "0x" + String(repeating: "a", count: 64))
            if CommandLine.arguments[1] == "write-order" { try order.save(original); return }
            if CommandLine.arguments[1] == "verify-order" { let saved = try order.read(); precondition(saved == original); defaults.removePersistentDomain(forName: suite); return }
            if CommandLine.arguments[1] == "write" { try store.save("invoice-original"); return }
            if CommandLine.arguments[1] == "verify" { let saved = try store.read(); precondition(saved == "invoice-original"); print(saved!); defaults.removePersistentDomain(forName: suite); return }
            fatalError("invalid test mode")
        }
        let suite = "ynx.pay.test." + UUID().uuidString
        guard let defaults = UserDefaults(suiteName: suite) else { fatalError("isolated defaults unavailable") }
        defer { defaults.removePersistentDomain(forName: suite) }
        let first = PayInvoiceReferenceStore(defaults: defaults)
        try first.save("invoice-original")
        let reopened = PayInvoiceReferenceStore(defaults: UserDefaults(suiteName: suite)!)
        let restored = try reopened.read(); precondition(restored == "invoice-original")
        do { try reopened.save("invoice-replacement"); fatalError("replaced original") } catch PayInvoiceReferenceStore.Failure.retainedOriginal {}
        let retained = try reopened.read(); precondition(retained == "invoice-original")
        do { try reopened.save("../foreign"); fatalError("invalid id accepted") } catch PayInvoiceReferenceStore.Failure.invalid {}
        reopened.clear()
        let cleared = try reopened.read(); precondition(cleared == nil)
        defaults.set(123, forKey: "ynx.pay.originalInvoiceReference.v1")
        do { try reopened.save("invoice-original"); fatalError("overwrote unreadable original") } catch PayInvoiceReferenceStore.Failure.unreadable {}
        precondition(defaults.integer(forKey: "ynx.pay.originalInvoiceReference.v1") == 123)

        let order = PayOrderReferenceStore(defaults: defaults)
        let original = PayOrderReferenceStore.Reference(order: "order:original", nativeHash: "0x" + String(repeating: "a", count: 64))
        try order.save(original)
        let cold = PayOrderReferenceStore(defaults: UserDefaults(suiteName: suite)!)
        let coldValue = try cold.read(); precondition(coldValue == original)
        do { try cold.save(.init(order: original.order, nativeHash: "0x" + String(repeating: "b", count: 64))); fatalError("replaced original order hash") } catch PayOrderReferenceStore.Failure.retainedOriginal {}
        do { try cold.save(.init(order: "../foreign", nativeHash: original.nativeHash)); fatalError("invalid order accepted") } catch PayOrderReferenceStore.Failure.invalid {}
        do { try cold.save(.init(order: original.order, nativeHash: "0x" + String(repeating: "A", count: 64))); fatalError("noncanonical hash accepted") } catch PayOrderReferenceStore.Failure.invalid {}
        let retainedOrder = try cold.read(); precondition(retainedOrder == original)
        cold.clear()
        let clearedOrder = try cold.read(); precondition(clearedOrder == nil)
        defaults.set(["order": original.order], forKey: "ynx.pay.originalOrderReference.v1")
        do { try cold.save(original); fatalError("overwrote unreadable order") } catch PayOrderReferenceStore.Failure.unreadable {}
    }
}
