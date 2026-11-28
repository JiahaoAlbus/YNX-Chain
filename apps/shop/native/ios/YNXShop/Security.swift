import CryptoKit
import Foundation
import Security
import CoreFoundation

// Product recovery metadata in the existing Vault, never a wallet transaction
// journal, signing capsule or permission to create/send during cold restore.
@MainActor final class NativeInvoicePreparationJournal {
    struct Record:Codable,Equatable {let account:String;let orderID:String;let digest:String;let key:String;let lookupByKey:Bool;var phase:String;var originalOperation:String?;let reviewedOrderDigest:String?}
    private let read:(String)throws->Data?,write:(String,Data)throws->Void
    init(read:@escaping (String)throws->Data?={try Vault.read($0)},write:@escaping (String,Data)throws->Void={try Vault.put($0,$1)}){self.read=read;self.write=write}
    private func hash(_ data:Data)->String{SHA256.hash(data:data).map{String(format:"%02x",$0)}.joined()}
    private func reviewedDigest(_ order:Order)throws->String{let encoder=JSONEncoder();encoder.outputFormatting=[.sortedKeys];return try hash(encoder.encode(order))}
    private func namespace(_ account:String)->String{"apple-native-invoice-v1-"+hash(Data(account.utf8))}
    private func digest(_ order:Order)throws->String{var input:[Any]=[order.orderID,order.buyer ?? "",order.storeID ?? "",String(order.totalYNXT),order.currency ?? ""];if let price=order.nativePrice{try price.validate(order);input.append(try JSONSerialization.jsonObject(with:JSONEncoder().encode(price)));input.append(try JSONSerialization.jsonObject(with:JSONEncoder().encode(order.nativeLines?.map{NativeCheckoutLineBinding($0)})))};return try hash(CanonicalJSON.data(input))}
    func records(_ account:String)throws->[String:Record]{
        guard let raw=try read(namespace(account)) else{return [:]}
        let saved=try JSONDecoder().decode([String:Record].self,from:raw)
        guard saved.allSatisfy({$0.key==$0.value.orderID && $0.value.account==account && NativeWire.matches($0.key,"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$") && NativeWire.matches($0.value.key,"^[A-Za-z0-9._:-]{8,128}$") && NativeWire.matches($0.value.digest,"^[a-f0-9]{64}$") && ($0.value.reviewedOrderDigest == nil || NativeWire.matches($0.value.reviewedOrderDigest!,"^[a-f0-9]{64}$")) && ["prepared","unknown","reference"].contains($0.value.phase) && ($0.value.phase=="reference" || $0.value.lookupByKey) && ($0.value.phase=="reference" ? NativeWire.matches($0.value.originalOperation ?? "","^npi_[a-f0-9]{48}$"):$0.value.originalOperation==nil)}) else{throw ShopError.security}
        return saved
    }
    private func save(_ values:[String:Record],_ account:String)throws{let data=try JSONEncoder().encode(values);try write(namespace(account),data);guard try read(namespace(account))==data else{throw ShopError.security}}
    func prepare(_ order:Order,account:String,legacyPending:Bool)throws->Record{
        try AppleBuyerReceipt.validate(order,account:account)
        var saved=try records(account);let d=try digest(order)
        if let original=saved[order.orderID]{guard original.digest==d else{throw ShopError.unresolvedMutation};if original.phase=="prepared"{guard original.reviewedOrderDigest == (try reviewedDigest(order)) else{throw ShopError.contextChanged}};return original}
        guard !legacyPending else{throw ShopError.unresolvedMutation}
        let operation=order.payIntentID.flatMap{NativeWire.matches($0,"^npi_[a-f0-9]{48}$") ? $0:nil}
        guard operation != nil || ((order.payIntentID ?? "").isEmpty && (order.invoiceID ?? "").isEmpty && order.status=="payment_pending") else{throw ShopError.security}
        let value=Record(account:account,orderID:order.orderID,digest:d,key:UUID().uuidString,lookupByKey:operation==nil,phase:operation==nil ? "prepared":"reference",originalOperation:operation,reviewedOrderDigest:operation==nil ? try reviewedDigest(order):nil)
        saved[order.orderID]=value;try save(saved,account);return value
    }
    func dispatched(_ original:Record)throws{
        var saved=try records(original.account);guard saved[original.orderID]==original,original.phase=="prepared" else{throw ShopError.unresolvedMutation}
        var pending=original;pending.phase="unknown";saved[original.orderID]=pending;try save(saved,original.account)
    }
    func observed(_ original:Record,result:[String:Any])throws->Record{
        var saved=try records(original.account);guard var current=saved[original.orderID],current.key==original.key,current.digest==original.digest else{throw ShopError.security}
        guard result["orderId"] as? String==original.orderID,let operation=result["originalOperation"] as? String,NativeWire.matches(operation,"^npi_[a-f0-9]{48}$"),current.originalOperation==nil || current.originalOperation==operation,
              let state=result["state"] as? String,["PREPARED","ISSUED"].contains(state),let phase=result["phase"] as? String,NativeWire.matches(phase,"^[A-Za-z0-9._:-]{1,96}$"),
              let funds=result["fundsVerified"] as? NSNumber,CFGetTypeID(funds)==CFBooleanGetTypeID(),!funds.boolValue,
              let query=result["queryOnly"] as? NSNumber,CFGetTypeID(query)==CFBooleanGetTypeID(),original.phase=="prepared" || query.boolValue else{throw ShopError.security}
        current.phase="reference";current.originalOperation=operation;saved[original.orderID]=current;try save(saved,original.account);return current
    }
}

enum Vault {
    static let service = "com.ynxweb4.shop.secure"
    static func put(_ key: String, _ data: Data) throws {
        let query: [String: Any] = [kSecClass as String:kSecClassGenericPassword,kSecAttrService as String:service,kSecAttrAccount as String:key]
        let attributes:[String:Any]=[kSecValueData as String:data,kSecAttrAccessible as String:kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        let updated=SecItemUpdate(query as CFDictionary,attributes as CFDictionary)
        if updated==errSecSuccess{return}
        guard updated==errSecItemNotFound else{throw ShopError.security}
        var value=query;for(key,item) in attributes{value[key]=item}
        guard SecItemAdd(value as CFDictionary,nil)==errSecSuccess else{throw ShopError.security}
    }
    static func read(_ key:String)throws->Data? {
        let query:[String:Any]=[kSecClass as String:kSecClassGenericPassword,kSecAttrService as String:service,kSecAttrAccount as String:key,kSecReturnData as String:true,kSecMatchLimit as String:kSecMatchLimitOne]
        var item:CFTypeRef?;let status=SecItemCopyMatching(query as CFDictionary,&item);if status==errSecItemNotFound{return nil};guard status==errSecSuccess,let data=item as? Data else{throw ShopError.security};return data
    }
    static func get(_ key:String)->Data? {try? read(key)}
    static func remove(_ key:String){ SecItemDelete([kSecClass as String:kSecClassGenericPassword,kSecAttrService as String:service,kSecAttrAccount as String:key] as CFDictionary) }
    static func text(_ key:String)->String? { get(key).flatMap{String(data:$0,encoding:.utf8)} }
}

enum CanonicalJSON {
    static func data(_ value:Any) throws -> Data { try JSONSerialization.data(withJSONObject:value,options:[.sortedKeys,.withoutEscapingSlashes]) }
}

enum ShopError: LocalizedError {
    case unavailable, security, invalidResponse, signedOut, offlineQueued, contextChanged, unresolvedMutation
    var errorDescription:String? { String(localized: LocalizedStringResource(stringLiteral: String(describing:self))) }
}

// Original bare tokens and unbound offline records remain in their old keys.
// They cannot establish an account-bound active context or enter the new replay queue.
enum PendingApproval {
    static func digest(_ data:Data)->Data{Data(SHA256.hash(data:data))}
    static func permits(_ pending:Data,active:Data?,cancelled:Data?)->Bool{let original=digest(pending);return active==original && cancelled != original}
}
struct ShopSession: Codable, Equatable {
    static let storageKey="apple-commerce-session-context-v1"
    let account:String
    let token:String
    let expiresAt:String
    let nativeGeneration:Int?
    init(account:String,token:String,expiresAt:String,nativeGeneration:Int?=nil){self.account=account;self.token=token;self.expiresAt=expiresAt;self.nativeGeneration=nativeGeneration}
    static func parse(_ data:Data?,now:Date=Date())->ShopSession? {
        guard let data,let value=try? JSONDecoder().decode(Self.self,from:data),
              value.account.range(of:"^ynx1[023456789acdefghjklmnpqrstuvwxyz]{38}$",options:.regularExpression) != nil,
              value.token.count>=24,value.token.utf8.allSatisfy({$0>=0x21 && $0<=0x7e}) else{return nil}
        let time=ISO8601DateFormatter();time.formatOptions=[.withInternetDateTime,.withFractionalSeconds]
        let expiry=time.date(from:value.expiresAt) ?? ISO8601DateFormatter().date(from:value.expiresAt)
        guard let expiry,expiry>now else{return nil};return value
    }
}
struct OfflineEnvelope:Codable,Identifiable,Equatable {let id:String;let account:String;let method:String;let path:String;let body:Data;let createdAt:Date}
@MainActor final class OfflineQueue {
    private let read:()throws->Data?
    private let write:(Data)throws->Void
    init(read:@escaping ()throws->Data?={try Vault.read("offline-mutations-account-bound-v1")},write:@escaping (Data)throws->Void={try Vault.put("offline-mutations-account-bound-v1",$0)},readPhase:@escaping ()throws->Data?={try Vault.read("offline-mutation-dispatch-v1")},writePhase:@escaping (Data)throws->Void={try Vault.put("offline-mutation-dispatch-v1",$0)}){self.read=read;self.write=write;self.readPhase=readPhase;self.writePhase=writePhase}
    private struct DispatchRecord:Codable,Equatable {let digest:String;var phase:String;let reviewedOrderDigest:String?}
    private let readPhase:()throws->Data?
    private let writePhase:(Data)throws->Void
    private func dispatchRecords()throws->[String:DispatchRecord]{guard let data=try readPhase() else{return [:]};let records=try JSONDecoder().decode([String:DispatchRecord].self,from:data);guard records.values.allSatisfy({$0.digest.range(of:"^[a-f0-9]{64}$",options:.regularExpression) != nil && ["prepared","dispatching","unknown"].contains($0.phase) && ($0.reviewedOrderDigest == nil || $0.reviewedOrderDigest!.range(of:"^[a-f0-9]{64}$",options:.regularExpression) != nil)}) else{throw ShopError.security};return records}
    private func dispatchDigest(_ item:OfflineEnvelope)throws->String{let encoder=JSONEncoder();encoder.outputFormatting = .sortedKeys;return SHA256.hash(data:try encoder.encode(item)).map{String(format:"%02x",$0)}.joined()}
    private func saveDispatch(_ records:[String:DispatchRecord])throws{try writePhase(JSONEncoder().encode(records));guard try dispatchRecords()==records else{throw ShopError.security}}
    func dispatchPhase(_ item:OfflineEnvelope)throws->String{guard try all().contains(item) else{throw ShopError.security};guard let record=try dispatchRecords()[item.id] else{return "unknown"};guard record.digest == (try dispatchDigest(item)) else{throw ShopError.security};return record.phase}
    private func orderDigest(_ order:Order)throws->String{let encoder=JSONEncoder();encoder.outputFormatting = .sortedKeys;return SHA256.hash(data:try encoder.encode(order)).map{String(format:"%02x",$0)}.joined()}
    func prepareUnsent(account:String,path:String,input:[String:Any],reviewedOrder:Order? = nil)throws->OfflineEnvelope{guard path.hasSuffix("/transition") else{throw ShopError.security};if let order=reviewedOrder{try AppleBuyerReceipt.validate(order,account:account);guard path=="orders/\(order.orderID)/transition" else{throw ShopError.security}};var records=try dispatchRecords();let previous=try all();let item=try prepare(account:account,path:path,input:input);guard !previous.contains(where:{$0.id==item.id}) else{return item};guard records[item.id]==nil else{throw ShopError.security};records[item.id]=DispatchRecord(digest:try dispatchDigest(item),phase:"prepared",reviewedOrderDigest:try reviewedOrder.map{try orderDigest($0)});try saveDispatch(records);return item}
    func assertReviewedOrder(_ item:OfflineEnvelope,order:Order)throws{guard try dispatchPhase(item)=="prepared",item.path=="orders/\(order.orderID)/transition" else{throw ShopError.unresolvedMutation};try AppleBuyerReceipt.validate(order,account:item.account);guard let saved=try dispatchRecords()[item.id]?.reviewedOrderDigest,saved == (try orderDigest(order)) else{throw ShopError.contextChanged}}
    func beginDispatch(_ item:OfflineEnvelope)throws{guard try dispatchPhase(item)=="prepared" else{throw ShopError.unresolvedMutation};var records=try dispatchRecords();records[item.id]?.phase="dispatching";try saveDispatch(records)}
    func markUnknown(_ item:OfflineEnvelope)throws{guard try dispatchPhase(item)=="dispatching" else{return};var records=try dispatchRecords();records[item.id]?.phase="unknown";try saveDispatch(records)}
    func confirmedTracked(_ item:OfflineEnvelope)throws{_ = try dispatchPhase(item);var records=try dispatchRecords();records.removeValue(forKey:item.id);try saveDispatch(records);try confirmed(item)}
    private func businessPath(_ path:String)->Bool{path.range(of:"^orders(?:/[A-Za-z0-9._:-]{1,128}/(?:transition|pay-handoff))?$",options:.regularExpression) != nil}
    private func all()throws->[OfflineEnvelope]{guard let data=try read() else{return []};let values=try JSONDecoder().decode([OfflineEnvelope].self,from:data);guard Set(values.map(\.id)).count==values.count,Set(values.map{$0.account+"|"+$0.path}).count==values.count,values.allSatisfy({$0.account.range(of:"^ynx1[023456789acdefghjklmnpqrstuvwxyz]{38}$",options:.regularExpression) != nil && $0.method=="POST" && businessPath($0.path)}) else{throw ShopError.security};return values}
    func load(account:String)throws->[OfflineEnvelope]{try all().filter{$0.account==account && !$0.path.hasSuffix("/pay-handoff")}}
    func hasPending(account:String)throws->Bool{try all().contains{$0.account==account}}
    func originalHandoff(account:String,path:String)throws->OfflineEnvelope?{guard path.hasSuffix("/pay-handoff") else{throw ShopError.security};guard let item=try all().first(where:{$0.account==account && $0.path==path}) else{return nil};guard let body=try JSONSerialization.jsonObject(with:item.body) as? [String:Any],body.count==1,let key=body["IdempotencyKey"] as? String,key.range(of:"^[A-Za-z0-9._:-]{8,128}$",options:.regularExpression) != nil else{throw ShopError.security};return item}
    // Persist the original wire request before any network effect. A changed
    // body cannot rotate the key while the original result is still unknown.
    func prepare(account:String,path:String,input:[String:Any])throws->OfflineEnvelope{
        guard businessPath(path),!path.hasSuffix("/pay-handoff") else{throw ShopError.security};var values=try all();var original=input;original.removeValue(forKey:"IdempotencyKey")
        if let existing=values.first(where:{$0.account==account && $0.path==path}){
            guard var saved=try JSONSerialization.jsonObject(with:existing.body) as? [String:Any] else{throw ShopError.security};saved.removeValue(forKey:"IdempotencyKey")
            guard try CanonicalJSON.data(saved)==CanonicalJSON.data(original) else{throw ShopError.unresolvedMutation};return existing
        }
        guard account.range(of:"^ynx1[023456789acdefghjklmnpqrstuvwxyz]{38}$",options:.regularExpression) != nil else{throw ShopError.signedOut}
        original["IdempotencyKey"]=UUID().uuidString.lowercased()
        let item=OfflineEnvelope(id:UUID().uuidString,account:account,method:"POST",path:path,body:try CanonicalJSON.data(original),createdAt:Date());values.append(item);try write(JSONEncoder().encode(values));guard try all().contains(item) else{throw ShopError.security};return item
    }
    func confirmed(_ item:OfflineEnvelope)throws{
        var values=try all();guard let index=values.firstIndex(where:{$0.id==item.id}),values[index]==item else{throw ShopError.security};values.remove(at:index);try write(JSONEncoder().encode(values));guard try !all().contains(where:{$0.id==item.id}) else{throw ShopError.security}
    }
}

// Invoice preparation has its own durable journal and requires an explicit
// current-order click. It never enters batch/offline execution or grants payment.
@MainActor final class InvoiceHandoffJournal {
    struct Record:Codable,Equatable {let key:String;let digest:String}
    struct Prepared {let namespace:String;let target:String;let record:Record;let orderID:String}
    private let read:(String)throws->Data?
    private let write:(String,Data)throws->Void
    init(read:@escaping (String)throws->Data?={try Vault.read($0)},write:@escaping (String,Data)throws->Void={try Vault.put($0,$1)}){self.read=read;self.write=write}
    private func hash(_ text:String)->String{SHA256.hash(data:Data(text.utf8)).map{String(format:"%02x",$0)}.joined()}
    private func namespace(_ account:String)->String{"apple-invoice-handoffs-v1-"+hash(account)}
    private func records(_ namespace:String)throws->[String:Record]{guard let data=try read(namespace) else{return [:]};let records=try JSONDecoder().decode([String:Record].self,from:data);guard records.allSatisfy({$0.key.range(of:"^[a-f0-9]{64}$",options:.regularExpression) != nil && $0.value.key.range(of:"^[A-Za-z0-9._:-]{8,128}$",options:.regularExpression) != nil && $0.value.digest.range(of:"^[a-f0-9]{64}$",options:.regularExpression) != nil}) else{throw ShopError.security};return records}
    func digest(_ order:Order)throws->String{guard order.orderID.range(of:"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$",options:.regularExpression) != nil,let account=order.buyer,(NativeWire.matches(account,"^ynx1[023456789acdefghjklmnpqrstuvwxyz]{38}$") || NativeWire.matches(account,"^0x[a-fA-F0-9]{40}$")),let store=order.storeID,!store.isEmpty,order.totalYNXT>0,order.currency=="YNXT" else{throw ShopError.security};return hash(String(decoding:try CanonicalJSON.data([order.orderID,account,store,String(order.totalYNXT),"YNXT"]),as:UTF8.self))}
    func prepare(account:String,order:Order,originalKey:String?=nil)throws->Prepared{guard AppleBuyerReceipt.owned(order,account),originalKey==nil || originalKey!.range(of:"^[A-Za-z0-9._:-]{8,128}$",options:.regularExpression) != nil else{throw ShopError.security};let namespace=namespace(account),target=hash(order.orderID),digest=try digest(order);var saved=try records(namespace);let record:Record;if let original=saved[target]{guard original.digest==digest,originalKey==nil || original.key==originalKey else{throw ShopError.unresolvedMutation};record=original}else{record=Record(key:originalKey ?? UUID().uuidString.lowercased(),digest:digest);saved[target]=record;try write(namespace,JSONEncoder().encode(saved));guard try records(namespace)==saved else{throw ShopError.security}};return Prepared(namespace:namespace,target:target,record:record,orderID:order.orderID)}
    func existing(account:String,order:Order)throws->Bool {try records(namespace(account))[hash(order.orderID)] != nil}
    func reviewURL(_ original:Prepared,response:[String:Any])throws->URL{guard let raw=response["order"] as? [String:Any],let invoice=response["invoiceId"] as? String,invoice.range(of:"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$",options:.regularExpression) != nil,raw["InvoiceID"] as? String==invoice,let link=response["deepLink"] as? String,link=="ynxpay://invoice/"+invoice,let url=URL(string:link) else{throw ShopError.security};let order=try JSONDecoder().decode(Order.self,from:CanonicalJSON.data(raw));guard try digest(order)==original.record.digest,try records(original.namespace)[original.target]==original.record else{throw ShopError.security};return url}
    func confirmed(_ original:Prepared)throws{var saved=try records(original.namespace);guard saved[original.target]==original.record else{throw ShopError.security};saved.removeValue(forKey:original.target);try write(original.namespace,JSONEncoder().encode(saved));guard try records(original.namespace)==saved else{throw ShopError.security}}
    func hasPending(account:String)throws->Bool{try !records(namespace(account)).isEmpty}
}

// Product drafts and original-target observations use the EXISTING Vault service.
// This journal carries no approval, signing key or payment authority.
enum AppleBuyerReceipt {
    static func owned(_ order:Order,_ account:String)->Bool {order.buyer==account || (order.walletBuyer==account && NativeWire.matches(order.buyer ?? "","^0x[a-fA-F0-9]{40}$"))}
    static func validate(_ order:Order,account:String)throws {
        if let price=order.nativePrice{try price.validate(order)}
        guard owned(order,account),NativeWire.matches(order.orderID,"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$"),order.totalYNXT>0,order.currency=="YNXT" else{throw ShopError.security}
        if let payment=order.nativePayment {try payment.validate(order,requirePaid:false)}
        if ["paid","shipped","delivered","reviewed","return_requested","return_approved","return_rejected","refund_requested","refund_approved","refund_rejected","refunded","disputed"].contains(order.status) {
            if (order.payIntentID ?? "").hasPrefix("npi_") {
                guard NativeWire.matches(order.payIntentID ?? "","^npi_[a-f0-9]{48}$"),let payment=order.nativePayment else{throw ShopError.security}
                try payment.validate(order);return
            }
            guard let r=order.settlement,NativeWire.matches(order.invoiceID ?? "","^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$"),NativeWire.matches(order.payIntentID ?? "","^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$"),!(order.payMerchant ?? "").isEmpty,!(order.payPayoutAddress ?? "").isEmpty,r.Status=="paid",r.InvoiceID==order.invoiceID,r.IntentID==order.payIntentID,r.Merchant==order.payMerchant,r.PayoutAddress==order.payPayoutAddress,r.Payer==account,r.Currency=="YNXT",r.AmountYNXT==order.totalYNXT,r.BlockHeight>0,NativeWire.matches(r.TransactionHash,"^0x[a-fA-F0-9]{64}$") else{throw ShopError.security}
        }
    }
    static func decode(_ json:[String:Any],account:String)throws->Order {let order=try JSONDecoder().decode(Order.self,from:CanonicalJSON.data(json));try validate(order,account:account);return order}
}
@MainActor final class AppleBuyerJourney {
    struct CartIntent:Codable {let key:String;let expected:String;let items:[CartItem]}
    struct Review:Codable {let original:Order;let key:String;let digest:String;var phase:String;var invoiceID:String?;var intentID:String?;var url:String?;var observed:Order?}
    struct Draft:Codable {let account:String;var items:[CartItem]=[];var revision:String?;var dirty=false;var cartIntent:CartIntent?;var checkoutKey:String?;var checkoutPhase:String?;var review:Review?}
    private let read:(String)throws->Data?,write:(String,Data)throws->Void
    init(read:@escaping (String)throws->Data?={try Vault.read($0)},write:@escaping (String,Data)throws->Void={try Vault.put($0,$1)}){self.read=read;self.write=write}
    private func key(_ account:String)throws->String{guard NativeWire.matches(account,"^ynx1[023456789acdefghjklmnpqrstuvwxyz]{38}$") else{throw ShopError.security};return "apple-buyer-draft-v1-"+account}
    func guest()throws->[CartItem] {guard let raw=try read("apple-buyer-guest-cart-v1") else{return []};return try JSONDecoder().decode([CartItem].self,from:raw)}
    func editGuest(_ items:[CartItem])throws {_ = try guest();let raw=try JSONEncoder().encode(items);try write("apple-buyer-guest-cart-v1",raw);guard try read("apple-buyer-guest-cart-v1")==raw else{throw ShopError.security}}
    func load(_ account:String)throws->Draft {guard let raw=try read(key(account)) else{return Draft(account:account)};let d=try JSONDecoder().decode(Draft.self,from:raw);guard d.account==account,d.items.allSatisfy({NativeWire.matches($0.productID,"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$") && NativeWire.matches($0.variantID,"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$") && $0.quantity>0}),d.checkoutPhase==nil || ["prepared","unknown"].contains(d.checkoutPhase!),d.review==nil || ["prepared","unknown","invoice_ready","wallet_opened"].contains(d.review!.phase) else{throw ShopError.security};return d}
    private func save(_ d:Draft)throws {let raw=try JSONEncoder().encode(d),name=try key(d.account);try write(name,raw);guard try read(name)==raw else{throw ShopError.security}}
    static func same(_ a:[CartItem],_ b:[CartItem])throws->Bool {try CanonicalJSON.data(a.map{["ProductID":$0.productID,"VariantID":$0.variantID,"Quantity":$0.quantity] as [String:Any]})==CanonicalJSON.data(b.map{["ProductID":$0.productID,"VariantID":$0.variantID,"Quantity":$0.quantity] as [String:Any]})}
    func edit(_ account:String,items:[CartItem])throws {var d=try load(account);guard d.cartIntent==nil,d.checkoutKey==nil,d.checkoutPhase==nil else{throw ShopError.unresolvedMutation};d.items=items;d.dirty=true;try save(d)}
    func cartRead(_ json:[String:Any],account:String)throws->(String,[CartItem]) {guard json["Buyer"] as? String==account || (json["WalletBuyer"] as? String==account && NativeWire.matches(json["Buyer"] as? String ?? "","^0x[a-fA-F0-9]{40}$")),let revision=json["Revision"] as? String else{throw ShopError.security};let items=try JSONDecoder().decode([CartItem].self,from:CanonicalJSON.data(json["Items"] as? [[String:Any]] ?? []));return (revision,items)}
    func reconcileCart(_ json:[String:Any],account:String)throws {let(revision,items)=try cartRead(json,account:account);var d=try load(account);guard d.checkoutKey==nil,d.checkoutPhase==nil else{throw ShopError.unresolvedMutation};if let pending=d.cartIntent {guard revision != pending.expected,try Self.same(items,pending.items) else{throw ShopError.unresolvedMutation};d.cartIntent=nil;d.revision=revision;d.dirty=false}else if d.dirty{d.revision=revision}else{d.items=items;d.revision=revision};try save(d)}
    func prepareCart(_ account:String)throws->CartIntent {var d=try load(account);guard d.cartIntent==nil,d.checkoutKey==nil,d.checkoutPhase==nil,let revision=d.revision else{throw ShopError.unresolvedMutation};let item=CartIntent(key:UUID().uuidString.lowercased(),expected:revision,items:d.items);d.cartIntent=item;try save(d);return item}
    func deletionPermitted(_ account:String)throws->Bool {let d=try load(account);return d.cartIntent==nil && d.checkoutPhase==nil && d.review==nil}
    func deletedDraft(_ account:String)throws {guard try deletionPermitted(account) else{throw ShopError.unresolvedMutation};var d=try load(account);d.items=[];d.revision=nil;d.dirty=false;try save(d)}
    func checkoutPrepared(_ account:String,item:OfflineEnvelope,existing:Bool)throws {var d=try load(account);guard existing ? (d.checkoutKey==item.id && d.checkoutPhase=="prepared"):(d.checkoutKey==nil && d.checkoutPhase==nil) else{throw ShopError.unresolvedMutation};d.checkoutKey=item.id;d.checkoutPhase="prepared";try save(d)}
    func checkoutDispatch(_ account:String,item:OfflineEnvelope)throws {var d=try load(account);guard d.checkoutKey==item.id,d.checkoutPhase=="prepared" else{throw ShopError.unresolvedMutation};d.checkoutPhase="unknown";try save(d)}
    func checkoutConfirmed(_ account:String,item:OfflineEnvelope,order:Order)throws {try AppleBuyerReceipt.validate(order,account:account);guard let body=try JSONSerialization.jsonObject(with:item.body) as? [String:Any],let original=body["CartRevision"] as? String,let consumed=order.cartConsumption,consumed.PreviousRevision==original,!consumed.Revision.isEmpty else{throw ShopError.security};var d=try load(account);d.items=[];d.revision=consumed.Revision;d.dirty=false;d.checkoutKey=nil;d.checkoutPhase=nil;try save(d)}
    func prepareReview(_ account:String,order:Order,original:InvoiceHandoffJournal.Prepared,existing:Bool)throws->Review {try AppleBuyerReceipt.validate(order,account:account);var d=try load(account);if let saved=d.review,saved.original.orderID==order.orderID{guard saved.key==original.record.key,saved.digest==original.record.digest else{throw ShopError.security};return saved};let r=Review(original:order,key:original.record.key,digest:original.record.digest,phase:existing || !(order.invoiceID ?? "").isEmpty ? "unknown":"prepared");d.review=r;try save(d);return r}
    func reviewDispatch(_ account:String,review:Review)throws {var d=try load(account);guard d.review?.key==review.key,d.review?.phase=="prepared",(review.original.invoiceID ?? "").isEmpty else{throw ShopError.unresolvedMutation};d.review?.phase="unknown";try save(d)}
    func reviewReceived(_ account:String,review:Review,response:[String:Any],url:URL)throws->Review {guard let raw=response["order"] as? [String:Any],let invoice=response["invoiceId"] as? String,let intent=response["intentId"] as? String else{throw ShopError.security};let order=try AppleBuyerReceipt.decode(raw,account:account);guard order.invoiceID==invoice,order.payIntentID==intent,!intent.isEmpty else{throw ShopError.security};var d=try load(account);guard var r=d.review,r.key==review.key,r.digest==review.digest else{throw ShopError.contextChanged};r.phase="invoice_ready";r.invoiceID=invoice;r.intentID=intent;r.url=url.absoluteString;d.review=r;try save(d);return r}
    func reviewOpened(_ account:String,review:Review)throws {var d=try load(account);guard d.review?.key==review.key,d.review?.phase=="invoice_ready" else{throw ShopError.contextChanged};d.review?.phase="wallet_opened";try save(d)}
    func observed(_ account:String,order:Order,journal:InvoiceHandoffJournal)throws {try AppleBuyerReceipt.validate(order,account:account);var d=try load(account);guard var r=d.review,r.original.orderID==order.orderID,r.digest == (try journal.digest(order)),r.invoiceID==nil || (r.invoiceID==order.invoiceID && r.intentID==order.payIntentID) else{throw ShopError.security};r.observed=order;d.review=r;try save(d)}
    static func wakeHint(_ url:URL)->Bool {url.absoluteString=="ynxshop://orders"}
}

// Uses the existing transition envelope; never supplies a rating or reason for the buyer.
enum BuyerOrderActionInput {
    static func allowed(_ status:String,_ action:String)->Bool {
        switch action {
        case "cancelled": return status=="payment_pending"
        case "delivered": return status=="shipped"
        case "reviewed": return status=="delivered"
        case "return_requested": return ["delivered","reviewed"].contains(status)
        case "refund_requested": return ["paid","return_requested","return_approved"].contains(status)
        case "disputed": return ["paid","shipped","delivered","reviewed","return_requested","return_approved","refund_requested"].contains(status)
        default: return false
        }
    }
    static func build(status:String,action:String,rating:Int,reason:String,detail:String)throws->[String:Any] {
        let reason=reason.trimmingCharacters(in:.whitespacesAndNewlines),detail=detail.trimmingCharacters(in:.whitespacesAndNewlines)
        let review=action=="reviewed",resolution=["return_requested","refund_requested","disputed"].contains(action)
        guard allowed(status,action),review ? (1...5).contains(rating):rating==0,reason.utf8.count<=1000,detail.utf8.count<=5000,!resolution || !reason.isEmpty,!(review && !reason.isEmpty),!(!review && !resolution && (!reason.isEmpty || !detail.isEmpty)) else{throw ShopError.invalidResponse}
        return ["Action":action,"Rating":rating,"Reason":reason,"Explanation":resolution ? detail:"","Body":review ? detail:""]
    }
}

enum BuyerTransitionRecovery {
    static func receipt(_ value:[String:Any],session:ShopSession,item:OfflineEnvelope)throws->Order {
        let parts=item.path.split(separator:"/");guard parts.count==3,parts[0]=="orders",parts[2]=="transition",let body=try JSONSerialization.jsonObject(with:item.body) as? [String:Any],let action=body["Action"] as? String,let key=body["IdempotencyKey"] as? String,value["Actor"] as? String==session.account,value["OrderID"] as? String==String(parts[1]),value["Action"] as? String==action,value["IdempotencyKey"] as? String==key,let raw=value["Order"] as? [String:Any] else{throw ShopError.security};let order=try AppleBuyerReceipt.decode(raw,account:session.account);guard order.orderID==String(parts[1]) else{throw ShopError.security};return order
    }
}

// Original comparison creation/run references in the existing encrypted Vault.
// Disclosure consent is not an Agent Grant, spending budget, or payment approval.
@MainActor final class ShopComparisonJournal {
    struct Record:Codable,Equatable {
        let key:String;let account:String;var contextSummary:String
        var requestBody:Data?;let requestHash:String
        var phase:String;var jobID:String?;var job:ShopAgentJob?
        var pendingAction:String?=nil
        static func ==(a:Self,b:Self)->Bool{a.key==b.key && a.account==b.account && a.contextSummary==b.contextSummary && a.requestBody==b.requestBody && a.requestHash==b.requestHash && a.phase==b.phase && a.jobID==b.jobID && a.pendingAction==b.pendingAction && a.job==b.job}
    }
    private let read:(String)throws->Data?,write:(String,Data)throws->Void
    init(read:@escaping (String)throws->Data?={try Vault.read($0)},write:@escaping (String,Data)throws->Void={try Vault.put($0,$1)}){self.read=read;self.write=write}
    private func namespace(_ account:String)->String{"apple-shop-comparison-v1-"+NativeWire.hash(account)}
    func records(_ account:String)throws->[String:Record] {
        guard let bytes=try read(namespace(account)) else{return [:]}
        let values=try JSONDecoder().decode([String:Record].self,from:bytes)
        guard values.count<=256 else{throw ShopError.security}
        for (key,record) in values {
            guard key==record.key,record.account==account,NativeWire.matches(key,"^[A-Za-z0-9-]{8,128}$"),NativeWire.matches(record.requestHash,"^[a-f0-9]{64}$"),
                  ["prepared","creation_unknown","permission_granted","run_unknown","running","review_required","decision_unknown","cancel_unknown","applied_draft","rejected","cancelled","failed","decision_conflict","retired"].contains(record.phase) else{throw ShopError.security}
            if let body=record.requestBody {
                guard let text=String(data:body,encoding:.utf8),NativeWire.hash(text)==record.requestHash,
                      let input=try JSONSerialization.jsonObject(with:body) as? [String:Any],input.count==6,
                      input["IdempotencyKey"] as? String==key,input["ContextSummary"] as? String==record.contextSummary,
                      input["Workflow"] as? String=="search_comparison",input["ContextClasses"] as? [String]==["public_catalog"],
                      input["EstimateUnits"] as? Int==1,let consent=input["PermissionGranted"] as? NSNumber,CFGetTypeID(consent)==CFBooleanGetTypeID(),consent.boolValue,
                      try CanonicalJSON.data(input)==body else{throw ShopError.security}
            }
            else{guard record.phase=="retired" else{throw ShopError.security}}
            if let id=record.jobID{guard NativeWire.matches(id,"^ai_[a-f0-9]{24}$") else{throw ShopError.security}}
            if record.phase=="decision_unknown"{guard ["decision:apply","decision:reject"].contains(record.pendingAction) else{throw ShopError.security}}
            if let job=record.job {try job.validate(account:account,original:record)}
        }
        return values
    }
    private func save(_ values:[String:Record],_ account:String)throws {let body=try JSONEncoder().encode(values);try write(namespace(account),body);guard try read(namespace(account))==body else{throw ShopError.security}}
    func active(_ account:String)throws->Record? {
        let active=try records(account).values.filter{!["applied_draft","rejected","cancelled","failed","decision_conflict","retired"].contains($0.phase)}
        guard active.count<=1 else{throw ShopError.security};return active.first
    }
    func prepare(account:String,summary:String)throws->Record {
        if let existing=try active(account){guard existing.contextSummary==summary else{throw ShopError.unresolvedMutation};return existing}
        var all=try records(account);guard all.count<256,!summary.isEmpty,summary.utf8.count<=2000 else{throw ShopError.security}
        let key=UUID().uuidString.lowercased()
        let body=try CanonicalJSON.data(["Workflow":"search_comparison","ContextClasses":["public_catalog"],"ContextSummary":summary,"EstimateUnits":1,"PermissionGranted":true,"IdempotencyKey":key])
        let record=Record(key:key,account:account,contextSummary:summary,requestBody:body,requestHash:NativeWire.hash(String(data:body,encoding:.utf8)!),phase:"prepared",jobID:nil,job:nil)
        all[key]=record;try save(all,account);return record
    }
    func input(_ original:Record)throws->[String:Any] {
        guard let current=try records(original.account)[original.key],current.requestHash==original.requestHash,let body=current.requestBody,
              let value=try JSONSerialization.jsonObject(with:body) as? [String:Any],try CanonicalJSON.data(value)==body else{throw ShopError.security}
        return value
    }
    func dispatch(_ original:Record,phase:String,action:String?=nil)throws {
        var all=try records(original.account);guard var current=all[original.key],current.requestHash==original.requestHash else{throw ShopError.security}
        if phase=="creation_unknown" {guard current.phase=="prepared" else{throw ShopError.unresolvedMutation}}
        else if phase=="run_unknown" {guard current.phase=="permission_granted",current.jobID != nil else{throw ShopError.unresolvedMutation}}
        else if phase=="decision_unknown" {guard current.phase=="review_required",action=="apply" || action=="reject" else{throw ShopError.unresolvedMutation}}
        else if phase=="cancel_unknown" {guard current.jobID != nil,["permission_granted","running","run_unknown"].contains(current.phase) else{throw ShopError.unresolvedMutation}}
        else{throw ShopError.security}
        current.phase=phase;current.pendingAction=phase=="decision_unknown" ? "decision:"+action!:phase;all[original.key]=current;try save(all,original.account)
    }
    @discardableResult func observe(_ original:Record,job:ShopAgentJob,authoritativeRead:Bool=false)throws->Record {
        var all=try records(original.account);guard var current=all[original.key],current.requestHash==original.requestHash else{throw ShopError.security}
        try job.validate(account:original.account,original:current)
        if ["applied_draft","rejected","cancelled","failed","decision_conflict","retired"].contains(current.phase){return current}
        if current.phase=="review_required" && ["permission_granted","running"].contains(job.status){return current}
        if current.phase=="running" && job.status=="permission_granted"{return current}
        current.jobID=job.jobID;current.job=job
        // Store cancellation is legal only before review. A fresh original-job
        // read at review proves cancellation can no longer take effect. A late
        // generation response alone is not that reconciliation evidence.
        if current.phase=="cancel_unknown" && job.status=="review_required" && authoritativeRead {
            current.phase="review_required";current.pendingAction="cancel:not_applied"
            all[original.key]=current;try save(all,original.account);return current
        }
        if current.phase=="decision_unknown" && job.terminal {
            let expected=current.pendingAction=="decision:apply" ? "applied_draft":"rejected"
            current.phase=job.status==expected ? job.status:"decision_conflict"
            all[original.key]=current;try save(all,original.account);return current
        }
        // A read showing the pre-dispatch state does not prove an uncertain
        // create/run/decision/cancel was never delivered. Never resend it.
        if current.phase=="run_unknown" && job.status=="permission_granted" {} else if current.phase=="decision_unknown" && ["permission_granted","running","review_required"].contains(job.status) {} else if current.phase=="cancel_unknown" && ["permission_granted","running","review_required"].contains(job.status) {} else {current.phase=job.status}
        all[original.key]=current;try save(all,original.account);return current
    }
    func discardPrepared(_ original:Record)throws->Record {
        var all=try records(original.account)
        guard var current=all[original.key],current.requestHash==original.requestHash,current.phase=="prepared",current.jobID==nil else{throw ShopError.unresolvedMutation}
        current.phase="cancelled";all[current.key]=current;try save(all,current.account);return current
    }
    func redactCompleted(_ account:String)throws {
        guard try active(account)==nil else{throw ShopError.unresolvedMutation}
        var all=try records(account)
        for (key,var r) in all {r.contextSummary="";r.requestBody=nil;r.job=nil;r.phase="retired";all[key]=r}
        try save(all,account)
    }
}
