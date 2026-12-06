import Foundation
@MainActor final class SetupAuthority:AppleNativeAuthority {
    var current:ShopSession?
    var proofFails=false
    let account="ynx1"+String(repeating:"q",count:38)
    func restore()async throws{}
    func connect()async throws{current=ShopSession(account:account,token:String(repeating:"t",count:32),expiresAt:ISO8601DateFormatter().string(from:Date().addingTimeInterval(3600)),nativeGeneration:1)}
    func disconnect()throws{current=nil}
    func handleReturn(_ url:URL)async throws{throw ShopError.unavailable}
    func proof(method:String,path:String,body:String,expected:ShopSession)async throws->[String:Any]{guard !proofFails,current==expected else{throw ShopError.contextChanged};_ = try AppleNativeBusinessPolicy.scopes(method,path,profile:.seller);return ["body":body,"identityHeader":String(repeating:"i",count:43),"actionHeader":String(repeating:"a",count:43)]}
}
final class SetupHTTP:URLProtocol,@unchecked Sendable {
    @MainActor static var handler:((SetupHTTP)->Void)?
    override class func canInit(with request:URLRequest)->Bool{true}
    override class func canonicalRequest(for request:URLRequest)->URLRequest{request}
    override func startLoading(){Task{@MainActor in Self.handler?(self)}}
    override func stopLoading(){}
    func respond(_ body:Any)throws{client?.urlProtocol(self,didReceive:HTTPURLResponse(url:request.url!,statusCode:200,httpVersion:nil,headerFields:nil)!,cacheStoragePolicy:.notAllowed);client?.urlProtocol(self,didLoad:try JSONSerialization.data(withJSONObject:body));client?.urlProtocolDidFinishLoading(self)}
    func lost(){client?.urlProtocol(self,didFailWithError:URLError(.networkConnectionLost))}
    func body()throws->[String:Any]{var data=request.httpBody ?? Data();if data.isEmpty,let stream=request.httpBodyStream{stream.open();defer{stream.close()};var b=[UInt8](repeating:0,count:4096);while stream.hasBytesAvailable{let n=stream.read(&b,maxLength:b.count);guard n>=0 else{throw ShopError.security};if n==0{break};data.append(contentsOf:b.prefix(n))}};return try JSONSerialization.jsonObject(with:data) as! [String:Any]}
}
@main struct SellerSetupChecks {
    @MainActor static func main()async throws {
        var checks=0
        func check(_ yes:Bool,_ name:String)throws{guard yes else{throw NSError(domain:name,code:1)};checks+=1;print("PASS "+name)}
        func until(_ ready:()->Bool)async throws{for _ in 0..<200_000{if ready(){return};await Task.yield()};throw NSError(domain:"bounded setup flow",code:1)}
        let authority=SetupAuthority(),storeID="store_new_original",time="2026-11-07T00:00:00Z"
        var store:[String:Any]=[:],products:[[String:Any]]=[],invitations:[[String:Any]]=[],pending:[SetupHTTP]=[],writes=0,role="owner"
        var permissions=["seller.read","catalog.write","inventory.write","team.read"]
        SetupHTTP.handler={r in
            let path=r.request.url!.path
            if path == "/api/seller/products/read" && r.request.httpMethod == "POST"{try! r.respond(["StoreID":storeID,"QueryOnly":true,"products":products]);return}
            if r.request.httpMethod != "GET"{writes+=1;pending.append(r);return}
            switch path {
            case "/api/seller/stores":try! r.respond(["stores":store.isEmpty ? []:[store],"access":store.isEmpty ? [:]:[storeID:["role":role,"permissions":permissions]]])
            case "/api/seller/products":try! r.respond(["products":products])
            case "/api/seller/orders":try! r.respond(["orders":[]])
            case "/api/seller/stores/"+storeID+"/roles":try! r.respond(["roles":[authority.account:"owner"],"revocations":[],"invitations":invitations])
            case "/api/seller/audit":try! r.respond(["events":[]])
            case "/api/seller/settlements":try! r.respond(["settlements":[]])
            default:preconditionFailure(path)
            }
        }
        func take(_ path:String)async throws->SetupHTTP{try await until{!pending.isEmpty};let r=pending.removeFirst();try check(r.request.url?.path=="/api/"+path,"actual setup route "+path);return r}
        let config=URLSessionConfiguration.ephemeral;config.protocolClasses=[SetupHTTP.self]
        let api=APIClient(session:URLSession(configuration:config),authority:authority)
        var saved=["retained-Pay-UNKNOWN":Data("unchanged original invoice".utf8)]
        let sentinel=saved["retained-Pay-UNKNOWN"]
        let journal=SellerMutationJournal(read:{saved[$0]},write:{saved[$0]=$1})
        let model=ShopSellerModel(api:api,journal:journal,localDraftStore:SellerLocalDraftStore(read:{saved[$0]},write:{saved[$0]=$1}))
        model.connect();try await until{model.signedIn && !model.busy}
        try check(model.stores.isEmpty && model.selectedStoreID.isEmpty && writes==0,"empty authentic store projection does not synthesize a store or mutation")
        model.perform(.createStore(name:"My original store",description:"Owner supplied",policy:"Reviewed policy",trustURL:"",settlementAccount:authority.account))
        let create=try await take("seller/stores"),input=try create.body()
        let original=try journal.records(authority.account).values.first!
        try check(original.storeID.isEmpty && original.kind=="create-store" && original.phase=="unknown","new-store request has no fabricated pre-existing Store ID")
        store=["ID":storeID,"Owner":authority.account,"Name":"My original store","Description":"Owner supplied","Policy":"Reviewed policy","TrustURL":"","SettlementAccount":authority.account,"Status":"onboarding","CreatedAt":time,"UpdatedAt":time]
        create.lost();try await until{!model.busy};try check(model.stores.isEmpty && model.pendingOriginalCount==1,"lost new-store acknowledgement remains UNKNOWN without a fake store in UI")
        model.recoverOriginals();let read=try await take("seller/mutations/lookup");let query=try read.body()
        try check(query["OriginalBody"] as? String==String(data:original.body,encoding:.utf8) && query["IdempotencyKey"]==nil,"creation recovery queries only exact retained original body")
        var foreignStore=store;foreignStore["Owner"]="ynx1"+String(repeating:"p",count:38)
        try read.respond(["Actor":authority.account,"Method":"POST","Path":"/seller/stores","IdempotencyKey":input["IdempotencyKey"]!,"Result":foreignStore]);try await until{!model.busy}
        try check(try journal.records(authority.account)[original.key]?.phase=="unknown" && model.stores.isEmpty,"foreign owner cannot acknowledge the original store creation")
        store["Name"]="Later store name";model.recoverOriginals();let originalRead=try await take("seller/mutations/lookup")
        try originalRead.respond(["Actor":authority.account,"Method":"POST","Path":"/seller/stores","IdempotencyKey":input["IdempotencyKey"]!,"Result":store]);try await until{!model.busy && model.stores.count==1}
        try check(model.selectedStoreID==storeID && model.stores[0].Name=="Later store name" && model.pendingOriginalCount==0,"original creation read accepts the same owner's later store name")
        let beforeActivation=writes
        model.perform(.activateStore(expectedUpdatedAt:time,expectedPolicy:"Different unreviewed policy",expectedSettlementAccount:authority.account));try await until{!model.busy};try check(writes==beforeActivation,"changed activation terms are refused before durable preparation or HTTP")
        authority.proofFails=true;model.perform(.activateStore(expectedUpdatedAt:time,expectedPolicy:"Reviewed policy",expectedSettlementAccount:authority.account));try await until{!model.busy}
        let preparedActivation=try journal.records(authority.account).values.first(where:{$0.kind=="activate-store" && $0.phase=="prepared"})!
        authority.proofFails=false;store["Policy"]="Changed policy";model.refresh();try await until{!model.busy}
        model.retryPreparedOriginals();try await until{!model.busy}
        try check(writes==beforeActivation && (try journal.records(authority.account)[preparedActivation.key])==preparedActivation,"changed activation terms keep original request unsent")
        store["Policy"]="Reviewed policy";role="viewer";model.refresh();try await until{!model.busy}
        model.retryPreparedOriginals();try await until{!model.busy}
        try check(writes==beforeActivation && (try journal.records(authority.account)[preparedActivation.key])==preparedActivation,"lost owner role keeps activation unsent")
        role="owner";model.refresh();try await until{!model.busy};model.retryPreparedOriginals();let activate=try await take("seller/stores/"+storeID+"/native-activate");let activationBody=try activate.body()
        try check(try CanonicalJSON.data(activationBody)==preparedActivation.body,"restored activation sends the same original body and key")
        try check(activationBody["ExpectedPolicy"] as? String=="Reviewed policy" && activationBody["ExpectedSettlementAccount"] as? String==authority.account,"activation freezes the actual reviewed policy and payout as well as its timestamp")
        store["Status"]="active";try activate.respond(["Store":store,"OriginalApplied":true,"QueryOnly":false]);try await until{!model.busy}
        try check(model.stores[0].Status=="active","activation is reflected only after actual confirmation and fresh read")
        let draft=SellerListingDraft(productID:"",expectedRevision:"0",title:"Unpublished original",description:"",category:"",variants:[SellerVariantDraft(Name:"Own SKU",SKU:"own-sku",PriceYNXT:String(Int64.max),Inventory:"0")])
        let beforeCreate=writes;authority.proofFails=true;model.perform(.createProduct(draft));try await until{!model.busy}
        let preparedProduct=try journal.records(authority.account).values.first(where:{$0.kind=="create-product" && $0.phase=="prepared"})!
        authority.proofFails=false;permissions.removeAll{$0=="catalog.write"};model.refresh();try await until{!model.busy};model.retryPreparedOriginals();try await until{!model.busy}
        try check(writes==beforeCreate && (try journal.records(authority.account)[preparedProduct.key])==preparedProduct,"revoked catalog permission preserves the original product creation unsent")
        permissions.append("catalog.write");model.refresh();try await until{!model.busy};model.retryPreparedOriginals();let productRequest=try await take("seller/products"),productBody=try productRequest.body();let variant=(productBody["Variants"] as! [[String:Any]])[0]
        try check(try CanonicalJSON.data(productBody)==preparedProduct.body,"restored creation sends the exact original body and key")
        try check((variant["PriceYNXT"] as? NSNumber)?.int64Value==Int64.max,"new unpublished product freezes every price digit without floating point rounding")
        let product:[String:Any]=["ID":"product_original","StoreID":storeID,"Title":"Unpublished original","Description":"","Category":"","Published":false,"Revision":1,"Media":[],"Variants":[["ID":"variant_original","Name":"Own SKU","SKU":"own-sku","PriceYNXT":Int64.max,"Inventory":0,"Reserved":0]]]
        var wrong=product;var wrongVariants=wrong["Variants"] as! [[String:Any]];wrongVariants[0]["PriceYNXT"]=99;wrong["Variants"]=wrongVariants
        try productRequest.respond(wrong);try await until{!model.busy};try check(try journal.records(authority.account)[preparedProduct.key]?.phase=="unknown" && model.products.isEmpty,"wrong creation receipt retains the original UNKNOWN")
        model.recoverOriginals();let productLookup=try await take("seller/mutations/lookup");var later=product;later["Title"]="Later product edit";later["Revision"]=2;later["Published"]=true;products=[later]
        try productLookup.respond(["Actor":authority.account,"Method":"POST","Path":preparedProduct.path,"IdempotencyKey":preparedProduct.key,"Result":later]);try await until{!model.busy && model.products.count==1}
        try check(try journal.records(authority.account)[preparedProduct.key]?.phase=="confirmed" && model.products[0].Title=="Later product edit","original creation lookup accepts a later edited product")
        let secondDraft=SellerListingDraft(productID:"",expectedRevision:"0",title:"Second draft",description:"",category:"",variants:[SellerVariantDraft(Name:"Second SKU",SKU:"second-sku",PriceYNXT:"42",Inventory:"0")])
        model.perform(.createProduct(secondDraft));let secondRequest=try await take("seller/products");let secondOriginal=try journal.records(authority.account).values.first(where:{$0.kind=="create-product" && $0.phase=="unknown"})!
        let second:[String:Any]=["ID":"product_second","StoreID":storeID,"Title":"Second draft","Description":"","Category":"","Published":false,"Revision":1,"Media":[],"Variants":[["ID":"variant_second","Name":"Second SKU","SKU":"second-sku","PriceYNXT":42,"Inventory":0,"Reserved":0]]]
        products=[later,second];try secondRequest.respond(second);try await until{!model.busy && model.products.count==2};try check(try journal.records(authority.account)[secondOriginal.key]?.phase=="confirmed" && !model.products[1].Published,"matching creation receipt confirms the unpublished draft")
        let target="ynx1"+String(repeating:"p",count:38)
        let beforeInvite=writes;authority.proofFails=true;model.perform(.invite(account:target,role:"support",ttlSeconds:"900"));try await until{!model.busy}
        let preparedInvite=try journal.records(authority.account).values.first(where:{$0.kind=="invite" && $0.phase=="prepared"})!
        authority.proofFails=false;role="viewer";model.refresh();try await until{!model.busy};model.retryPreparedOriginals();try await until{!model.busy}
        try check(writes==beforeInvite && (try journal.records(authority.account)[preparedInvite.key])==preparedInvite,"lost owner role preserves the original invitation unsent")
        role="owner";model.refresh();try await until{!model.busy};model.retryPreparedOriginals();let invitation=try await take("seller/stores/"+storeID+"/native-invitations")
        try check(try CanonicalJSON.data(invitation.body())==preparedInvite.body,"restored owner sends the exact original invitation and key")
        let row:[String:Any]=["ID":"invitation_original","StoreID":storeID,"Account":target,"Role":"support","CreatedBy":authority.account,"Status":"pending","Reason":"","CreatedAt":time,"ExpiresAt":"2099-01-01T00:00:00Z","UpdatedAt":time,"AcceptedAt":"0001-01-01T00:00:00Z","CancelledAt":"0001-01-01T00:00:00Z"]
        invitations=[row];try invitation.respond(["Invitation":row,"OriginalApplied":true,"QueryOnly":false]);try await until{!model.busy && model.invitations.count==1}
        try check(model.invitations[0].Status=="pending" && !model.members.contains(where:{$0.Account==target}),"pending invitation grants no role or approved Wallet session")
        let pendingInvitation=model.invitations[0]
        model.perform(.invitationDecision(pendingInvitation,accept:true,reason:""));try check(pending.isEmpty,"store owner cannot accept an invitation addressed to a different account")
        let beforeCancel=writes;authority.proofFails=true;model.perform(.invitationDecision(pendingInvitation,accept:false,reason:"Not needed anymore"));try await until{!model.busy}
        let preparedCancel=try journal.records(authority.account).values.first(where:{$0.kind=="cancel-invitation" && $0.phase=="prepared"})!
        authority.proofFails=false;var changedRow=row;changedRow["Role"]="viewer";invitations=[changedRow];model.refresh();try await until{!model.busy}
        model.retryPreparedOriginals();try await until{!model.busy}
        try check(writes==beforeCancel && (try journal.records(authority.account)[preparedCancel.key])==preparedCancel,"changed invitation role blocks original cancellation")
        invitations=[row];role="viewer";model.refresh();try await until{!model.busy};model.retryPreparedOriginals();try await until{!model.busy}
        try check(writes==beforeCancel && (try journal.records(authority.account)[preparedCancel.key])==preparedCancel,"lost owner role blocks original cancellation")
        role="owner";model.refresh();try await until{!model.busy};model.retryPreparedOriginals();let cancel=try await take("seller/stores/"+storeID+"/invitations/"+pendingInvitation.ID+"/native-cancel"),cancelBody=try cancel.body()
        try check(try CanonicalJSON.data(cancelBody)==preparedCancel.body,"restored cancellation sends the original body and key")
        try check(cancelBody["ExpectedAccount"] as? String==target && cancelBody["ExpectedRole"] as? String=="support" && cancelBody["ExpectedUpdatedAt"] as? String==time,"owner cancellation freezes the actual reviewed invitation")
        var cancelled=row;cancelled["Status"]="cancelled";cancelled["Reason"]="Not needed anymore";cancelled["CancelledAt"]=time;invitations=[cancelled]
        try cancel.respond(["Invitation":cancelled,"OriginalApplied":true,"QueryOnly":false]);try await until{!model.busy}
        try check(model.invitations[0].Status=="cancelled" && !model.members.contains(where:{$0.Account==target}),"confirmed cancellation grants no membership")

        let profile=model.stores[0],charges=SellerNativeCharges(Genesis:String(repeating:"ab",count:32),NativeChainID:"6423",AssetID:"YNXT",UnitVersion:"1",ShippingAtoms:"0",TaxAtoms:"0")
        model.perform(.updateStore(profile,name:profile.Name,description:profile.Description,policy:profile.Policy,trustURL:profile.TrustURL,settlementAccount:profile.SettlementAccount,nativeCharges:charges))
        let nativeProfile=try await take("seller/stores/"+storeID+"/native-profile"),profileBody=try nativeProfile.body(),profileUpdate=profileBody["Update"] as! [String:Any],chargeData=profileUpdate["NativeCharges"] as! [String:Any]
        try check(chargeData["ShippingAtoms"] as? String=="0" && chargeData["TaxAtoms"] as? String=="0" && chargeData["Genesis"] as? String==String(repeating:"ab",count:32),"profile sends only explicit native charge strings on original owner mutation")
        store["NativeCharges"]=chargeData;store["NativeChargesApprovalRef"]="shop.charges/"+storeID+"/"+String(repeating:"a",count:64)
        try nativeProfile.respond(["Store":store,"Applied":profileUpdate,"OriginalApplied":true,"QueryOnly":false]);try await until{!model.busy}
        try check(model.stores[0].NativeCharges?.ShippingAtoms=="0" && model.stores[0].NativeChargesApprovalRef != nil,"matching normal profile receipt adopts native charge data and actual reference")
        products[0]["Media"]=[["URL":"https://media.example/original.jpg","AltText":"Original","Kind":"image"]];model.refresh();try await until{!model.busy}
        var nativeDraft=model.draft(for:model.products[0]);nativeDraft.variants[0].nativePrice=SellerNativePriceDraft(genesis:String(repeating:"ab",count:32),nativeChainID:"6423",amountAtoms:String(UInt64.max))
        model.perform(.publish(nativeDraft));let nativeListing=try await take("seller/products/product_original/native-listing"),nativeBody=try nativeListing.body(),nativeVariants=nativeBody["Variants"] as! [[String:Any]],nativeData=nativeVariants[0]["NativePrice"] as! [String:Any]
        try check(nativeData["AmountAtoms"] as? String==String(UInt64.max) && nativeVariants[0]["PriceYNXT"] as? String==String(Int64.max),"same authenticated listing keeps UInt64 native atoms separate from exact legacy Int64 price")
        products[0]["Revision"]=3;products[0]["Published"]=true;var liveVariants=products[0]["Variants"] as! [[String:Any]];liveVariants[0]["NativePrice"]=nativeData;products[0]["Variants"]=liveVariants
        var acceptedVariant=nativeVariants[0];acceptedVariant["Reserved"]="0";acceptedVariant.removeValue(forKey:"ClearNativePrice")
        try nativeListing.respond(["OriginalApplied":true,"QueryOnly":false,"Product":["ID":"product_original","StoreID":storeID,"Title":nativeDraft.title,"Description":nativeBody["Description"]!,"Category":nativeBody["Category"]!,"Media":nativeBody["Media"]!,"Revision":"3","Published":true,"Variants":[acceptedVariant]]]);try await until{!model.busy}
        try check(model.products[0].Variants[0].NativePrice?.AmountAtoms==String(UInt64.max),"fresh normal product read retains configured native price without conversion")
        let beforeNativeInvalid=writes
        var invalid=model.draft(for:model.products[0]);invalid.variants[0].nativePrice?.amountAtoms="01";model.perform(.publish(invalid))
        try check(writes==beforeNativeInvalid && pending.isEmpty,"noncanonical native amount is refused before durable mutation and HTTP")
        let secondStoreDraft=("Second store","Second description","Second policy")
        model.perform(.createStore(name:secondStoreDraft.0,description:secondStoreDraft.1,policy:secondStoreDraft.2,trustURL:"",settlementAccount:authority.account));let secondStoreRequest=try await take("seller/stores")
        let secondStoreOriginal=try journal.records(authority.account).values.first(where:{$0.kind=="create-store" && $0.phase=="unknown"})!
        let secondStore:[String:Any]=["ID":"store_second","Owner":authority.account,"Name":secondStoreDraft.0,"Description":secondStoreDraft.1,"Policy":secondStoreDraft.2,"TrustURL":"","SettlementAccount":authority.account,"Status":"onboarding","CreatedAt":time,"UpdatedAt":time]
        var mismatchedStore=secondStore;mismatchedStore["Description"]="Different description"
        try secondStoreRequest.respond(mismatchedStore);try await until{!model.busy};try check(try journal.records(authority.account)[secondStoreOriginal.key]?.phase=="unknown","mismatched initial store details preserve original UNKNOWN")
        model.recoverOriginals();let secondStoreLookup=try await take("seller/mutations/lookup");try secondStoreLookup.respond(["Actor":authority.account,"Method":"POST","Path":secondStoreOriginal.path,"IdempotencyKey":secondStoreOriginal.key,"Result":secondStore]);try await until{!model.busy}
        try check(try journal.records(authority.account)[secondStoreOriginal.key]?.phase=="confirmed","same owner original store can be recovered after mismatch")
        model.perform(.createStore(name:"Third store",description:"Description",policy:"Policy",trustURL:"",settlementAccount:authority.account));let thirdStoreRequest=try await take("seller/stores")
        let thirdOriginal=try journal.records(authority.account).values.first(where:{$0.kind=="create-store" && $0.phase=="unknown"})!
        let third:[String:Any]=["ID":"store_third","Owner":authority.account,"Name":"Third store","Description":"Description","Policy":"Policy","TrustURL":"","SettlementAccount":authority.account,"Status":"onboarding","CreatedAt":time,"UpdatedAt":time]
        try thirdStoreRequest.respond(third);try await until{!model.busy};try check(try journal.records(authority.account)[thirdOriginal.key]?.phase=="confirmed","matching initial store creation confirms original")
        try check(saved["retained-Pay-UNKNOWN"]==sentinel && pending.isEmpty,"setup creates no payment and preserves unrelated original invoice UNKNOWN")
        print("Actual Seller setup checks PASS \(checks); controlled fixture only, no real account, Store, provider or funds")
    }
}
