import Foundation
import CoreFoundation

// Prices named *YNXT are integer legacy Shop units, not a fiat quote or
// an inferred native-atom denomination. Preserve the protocol and every digit.
enum ShopMoneyDisplay {
    static let legacySymbol="YNXT" // internal/commerce/model.go NativeSymbol
    static func legacyYNXT(_ amount:Int64,locale:Locale = .current)->String {
        guard amount>=0 else{return String(localized:"unavailable",locale:locale)}
        return amount.formatted(.number.locale(locale))+" "+legacySymbol
    }
    static func order(_ order:Order,locale:Locale = .current)->String? {
        guard order.totalYNXT>=0,order.currency==nil || order.currency==legacySymbol else{return nil}
        return legacyYNXT(order.totalYNXT,locale:locale)
    }
    static func atoms(_ text:String,locale:Locale = .current)->String? {
        guard let amount=UInt64(text),String(amount)==text else{return nil}
        return amount.formatted(.number.locale(locale))+" "+String(localized:"native_atoms_unit",locale:locale)
    }
}

struct ShopAgentJob:Codable,Identifiable,Equatable {
    let jobID:String;let actor:String;let walletActor:String?
    let workflow:String;let status:String;let providerStatus:String
    let contextSummary:String;let contextClasses:[String];let allowedActions:[String]
    let estimateUnits:Int64;let permissionGranted:Bool
    let result:String;let failure:String;let applied:Bool;let rejected:Bool;let cancelled:Bool
    let runAttemptID:String?
    var id:String{jobID}
    var terminal:Bool{["applied_draft","rejected","cancelled","failed"].contains(status)}
    enum CodingKeys:String,CodingKey {
        case jobID="ID",actor="Actor",walletActor="WalletActor",workflow="Workflow",status="Status",providerStatus="ProviderStatus"
        case contextSummary="ContextSummary",contextClasses="ContextClasses",allowedActions="AllowedActions",estimateUnits="EstimateUnits",permissionGranted="PermissionGranted"
        case result="Result",failure="Failure",applied="Applied",rejected="Rejected",cancelled="Cancelled",runAttemptID="RunAttemptID"
    }
    func validate(account:String,original:ShopComparisonJournal.Record?=nil)throws {
        guard actor==account || walletActor==account,NativeWire.matches(jobID,"^ai_[a-f0-9]{24}$"),workflow=="search_comparison",
              contextClasses==["public_catalog"],allowedActions==["draft_comparison"],permissionGranted,estimateUnits==1,
              ["permission_granted","running","failed","review_required","applied_draft","rejected","cancelled"].contains(status),
              applied==(status=="applied_draft"),rejected==(status=="rejected"),cancelled==(status=="cancelled") else{throw ShopError.security}
        if let original {guard original.account==account,original.jobID==nil || original.jobID==jobID,original.contextSummary==contextSummary else{throw ShopError.security}}
    }
}
struct ShopAgentJobsResponse:Decodable {let jobs:[ShopAgentJob];let Limit:Int}
struct ShopAgentLookupResponse:Decodable {let Actor:String;let IdempotencyKey:String;let QueryOnly:Bool;let Job:ShopAgentJob}
struct AgentComparisonPresentation:Identifiable {
    let id:String;let query:String;let contextSummary:String;let products:[Product]
    let processingUnits:Int64=1
    // This proposal grants no spending authority, budget or validity interval.
}

struct Product: Codable, Identifiable {
    let productID: String
    let storeID: String
    let name: String
    let description: String?
    let category: String?
    let variants: [Variant]
    let media: [ProductMedia]
    let revision:Int64?
    var id: String { productID }

    init(from decoder:Decoder)throws {
        let c=try decoder.container(keyedBy:CodingKeys.self)
        productID=try c.decode(String.self,forKey:.productID)
        storeID=try c.decode(String.self,forKey:.storeID)
        name=try c.decode(String.self,forKey:.name)
        description=try c.decodeIfPresent(String.self,forKey:.description)
        revision=try c.decodeIfPresent(Int64.self,forKey:.revision)
        category=try c.decodeIfPresent(String.self,forKey:.category)
        variants=try c.decode([Variant].self,forKey:.variants)
        // Optional presentation metadata cannot make an original listing vanish.
        media=(try? c.decode([ProductMedia].self,forKey:.media)) ?? []
    }

    enum CodingKeys: String, CodingKey {
        case productID = "ID"
        case storeID = "StoreID"
        case name = "Title"
        case description = "Description"
        case category = "Category"
        case variants = "Variants"
        case media = "Media"
        case revision = "Revision"
    }
}

struct ProductMedia:Codable {
    let url:String
    let altText:String?
    let kind:String?
    enum CodingKeys:String,CodingKey {case url="URL",altText="AltText",kind="Kind"}
    var imageURL:URL? {
        guard kind==nil || kind=="image",let components=URLComponents(string:url),components.scheme=="https",
              let host=components.host,!host.isEmpty,components.user==nil,components.password==nil else{return nil}
        return components.url
    }
}

struct Variant: Codable, Identifiable {
    let variantID: String
    let name: String
    let priceYNXT: Int64
    let inventory: Int
    var reserved: Int = 0
    var nativePrice:SellerNativePriceDATA?=nil
    var available: Int {guard inventory>=0,reserved>=0,reserved<=inventory else{return 0};return inventory-reserved}
    var id: String { variantID }

    init(from decoder:Decoder)throws {let c=try decoder.container(keyedBy:CodingKeys.self);variantID=try c.decode(String.self,forKey:.variantID);name=try c.decode(String.self,forKey:.name);priceYNXT=try c.decode(Int64.self,forKey:.priceYNXT);inventory=try c.decode(Int.self,forKey:.inventory);reserved=try c.decodeIfPresent(Int.self,forKey:.reserved) ?? 0;nativePrice=try c.decodeIfPresent(SellerNativePriceDATA.self,forKey:.nativePrice)}
    enum CodingKeys: String, CodingKey {
        case variantID = "ID"
        case name = "Name"
        case priceYNXT = "PriceYNXT"
        case inventory = "Inventory"
        case reserved = "Reserved"
        case nativePrice="NativePrice"
    }
}

struct CatalogNativeDomain:Equatable {let genesis,nativeChainID,assetID,unitVersion:String}
struct CatalogNativeAmount {let domain:CatalogNativeDomain;let atoms:UInt64}
enum CatalogPricing {
    static func nativeUnit(_ variant:Variant)->CatalogNativeAmount? {
        guard let p=variant.nativePrice,NativeWire.matches(p.Genesis,"^[a-f0-9]{64}$"),
              let chain=UInt64(p.NativeChainID),chain>0,String(chain)==p.NativeChainID,
              p.AssetID=="YNXT",p.UnitVersion=="1",let atoms=UInt64(p.AmountAtoms),atoms>0,String(atoms)==p.AmountAtoms else{return nil}
        return .init(domain:.init(genesis:p.Genesis,nativeChainID:p.NativeChainID,assetID:p.AssetID,unitVersion:p.UnitVersion),atoms:atoms)
    }
    static func nativeRange(_ product:Product)->(minimum:UInt64,maximum:UInt64,domain:CatalogNativeDomain)? {
        let prices=product.variants.compactMap{nativeUnit($0)}
        guard !prices.isEmpty,prices.count==product.variants.count,let first=prices.first,prices.allSatisfy({$0.domain==first.domain}) else{return nil}
        return (prices.map(\.atoms).min()!,prices.map(\.atoms).max()!,first.domain)
    }
    static func isLegacy(_ product:Product)->Bool{!product.variants.isEmpty && product.variants.allSatisfy{$0.nativePrice==nil && $0.priceYNXT>0}}
}
struct ShopHTTPRefusal:Error {let status:Int}

enum SellerReadRefusal: String, Error {
    case accessDenied = "seller_order_access_denied"
    case authorityUnavailable = "seller_order_authority_unavailable"
}

private struct SellerReadErrorBody: Decodable { let code: String }


struct CartItem: Codable, Identifiable {
    let productID: String
    let variantID: String
    var quantity: Int
    var id: String { "\(productID.utf8.count):\(productID)\(variantID.utf8.count):\(variantID)" }

    enum CodingKeys: String, CodingKey {
        case productID = "ProductID"
        case variantID = "VariantID"
        case quantity = "Quantity"
    }
}

struct Order: Codable, Identifiable {
    let orderID: String
    let status: String
    let totalYNXT: Int64
    let refundStatus: String?
    let trustStatus: String?
    let payDeepLink: String?
    let buyer: String?
    let storeID: String?
    let currency: String?
    var walletBuyer:String? = nil
    var invoiceID:String? = nil
    var payIntentID:String? = nil
    var payMerchant:String? = nil
    var payPayoutAddress:String? = nil
    var nativePayment:NativePaymentProjection? = nil
    var nativePrice:NativeCheckoutPrice?=nil
    var nativeLines:[NativeCheckoutLine]?=nil
    var address:SellerAddress?=nil
    var shipment:SellerShipment?=nil
    var resolution:SellerResolution?=nil
    var timeline:[SellerTimelineEvent]?=nil
    var localCancellationBlocked:Bool?=nil
    var settlement:SettlementReceipt? = nil
    var cartConsumption:CartReceipt? = nil
    var id: String { orderID }

    enum CodingKeys: String, CodingKey {
        case orderID = "ID"
        case status = "Status"
        case totalYNXT = "TotalYNXT"
        case refundStatus = "RefundStatus"
        case trustStatus = "TrustStatus"
        case payDeepLink = "PayDeepLink"
        case buyer = "Buyer"
        case storeID = "StoreID"
        case currency = "Currency"
        case nativePrice="NativePrice",nativeLines="Lines"
        case address="Address",shipment="Shipment",resolution="Resolution",timeline="Timeline"
        case localCancellationBlocked="LocalCancellationBlocked"
        case walletBuyer="WalletBuyer",invoiceID="InvoiceID",payIntentID="PayIntentID",payMerchant="PayMerchant",payPayoutAddress="PayPayoutAddress",nativePayment="NativePayment",settlement="Settlement",cartConsumption="CartConsumption"
    }
}
// Frozen native pricing from actual existing seller/profile mutations. Display
// and journal binding only; approval/Source verification stays with the owners.
struct NativeCheckoutUnitPrice:Codable {let Genesis,NativeChainID,AssetID,UnitVersion,AmountAtoms,ApprovalRef:String}
struct NativeCheckoutLine:Codable {let ProductID,VariantID:String;let Quantity:Int64;let NativePrice:NativeCheckoutUnitPrice?;var Title:String?=nil;var VariantName:String?=nil;var UnitPriceYNXT:Int64?=nil}
// Preserve the existing a40 journal representation when display-only line
// fields become available. Historical UNKNOWN digests must remain identical.
struct NativeCheckoutLineBinding:Encodable {let ProductID,VariantID:String;let Quantity:Int64;let NativePrice:NativeCheckoutUnitPrice?;init(_ line:NativeCheckoutLine){ProductID=line.ProductID;VariantID=line.VariantID;Quantity=line.Quantity;NativePrice=line.NativePrice}}
struct NativeCheckoutPriceFields:Codable {let Merchant,Recipient,Genesis,NativeChainID,AssetID,UnitVersion,AmountAtoms,PriceApprovalRef:String}
struct NativeCheckoutPrice:Codable {
    let Price:NativeCheckoutPriceFields;let Charges:SellerNativeCharges;let ChargesApprovalRef,OrderMutationHash:String
    func validate(_ order:Order)throws {
        func atom(_ text:String)throws->UInt64{guard let n=UInt64(text),String(n)==text else{throw ShopError.security};return n}
        let amount=try atom(Price.AmountAtoms),chain=try atom(Price.NativeChainID)
        guard amount>0,chain>0,NativeWire.matches(Price.Genesis,"^[a-f0-9]{64}$"),Price.AssetID=="YNXT",Price.UnitVersion=="1",NativeWire.matches(Price.Merchant,"^0x[a-f0-9]{40}$"),NativeWire.matches(Price.Recipient,"^0x[a-f0-9]{40}$"),NativeWire.matches(OrderMutationHash,"^[a-f0-9]{64}$"),Charges.Genesis==Price.Genesis,Charges.NativeChainID==Price.NativeChainID,Charges.AssetID==Price.AssetID,Charges.UnitVersion==Price.UnitVersion,let lines=order.nativeLines,!lines.isEmpty,lines.count<=50 else{throw ShopError.security}
        let priceRef=Price.PriceApprovalRef.split(separator:"/"),chargeRef=ChargesApprovalRef.split(separator:"/")
        guard priceRef.count==3,priceRef[0]=="shop.order.price",String(priceRef[1])==order.orderID,NativeWire.matches(String(priceRef[2]),"^[a-f0-9]{64}$"),chargeRef.count==3,chargeRef[0]=="shop.charges",String(chargeRef[1])==order.storeID,NativeWire.matches(String(chargeRef[2]),"^[a-f0-9]{64}$") else{throw ShopError.security}
        if let merchant=order.payMerchant,!merchant.isEmpty{guard merchant==Price.Merchant else{throw ShopError.security}}
        if let recipient=order.payPayoutAddress,!recipient.isEmpty{guard recipient==Price.Recipient else{throw ShopError.security}}
        var sum:UInt64=0,seen=Set<String>()
        for line in lines {
            guard (1...20).contains(line.Quantity),seen.insert(line.ProductID+"/"+line.VariantID).inserted,let price=line.NativePrice,price.Genesis==Price.Genesis,price.NativeChainID==Price.NativeChainID,price.AssetID==Price.AssetID,price.UnitVersion==Price.UnitVersion else{throw ShopError.security}
            let ref=price.ApprovalRef.split(separator:"/")
            guard ref.count==4,ref[0]=="shop.price",String(ref[1])==line.ProductID,let revision=Int64(ref[2]),revision>0,String(revision)==ref[2],NativeWire.matches(String(ref[3]),"^[a-f0-9]{64}$") else{throw ShopError.security}
            let unit=try atom(price.AmountAtoms);guard unit>0 else{throw ShopError.security};let product=unit.multipliedReportingOverflow(by:UInt64(line.Quantity));let next=sum.addingReportingOverflow(product.partialValue);guard !product.overflow,!next.overflow else{throw ShopError.security};sum=next.partialValue
        }
        for text in [Charges.ShippingAtoms,Charges.TaxAtoms]{let next=sum.addingReportingOverflow(try atom(text));guard !next.overflow else{throw ShopError.security};sum=next.partialValue}
        guard sum==amount else{throw ShopError.security}
    }
}
// Display consistency on the authenticated Shop response; proof verification stays on the server.
struct NativePaymentProjection:Codable {
    let InvoiceID:String;let SessionID:String;let TermsHash:String;let SettlementNativeHash:String
    let PrincipalAtoms:String;let PaidAtoms:String;let RefundedAtoms:String;let NetPaidAtoms:String
    let ReconciliationRequired:Bool;let Receipts:[NativePaymentClaim]
    let PendingOriginals:[String]?;let CompleteKnownOriginals:Bool
    private static func sameHexBuyer(_ a:String?,_ b:String?)->Bool {
        guard let a,let b else{return false}
        return a==b || (NativeWire.matches(a,"^0x[a-fA-F0-9]{40}$") && NativeWire.matches(b,"^0x[a-fA-F0-9]{40}$") && a.lowercased()==b.lowercased())
    }
    func validate(_ order:Order,requirePaid:Bool=true)throws {
        if let quote=order.nativePrice{try quote.validate(order);guard quote.Price.AmountAtoms==PrincipalAtoms else{throw ShopError.security}}
        func atoms(_ text:String)throws->UInt64 {guard let n=UInt64(text),String(n)==text else{throw ShopError.security};return n}
        func hex(_ text:String,_ prefix:Bool=false)->Bool{NativeWire.matches(text,prefix ? "^0x[a-f0-9]{64}$":"^[a-f0-9]{64}$")}
        let pending=PendingOriginals ?? []
        let principal=try atoms(PrincipalAtoms),paid=try atoms(PaidAtoms),refunded=try atoms(RefundedAtoms),net=try atoms(NetPaidAtoms)
        guard NativeWire.matches(order.payIntentID ?? "","^npi_[a-f0-9]{48}$"),InvoiceID==order.invoiceID,!InvoiceID.isEmpty,!SessionID.isEmpty,hex(TermsHash),principal>0,refunded<=paid,net==paid-refunded,(paid==0 || paid==principal),Receipts.count<=1024,pending.count<=1024,CompleteKnownOriginals==pending.isEmpty else{throw ShopError.security}
        if requirePaid {guard !ReconciliationRequired,paid==principal else{throw ShopError.security}}
        var seen=Set<String>(),claims=Set<String>(),refunds=Set<String>(),settlement="",genesis:String?,chain:String?
        var observedPaid:UInt64=0,observedRefunded:UInt64=0,previous:[UInt64]?
        for receipt in Receipts {
            guard receipt.version=="ynx.pay.native.archive-receipt/v1",receipt.productId=="shop.order",receipt.storeId==order.storeID,receipt.sourceOrder==order.orderID,receipt.invoiceId==InvoiceID,receipt.sessionId==SessionID,receipt.termsHash==TermsHash,receipt.merchant==order.payMerchant,hex(receipt.nativeHash,true),hex(receipt.abciHash,true),hex(receipt.archiveDigest),seen.insert(receipt.nativeHash).inserted,hex(receipt.genesis),receipt.assetId=="YNXT",receipt.unitVersion=="1",(order.nativePrice==nil || (receipt.genesis==order.nativePrice!.Price.Genesis && receipt.nativeChainId==order.nativePrice!.Price.NativeChainID)),receipt.proofVerification=="original-independent-core-verifier",receipt.dataOnly,receipt.queryOnly,!receipt.canRetry,!receipt.SourceAdmission,!receipt.nativeGrant else{throw ShopError.security}
            _ = try atoms(receipt.nativeChainId)
            if let genesis,let chain {guard receipt.genesis==genesis,receipt.nativeChainId==chain else{throw ShopError.security}}else{genesis=receipt.genesis;chain=receipt.nativeChainId}
            let coordinate=try [receipt.executionHeight,receipt.executionIndex,receipt.executionMember,receipt.executionEvent].map{try atoms($0)}
            guard coordinate[0]>0,coordinate[3]==0,previous==nil || previous!.lexicographicallyPrecedes(coordinate) else{throw ShopError.security};previous=coordinate
            let amount=try atoms(receipt.principalAtoms),claimPaid=try atoms(receipt.paidAtoms),claimRefunded=try atoms(receipt.refundedAtoms),claimNet=try atoms(receipt.netPaidAtoms)
            guard ["invoice_settle","invoice_refund"].contains(receipt.kind) else{throw ShopError.security}
            if receipt.status=="confirmed_failed" {
                guard (receipt.eventClaim ?? "").isEmpty,(receipt.refundId ?? "").isEmpty,(receipt.payer ?? "").isEmpty,(receipt.recipient ?? "").isEmpty,amount==0,claimPaid==0,claimRefunded==0,claimNet==0 else{throw ShopError.security}
                continue
            }
            guard receipt.status=="confirmed",Self.sameHexBuyer(receipt.payer,order.buyer),let event=receipt.eventClaim,hex(event),claims.insert(event).inserted else{throw ShopError.security}
            if receipt.kind=="invoice_settle" {
                guard settlement.isEmpty,receipt.nativeHash==receipt.settlementNativeHash,receipt.recipient==order.payPayoutAddress,(receipt.refundId ?? "").isEmpty,amount==principal,claimPaid==principal,claimRefunded==0,claimNet==principal else{throw ShopError.security}
                settlement=receipt.nativeHash;observedPaid=principal
            }else{
                guard !settlement.isEmpty,receipt.settlementNativeHash==settlement,Self.sameHexBuyer(receipt.recipient,order.buyer),let refund=receipt.refundId,NativeWire.matches(refund,"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$"),refunds.insert(refund).inserted,amount>0,amount<=observedPaid-observedRefunded else{throw ShopError.security}
                observedRefunded+=amount
                guard claimPaid==observedPaid,claimRefunded==observedRefunded,claimNet==observedPaid-observedRefunded else{throw ShopError.security}
            }
        }
        for hash in pending {guard hex(hash,true),seen.insert(hash).inserted else{throw ShopError.security}}
        guard settlement==SettlementNativeHash,paid==observedPaid,refunded==observedRefunded else{throw ShopError.security}
        if order.refundStatus=="native_partial_refund"{guard refunded>0,refunded<paid else{throw ShopError.security}}
        if order.refundStatus=="native_refunded" || order.status=="refunded"{guard refunded>0,refunded==paid else{throw ShopError.security}}
    }
}
struct NativePaymentClaim:Codable {
    let productId:String;let storeId:String;let sourceOrder:String;let merchant:String;let invoiceId:String;let sessionId:String;let termsHash:String
    let nativeHash:String;let settlementNativeHash:String;let kind:String;let status:String;let payer:String?;let recipient:String?
    let version:String;let genesis:String;let nativeChainId:String;let abciHash:String;let archiveDigest:String
    let refundId:String?;let assetId:String;let unitVersion:String;let eventClaim:String?
    let executionHeight:String;let executionIndex:String;let executionMember:String;let executionEvent:String
    let principalAtoms:String;let paidAtoms:String;let refundedAtoms:String;let netPaidAtoms:String
    let proofVerification:String;let dataOnly:Bool;let queryOnly:Bool;let canRetry:Bool;let SourceAdmission:Bool;let nativeGrant:Bool
}
struct CartReceipt:Codable {let PreviousRevision:String;let Revision:String}
struct SettlementReceipt:Codable {let Status:String;let InvoiceID:String;let IntentID:String;let Merchant:String;let PayoutAddress:String;let Payer:String;let Currency:String;let AmountYNXT:Int64;let BlockHeight:UInt64;let TransactionHash:String}
struct CatalogResponse:Codable { let products:[Product] }
struct OrdersResponse:Codable { let orders:[Order] }

final class ShopRedirectPolicy:NSObject,URLSessionTaskDelegate,@unchecked Sendable {
    func urlSession(_ session:URLSession,task:URLSessionTask,willPerformHTTPRedirection response:HTTPURLResponse,newRequest request:URLRequest,completionHandler:@escaping (URLRequest?)->Void){completionHandler(nil)}
}
@MainActor protocol AppleNativeAuthority:AnyObject {
    var current:ShopSession? {get}
    func restore()async throws
    func connect()async throws
    func handleReturn(_ url:URL)async throws
    func disconnect()throws
    func openInvoice(_ url:URL,expected:ShopSession)async throws
    func proof(method:String,path:String,body:String,expected:ShopSession)async throws->[String:Any]
}
enum OriginalMainPayBroadcastKind: String {
    case terms = "invoice_terms"
    case settlement = "invoice_settle"
    case refund = "invoice_refund"
}

// Supplied by the original qualified Main/Pay navigation owner. It opens the
// existing Main intent entry; no URL, JSON capsule, approve or send is accepted.
@MainActor protocol AppleOriginalNativePayNavigation:AnyObject {
    func openOriginalIntent(_ operation:String,expected:ShopSession)async throws
    func openOriginalOrder(_ orderID:String,originalOperation:String,expected:ShopSession)async throws
    func openOriginalOrder(_ orderID:String,originalOperation:String,expected:ShopSession,selection:()throws->Void)async throws
    func reviewOriginalOrderTerms(_ orderID:String,originalOperation:String,expected:ShopSession)async throws->String
    func reviewOriginalOrderPayment(_ orderID:String,originalOperation:String,expected:ShopSession)async throws->String
    func reviewOriginalOrderRefund(_ orderID:String,originalOperation:String,refundID:String,amountAtoms:String,expected:ShopSession)async throws->String
    func reviewOriginalOrderTerms(_ orderID:String,originalOperation:String,expected:ShopSession,selection:()throws->Void)async throws->String
    func reviewOriginalOrderPayment(_ orderID:String,originalOperation:String,expected:ShopSession,selection:()throws->Void)async throws->String
    func reviewOriginalOrderRefund(_ orderID:String,originalOperation:String,refundID:String,amountAtoms:String,expected:ShopSession,selection:()throws->Void)async throws->String
    func reviewOriginalOrderBroadcast(_ orderID: String, originalOperation: String, kind: OriginalMainPayBroadcastKind, originalHash: String, expected: ShopSession) async throws -> String
    func reconcileOriginalOrderOperation(_ orderID:String,originalOperation:String,nativeHash:String,expected:ShopSession)async throws
    func reconcileOriginalOrderOperation(_ orderID:String,originalOperation:String,nativeHash:String,expected:ShopSession,selection:()throws->Void)async throws
}
extension AppleOriginalNativePayNavigation {
    func openOriginalOrder(_ orderID:String,originalOperation:String,expected:ShopSession)async throws{throw ShopError.unavailable}
    func openOriginalOrder(_ orderID:String,originalOperation:String,expected:ShopSession,selection:()throws->Void)async throws{throw ShopError.unavailable}
    func reviewOriginalOrderTerms(_ orderID:String,originalOperation:String,expected:ShopSession)async throws->String{throw ShopError.unavailable}
    func reviewOriginalOrderPayment(_ orderID:String,originalOperation:String,expected:ShopSession)async throws->String{throw ShopError.unavailable}
    func reviewOriginalOrderRefund(_ orderID:String,originalOperation:String,refundID:String,amountAtoms:String,expected:ShopSession)async throws->String{throw ShopError.unavailable}
    func reviewOriginalOrderTerms(_ orderID:String,originalOperation:String,expected:ShopSession,selection:()throws->Void)async throws->String{throw ShopError.unavailable}
    func reviewOriginalOrderPayment(_ orderID:String,originalOperation:String,expected:ShopSession,selection:()throws->Void)async throws->String{throw ShopError.unavailable}
    func reviewOriginalOrderRefund(_ orderID:String,originalOperation:String,refundID:String,amountAtoms:String,expected:ShopSession,selection:()throws->Void)async throws->String{throw ShopError.unavailable}
    func reviewOriginalOrderBroadcast(_ orderID: String, originalOperation: String, kind: OriginalMainPayBroadcastKind, originalHash: String, expected: ShopSession) async throws -> String {
        throw ShopError.unavailable
    }
    func reconcileOriginalOrderOperation(_ orderID:String,originalOperation:String,nativeHash:String,expected:ShopSession)async throws{throw ShopError.unavailable}
    func reconcileOriginalOrderOperation(_ orderID:String,originalOperation:String,nativeHash:String,expected:ShopSession,selection:()throws->Void)async throws{throw ShopError.unavailable}
}
// Concrete Shop consumer of the EXISTING normal Main IPC shape. The original
// Main/SDK hosting owner supplies authenticated calls plus same-account/current
// association. These closures are not obtained from URL/ENV or caller JSON.
// No method serializes a Shop token or creates a transport/approval/Pay effect.
struct OriginalMainPayRefusal:Error {let code:String;var presentationState:String{switch code{case "USER_REJECTED_REQUEST","NATIVE_PAY_USER_REJECTED":return "native_main_rejected";case "USER_CANCELLED","USER_CANCELED":return "native_main_cancelled";default:return "unavailable"}}}
// The normal Main host supplies one owned child for the original order and
// session. Its status and invoke are zero-argument, once-only operations.
@MainActor protocol AppleOriginalMainPayChild: AnyObject {
    func status() async throws -> [String: Any]
    func invoke() async throws -> [String: Any]
    func close() async throws
}
@MainActor final class AppleOriginalMainPayNavigation:AppleOriginalNativePayNavigation {
    typealias StatusCall=(ShopSession)async throws->[String:Any]
    // The protected host compares the expected operation before publishing any
    // review. It travels beside the selector and the original session.
    typealias InvokeCall=(_ input:[String:String],_ expectedOperation:String,_ expectedSession:ShopSession)async throws->[String:Any]
    typealias AcquireOriginalOrder = (_ action: String, _ arguments: [String], _ originalOperation: String, _ originalSession: ShopSession) async throws -> any AppleOriginalMainPayChild
    private let current:()throws->ShopSession
    private let call: (String, [String: String], ShopSession, ([String: Any]) throws -> Void, () throws -> Void) async throws -> [String: Any]
    private var active=false

    init(current:@escaping ()throws->ShopSession,status:@escaping StatusCall,invoke:@escaping InvokeCall) {
        self.current = current
        call = { operation, input, expected, validateStatus, check in
            try validateStatus(await status(expected))
            try check()
            return try await invoke(input, operation, expected)
        }
    }

    init(current: @escaping () throws -> ShopSession, acquireOriginalOrder: @escaping AcquireOriginalOrder) {
        self.current = current
        // A close failure leaves ownership uncertain. Keep the original
        // child in custody and refuse to open a replacement.
        var unresolvedClose: (any AppleOriginalMainPayChild)?
        call = { operation, input, expected, validateStatus, check in
            guard unresolvedClose == nil else { throw ShopError.unresolvedMutation }
            guard let action = input["action"], input["productId"] == "shop.order",
                  let order = input["sourceOrder"],
                  NativeWire.matches(order, "^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$") else {
                throw ShopError.unavailable
            }
            var arguments = [order]
            switch action {
            case "order-invoice", "order-terms-review", "order-pay-review":
                break
            case "order-refund-review":
                guard let refund = input["refundId"], let amount = input["amountAtoms"] else { throw ShopError.security }
                arguments += [refund, amount]
            case "order-reconcile-operation":
                guard let hash = input["nativeHash"] else { throw ShopError.security }
                arguments.append(hash)
            case "order-broadcast-review":
                guard let kind = input["kind"], let hash = input["originalHash"] else { throw ShopError.security }
                arguments += [kind, hash]
            default:
                throw ShopError.unavailable
            }
            let child = try await acquireOriginalOrder(action, arguments, operation, expected)
            let outcome: Result<[String: Any], Error>
            do {
                try check()
                try validateStatus(await child.status())
                try check()
                let reply = try await child.invoke()
                try check()
                outcome = .success(reply)
            } catch {
                outcome = .failure(error)
            }
            // Release the very same child on all paths. Preserve the first
            // operation failure if the original host also reports close debt.
            do {
                try await child.close()
            } catch {
                unresolvedClose = child
                if case .success = outcome { throw error }
            }
            let reply = try outcome.get()
            try check()
            return reply
        }
    }
    private func check(_ expected:ShopSession)throws{guard try current()==expected,let generation=expected.nativeGeneration,generation>0,ShopSession.parse(try JSONEncoder().encode(expected))==expected else{throw ShopError.contextChanged}}
    private func value(_ envelope:[String:Any])throws->[String:Any]{
        guard envelope["ok"] as? Bool==true,let value=envelope["value"] as? [String:Any] else{
            if let error=envelope["error"] as? [String:Any],let code=error["code"] as? String,NativeWire.matches(code,"^[A-Za-z0-9_:-]{1,128}$"){throw OriginalMainPayRefusal(code:code)}
            throw ShopError.unavailable
        };return value
    }
    private func request(_ input:[String:String],operation:String,expected:ShopSession,requireIntent:Bool=true,selection: () throws -> Void = {})async throws->[String:Any]{
        guard !active,NativeWire.matches(operation,"^npi_[a-f0-9]{48}$") else{throw ShopError.unresolvedMutation}
        active=true;defer{active=false}
        func currentSelection() throws {
            try check(expected)
            try selection()
        }
        try currentSelection()
        let envelope = try await call(operation, input, expected, { ready in
            try currentSelection()
            let state = try self.value(ready)
            guard state["normalMainEntry"] as? Bool == true, state["paymentAuthorized"] as? Bool == false,
                  state["canRequest"] as? Bool != false,
                  state["available"] as? Bool == true || state["canRequest"] as? Bool == true else {
                throw ShopError.unavailable
            }
        }, { try currentSelection() })
        try currentSelection()
        let result = try value(envelope)
        if result["ok"] as? Bool==false,let code=result["code"] as? String,NativeWire.matches(code,"^[A-Za-z0-9_:-]{1,128}$"){throw OriginalMainPayRefusal(code:code)}
        guard result["ok"] as? Bool != false,result["clientIndependentFinality"] as? Bool==false,let reference=result["reference"] as? [String:Any],reference["intentId"] as? String==operation else{throw ShopError.security}
        if requireIntent{guard let intent=result["intent"] as? [String:Any],intent["intentId"] as? String==operation,intent["originalOperation"] as? String==operation,["PREPARED","ISSUED"].contains(intent["state"] as? String ?? "") else{throw ShopError.security}}
        return result
    }
    func openOriginalIntent(_ operation:String,expected:ShopSession)async throws{
        _ = try await request(["action":"intent","intentId":operation],operation:operation,expected:expected)
    }
    func openOriginalOrder(_ orderID:String,originalOperation:String,expected:ShopSession)async throws{
        try await readOriginalOrder(orderID, operation: originalOperation, expected: expected)
    }
    func openOriginalOrder(_ orderID:String,originalOperation:String,expected:ShopSession,selection:()throws->Void)async throws{
        try await readOriginalOrder(orderID,operation:originalOperation,expected:expected,selection:selection)
    }

    func readOriginalOrder(_ orderID: String, operation: String, expected: ShopSession,
                           merchant expectedMerchant: String? = nil, invoice expectedInvoice: String? = nil,
                           selection: () throws -> Void = {}) async throws {
        guard NativeWire.matches(orderID,"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$") else{throw ShopError.security}
        let result=try await request(["action":"order-invoice","productId":"shop.order","sourceOrder":orderID],operation:operation,expected:expected,selection:selection)
        guard result["queryOnly"] as? Bool==true,result["approvalRequired"] as? Bool==false,result["canRetry"] as? Bool==false,result["walletRequest"]==nil,result["paymentAuthorized"] as? Bool != true,let reference=result["reference"] as? [String:Any],reference["productId"] as? String=="shop.order",reference["sourceOrder"] as? String==orderID,let merchant=reference["merchant"] as? String,NativeWire.matches(merchant,"^0x[a-f0-9]{40}$"),let invoice=reference["invoiceId"] as? String,NativeWire.matches(invoice,"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$") else{throw ShopError.security}
        if let expectedMerchant, !expectedMerchant.isEmpty, merchant != expectedMerchant { throw ShopError.security }
        if let expectedInvoice, !expectedInvoice.isEmpty, invoice != expectedInvoice { throw ShopError.security }
        if let intent = result["intent"] as? [String: Any], intent["state"] as? String == "ISSUED",
           result["bill"] == nil || result["bill"] is NSNull { throw ShopError.security }
        if let value=result["bill"], !(value is NSNull) {
            guard let bill=value as? [String:Any],bill["sourceOrder"] as? String==orderID,bill["merchant"] as? String==merchant,bill["invoiceId"] as? String==invoice else{throw ShopError.security}
            if let intent=result["intent"] as? [String:Any],intent["state"] as? String=="PREPARED" {
                guard result["recoveryOnly"] as? Bool==true,reference["kind"] as? String=="invoice_terms",
                      let hash=intent["termsNativeHash"] as? String,NativeWire.matches(hash,"^0x[a-f0-9]{64}$"),
                      reference["nativeHash"] as? String==hash,bill["termsNativeHash"] as? String==hash else{throw ShopError.security}
            }
        }
    }
    private func review(_ action:String,_ orderID:String,_ operation:String,_ expected:ShopSession,extra:[String:String]=[:],selection:()throws->Void = {})async throws->String {
        guard NativeWire.matches(orderID,"^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$") else{throw ShopError.security}
        var input=["action":action,"productId":"shop.order","sourceOrder":orderID];input.merge(extra){_,new in new}
        let result=try await request(input,operation:operation,expected:expected,requireIntent:false,selection:selection)
        let broadcast = action == "order-broadcast-review"
        let expectedMethod = broadcast ? "ynx_broadcastPQNativeAction" : "ynx_signPQNativeAction"
        guard result["queryOnly"] as? Bool==false,result["approvalRequired"] as? Bool==true,result["canRetry"] as? Bool==false,let reference=result["reference"] as? [String:Any],reference["productId"] as? String=="shop.order",reference["sourceOrder"] as? String==orderID,let merchant=reference["merchant"] as? String,NativeWire.matches(merchant,"^0x[a-f0-9]{40}$"),let invoice=reference["invoiceId"] as? String,NativeWire.matches(invoice,"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$"),let pending=result["walletRequest"] as? [String:Any],let id=pending["id"] as? String,!id.isEmpty,id.utf8.count<=256,pending["method"] as? String == expectedMethod,pending["approvalRequired"] as? Bool==true else{throw ShopError.security}
        if action=="order-refund-review"{guard reference["refundId"] as? String==extra["refundId"] else{throw ShopError.security}}
        if broadcast {
            guard let recovery = result["recovery"] as? [String: Any],
                  reference["kind"] as? String == extra["kind"],
                  reference["originalHash"] as? String == extra["originalHash"],
                  recovery["kind"] as? String == extra["kind"],
                  recovery["originalHash"] as? String == extra["originalHash"],
                  recovery["abciHash"] as? String == extra["originalHash"],
                  let memberHash = recovery["nativeHash"] as? String,
                  NativeWire.matches(memberHash, "^0x[a-f0-9]{64}$") else {
                throw ShopError.security
            }
        }
        // Main owns the original retained review. This id is neither a signed
        // action nor permission to send, and is never persisted as a payment.
        return id
    }
    func reviewOriginalOrderTerms(_ orderID:String,originalOperation:String,expected:ShopSession)async throws->String{try await review("order-terms-review",orderID,originalOperation,expected)}
    func reviewOriginalOrderPayment(_ orderID:String,originalOperation:String,expected:ShopSession)async throws->String{try await review("order-pay-review",orderID,originalOperation,expected)}
    func reviewOriginalOrderTerms(_ orderID:String,originalOperation:String,expected:ShopSession,selection:()throws->Void)async throws->String{try await review("order-terms-review",orderID,originalOperation,expected,selection:selection)}
    func reviewOriginalOrderPayment(_ orderID:String,originalOperation:String,expected:ShopSession,selection:()throws->Void)async throws->String{try await review("order-pay-review",orderID,originalOperation,expected,selection:selection)}
    func reviewOriginalOrderRefund(_ orderID:String,originalOperation:String,refundID:String,amountAtoms:String,expected:ShopSession)async throws->String{
        guard NativeWire.matches(refundID,"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$"),let amount=UInt64(amountAtoms),amount>0,String(amount)==amountAtoms else{throw ShopError.security}
        return try await review("order-refund-review",orderID,originalOperation,expected,extra:["refundId":refundID,"amountAtoms":amountAtoms])
    }
    func reviewOriginalOrderRefund(_ orderID:String,originalOperation:String,refundID:String,amountAtoms:String,expected:ShopSession,selection:()throws->Void)async throws->String{
        guard NativeWire.matches(refundID,"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$"),let amount=UInt64(amountAtoms),amount>0,String(amount)==amountAtoms else{throw ShopError.security}
        return try await review("order-refund-review",orderID,originalOperation,expected,extra:["refundId":refundID,"amountAtoms":amountAtoms],selection:selection)
    }
    func reviewOriginalOrderBroadcast(_ orderID: String, originalOperation: String, kind: OriginalMainPayBroadcastKind, originalHash: String, expected: ShopSession) async throws -> String {
        guard NativeWire.matches(originalHash, "^0x[a-f0-9]{64}$") else { throw ShopError.security }
        return try await review("order-broadcast-review", orderID, originalOperation, expected, extra: [
            "kind": kind.rawValue, "originalHash": originalHash
        ])
    }
    func reconcileOriginalOrderOperation(_ orderID:String,originalOperation:String,nativeHash:String,expected:ShopSession)async throws{
        try await reconcileOriginalOrderOperation(orderID,originalOperation:originalOperation,nativeHash:nativeHash,expected:expected,selection:{})
    }
    func reconcileOriginalOrderOperation(_ orderID:String,originalOperation:String,nativeHash:String,expected:ShopSession,selection:()throws->Void)async throws{
        guard NativeWire.matches(orderID,"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$"),NativeWire.matches(nativeHash,"^0x[a-f0-9]{64}$") else{throw ShopError.security}
        let result=try await request(["action":"order-reconcile-operation","productId":"shop.order","sourceOrder":orderID,"nativeHash":nativeHash],operation:originalOperation,expected:expected,requireIntent:false,selection:selection)
        guard result["queryOnly"] as? Bool==true,result["approvalRequired"] as? Bool==false,result["canRetry"] as? Bool==false,result["walletRequest"]==nil,let ref=result["reference"] as? [String:Any],ref["productId"] as? String=="shop.order",ref["sourceOrder"] as? String==orderID,ref["nativeHash"] as? String==nativeHash,let merchant=ref["merchant"] as? String,NativeWire.matches(merchant,"^0x[a-f0-9]{40}$"),let invoice=ref["invoiceId"] as? String,NativeWire.matches(invoice,"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$"),let original=result["reconciledOriginal"] as? [String:Any],original["merchant"] as? String==merchant,original["invoiceId"] as? String==invoice,original["nativeHash"] as? String==nativeHash,let abci=original["abciHash"] as? String,NativeWire.matches(abci,"^0x[a-f0-9]{64}$"),let owner=original["owner"] as? String,NativeWire.matches(owner,"^0x[a-f0-9]{40}$"),let kind=original["kind"] as? String,["invoice_terms","invoice_settle","invoice_refund"].contains(kind),["unknown","submitted","confirmed","confirmed_failed"].contains(original["status"] as? String ?? ""),let bill=result["bill"] as? [String:Any],bill["sourceOrder"] as? String==orderID,bill["merchant"] as? String==merchant,bill["invoiceId"] as? String==invoice else{throw ShopError.security}
        guard kind=="invoice_settle" ? owner != merchant:owner==merchant else{throw ShopError.security}
        guard let operations=result["operations"] as? [[String:Any]],operations.count<=4096 else{throw ShopError.security}
        let matching=operations.filter{$0["nativeHash"] as? String==nativeHash}
        guard matching.count==1,let operation=matching.first,operation["abciHash"] as? String==abci,operation["kind"] as? String==kind,operation["status"] as? String==original["status"] as? String else{throw ShopError.security}
        // This response is not applied as funds evidence. The original Shop
        // receipt reader must independently verify and adopt the archive.
    }
}
extension AppleNativeAuthority {func openInvoice(_ url:URL,expected:ShopSession)async throws {throw ShopError.unavailable}}
// DATA for the original shop.order.read selection. This is not a task grant,
// Source, approval or permission to disclose an order to another product.
struct AppleShopOrderSelection: Encodable {
    let orderId:String
    let fields:[String]
    let snapshot:String
}

@MainActor final class APIClient {
    let base:URL
    private let session:URLSession
    private var authority:AppleNativeAuthority?
    private let authorityFactory:@MainActor ()throws->AppleNativeAuthority
	private let nativePayNavigation:AppleOriginalNativePayNavigation?
	let nativeInvoiceMode:Bool
    private var ownedOrderNavigation: AppleOriginalMainPayNavigation?
    private var revision=0
    var onSessionChanged:(()->Void)?
    init(base:URL=URL(string:"https://shop-api.ynxweb4.com/api")!,session:URLSession?=nil,authority:AppleNativeAuthority?=nil,nativeInvoiceMode:Bool=true,nativePayNavigation:AppleOriginalNativePayNavigation?=nil,authorityFactory:@escaping @MainActor ()throws->AppleNativeAuthority={try AppleNativeSessionBridge()}){self.nativeInvoiceMode=nativeInvoiceMode;self.nativePayNavigation=nativePayNavigation;self.base=base;self.session=session ?? URLSession(configuration:.ephemeral,delegate:ShopRedirectPolicy(),delegateQueue:nil);self.authority=authority;self.authorityFactory=authorityFactory;if let bridge=self.authority as? AppleNativeSessionBridge{bridge.changed={[weak self] in self?.onSessionChanged?()}}}
    convenience init(session: URLSession? = nil, authority: AppleNativeAuthority, acquireOriginalOrder: @escaping AppleOriginalMainPayNavigation.AcquireOriginalOrder) {
        let navigation = AppleOriginalMainPayNavigation(current: { [weak authority] in
            guard let current = authority?.current else { throw ShopError.signedOut }
            return current
        }, acquireOriginalOrder: acquireOriginalOrder)
        self.init(session: session, authority: authority, nativePayNavigation: navigation)
        ownedOrderNavigation = navigation
    }
    var currentSession:ShopSession?{authority?.current}
    func selectOriginalOrder(_ orderID:String, expected:ShopSession)async throws->AppleShopOrderSelection {
        try await readOriginalOrderSelection(orderID,expected:expected,snapshot:"")
    }
    // Recheck the same full-order snapshot under the same Native session before
    // producing tool input. The protected task receiver must still authorize
    // the later operation and check this snapshot independently.
    func confirmOriginalOrderSelection(_ selection:AppleShopOrderSelection, expected:ShopSession)async throws->Data {
        guard selection.fields == ["currency","status","totalYNXT"],NativeWire.matches(selection.snapshot,"^[0-9a-f]{128}$") else{throw ShopError.security}
        let current=try await readOriginalOrderSelection(selection.orderId,expected:expected,snapshot:selection.snapshot)
        guard current.snapshot==selection.snapshot,current.fields==selection.fields else{throw ShopError.contextChanged}
        return try CanonicalJSON.data(["orderId":current.orderId,"fields":current.fields,"snapshot":current.snapshot])
    }
    private func readOriginalOrderSelection(_ orderID:String,expected:ShopSession,snapshot requestedSnapshot:String)async throws->AppleShopOrderSelection {
        let check=try capture()
        guard currentSession==expected,let generation=expected.nativeGeneration,generation>0,NativeWire.matches(orderID,"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$"),requestedSnapshot.isEmpty || NativeWire.matches(requestedSnapshot,"^[0-9a-f]{128}$") else{throw ShopError.security}
        let fields=["currency","status","totalYNXT"]
        let reply=try await raw("orders/"+orderID+"/projection",json:["fields":fields,"snapshot":requestedSnapshot])
        try check()
        guard currentSession==expected,reply.count==4,reply["orderId"] as? String==orderID,
              let snapshot=reply["snapshot"] as? String,NativeWire.matches(snapshot,"^[0-9a-f]{128}$"),
              requestedSnapshot.isEmpty || requestedSnapshot==snapshot,
              let returned=reply["fields"] as? [String],returned==fields,
              let data=reply["data"] as? [String:Any],Set(data.keys)==Set(fields),
              let currency=data["currency"] as? String,!currency.isEmpty,
              let status=data["status"] as? String,!status.isEmpty,
              let total=data["totalYNXT"] as? String,NativeWire.matches(total,"^(0|[1-9][0-9]*)$") else{throw ShopError.security}
        return AppleShopOrderSelection(orderId:orderID,fields:fields,snapshot:snapshot)
    }
    func reviewInvoice(_ url:URL,expected:ShopSession)async throws {let check=try capture();guard currentSession==expected,let authority else{throw ShopError.contextChanged};try await authority.openInvoice(url,expected:expected);try check()}
    func openOriginalNativePay(_ operation:String,orderID:String?=nil,beforeDispatch:()throws->Void = {})async throws {
        let check=try capture();guard NativeWire.matches(operation,"^npi_[a-f0-9]{48}$"),let current=currentSession,let navigation=nativePayNavigation else{throw ShopError.unavailable}
        try beforeDispatch();if let orderID{try await navigation.openOriginalOrder(orderID,originalOperation:operation,expected:current,selection:beforeDispatch)}else{try await navigation.openOriginalIntent(operation,expected:current)};try check();try beforeDispatch()
    }
    // Reopening a protected order checks Pay using the original Main child.
    // Only the subsequent normal Shop read supplies the order and receipts.
    func observeProtectedOriginalOrder(_ order: Order, beforeDispatch: () throws -> Void) async throws -> Bool {
        guard let ownedOrderNavigation, let operation = order.payIntentID, operation.hasPrefix("npi_") else { return false }
        let check = try capture()
        guard let expected = currentSession else { throw ShopError.signedOut }
        try await ownedOrderNavigation.readOriginalOrder(order.orderID, operation: operation, expected: expected,
                                                         merchant: order.payMerchant, invoice: order.invoiceID) {
            try check()
            try beforeDispatch()
        }
        return true
    }

    func synchronizeProtectedBuyerOrder(_ order: Order, beforeDispatch: @escaping () throws -> Void) async throws -> Bool {
        guard try await observeProtectedOriginalOrder(order, beforeDispatch: beforeDispatch) else { return false }
        try await confirmOriginalPayment(order, beforeDispatch: beforeDispatch)
        return true
    }

    func readBoundBuyerOrder(_ original: Order, account: String, beforeDispatch: @escaping () throws -> Void) async throws -> Order {
        try AppleBuyerReceipt.validate(original, account: account)
        let response = try await raw("orders/\(original.orderID)", method: "GET", json: [:], beforeDispatch: beforeDispatch)
        try beforeDispatch()
        let result = try AppleBuyerReceipt.decode(response, account: account)
        guard result.orderID == original.orderID, result.storeID == original.storeID,
              result.buyer == original.buyer, result.currency == original.currency,
              result.totalYNXT == original.totalYNXT, result.payIntentID == original.payIntentID,
              result.invoiceID == original.invoiceID, result.payMerchant == original.payMerchant,
              result.payPayoutAddress == original.payPayoutAddress else { throw ShopError.security }
        if let old = original.nativePayment {
            guard let fresh = result.nativePayment, fresh.SessionID == old.SessionID,
                  fresh.TermsHash == old.TermsHash, fresh.PrincipalAtoms == old.PrincipalAtoms else {
                throw ShopError.security
            }
        }
        return result
    }

    func reviewOriginalNativeTerms(_ operation:String,orderID:String,beforeDispatch:()throws->Void = {})async throws->String{
        let check=try capture();guard let current=currentSession,let navigation=nativePayNavigation,NativeWire.matches(operation,"^npi_[a-f0-9]{48}$") else{throw ShopError.unavailable}
        try beforeDispatch();let id=try await navigation.reviewOriginalOrderTerms(orderID,originalOperation:operation,expected:current,selection:beforeDispatch);try check();try beforeDispatch();return id
    }
    func reviewOriginalNativePayment(_ operation:String,orderID:String,beforeDispatch:()throws->Void = {})async throws->String{
        let check=try capture();guard let current=currentSession,let navigation=nativePayNavigation,NativeWire.matches(operation,"^npi_[a-f0-9]{48}$") else{throw ShopError.unavailable}
        try beforeDispatch();let id=try await navigation.reviewOriginalOrderPayment(orderID,originalOperation:operation,expected:current,selection:beforeDispatch);try check();try beforeDispatch();return id
    }
    func reviewOriginalNativeRefund(_ operation:String,orderID:String,refundID:String,amountAtoms:String,beforeDispatch:()throws->Void = {})async throws->String{
        let check=try capture();guard let current=currentSession,let navigation=nativePayNavigation,NativeWire.matches(operation,"^npi_[a-f0-9]{48}$") else{throw ShopError.unavailable}
        try beforeDispatch();let id=try await navigation.reviewOriginalOrderRefund(orderID,originalOperation:operation,refundID:refundID,amountAtoms:amountAtoms,expected:current,selection:beforeDispatch);try check();try beforeDispatch();return id
    }
    func reviewOriginalNativeBroadcast(_ operation: String, orderID: String, kind: OriginalMainPayBroadcastKind, originalHash: String) async throws -> String {
        let check = try capture()
        guard let current = currentSession, let navigation = nativePayNavigation,
              NativeWire.matches(operation, "^npi_[a-f0-9]{48}$") else {
            throw ShopError.unavailable
        }
        let id = try await navigation.reviewOriginalOrderBroadcast(orderID, originalOperation: operation, kind: kind, originalHash: originalHash, expected: current)
        try check()
        return id
    }
    func reconcileOriginalNativeOperation(_ operation:String,orderID:String,nativeHash:String,beforeDispatch:()throws->Void = {})async throws{
        let check=try capture();guard let current=currentSession,let navigation=nativePayNavigation,NativeWire.matches(operation,"^npi_[a-f0-9]{48}$") else{throw ShopError.unavailable}
        try check();try beforeDispatch()
        try await navigation.reconcileOriginalOrderOperation(orderID,originalOperation:operation,nativeHash:nativeHash,expected:current,selection:beforeDispatch);try check();try beforeDispatch()
    }
    func invalidate(){revision+=1}
    func restoreNative()async throws{guard let authority else{throw ShopError.unavailable};try await authority.restore()}
    var nativeAccessLocked:Bool{authority==nil}
    private func openAuthorityForUserAction()throws->AppleNativeAuthority {
        if let authority{return authority}
        let opened=try authorityFactory();authority=opened
        if let bridge=opened as? AppleNativeSessionBridge{bridge.changed={[weak self] in self?.onSessionChanged?()}}
        return opened
    }
    func connectNative()async throws{
        // Cold restore stays locked. Only explicit sign-in may start OS UI.
        let authority=try openAuthorityForUserAction()
        try await authority.restore();if authority.current==nil{try await authority.connect()}
    }
    func resumeNativeReturnByUser(_ url:URL)async throws {
        // Resume the retained original callback, never create another connect request.
        let epoch=revision;let authority=try openAuthorityForUserAction();try await authority.handleReturn(url);guard revision==epoch else{throw ShopError.contextChanged}
    }
    func returnNative(_ url:URL)async throws{guard let authority else{throw ShopError.unavailable};try await authority.handleReturn(url)}
    func disconnectNative()throws{invalidate();try authority?.disconnect()}
    func capture(requireSession:Bool=true)throws->()throws->Void{
        let current=currentSession;if requireSession && current==nil{throw ShopError.signedOut};let at=revision
        return {guard at==self.revision,self.currentSession==current else{throw ShopError.contextChanged}}
    }
    private func transmit(_ path:String,method:String,body:Data?,beforeDispatch:(()throws->Void)?=nil)async throws->Data{
        guard base.scheme=="https",!path.hasPrefix("/"),let url=URL(string:path,relativeTo:base.appendingPathComponent("/"))?.absoluteURL,
              url.scheme==base.scheme,url.host==base.host,url.port==base.port,url.path.hasPrefix(base.path+"/"),url.user==nil,url.password==nil,url.fragment==nil else{throw ShopError.unavailable}
        let publicRead=method=="GET" && (url.path==base.path+"/products" || NativeWire.matches(path,"^products/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$"))
        let at=revision,active=currentSession
        if !publicRead && active==nil{throw ShopError.signedOut}
        let assertCurrent={guard at==self.revision,publicRead || self.currentSession==active else{throw ShopError.contextChanged}}
        let wire=method=="GET" ? Data():body ?? Data();guard wire.count<=1_048_576,let text=String(data:wire,encoding:.utf8) else{throw ShopError.security}
        var req=URLRequest(url:url);req.httpMethod=method;req.httpBody=method=="GET" ? nil:wire;req.timeoutInterval=12;req.setValue("application/json",forHTTPHeaderField:"Content-Type");req.setValue("application/json",forHTTPHeaderField:"Accept")
        if !publicRead {guard url.query==nil,url.path==base.path+"/"+path,let active,let authority else{throw ShopError.security};let proof=try await authority.proof(method:method,path:url.path,body:text,expected:active);try assertCurrent();guard proof["body"] as? String==text,let identity=proof["identityHeader"] as? String,let action=proof["actionHeader"] as? String,NativeWire.matches(identity,"^[A-Za-z0-9_-]{32,32768}$"),NativeWire.matches(action,"^[A-Za-z0-9_-]{32,32768}$") else{throw ShopError.security};req.setValue(identity,forHTTPHeaderField:"X-YNX-Product-Session-Proof-V2");req.setValue(action,forHTTPHeaderField:"X-YNX-Product-Session-Action-Proof-V2")}
        try assertCurrent();try beforeDispatch?();try assertCurrent()
        do {
            let (data, response) = try await session.data(for: req)
            try assertCurrent()
            guard let http = response as? HTTPURLResponse, data.count <= 1_048_576 else { throw ShopError.invalidResponse }
            if publicRead && !(200..<300).contains(http.statusCode) { throw ShopHTTPRefusal(status: http.statusCode) }
            if http.statusCode == 401 {
                try authority?.disconnect()
                onSessionChanged?()
                throw ShopError.signedOut
            }
            if method == "GET", path == "seller/stores" || path == "seller/orders" || path.hasPrefix("seller/orders/") {
                if http.statusCode == 403 { throw SellerReadRefusal.accessDenied }
                if http.statusCode == 503,
                   let refusal = try? JSONDecoder().decode(SellerReadErrorBody.self, from: data),
                   refusal.code == "SELLER_ORIGINAL_AUTHORITY_UNAVAILABLE" {
                    throw SellerReadRefusal.authorityUnavailable
                }
            }
            guard (200..<300).contains(http.statusCode) else { throw ShopError.invalidResponse }
            return data
        } catch {
            try assertCurrent()
            throw error
        }
    }
    func request<T:Decodable>(_ path:String,method:String="GET",body:Data?=nil)async throws->T{let data=try await transmit(path,method:method,body:body);return try JSONDecoder().decode(T.self,from:data)}
    // Resolve the whole original cart independently of the current catalog filter.
    // Public listing facts are preflight only; the Store still atomically freezes
    // current prices and reserves all rows under the original cart revision.
    func checkoutStore(_ items:[CartItem],current:()throws->Void)async throws->String {
        guard !items.isEmpty,items.count<=100,Set(items.map(\.id)).count==items.count else{throw ShopError.security}
        var resolved:[String:Product]=[:],store:String?
        for item in items {
            try current()
            guard NativeWire.matches(item.productID,"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$"),NativeWire.matches(item.variantID,"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$"),(1...20).contains(item.quantity) else{throw ShopError.security}
            let product:Product
            if let prior=resolved[item.productID]{product=prior}else{product=try await request("products/\(item.productID)");try current();resolved[item.productID]=product}
            let variants=product.variants.filter{$0.variantID==item.variantID}
            guard product.productID==item.productID,NativeWire.matches(product.storeID,"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$"),variants.count==1,let variant=variants.first,variant.priceYNXT>0,variant.reserved>=0,variant.inventory>=variant.reserved,variant.available>=item.quantity,store==nil || store==product.storeID else{throw ShopError.security}
            store=product.storeID
        }
        try current();guard let store else{throw ShopError.security};return store
    }
    func data(_ path:String,method:String="GET",body:Data?=nil)async throws->Data{try await transmit(path,method:method,body:body)}
    func raw(_ path:String,method:String="POST",json:[String:Any],beforeDispatch:(()throws->Void)?=nil)async throws->[String:Any]{let data=try await transmit(path,method:method,body:CanonicalJSON.data(json),beforeDispatch:beforeDispatch);guard let value=try JSONSerialization.jsonObject(with:data) as? [String:Any] else{throw ShopError.invalidResponse};return value}
    // Signed Shop action reads verified original Pay receipts; no funds dispatch.
    func confirmOriginalPayment(_ order:Order,beforeDispatch:(()throws->Void)?=nil)async throws {
        let check=try capture();guard let account=currentSession?.account else{throw ShopError.signedOut}
        try AppleBuyerReceipt.validate(order,account:account)
        if let operation=order.payIntentID,operation.hasPrefix("npi_") {
            guard NativeWire.matches(operation,"^npi_[a-f0-9]{48}$") else{throw ShopError.security}
        }
        _ = try await raw("orders/\(order.orderID)/confirm-payment",json:[:],beforeDispatch:beforeDispatch);try check()
        // The model refreshes the order independently rather than trusting this response.
    }
	func readOriginalNativeIntent(_ order:Order)async throws {
		let check=try capture();guard let account=currentSession?.account else{throw ShopError.signedOut}
		try AppleBuyerReceipt.validate(order,account:account)
		guard let operation=order.payIntentID,NativeWire.matches(operation,"^npi_[a-f0-9]{48}$") else{throw ShopError.security}
		let result=try await raw("orders/\(order.orderID)/native-pay-intent",method:"GET",json:[:]);try check()
		guard result["orderId"] as? String==order.orderID,result["originalOperation"] as? String==operation,
		      let query=result["queryOnly"] as? NSNumber,CFGetTypeID(query)==CFBooleanGetTypeID(),query.boolValue,
		      let funds=result["fundsVerified"] as? NSNumber,CFGetTypeID(funds)==CFBooleanGetTypeID(),!funds.boolValue,
		      let state=result["state"] as? String,["PREPARED","ISSUED"].contains(state),
		      let phase=result["phase"] as? String,NativeWire.matches(phase,"^[A-Za-z0-9._:-]{1,96}$") else{throw ShopError.security}
		// An observation never mutates the order or confirms funds. The model
		// refreshes the original order through its independent normal read path.
	}
}
