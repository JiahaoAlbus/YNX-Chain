import Foundation

// A user-selected lookup hint only; this stores no account, authority or result.
struct PayInvoiceReferenceStore {
    enum Failure: Error { case invalid, retainedOriginal, unreadable }
    private let defaults: UserDefaults
    private let key = "ynx.pay.originalInvoiceReference.v1"
    init(defaults: UserDefaults) { self.defaults = defaults }
    private func valid(_ value: String) -> Bool {
        value.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$", options: .regularExpression) != nil
    }
    func read() throws -> String? {
        guard let value = defaults.object(forKey: key) else { return nil }
        guard let text = value as? String, valid(text) else { throw Failure.unreadable }
        return text
    }
    func save(_ value: String) throws {
        guard valid(value) else { throw Failure.invalid }
        if let original = try read(), original != value { throw Failure.retainedOriginal }
        defaults.set(value, forKey: key)
    }
    func clear() { defaults.removeObject(forKey: key) }
}

// A user-selected pair of lookup hints, never an authorization or payment state.
struct PayOrderReferenceStore {
    struct Reference: Equatable { let order: String; let nativeHash: String }
    enum Failure: Error { case invalid, retainedOriginal, unreadable }
    private let defaults: UserDefaults
    private let key = "ynx.pay.originalOrderReference.v1"
    init(defaults: UserDefaults) { self.defaults = defaults }
    private func valid(_ reference: Reference) -> Bool {
        reference.order.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$", options: .regularExpression) != nil &&
        reference.nativeHash.range(of: "^0x[0-9a-f]{64}$", options: .regularExpression) != nil
    }
    func read() throws -> Reference? {
        guard let value = defaults.object(forKey: key) else { return nil }
        guard let data = value as? [String: String], data.count == 2,
              let order = data["order"], let hash = data["nativeHash"] else { throw Failure.unreadable }
        let reference = Reference(order: order, nativeHash: hash)
        guard valid(reference) else { throw Failure.unreadable }
        return reference
    }
    func save(_ reference: Reference) throws {
        guard valid(reference) else { throw Failure.invalid }
        if let original = try read(), original != reference { throw Failure.retainedOriginal }
        defaults.set(["order": reference.order, "nativeHash": reference.nativeHash], forKey: key)
    }
    func clear() { defaults.removeObject(forKey: key) }
}
