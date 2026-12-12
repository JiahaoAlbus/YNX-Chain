package com.ynxweb4.shop;

import android.app.*;
import android.content.*;
import android.graphics.Color;
import android.net.*;
import android.os.Bundle;
import android.provider.Settings;
import android.view.*;
import android.view.accessibility.AccessibilityManager;
import android.widget.*;

import org.json.*;

import java.io.OutputStream;
import java.text.NumberFormat;
import java.time.*;
import java.time.format.*;
import java.util.*;

public final class MainActivity extends Activity {
    private static final int BLUE=Color.rgb(0,47,167),INK=Color.rgb(7,20,51),LINE=Color.rgb(220,227,242);
    private SecureStore secure; private ApiClient api; private OfflineMutationQueue queue; private WalletAuth wallet; private ImageLoader images;
    private LinearLayout content; private TextView status,cartBadge; private JSONArray products=new JSONArray(),cart=new JSONArray();
    private EditText recipient,address,city,country; private String loadedCartKey="",loadedCartText="";
    private final PrivacyExport privacyExport=new PrivacyExport();
    private final android.os.Handler sessionClock=new android.os.Handler(android.os.Looper.getMainLooper());
    private final Set<AlertDialog> privateDialogs=new HashSet<>();
    private AlertDialog orderActionDialog;
    private void cancelOrderAction(){if(orderActionDialog!=null)orderActionDialog.dismiss();}
    private final AIPresentation aiPresentation=new AIPresentation();
    private AlertDialog aiDialog;
    private void clearAI(){aiPresentation.clear();if(aiDialog!=null){aiDialog.dismiss();aiDialog=null;}}
    private Object cartWork,paymentReadbackWork;private volatile Object catalogWork,payHandoffWork;private volatile long payPresentationRevision;private AlertDialog invoiceDialog;private volatile long viewRevision;
    private interface CartTask {void run(NativeCart.Sender sender,ProductSession session,long generation)throws Exception;}
    private NativeCart.Sender cartSender(){return new NativeCart.Sender(){public ProductSession session()throws Exception{return api.session();}public JSONObject request(String method,String path,JSONObject body,ProductSession expected,long generation)throws Exception{return api.requestForSession(method,path,body,expected,generation);}};}
    private void runCartTask(CartTask task,Runnable success){
        if(cartWork!=null)return;final ProductSession expected;final long generation;final Object work=new Object();
        try{expected=api.session();if(expected==null){signIn();return;}generation=PrivacyLifecycle.requireWritable(secure,expected.account);}catch(Exception error){status.setText(message(error));return;}
        cartWork=work;status.setText(getString(R.string.cart_sync_working));
        new Thread(()->{Exception failure=null;try{task.run(cartSender(),expected,generation);}catch(Exception error){failure=error;}final Exception error=failure;
            runOnUiThread(()->{if(cartWork!=work)return;cartWork=null;if(!isCurrent(expected,generation))return;restoreCart();if(error instanceof NativeCart.Conflict){NativeCart.Conflict conflict=(NativeCart.Conflict)error;showDialog(new AlertDialog.Builder(this).setTitle(getString(R.string.cart_sync_conflict)).setMessage(getString(R.string.cart_sync_review)).setNegativeButton(getString(R.string.cancel),null).setNeutralButton(getString(R.string.cart_use_remote),(d,w)->runCartTask((sender,session,epoch)->NativeCart.resolve(secure,sender,session,epoch,conflict,true),this::showCart)).setPositiveButton(getString(R.string.cart_use_local),(d,w)->runCartTask((sender,session,epoch)->NativeCart.resolve(secure,sender,session,epoch,conflict,false),this::showCart)).create());return;}if(error!=null){status.setText(getString(R.string.cart_sync_unconfirmed)+" "+cartError(error));return;}success.run();});
        },"shop-cart-sync").start();
    }
    private OriginalOrderLink pendingAfterOrderSignIn;private long pendingAfterOrderView;private boolean pendingOrderSignInDispatched;
    private OriginalOrderLink pendingOriginalOrderLink;private long pendingOriginalOrderView;
    private OriginalOrderLink.Read originalOrderRead;
    private void retireOriginalOrderRead(){if(originalOrderRead!=null)originalOrderRead.retire();originalOrderRead=null;}
    private ProductSession presentationSession;
    private long presentationPrivacyGeneration=-1;
    private String presentationPrivacyPhase="";
    private void showDialog(AlertDialog dialog){showDialog(dialog,()->{});}
    private void showDialog(AlertDialog dialog,Runnable dismissed){privateDialogs.add(dialog);dialog.setOnDismissListener(d->{privateDialogs.remove(dialog);dismissed.run();});dialog.show();}
    private void cancelPayPresentation(){payPresentationRevision++;payHandoffWork=null;if(invoiceDialog!=null){invoiceDialog.dismiss();invoiceDialog=null;}}
    private void clearPrivatePresentation(){retireOriginalOrderRead();cartWork=null;cancelPayPresentation();paymentReadbackWork=null;viewRevision++;clearAI();for(AlertDialog dialog:new ArrayList<>(privateDialogs))dialog.dismiss();privacyExport.clear();recipient=null;address=null;city=null;country=null;restoreCart();}
    private void reconcileSession(){
        sessionClock.removeCallbacksAndMessages(null);
        ProductSession current=null;try{current=api.session();}catch(Exception ignored){}
        boolean continueOrderLink=pendingOrderSignInDispatched&&pendingAfterOrderSignIn!=null&&pendingAfterOrderView==viewRevision;
        boolean changed=presentationSession==null?current!=null:!presentationSession.same(current);
        long generation=-1;String phase="";
        if(current!=null)try{JSONObject state=api.privacy().snapshot(current.account);generation=state.optLong("generation");phase=state.optString("phase");}catch(Exception error){status.setText(getString(R.string.security_error));}
        boolean privacyChanged=current!=null&&(generation!=presentationPrivacyGeneration||!phase.equals(presentationPrivacyPhase));
        presentationSession=current;
        presentationPrivacyGeneration=generation;presentationPrivacyPhase=phase;
        if(changed){boolean restoreLink=wallet.restoring()&&pendingOriginalOrderLink!=null&&pendingOriginalOrderView==viewRevision;clearPrivatePresentation();showCatalog();if(restoreLink)pendingOriginalOrderView=viewRevision;if(current!=null)resumePaymentReadback();}
        else if(privacyChanged){clearPrivatePresentation();showAccount();}
        if(changed&&current!=null&&pendingAfterOrderSignIn!=null){OriginalOrderLink pending=pendingAfterOrderSignIn;pendingAfterOrderSignIn=null;pendingOrderSignInDispatched=false;if(continueOrderLink)openOriginalOrderLink(pending);}
        if(current!=null)sessionClock.postDelayed(this::reconcileSession,Math.max(1,Math.min(1000,Duration.between(Instant.now(),current.expiresAt).toMillis()+1)));
    }
    @Override protected void onResume(){super.onResume();if(api!=null){reconcileSession();resumePaymentReadback();resumeNativeInvoiceReferences();}}
    @Override protected void onPause(){if(!pendingOrderSignInDispatched)pendingAfterOrderSignIn=null;pendingOriginalOrderLink=null;retireOriginalOrderRead();cancelOrderAction();cancelPayPresentation();paymentReadbackWork=null;clearAI();sessionClock.removeCallbacksAndMessages(null);super.onPause();}

    @Override protected void attachBaseContext(Context base){super.attachBaseContext(LocaleController.apply(base));}
    @Override public void onCreate(Bundle state){super.onCreate(state);secure=SecureStore.open(this);api=new ApiClient(secure);api.onSessionRejected(this::reconcileSession);queue=new OfflineMutationQueue(secure);wallet=new WalletAuth(this,secure,api);images=new ImageLoader();build();restoreCart();try{presentationSession=api.session();if(presentationSession!=null){JSONObject privacy=api.privacy().snapshot(presentationSession.account);if(PrivacyLifecycle.ACTIVE.equals(privacy.optString("phase"))){presentationPrivacyGeneration=privacy.optLong("generation");presentationPrivacyPhase=PrivacyLifecycle.ACTIVE;}}}catch(Exception ignored){}showCatalog();wallet.onRestored(()->{OriginalOrderLink pending=pendingOriginalOrderLink;pendingOriginalOrderLink=null;if(pending!=null&&pendingOriginalOrderView==viewRevision)openOriginalOrderLink(pending);});handleIntent(getIntent());}
    @Override protected void onNewIntent(Intent intent){super.onNewIntent(intent);setIntent(intent);handleIntent(intent);}
    @Override protected void onActivityResult(int requestCode,int resultCode,Intent data){
        super.onActivityResult(requestCode,resultCode,data);if(!privacyExport.matches(requestCode))return;
        if(resultCode!=RESULT_OK||data==null||data.getData()==null){privacyExport.cancel(requestCode);return;}
        try{
            String payload=privacyExport.consume(requestCode,api.session());
            if(payload.isEmpty()){status.setText(getString(R.string.privacy_export_unavailable));return;}
            try(OutputStream out=getContentResolver().openOutputStream(data.getData())){
                if(out==null)throw new IllegalStateException("export destination unavailable");
                out.write(payload.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            }
            status.setText(getString(R.string.privacy_export_ready));
        }catch(Exception error){privacyExport.cancel(requestCode);status.setText(getString(R.string.privacy_export_unavailable));}
    }
    @Override protected void onDestroy(){clearAI();privacyExport.clear();sessionClock.removeCallbacksAndMessages(null);for(AlertDialog dialog:new ArrayList<>(privateDialogs))dialog.dismiss();wallet.close();api.close();images.close();super.onDestroy();}

    private void build(){
        LinearLayout root=column();root.setBackgroundColor(Color.WHITE);
        root.setOnApplyWindowInsetsListener((view,insets)->{
            view.setPadding(insets.getSystemWindowInsetLeft(),insets.getSystemWindowInsetTop(),insets.getSystemWindowInsetRight(),insets.getSystemWindowInsetBottom());
            return insets;
        });
        LinearLayout header=row();header.setPadding(dp(18),dp(16),dp(18),dp(10));
        boolean compactBrandHeader=getResources().getConfiguration().screenWidthDp<480;
        if(compactBrandHeader)header.setOrientation(LinearLayout.VERTICAL);
        LinearLayout brand=row();brand.setMinimumHeight(dp(48));
        ImageView logo=new ImageView(this);logo.setImageResource(R.drawable.ynx_logo);logo.setAdjustViewBounds(true);logo.setScaleType(ImageView.ScaleType.CENTER_INSIDE);logo.setContentDescription(getString(R.string.ynx_logo));
        brand.addView(logo,new LinearLayout.LayoutParams(dp(46),dp(24)));
        TextView brandName=text(getString(R.string.shop_name),16,true);brandName.setTextColor(INK);brandName.setPadding(dp(8),0,0,0);brand.addView(brandName);
        header.addView(brand,new LinearLayout.LayoutParams(compactBrandHeader?LinearLayout.LayoutParams.MATCH_PARENT:0,LinearLayout.LayoutParams.WRAP_CONTENT,compactBrandHeader?0:1));
        Button walletButton=button(getString(R.string.wallet_sign_in));walletButton.setContentDescription(getString(R.string.wallet_sign_in));walletButton.setOnClickListener(v->signIn());header.addView(walletButton);
        Button services=button(getString(R.string.commerce_services));services.setOnClickListener(v->{PopupMenu menu=new PopupMenu(this,services);menu.getMenu().add(0,1,0,R.string.nav_catalog);menu.getMenu().add(0,2,1,R.string.seller_console);menu.getMenu().add(0,3,2,R.string.merchant_invoices);menu.setOnMenuItemClickListener(item->{if(item.getItemId()==1)showCatalog();else openCommerceService(item.getItemId()==2?"https://shop.ynxweb4.com/seller/":"https://pay.ynxweb4.com/merchant/");return true;});menu.show();});header.addView(services);
        root.addView(header);
        status=text(getString(R.string.loading),13,false);status.setContentDescription(getString(R.string.accessibility_status));status.setPadding(dp(18),dp(8),dp(18),dp(8));status.setTextColor(Color.DKGRAY);root.addView(status);
        HorizontalScrollView navigation=new HorizontalScrollView(this);navigation.setHorizontalScrollBarEnabled(false);LinearLayout tabs=row();
        tabs.addView(nav(getString(R.string.nav_catalog),v->showCatalog()));tabs.addView(nav(getString(R.string.nav_cart),v->showCart()));
        Button orders=nav(getString(R.string.nav_orders),v->showOrders());tabs.addView(orders);tabs.addView(nav(getString(R.string.nav_account),v->showAccount()));
        cartBadge=text("0",12,true);cartBadge.setTextColor(BLUE);tabs.addView(cartBadge,new LinearLayout.LayoutParams(dp(36),dp(48)));navigation.addView(tabs);root.addView(navigation);
        ScrollView scroll=new ScrollView(this);content=column();content.setPadding(dp(18),dp(14),dp(18),dp(80));scroll.addView(content);root.addView(scroll,new LinearLayout.LayoutParams(-1,0,1));
        setContentView(root);
    }

    private void openCommerceService(String url){cancelPayPresentation();clearAI();try{startActivity(new Intent(Intent.ACTION_VIEW,Uri.parse(url)));}catch(ActivityNotFoundException error){status.setText(getString(R.string.unavailable));}}

    private void showCatalog(){cancelOrderAction();viewRevision++;paymentReadbackWork=null;cancelPayPresentation();clearAI();
        content.removeAllViews();TextView heading=text(getString(R.string.nav_catalog),24,true);content.addView(heading);
        TextView boundary=text(getString(R.string.payment_boundary),14,false);boundary.setTextColor(BLUE);boundary.setPadding(0,dp(8),0,dp(14));content.addView(boundary);
        LinearLayout search=row();EditText query=input(getString(R.string.search_hint));search.addView(query,new LinearLayout.LayoutParams(0,dp(52),1));Button run=primary(getString(R.string.search));search.addView(run);content.addView(search);
        Button ai=button(getString(R.string.ai_compare));ai.setOnClickListener(v->runAI("search_comparison","public_catalog","Current public catalog query: "+query.getText(),12));content.addView(ai);
        LinearLayout results=column();content.addView(results);run.setOnClickListener(v->loadCatalog(query.getText().toString(),results));loadCatalog("",results);
    }

    private void loadCatalog(String query,LinearLayout results){
        final long view=viewRevision;
        final Object work=new Object();
        catalogWork=work;
        status.setText(getString(R.string.loading));results.removeAllViews();
        String path="/products"+(query.isBlank()?"":"?q="+Uri.encode(query));
        api.request("GET",path,null,()->view==viewRevision && catalogWork==work,(value,error)->runOnUiThread(()->{
            if(view!=viewRevision || catalogWork!=work)return;
            if(error!=null){status.setText(isOnline()?message(error):getString(R.string.offline));Button retry=button(getString(R.string.retry));retry.setOnClickListener(v->loadCatalog(query,results));results.addView(retry);return;}
            products=value.optJSONArray("products");if(products==null)products=new JSONArray();status.setText(products.length()==0?getString(R.string.empty_catalog):getResources().getQuantityString(R.plurals.catalog_count,products.length(),products.length()));
            for(int i=0;i<products.length();i++)try{results.addView(productCard(products.getJSONObject(i)));}catch(Exception e){status.setText(getString(R.string.security_error));}
        }));
    }

    private View productCard(JSONObject product)throws Exception{return productCard(product,true);}
    private View productCard(JSONObject product,boolean showDetails)throws Exception{
        LinearLayout card=column();card.setPadding(dp(16),dp(16),dp(16),dp(16));card.setBackground(border());
        JSONArray media=product.optJSONArray("Media");
        if(media!=null&&media.length()>0){JSONObject asset=media.optJSONObject(0);if(asset!=null){ImageView image=new ImageView(this);image.setScaleType(ImageView.ScaleType.CENTER_CROP);image.setBackgroundColor(Color.rgb(244,246,250));image.setContentDescription(asset.optString("AltText",product.getString("Title")));card.addView(image,new LinearLayout.LayoutParams(-1,dp(190)));images.load(asset.optString("URL"),image);}}
        card.addView(text(product.getString("Title"),20,true));card.addView(text(product.optString("Description"),14,false));
        JSONArray variants=product.getJSONArray("Variants");Spinner picker=new Spinner(this);List<String> labels=new ArrayList<>();List<JSONObject> available=new ArrayList<>();
        for(int j=0;j<variants.length();j++){JSONObject v=variants.getJSONObject(j);long left=v.getLong("Inventory")-v.getLong("Reserved");if(left>=0){labels.add(v.getString("Name")+" · "+formatYNXT(v.getLong("PriceYNXT"))+" · "+left+" "+getString(R.string.inventory));available.add(v);}}
        picker.setAdapter(new ArrayAdapter<>(this,android.R.layout.simple_spinner_dropdown_item,labels));picker.setContentDescription(product.getString("Title")+" "+getString(R.string.inventory));card.addView(picker);
        Button add=primary(getString(R.string.add_cart));
        Runnable refreshAvailability=()->{int position=picker.getSelectedItemPosition();add.setEnabled(position>=0&&position<available.size()&&canAddVariant(available.get(position)));};
        picker.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener(){public void onItemSelected(AdapterView<?> parent,View view,int position,long id){refreshAvailability.run();}public void onNothingSelected(AdapterView<?> parent){add.setEnabled(false);}});
        refreshAvailability.run();add.setOnClickListener(v->{try{JSONObject variant=available.get(picker.getSelectedItemPosition());addCart(product,variant);}catch(Exception error){status.setText(message(error));}});card.addView(add);
        if(showDetails){Button details=button(getString(R.string.product_details));details.setOnClickListener(v->showProductDetails(product.optString("ID")));card.addView(details);}
        LinearLayout.LayoutParams params=new LinearLayout.LayoutParams(-1,-2);params.setMargins(0,dp(10),0,dp(10));card.setLayoutParams(params);return card;
    }

    private void showProductDetails(String id){
        if(!id.matches("[A-Za-z0-9][A-Za-z0-9._:-]{0,127}")){status.setText(getString(R.string.security_error));return;}
        cancelOrderAction();viewRevision++;paymentReadbackWork=null;cancelPayPresentation();clearAI();
        final long view=viewRevision;final Object work=new Object();catalogWork=work;
        content.removeAllViews();content.addView(text(getString(R.string.product_details),24,true));content.addView(action(getString(R.string.nav_catalog),this::showCatalog));
        LinearLayout details=column();content.addView(details);status.setText(getString(R.string.loading));
        api.request("GET","/products/"+id,null,()->view==viewRevision && catalogWork==work,(value,error)->runOnUiThread(()->{
            if(view!=viewRevision || catalogWork!=work)return;
            if(error!=null){status.setText(message(error));return;}
            try{if(value==null||!id.equals(value.getString("ID")))throw new SecurityException("Original product changed");details.addView(productCard(value,false));status.setText("");}
            catch(Exception invalid){details.removeAllViews();status.setText(getString(R.string.security_error));}
        }));
    }

    private JSONArray addedCart(JSONArray source,JSONObject product,JSONObject variant)throws Exception{
        JSONArray next=new JSONArray(source.toString());for(int i=0;i<next.length();i++){JSONObject item=next.getJSONObject(i);if(item.getString("ProductID").equals(product.getString("ID"))&&item.getString("VariantID").equals(variant.getString("ID"))){if(item.getInt("Quantity")>=20)throw new IllegalStateException("Maximum quantity is 20");item.put("Quantity",item.getInt("Quantity")+1);return next;}}
        next.put(new JSONObject().put("ProductID",product.getString("ID")).put("VariantID",variant.getString("ID")).put("Quantity",1));return next;
    }
    private boolean checkoutRecoveryRequired(){try{ProductSession session=api.session();return session!=null&&NativeCart.checkoutRecoveryRequired(secure,session.account);}catch(Exception invalid){return true;}}
    private boolean canAddVariant(JSONObject variant){try{long inventory=variant.getLong("Inventory"),reserved=variant.getLong("Reserved");return !checkoutRecoveryRequired()&&reserved>=0&&inventory>reserved;}catch(Exception invalid){return false;}}
    private void addCart(JSONObject product,JSONObject variant)throws Exception{
        if(!canAddVariant(variant))throw new IllegalStateException(getString(R.string.unavailable));
        if(!hasSession()||!isOnline()){synchronized(secure){syncCartContext();ProductSession session=api.session();JSONArray next=addedCart(cart,product,variant);if(session==null)secure.put("cart:guest",next.toString());else NativeCart.edit(secure,session.account,next);restoreCart();status.setText(getString(R.string.cart_sync_local));}return;}
        runCartTask((sender,session,generation)->{NativeCart.refresh(secure,sender,session,generation);synchronized(secure){if(!isCurrent(session,generation))throw new SecurityException("Session changed");String raw=secure.get("cart:"+session.account);NativeCart.edit(secure,session.account,addedCart(raw.isEmpty()?new JSONArray():new JSONArray(raw),product,variant));}NativeCart.sync(secure,sender,session,generation);},()->status.setText(getString(R.string.add_cart)));
    }
    private String cartKey()throws Exception{ProductSession session=api.session();return session==null?"cart:guest":("cart:"+session.account);}
    private void syncCartContext()throws Exception{String key=cartKey();if(!key.equals(loadedCartKey)||!secure.get(key).equals(loadedCartText))restoreCart();}
    private void restoreCart(){synchronized(secure){try{loadedCartKey=cartKey();String raw=secure.get(loadedCartKey);cart=raw.isEmpty()?new JSONArray():new JSONArray(raw);loadedCartText=raw;cartBadge.setText(String.valueOf(cart.length()));}catch(Exception e){cart=new JSONArray();loadedCartText="";status.setText(getString(R.string.security_error));}}}

    private void showCart(){cancelOrderAction();viewRevision++;paymentReadbackWork=null;cancelPayPresentation();clearAI();
        try{syncCartContext();}catch(Exception error){status.setText(getString(R.string.security_error));return;}
        content.removeAllViews();content.addView(text(getString(R.string.order_review),24,true));
        boolean recoveryRequired=checkoutRecoveryRequired();
        if(hasSession()){Button sync=action(getString(R.string.cart_sync_button),()->runCartTask((sender,session,generation)->NativeCart.sync(secure,sender,session,generation),this::showCart));sync.setEnabled(!recoveryRequired);content.addView(sync);content.addView(action(getString(R.string.cart_recover_checkout),this::recoverCheckout));
            try{String raw=secure.get("cart:guest");if(!raw.isEmpty()&&new JSONArray(raw).length()>0){Button guest=action(getString(R.string.cart_import_guest),this::confirmGuestCartImport);guest.setEnabled(!recoveryRequired);content.addView(guest);}}catch(Exception error){status.setText(getString(R.string.security_error));}
        }
        if(recoveryRequired)content.addView(text(getString(R.string.cart_checkout_unconfirmed),14,false));
        if(cart.length()==0){content.addView(text(getString(R.string.cart_empty),15,false));return;}
        final JSONArray shownCart;try{shownCart=new JSONArray(cart.toString());}catch(Exception invalid){status.setText(getString(R.string.security_error));return;}
        final String shownCartText=loadedCartText,shownKey=loadedCartKey;final long cartView=viewRevision;List<TextView> priceLines=new ArrayList<>();
        for(int i=0;i<shownCart.length();i++){
            JSONObject item=shownCart.optJSONObject(i);TextView priceLine=text(getString(R.string.unavailable),15,false);priceLines.add(priceLine);content.addView(priceLine);if(item==null)continue;
            String productID=item.optString("ProductID"),variantID=item.optString("VariantID");
            final int shownQuantity=item.optInt("Quantity");final String shownCartKey=loadedCartKey;final long shownView=viewRevision;
            LinearLayout quantity=row();Button less=button("−"),more=button("+");TextView count=text(getString(R.string.cart_quantity)+" "+shownQuantity,15,true);
            less.setContentDescription(getString(R.string.cart_quantity)+" −");more.setContentDescription(getString(R.string.cart_quantity)+" +");
            less.setEnabled(!recoveryRequired&&shownQuantity>1&&shownQuantity<=20);more.setEnabled(!recoveryRequired&&shownQuantity>=1&&shownQuantity<20);
            less.setOnClickListener(v->changeCartQuantity(productID,variantID,shownQuantity,shownQuantity-1,shownCartKey,shownView));more.setOnClickListener(v->changeCartQuantity(productID,variantID,shownQuantity,shownQuantity+1,shownCartKey,shownView));
            quantity.addView(less);quantity.addView(count);quantity.addView(more);content.addView(quantity);
            Button remove=action(getString(R.string.cart_remove),()->removeCart(productID,variantID));remove.setEnabled(!recoveryRequired);content.addView(remove);
        }
        TextView totalLine=text(getString(R.string.unavailable),24,true);content.addView(totalLine);
        recipient=input(getString(R.string.recipient));address=input(getString(R.string.address));city=input(getString(R.string.city));country=input(getString(R.string.country));
        for(EditText field:List.of(recipient,address,city,country))content.addView(field);
        TextView unavailable=text(getString(R.string.tax_unavailable)+" · "+getString(R.string.logistics_unavailable),13,false);unavailable.setTextColor(Color.DKGRAY);content.addView(unavailable);
        Button checkout=primary(getString(R.string.checkout));checkout.setOnClickListener(v->checkout());content.addView(checkout);
        CartPricing.Result initial=applyCartPricing(shownCart,products,priceLines,totalLine,checkout,recoveryRequired);
        if(!initial.complete){
            api.request("GET","/products",null,()->cartView==viewRevision&&shownKey.equals(loadedCartKey),(value,error)->{
                if(cartView!=viewRevision||!shownKey.equals(loadedCartKey))return;
                try{synchronized(secure){requireCartPresentation(shownKey,cartView);if(!shownCartText.equals(secure.get(shownKey)))return;}}
                catch(Exception changed){return;}
                if(error!=null){status.setText(isOnline()?message(error):getString(R.string.offline));return;}
                JSONArray refreshed=value.optJSONArray("products");if(refreshed==null){status.setText(getString(R.string.security_error));return;}
                products=refreshed;applyCartPricing(shownCart,products,priceLines,totalLine,checkout,recoveryRequired);status.setText("");
            });
        }
    }

    private CartPricing.Result applyCartPricing(JSONArray shownCart,JSONArray catalog,List<TextView> lines,TextView total,Button checkout,boolean recoveryRequired){
        CartPricing.Result priced=CartPricing.calculate(shownCart,catalog);
        for(int i=0;i<lines.size();i++){CartPricing.Line line=i<priced.lines.size()?priced.lines.get(i):null;lines.get(i).setText(line==null?getString(R.string.unavailable):line.title+" × "+line.quantity+" · "+formatYNXT(line.amount));}
        total.setText(priced.complete?formatYNXT(priced.total):getString(R.string.unavailable));checkout.setEnabled(!recoveryRequired&&priced.complete);return priced;
    }

    private void confirmGuestCartImport(){
        if(cartWork!=null)return;
        final ProductSession expected;final long shownGeneration,shownView=viewRevision;final String guestSnapshot;
        try{expected=api.session();if(expected==null)throw new SecurityException("Session changed");shownGeneration=PrivacyLifecycle.requireWritable(secure,expected.account);guestSnapshot=secure.get("cart:guest");if(guestSnapshot.isEmpty()||new JSONArray(guestSnapshot).length()==0)throw new IllegalStateException("CART_IMPORT_GUEST_EMPTY");}catch(Exception error){status.setText(cartError(error));return;}
        showDialog(new AlertDialog.Builder(this).setTitle(getString(R.string.cart_import_guest)).setMessage(getString(R.string.cart_import_guest_confirm)).setNegativeButton(getString(R.string.cancel),null).setPositiveButton(getString(R.string.cart_import_guest),(dialog,which)->runCartTask((sender,session,generation)->{
            if(shownView!=viewRevision||generation!=shownGeneration||!expected.same(session))throw new SecurityException("Cart presentation changed");
            NativeCart.refresh(secure,sender,session,generation);
            if(shownView!=viewRevision)throw new SecurityException("Cart presentation changed");
            NativeCart.importGuest(secure,sender,session,generation,guestSnapshot);
            NativeCart.sync(secure,sender,session,generation);
        },this::showCart)).create());
    }

    private void recoverCheckout(){
        runCartTask((sender,session,generation)->{String raw; synchronized(secure){raw=secure.get("checkout:"+session.account);}if(raw.isEmpty())throw new IllegalStateException("CART_NO_CHECKOUT");JSONObject intent=new JSONObject(raw);if(!session.account.equals(intent.optString("account")))throw new SecurityException("Foreign checkout");JSONObject order=sender.request("POST","/orders/intent-lookup",json("IdempotencyKey",intent.getString("key")),session,generation);JSONObject body=new JSONObject(intent.getString("fingerprint")).put("IdempotencyKey",intent.getString("key"));synchronized(secure){if(!isCurrent(session,generation))throw new SecurityException("Session changed");BuyerOrderReadback.validate(order,session);CheckoutIntent.confirmedReceipt(secure,session.account,body,order);}},this::showOrders);
    }

    private String cartError(Exception error){String text=error.getMessage();if("CART_NO_CHECKOUT".equals(text))return getString(R.string.cart_no_checkout);if("CART_SYNC_REQUIRED".equals(text))return getString(R.string.cart_sync_required);if("CART_IMPORT_ACCOUNT_NOT_EMPTY".equals(text))return getString(R.string.cart_import_account_not_empty);if("CART_IMPORT_GUEST_EMPTY".equals(text))return getString(R.string.cart_import_guest_empty);if("CHECKOUT_UNRESOLVED".equals(text))return getString(R.string.cart_checkout_unconfirmed);return message(error);}
    private void removeCart(String productID,String variantID){
        if(cartWork!=null)return;
        try{if(!hasSession()||!isOnline()){synchronized(secure){syncCartContext();JSONArray next=withoutCartItem(cart,productID,variantID);ProductSession session=api.session();if(session==null)secure.put("cart:guest",next.toString());else NativeCart.edit(secure,session.account,next);restoreCart();showCart();}return;}
        runCartTask((sender,session,generation)->{NativeCart.refresh(secure,sender,session,generation);synchronized(secure){if(!isCurrent(session,generation))throw new SecurityException("Session changed");String raw=secure.get("cart:"+session.account);NativeCart.edit(secure,session.account,withoutCartItem(raw.isEmpty()?new JSONArray():new JSONArray(raw),productID,variantID));}NativeCart.sync(secure,sender,session,generation);},this::showCart);
        }catch(Exception error){status.setText(cartError(error));}
    }
    private void requireCartPresentation(String shownKey,long shownView)throws Exception{
        ProductSession current=api.session();
        if(shownView!=viewRevision||!shownKey.equals(cartKey())||(current==null?presentationSession!=null:!isCurrent(presentationSession,presentationPrivacyGeneration)))throw new SecurityException("Cart presentation changed");
    }
    private void changeCartQuantity(String productID,String variantID,int shown,int next,String shownKey,long shownView){
        if(cartWork!=null||shownView!=viewRevision)return;
        try{
            synchronized(secure){requireCartPresentation(shownKey,shownView);syncCartContext();CartQuantity.change(cart,productID,variantID,shown,next);}
            if(!hasSession()||!isOnline()){
                synchronized(secure){requireCartPresentation(shownKey,shownView);syncCartContext();JSONArray changed=CartQuantity.change(cart,productID,variantID,shown,next);ProductSession current=api.session();if(current==null)secure.put("cart:guest",changed.toString());else NativeCart.edit(secure,current.account,changed);restoreCart();}showCart();return;
            }
            runCartTask((sender,session,generation)->{NativeCart.refresh(secure,sender,session,generation);synchronized(secure){if(shownView!=viewRevision||!isCurrent(session,generation)||!shownKey.equals("cart:"+session.account))throw new SecurityException("Cart context changed");String raw=secure.get("cart:"+session.account);NativeCart.edit(secure,session.account,CartQuantity.change(raw.isEmpty()?new JSONArray():new JSONArray(raw),productID,variantID,shown,next));}NativeCart.sync(secure,sender,session,generation);},this::showCart);
        }catch(Exception error){status.setText(cartError(error));}
    }
    private JSONArray withoutCartItem(JSONArray original,String productID,String variantID)throws Exception{JSONArray next=new JSONArray();for(int i=0;i<original.length();i++){JSONObject item=original.getJSONObject(i);if(!(productID.equals(item.optString("ProductID"))&&variantID.equals(item.optString("VariantID"))))next.put(new JSONObject(item.toString()));}return next;}
    private void checkout(){
        if(cartWork!=null)return;
        if(!hasSession()){signIn();return;}if(recipient.getText().toString().isBlank()||address.getText().toString().isBlank()||country.getText().toString().isBlank()){status.setText(getString(R.string.address));return;}
        try{
            if(!isOnline()){status.setText(getString(R.string.cart_sync_unconfirmed));return;}
            final JSONObject shipping=new JSONObject().put("Recipient",recipient.getText().toString()).put("Line1",address.getText().toString()).put("City",city.getText().toString()).put("Country",country.getText().toString());
            final long shownView=viewRevision;
            runCartTask((sender,current,generation)->{
                if(shownView!=viewRevision)throw new SecurityException("Checkout view changed");
                CheckoutIntent.Prepared prepared=CheckoutIntent.prepareQueriedCart(secure,sender,current,generation,shipping);JSONObject body=prepared.body;
                JSONObject value=api.requestForSession("POST","/orders",body,current,generation,()->{if(shownView!=viewRevision)throw new SecurityException("Checkout view changed");CheckoutIntent.markDispatched(secure,current,body);},()->shownView==viewRevision);
                synchronized(secure){if(!isCurrent(current,generation))throw new SecurityException("Original checkout changed");BuyerOrderReadback.validate(value,current);CheckoutIntent.confirmedReceipt(secure,current.account,body,value);}
            },()->{restoreCart();status.setText(getString(R.string.payment_pending));showOrders();});
        }catch(Exception error){status.setText(cartError(error));}
    }

    private void showOrders(){cancelOrderAction();viewRevision++;paymentReadbackWork=null;cancelPayPresentation();clearAI();
        content.removeAllViews();content.addView(text(getString(R.string.nav_orders),24,true));if(!hasSession()){content.addView(primaryWallet());return;}
        final long view=viewRevision;final ProductSession expected;try{expected=api.session();}catch(Exception error){status.setText(message(error));return;}LinearLayout list=column();content.addView(list);content.addView(action(getString(R.string.retry),this::showOrders));status.setText(getString(R.string.loading));api.request("GET","/orders",null,()->view==viewRevision,(value,error)->runOnUiThread(()->{
            if(error!=null){status.setText(message(error));Button retry=button(getString(R.string.retry));retry.setOnClickListener(v->showOrders());list.addView(retry);return;}
            try{JSONArray orders=value.optJSONArray("orders");BuyerOrderReadback.validateAll(orders,expected);if(orders.length()==0){status.setText(getString(R.string.no_orders));return;}for(int i=0;i<orders.length();i++)list.addView(orderCard(orders.getJSONObject(i)));status.setText(getResources().getQuantityString(R.plurals.orders_count,orders.length(),orders.length()));}
            catch(Exception invalid){list.removeAllViews();status.setText(getString(R.string.security_error));}
        }));
    }

    private View orderCard(JSONObject order)throws Exception{
        LinearLayout card=column();card.setPadding(dp(14),dp(14),dp(14),dp(14));card.setBackground(border());String state=order.getString("Status");
        card.addView(text(order.getString("ID"),14,true));card.addView(text(state+" · "+formatYNXT(order.getLong("TotalYNXT")),16,true));
        card.addView(text(getString(R.string.tax_unavailable)+" · "+order.optString("LogisticsStatus",getString(R.string.logistics_unavailable)),12,false));
        if(order.has("Settlement")&&!order.isNull("Settlement")){JSONObject proof=order.getJSONObject("Settlement");card.addView(text("Block "+proof.getLong("BlockHeight")+" · "+proof.getString("TransactionHash"),12,false));}
        if(state.equals("payment_pending")){card.addView(action(getString(R.string.pay_handoff),()->pay(order)));card.addView(action(getString(R.string.cancel_order),()->reviewOrderAction(order,"cancelled",R.string.cancel_order)));}
        if(state.equals("payment_pending")||NativeIntentObservation.isNative(order))card.addView(action(getString(R.string.check_payment),()->checkPayment(order)));
        JSONObject nativePayment=order.optJSONObject("NativePayment");
        boolean historyPending=NativeIntentObservation.pendingOrderHistory(order);
        if(!historyPending && !order.optString("RefundStatus").isEmpty())card.addView(text(order.optString("RefundStatus"),12,false));
        if(historyPending)card.addView(text(getString(R.string.native_history_pending),12,false));
        if(order.optJSONObject("NativePayment")!=null){
            JSONObject payment=order.getJSONObject("NativePayment");
            if(payment.optBoolean("ReconciliationRequired",true))card.addView(text(getString(R.string.native_reconcile_required),12,false));
            else if(!historyPending && List.of("paid","shipped","delivered","reviewed","return_requested","return_approved","refund_requested","refunded").contains(state)){
                card.addView(text(getString(R.string.native_paid_atoms)+": "+payment.getString("PaidAtoms"),12,false));
                card.addView(text(getString(R.string.native_refunded_atoms)+": "+payment.getString("RefundedAtoms"),12,false));
                card.addView(text(getString(R.string.native_net_atoms)+": "+payment.getString("NetPaidAtoms"),12,false));
            }
        }
        if(!historyPending && state.equals("shipped"))card.addView(action(getString(R.string.confirm_delivery),()->reviewOrderAction(order,"delivered",R.string.confirm_delivery)));
        if(!historyPending && state.equals("delivered")){card.addView(action(getString(R.string.write_review),()->reviewOrderAction(order,"reviewed",R.string.write_review)));}
        if(!historyPending && List.of("delivered","reviewed").contains(state))card.addView(action(getString(R.string.return_request),()->reviewOrderAction(order,"return_requested",R.string.return_request)));
        if(!historyPending && List.of("paid","shipped","delivered","reviewed","return_requested","return_approved","refund_requested").contains(state))card.addView(action(getString(R.string.dispute),()->reviewOrderAction(order,"disputed",R.string.dispute)));
        if(!historyPending && List.of("paid","return_requested","return_approved").contains(state))card.addView(action(getString(R.string.refund_request),()->reviewOrderAction(order,"refund_requested",R.string.refund_request)));
        card.addView(action(getString(R.string.ai_compare),()->runAI("support_draft","owned_order","Owned order "+order.optString("ID")+" status "+state,10)));
        LinearLayout.LayoutParams params=new LinearLayout.LayoutParams(-1,-2);params.setMargins(0,dp(8),0,dp(8));card.setLayoutParams(params);return card;
    }

    private void pay(JSONObject order){
		if(NativeIntentObservation.isNative(order)||order.optString("PayIntentID").isEmpty()){prepareNativeInvoice(order);return;}
        if(payHandoffWork!=null)return;final ProductSession expected;final long generation;final BuyerPaymentReview.Pending pending;final Object work=new Object();final long view=viewRevision,presentation=payPresentationRevision;
        try{expected=api.session();if(expected==null){signIn();return;}generation=PrivacyLifecycle.requireWritable(secure,expected.account);BuyerOrderReadback.validate(order,expected);pending=BuyerPaymentReview.prepare(secure,expected,order);}catch(Exception error){status.setText(message(error));return;}
        payHandoffWork=work;status.setText(getString(R.string.loading));
        new Thread(()->{JSONObject result=null;Exception failure=null;try{String path="/orders/"+pending.original.order.getString("ID")+"/pay-handoff";
            boolean create=pending.mayCreate();result=api.requestForSession(create?"POST":"GET",path,create?pending.original.body():null,expected,generation,()->{if(create)BuyerPaymentReview.markDispatched(secure,expected,pending);},()->payHandoffWork==work&&view==viewRevision&&presentation==payPresentationRevision);
        }catch(Exception error){failure=error;}final JSONObject receipt=result;final Exception error=failure;
            runOnUiThread(()->{if(payHandoffWork!=work)return;payHandoffWork=null;if(view!=viewRevision||!isCurrent(expected,generation))return;if(error!=null){status.setText(error instanceof ApiClient.ApiException&&"INVOICE_REFERENCE_NOT_READY".equals(((ApiClient.ApiException)error).code)?getString(R.string.invoice_reference_unconfirmed):message(error));return;}try{String link=BuyerPaymentReview.received(secure,expected,pending,receipt);
                invoiceDialog=new AlertDialog.Builder(this).setTitle(getString(R.string.pay_handoff)).setMessage(pending.original.order.getString("ID")+" · "+formatYNXT(pending.original.order.getLong("TotalYNXT"))+"\n"+receipt.getString("invoiceId")+"\n"+getString(R.string.payment_boundary)).setNegativeButton(getString(R.string.cancel),null).setPositiveButton(getString(R.string.pay_handoff),(d,w)->{if(view!=viewRevision||!isCurrent(expected,generation))return;try{wallet.reviewInvoice(expected,link,()->presentation==payPresentationRevision&&view==viewRevision,(opened,launchFailure)->{if(view!=viewRevision||!isCurrent(expected,generation))return;if(launchFailure!=null||!"opened".equals(opened)){status.setText(getString(R.string.unavailable));return;}try{BuyerPaymentReview.opened(secure,expected,pending);}catch(Exception storage){status.setText(getString(R.string.security_error));}});}catch(Exception rejected){status.setText(getString(R.string.unavailable));}}).create();final AlertDialog shown=invoiceDialog;showDialog(shown,()->{if(invoiceDialog==shown)invoiceDialog=null;});
            }catch(Exception rejected){status.setText(getString(R.string.unavailable));}});
        },"shop-invoice-handoff").start();
    }
    private void prepareNativeInvoice(JSONObject order){
        if(payHandoffWork!=null)return;
        try{
            ProductSession expected=api.session();if(expected==null){signIn();return;}
            long generation=PrivacyLifecycle.requireWritable(secure,expected.account),view=viewRevision,presentation=payPresentationRevision;
            BuyerOrderReadback.validate(order,expected);NativeInvoiceJourney.Record original=NativeInvoiceJourney.prepare(secure,expected,order);
            Object work=new Object();payHandoffWork=work;status.setText(getString(R.string.loading));
            new Thread(()->{JSONObject result=null;Exception failure=null;
                try{result=api.requestForSession(original.method(),original.path(),original.method().equals("GET")?null:original.body(),expected,generation,()->{if(original.mayCreate())NativeInvoiceJourney.dispatched(secure,original);},()->payHandoffWork==work&&view==viewRevision&&presentation==payPresentationRevision);}
                catch(Exception error){failure=error;}
                JSONObject received=result;Exception error=failure;
                runOnUiThread(()->{if(payHandoffWork!=work)return;payHandoffWork=null;if(view!=viewRevision||presentation!=payPresentationRevision||!isCurrent(expected,generation))return;
                    if(error!=null){status.setText(message(error));return;}
                    try{NativeInvoiceJourney.Record retained=NativeInvoiceJourney.observed(secure,original,received);
                        wallet.openOriginalNativePay(expected,retained.operation,()->view==viewRevision&&presentation==payPresentationRevision&&isCurrent(expected,generation),(opened,navError)->runOnUiThread(()->{
                            if(view!=viewRevision||!isCurrent(expected,generation))return;
                            if(navError!=null){status.setText(message(navError));return;}
                            resumeNativeInvoiceReferences();showOrders();
                        }));
                    }catch(Exception invalid){status.setText(message(invalid));}
                });
            }).start();
        }catch(Exception error){status.setText(message(error));}
    }
    private void resumeNativeInvoiceReferences(){
        try{ProductSession expected=api.session();if(expected==null)return;long view=viewRevision,generation=PrivacyLifecycle.requireWritable(secure,expected.account);
            JSONObject rows=NativeInvoiceJourney.records(secure,expected.account);
            for(String id:NativeInvoiceJourney.originalKeys(rows)){
                NativeInvoiceJourney.Record original=new NativeInvoiceJourney.Record(rows.getJSONObject(id));if(original.mayCreate())continue;
                api.requestForOriginalSession(original.method(),original.path(),original.method().equals("GET")?null:original.body(),expected,generation,()->view==viewRevision&&isCurrent(expected,generation),(result,error)->{
                    if(error!=null){status.setText(message(error));return;}
                    try{NativeInvoiceJourney.observed(secure,original,result);}catch(Exception invalid){status.setText(message(invalid));}
                });
            }
        }catch(Exception error){status.setText(message(error));}
    }
    private void resumePaymentReadback(){
        if(paymentReadbackWork!=null)return;final ProductSession expected;final BuyerPaymentReview.Pending pending;final long generation;final Object work=new Object();final long view=viewRevision;
        try{expected=api.session();if(expected==null)return;generation=PrivacyLifecycle.requireWritable(secure,expected.account);pending=BuyerPaymentReview.restore(secure,expected);if(pending==null)return;}catch(Exception error){status.setText(getString(R.string.security_error));return;}
        paymentReadbackWork=work;api.requestForOriginalSession("GET","/orders/"+pending.original.order.optString("ID"),null,expected,generation,()->paymentReadbackWork==work&&view==viewRevision&&isCurrent(expected,generation),(order,error)->{if(paymentReadbackWork!=work)return;paymentReadbackWork=null;if(view!=viewRevision||!isCurrent(expected,generation))return;if(error!=null){status.setText(message(error));return;}try{BuyerOrderReadback.validate(order,expected);BuyerPaymentReview.observed(secure,expected,pending,order);showOrders();}catch(Exception invalid){status.setText(getString(R.string.security_error));}});
    }
    private void checkPayment(JSONObject order){final long view=viewRevision;final OriginalOrderLink.Read linked=originalOrderRead;try{boolean nativeIntent=NativeIntentObservation.isNative(order);String path=nativeIntent?NativeIntentObservation.confirmationPath(order,api.session().account):"/orders/"+order.optString("ID")+"/confirm-payment";api.request("POST",path,new JSONObject(),()->view==viewRevision&&(linked==null||(originalOrderRead==linked&&linked.current(api.session()))),(value,error)->{if(error!=null){status.setText(message(error));return;}try{if(linked!=null&&originalOrderRead==linked)openOriginalOrderLink(linked.link);else{showOrders();resumePaymentReadback();}}catch(Exception e){status.setText(message(e));}});}catch(Exception e){status.setText(message(e));}}

    private void requireOrderActionAvailable(ProductSession session,JSONObject order)throws Exception{
        String path="/orders/"+order.getString("ID")+"/transition";if(queue.hasOriginalTransition(session.account,path))throw new IllegalStateException("Original order request pending");JSONObject requests=api.privacy().snapshot(session.account).getJSONObject("requests");Iterator<String> ids=requests.keys();while(ids.hasNext())if(path.equals(requests.getJSONObject(ids.next()).optString("path")))throw new IllegalStateException("Original order request pending");
    }
    private void reviewOrderAction(JSONObject original,String action,int title){
        cancelOrderAction();final ProductSession expected;final long generation;final long view=viewRevision;final JSONObject order;
        try{expected=api.session();if(expected==null){signIn();return;}generation=PrivacyLifecycle.requireWritable(secure,expected.account);order=new JSONObject(original.toString());BuyerOrderReadback.validate(order,expected);requireOrderActionAvailable(expected,order);if(!BuyerOrderActionInput.allowed(order.getString("Status"),action))throw new SecurityException("Invalid buyer action");}catch(IllegalStateException pending){status.setText(R.string.order_request_pending);return;}catch(Exception error){status.setText(getString(R.string.security_error));return;}
        LinearLayout fields=column();fields.setPadding(dp(20),dp(8),dp(20),dp(8));fields.addView(text(order.optString("ID"),14,true));
        boolean review=action.equals("reviewed"),resolution=List.of("return_requested","refund_requested","disputed").contains(action);
        RatingBar rating=new RatingBar(this);rating.setNumStars(5);rating.setStepSize(1);rating.setRating(0);rating.setContentDescription(getString(R.string.order_rating));
        EditText reason=new EditText(this);reason.setHint(R.string.order_reason);reason.setInputType(android.text.InputType.TYPE_CLASS_TEXT|android.text.InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        EditText detail=new EditText(this);detail.setHint(review?R.string.order_review_text:R.string.order_explanation);detail.setInputType(android.text.InputType.TYPE_CLASS_TEXT|android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE|android.text.InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);detail.setMinLines(3);
        if(review){fields.addView(text(getString(R.string.order_rating),16,false));fields.addView(rating);fields.addView(detail);}else if(resolution){fields.addView(reason);fields.addView(detail);}else fields.addView(text(getString(title),16,false));
        TextView error=text("",14,false);fields.addView(error);ScrollView scroll=new ScrollView(this);scroll.addView(fields);AlertDialog dialog=new AlertDialog.Builder(this).setTitle(title).setView(scroll).setNegativeButton(R.string.cancel,null).setPositiveButton(R.string.order_submit,null).create();orderActionDialog=dialog;
        showDialog(dialog,()->{if(orderActionDialog==dialog)orderActionDialog=null;});dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v->{
            if(view!=viewRevision||!isCurrent(expected,generation)){dialog.dismiss();return;}
            try{BuyerOrderReadback.validate(order,expected);requireOrderActionAvailable(expected,order);JSONObject body=BuyerOrderActionInput.build(order.getString("Status"),action,review?(int)rating.getRating():0,resolution?reason.getText().toString():"",review||resolution?detail.getText().toString():"");body.put("IdempotencyKey",UUID.randomUUID().toString());
                if(!isOnline()){String token=order.optString("ReviewToken");if(!token.matches("[a-f0-9]{64}"))throw new SecurityException("Original order review token unavailable");body.put("ExpectedOrderToken",token);queue.enqueueUnsentForSession(expected,generation,"POST","/orders/"+order.getString("ID")+"/transition",body,order);status.setText(getString(R.string.queued_offline));}
                else api.request("POST","/orders/"+order.getString("ID")+"/transition",body,()->view==viewRevision&&isCurrent(expected,generation),(value,failure)->{status.setText(failure==null?getString(R.string.loading):message(failure));if(failure==null)showOrders();});
                dialog.dismiss();
            }catch(IllegalArgumentException invalid){error.setText(R.string.order_input_required);}catch(IllegalStateException pending){error.setText(R.string.order_request_pending);}catch(Exception rejected){error.setText(R.string.security_error);}
        });
    }

    private void showAccount(){cancelOrderAction();viewRevision++;paymentReadbackWork=null;payHandoffWork=null;clearAI();
        content.removeAllViews();content.addView(text(getString(R.string.nav_account),24,true));content.addView(text(getString(R.string.wallet_security),14,false));content.addView(text(getString(R.string.privacy_boundary),14,false));content.addView(primaryWallet());
        content.addView(text(getString(R.string.settings_language),15,true));Spinner language=localeSpinner(LocaleController.current(this));language.setContentDescription(getString(R.string.accessibility_language));language.setOnItemSelectedListener(selection(tag->{if(!tag.equals(LocaleController.current(this))){LocaleController.save(this,tag);recreate();}}));content.addView(language);
        content.addView(text(getString(R.string.ai_language),15,true));Spinner ai=localeSpinner(LocaleController.aiLanguage(this));ai.setContentDescription(getString(R.string.accessibility_ai_language));ai.setOnItemSelectedListener(selection(tag->LocaleController.saveAI(this,tag)));content.addView(ai);
        content.addView(text(getString(R.string.text_size),15,true));content.addView(textSizeSpinner());
        Button retry=button(getString(R.string.restore_pending));retry.setOnClickListener(v->restorePending(retry));content.addView(retry);renderPreparedOrderReviews();
        if(hasSession()){Button logout=button(getString(R.string.sign_out));logout.setOnClickListener(v->{pendingAfterOrderSignIn=null;pendingOrderSignInDispatched=false;try{wallet.signOut();}catch(Exception error){status.setText(getString(R.string.security_error));return;}reconcileSession();status.setText(getString(R.string.wallet_sign_in));});content.addView(logout);recipient=input(getString(R.string.recipient));address=input(getString(R.string.address));city=input(getString(R.string.city));country=input(getString(R.string.country));for(EditText f:List.of(recipient,address,city,country))content.addView(f);Button save=primary(getString(R.string.save_profile));save.setOnClickListener(v->saveProfile());content.addView(save);content.addView(text(getString(R.string.privacy_data_title),18,true));content.addView(text(getString(R.string.privacy_data_description),13,false));Button export=button(getString(R.string.privacy_export_button));export.setOnClickListener(v->exportPrivacyData());content.addView(export);renderPrivacyControls();}
    }

    private void renderPreparedOrderReviews(){
        try{
            final ProductSession expected=api.session();if(expected==null||!expected.nativeV2)return;final long generation=PrivacyLifecycle.requireWritable(secure,expected.account),view=viewRevision;
            JSONArray rows=queue.preparedForReview(expected,generation);
            for(int i=0;i<rows.length();i++){
                final JSONObject original=rows.getJSONObject(i);JSONObject body=original.getJSONObject("body");String path=original.getString("path"),orderID=path.substring("/orders/".length(),path.length()-"/transition".length());
                String action=body.getString("Action"),detail=body.optString("Reason");if(!body.optString("Explanation").isEmpty())detail+="\n"+body.optString("Explanation");if(!body.optString("Body").isEmpty())detail+="\n"+body.optString("Body");if(action.equals("reviewed"))detail+="\n"+getString(R.string.order_rating)+": "+body.optInt("Rating",0);
                final String message=getString(R.string.review_unsent_message)+"\n\n"+orderID+" · "+orderActionLabel(action)+(detail.isBlank()?"":"\n"+detail);
                content.addView(action(getString(R.string.review_unsent_button)+" · "+orderID,()->{
                    if(view!=viewRevision||!isCurrent(expected,generation))return;
                    showDialog(new AlertDialog.Builder(this).setTitle(R.string.review_unsent_button).setMessage(message).setNegativeButton(R.string.cancel,null).setPositiveButton(R.string.review_unsent_confirm,(d,w)->{
                        try{queue.retirePreparedForReview(expected,generation,original,()->view==viewRevision&&isCurrent(expected,generation));showOrders();status.setText(R.string.review_unsent_saved);}catch(Exception error){status.setText(R.string.security_error);}
                    }).create());
                }));
            }
        }catch(Exception error){status.setText(R.string.security_error);}
    }
    private String orderActionLabel(String action){switch(action){case "cancelled":return getString(R.string.cancel_order);case "delivered":return getString(R.string.confirm_delivery);case "reviewed":return getString(R.string.write_review);case "return_requested":return getString(R.string.return_request);case "refund_requested":return getString(R.string.refund_request);case "disputed":return getString(R.string.dispute);default:return action;}}
    private void saveProfile(){try{JSONObject body=new JSONObject().put("DisplayName","").put("Addresses",new JSONArray().put(new JSONObject().put("Recipient",recipient.getText()).put("Line1",address.getText()).put("City",city.getText()).put("Country",country.getText())));api.request("PUT","/profile",body,(v,e)->runOnUiThread(()->status.setText(e==null?getString(R.string.profile_saved):message(e))));}catch(Exception e){status.setText(message(e));}}
    private void exportPrivacyData(){
        try{
            ProductSession expected=api.session();int code=privacyExport.begin(expected);
            api.request("GET","/privacy/export",null,(value,error)->{
                if(error!=null){privacyExport.cancel(code);status.setText(getString(R.string.privacy_export_unavailable));return;}
                try{
                    if(!privacyExport.ready(code,api.session(),value.toString()))return;
                    Intent intent=new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("application/json").putExtra(Intent.EXTRA_TITLE,"ynx-shop-data-"+LocalDate.now()+".json");
                    startActivityForResult(intent,code);
                }catch(Exception failure){privacyExport.cancel(code);status.setText(getString(R.string.privacy_export_unavailable));}
            });
        }catch(Exception error){status.setText(getString(R.string.privacy_export_unavailable));}
    }
    private boolean isCurrent(ProductSession expected){try{return !isFinishing()&&!isDestroyed()&&expected!=null&&expected.same(api.session());}catch(Exception error){return false;}}
    private boolean isCurrent(ProductSession expected,long generation){try{return isCurrent(expected)&&api.privacy().current(expected.account,generation);}catch(Exception error){return false;}}
    private void restorePending(Button retry){
        final long view=viewRevision;final ProductSession expected;final String previousCart;final long generation;
        try{expected=api.session();if(expected==null){signIn();return;}previousCart=secure.get("cart:"+expected.account);generation=api.privacy().generation(expected.account);}catch(Exception error){status.setText(getString(R.string.security_error));return;}
        retry.setEnabled(false);status.setText(getString(R.string.loading));
        new Thread(()->{
            try{final int count=queue.flush(api,expected,generation,()->view==viewRevision&&isCurrent(expected,generation))+BuyerTransitionRecovery.recoverTracked(api.privacy(),new OfflineMutationQueue.Sender(){public boolean current(){return view==viewRevision&&isCurrent(expected,generation);}public ProductSession session()throws Exception{return api.session();}public JSONObject requestForSession(String method,String path,JSONObject body,ProductSession session,long generation)throws Exception{return api.requestForSession(method,path,body,session,generation);}},expected,generation);final boolean pending=queue.sizeFor(expected.account)>0||api.privacy().snapshot(expected.account).getJSONObject("requests").length()>0;runOnUiThread(()->{if(view!=viewRevision||!isCurrent(expected,generation))return;retry.setEnabled(true);restoreCart();status.setText(pending?getString(R.string.order_request_pending):count+" "+getString(R.string.restore_pending));});}
            catch(Exception error){runOnUiThread(()->{if(view!=viewRevision||!isCurrent(expected,generation))return;retry.setEnabled(true);status.setText(message(error));});}
        }).start();
    }
    private void renderPrivacyControls(){
        try{
            ProductSession session=api.session();if(session==null)return;
            JSONObject state=api.privacy().snapshot(session.account);String phase=state.optString("phase",PrivacyLifecycle.ACTIVE);
            if(!PrivacyLifecycle.ACTIVE.equals(phase))content.addView(text(privacyMessage(state.optString("reason",phase)),14,false));
            JSONArray archives=state.optJSONArray("archives");
            if((archives!=null&&archives.length()>0)||!PrivacyLifecycle.ACTIVE.equals(phase)){
                Button evidence=button(getString(R.string.privacy_recovery_export));evidence.setOnClickListener(v->exportRecoveryEvidence());content.addView(evidence);
            }
            if(PrivacyLifecycle.ACTIVE.equals(phase)){Button delete=button(getString(R.string.privacy_delete_button));delete.setTextColor(Color.rgb(180,35,24));delete.setOnClickListener(v->confirmPrivacyDeletion());content.addView(delete);}
            else if(PrivacyLifecycle.UNKNOWN.equals(phase)){Button retry=button(getString(R.string.privacy_retry_deletion));retry.setOnClickListener(v->performPrivacyDeletion(true));content.addView(retry);}
            else if(PrivacyLifecycle.DRAINING.equals(phase)||PrivacyLifecycle.BLOCKED.equals(phase)){Button resume=button(getString(R.string.privacy_continue_deletion));resume.setOnClickListener(v->performPrivacyDeletion(false));content.addView(resume);}
            else if(PrivacyLifecycle.CLEANUP.equals(phase)){Button resume=button(getString(R.string.privacy_finish_cleanup));resume.setOnClickListener(v->{try{api.privacy().finishCleanup(session.account);clearPrivatePresentation();showAccount();}catch(Exception error){status.setText(getString(R.string.privacy_cleanup_pending));}});content.addView(resume);}
            else if(PrivacyLifecycle.CONFIRMED.equals(phase)){Button fresh=button(getString(R.string.privacy_new_shopping));fresh.setOnClickListener(v->{try{api.privacy().startNewShopping(session.account);reconcileSession();showCatalog();}catch(Exception error){status.setText(message(error));}});content.addView(fresh);}
        }catch(Exception error){status.setText(getString(R.string.security_error));}
    }
    private String privacyMessage(String phase){
        if(PrivacyLifecycle.BLOCKED.equals(phase))return getString(R.string.privacy_blocked_unknown);
        if(PrivacyLifecycle.UNKNOWN.equals(phase))return getString(R.string.privacy_deletion_unknown);
        if(PrivacyLifecycle.CLEANUP.equals(phase))return getString(R.string.privacy_cleanup_pending);
        if(PrivacyLifecycle.CONFIRMED.equals(phase))return getString(R.string.privacy_confirmed_evidence);
        if("TOO_MANY".equals(phase))return getString(R.string.privacy_too_many_records);
        if("INVALID_RECEIPT".equals(phase))return getString(R.string.privacy_invalid_receipt);
        return getString(R.string.privacy_draining);
    }
    private String message(Exception error){return error instanceof PrivacyLifecycle.Blocked?privacyMessage(((PrivacyLifecycle.Blocked)error).phase):error.getMessage();}
    // /privacy/delete runs only through the durable ApiClient coordinator.
    private void confirmPrivacyDeletion(){
        EditText confirmation=input("DELETE_MY_SHOP_DATA");
        showDialog(new AlertDialog.Builder(this).setTitle(getString(R.string.privacy_delete_button)).setMessage(getString(R.string.privacy_delete_warning)+"\n\n"+getString(R.string.privacy_recovery_notice)).setView(confirmation).setNegativeButton(getString(R.string.cancel),null).setPositiveButton(getString(R.string.privacy_delete_action),(dialog,which)->{
            if(!"DELETE_MY_SHOP_DATA".equals(confirmation.getText().toString())){status.setText(getString(R.string.privacy_exact_required));return;}performPrivacyDeletion(false);
        }).create());
    }
    private void performPrivacyDeletion(boolean retry){
        try{
            ProductSession expected=api.session();if(expected==null){signIn();return;}
            if(NativeInvoiceJourney.records(secure,expected.account).length()!=0)throw new IllegalStateException("Original Native invoice recovery is unresolved");
            api.deleteBuyerData(expected,retry,(value,error)->{
                clearPrivatePresentation();showAccount();
                try{JSONObject state=api.privacy().snapshot(expected.account);String phase=state.optString("phase");status.setText(PrivacyLifecycle.ACTIVE.equals(phase)&&error!=null?getString(R.string.privacy_delete_failed)+" "+message(error):privacyMessage(state.optString("reason",phase)));}
                catch(Exception unavailable){status.setText(getString(R.string.security_error));}
            });
            clearPrivatePresentation();showAccount();status.setText(getString(R.string.privacy_draining));
        }catch(Exception error){status.setText(message(error));}
    }
    private void exportRecoveryEvidence(){
        try{
            ProductSession session=api.session();if(session==null){signIn();return;}
            JSONObject payload=new JSONObject().put("account",session.account).put("exportedAt",Instant.now().toString()).put("recovery",api.privacy().snapshot(session.account));
            int code=privacyExport.begin(session);if(!privacyExport.ready(code,api.session(),payload.toString()))return;
            startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("application/json").putExtra(Intent.EXTRA_TITLE,"ynx-shop-recovery-"+LocalDate.now()+".json"),code);
        }catch(Exception error){status.setText(getString(R.string.privacy_export_unavailable));}
    }

    private void runAI(String workflow,String contextClass,String summary,long units){
        if(!hasSession()){signIn();return;}clearAI();final long attempt=aiPresentation.begin();final boolean[] granted={false};
        aiDialog=new AlertDialog.Builder(this).setTitle(getString(R.string.ai_compare)).setMessage(getString(R.string.ai_privacy)+"\n\n"+summary+"\n"+units+" AI units · "+LocaleController.aiLanguage(this)).setNegativeButton(getString(R.string.cancel),null).setPositiveButton(getString(R.string.grant_permission),(d,w)->{
            if(!aiPresentation.current(attempt))return;granted[0]=true;
            try{
                JSONObject body=new JSONObject().put("Workflow",workflow).put("ContextClasses",new JSONArray().put(contextClass)).put("ContextSummary",summary+"; outputLanguage="+LocaleController.aiLanguage(this)).put("EstimateUnits",units).put("PermissionGranted",true).put("IdempotencyKey",UUID.randomUUID().toString());
                api.request("POST","/ai/jobs",body,()->aiPresentation.current(attempt),(job,error)->{
                    if(!aiPresentation.current(attempt))return;if(error!=null){status.setText(message(error));return;}
                    String id=job.optString("ID");
                    api.request("POST","/ai/jobs/"+id+"/run",new JSONObject(),()->aiPresentation.current(attempt),(result,runError)->{
                        if(!aiPresentation.current(attempt))return;if(runError!=null){status.setText(message(runError));return;}
                        final boolean[] decided={false};
                        aiDialog=new AlertDialog.Builder(this).setTitle(getString(R.string.ai_compare)).setMessage(result.optString("Result"))
                            .setNegativeButton(getString(R.string.reject_draft),(x,y)->{decided[0]=true;aiDecision(id,"reject",attempt);})
                            .setPositiveButton(getString(R.string.apply_draft),(x,y)->{decided[0]=true;aiDecision(id,"apply",attempt);}).create();
                        showDialog(aiDialog,()->{if(!decided[0])aiPresentation.cancel(attempt);});
                    });
                });
            }catch(Exception error){if(aiPresentation.current(attempt))status.setText(message(error));}
        }).create();
        showDialog(aiDialog,()->{if(!granted[0])aiPresentation.cancel(attempt);});
    }
    private void aiDecision(String id,String decision,long attempt){
        if(!aiPresentation.current(attempt))return;
        api.request("POST","/ai/jobs/"+id+"/decision",json("Decision",decision),()->aiPresentation.current(attempt),(v,e)->{if(aiPresentation.current(attempt))status.setText(e==null?decision:message(e));});
    }

    private void signIn(){if(pendingAfterOrderSignIn!=null&&pendingAfterOrderView==viewRevision)pendingOrderSignInDispatched=true;else pendingAfterOrderSignIn=null;wallet.start((account,error)->runOnUiThread(()->status.setText(error==null?getString(R.string.loading):message(error))));}
    private void openOriginalOrderLink(OriginalOrderLink link){
        try{
            ProductSession expected=api.session();if(expected==null){showAccount();pendingAfterOrderSignIn=link;pendingAfterOrderView=viewRevision;pendingOrderSignInDispatched=false;status.setText(R.string.wallet_sign_in);return;}
            OriginalOrderLink.Read read=link.begin(expected);retireOriginalOrderRead();cancelOrderAction();cancelPayPresentation();clearAI();viewRevision++;final long view=viewRevision;originalOrderRead=read;
            content.removeAllViews();content.addView(text(getString(R.string.nav_orders),24,true));content.addView(text(link.orderID,14,true));content.addView(text(link.account,12,false));content.addView(text(OriginalOrderLink.CHAIN,12,false));
            LinearLayout result=column();content.addView(result);content.addView(action(getString(R.string.retry),()->openOriginalOrderLink(link)));status.setText(R.string.loading);
            api.request("GET",read.path(),null,()->originalOrderRead==read&&view==viewRevision&&read.current(api.session()),(order,error)->{
                if(originalOrderRead!=read||view!=viewRevision)return;
                if(error!=null){status.setText(message(error));return;}
                try{read.validate(order,api.session());result.removeAllViews();result.addView(orderCard(order));status.setText("");}catch(Exception failure){status.setText(R.string.security_error);}
            });
        }catch(Exception error){status.setText(R.string.security_error);}
    }
    private void handleIntent(Intent intent){Uri data=intent==null?null:intent.getData();if(data==null)return;try{if(BuyerPaymentReview.callbackHint(data.toString())){resumePaymentReadback();return;}}catch(Exception ignored){return;}if("ynxshop".equals(data.getScheme())&&"orders".equals(data.getHost())){try{OriginalOrderLink link=OriginalOrderLink.parse(data.toString());if(wallet.restoring()){pendingOriginalOrderLink=link;pendingOriginalOrderView=viewRevision;status.setText(R.string.loading);}else openOriginalOrderLink(link);}catch(Exception error){status.setText(R.string.security_error);}return;}if("ynxshop".equals(data.getScheme())&&"wallet-auth".equals(data.getHost())&&"/callback".equals(data.getPath()))wallet.complete(data,(account,error)->runOnUiThread(()->{status.setText(error==null?getString(R.string.wallet_active):getString(R.string.security_error)+" "+message(error));if(error==null){reconcileSession();if(originalOrderRead!=null)return;try{if(BuyerPaymentReview.restore(secure,api.session())==null)showAccount();else resumePaymentReadback();}catch(Exception invalid){status.setText(getString(R.string.security_error));}}}));}
    private boolean hasSession(){try{return api.session()!=null;}catch(Exception e){return false;}}
    private boolean isOnline(){ConnectivityManager manager=(ConnectivityManager)getSystemService(CONNECTIVITY_SERVICE);Network network=manager.getActiveNetwork();NetworkCapabilities caps=network==null?null:manager.getNetworkCapabilities(network);return caps!=null&&caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED);}

    private JSONObject findProduct(String id)throws Exception{for(int i=0;i<products.length();i++){JSONObject p=products.getJSONObject(i);if(p.getString("ID").equals(id))return p;}throw new JSONException("product unavailable");}
    private JSONObject findVariant(JSONObject p,String id)throws Exception{JSONArray vs=p.getJSONArray("Variants");for(int i=0;i<vs.length();i++){JSONObject v=vs.getJSONObject(i);if(v.getString("ID").equals(id))return v;}throw new JSONException("variant unavailable");}
    private String formatYNXT(long amount){return getString(R.string.ynxt_amount,NumberFormat.getNumberInstance(getResources().getConfiguration().getLocales().get(0)).format(amount));}
    private JSONObject json(String key,Object value){try{return new JSONObject().put(key,value);}catch(Exception e){return new JSONObject();}}
    private float textScale(){String size=getSharedPreferences("settings",MODE_PRIVATE).getString("text_size","standard");return "compact".equals(size)?.925f:"larger".equals(size)?1.15f:1f;}
    private Spinner textSizeSpinner(){
        String[] values={"compact","standard","larger"};String[] labels={getString(R.string.text_compact),getString(R.string.text_standard),getString(R.string.text_larger)};
        Spinner spinner=new Spinner(this);spinner.setMinimumHeight(dp(48));spinner.setContentDescription(getString(R.string.text_size));
        spinner.setAdapter(new ArrayAdapter<>(this,android.R.layout.simple_spinner_dropdown_item,labels));
        String current=getSharedPreferences("settings",MODE_PRIVATE).getString("text_size","standard");spinner.setSelection(Math.max(0,Arrays.asList(values).indexOf(current)));
        spinner.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener(){public void onItemSelected(AdapterView<?> parent,View view,int position,long id){String selected=values[position];if(!selected.equals(getSharedPreferences("settings",MODE_PRIVATE).getString("text_size","standard"))){getSharedPreferences("settings",MODE_PRIVATE).edit().putString("text_size",selected).apply();recreate();}}public void onNothingSelected(AdapterView<?> parent){}});
        return spinner;
    }
    private TextView text(String value,int size,boolean bold){TextView t=new TextView(this);t.setText(value);t.setTextSize(size*textScale());t.setTextColor(INK);t.setPadding(dp(4),dp(7),dp(4),dp(7));if(bold)t.setTypeface(null,1);return t;}
    private EditText input(String hint){EditText e=new EditText(this);e.setHint(hint);e.setContentDescription(hint);e.setMinHeight(dp(52));e.setTextSize(16*textScale());return e;}
    private Button button(String label){Button b=new Button(this);b.setText(label);b.setAllCaps(false);b.setTextSize(15*textScale());b.setMinHeight(dp(48));b.setContentDescription(label);return b;}
    private Button primary(String label){Button b=button(label);b.setTextColor(Color.WHITE);b.setBackgroundColor(BLUE);return b;}
    private Button primaryWallet(){Button b=primary(hasSession()?getString(R.string.wallet_active):getString(R.string.wallet_sign_in));b.setOnClickListener(v->signIn());return b;}
    private Button nav(String label,View.OnClickListener l){Button b=button(label);b.setOnClickListener(l);return b;}
    private Button action(String label,Runnable action){Button b=button(label);b.setOnClickListener(v->action.run());return b;}
    private LinearLayout row(){LinearLayout l=new LinearLayout(this);l.setOrientation(LinearLayout.HORIZONTAL);l.setGravity(Gravity.CENTER_VERTICAL);return l;}
    private LinearLayout column(){LinearLayout l=new LinearLayout(this);l.setOrientation(LinearLayout.VERTICAL);return l;}
    private android.graphics.drawable.GradientDrawable border(){android.graphics.drawable.GradientDrawable d=new android.graphics.drawable.GradientDrawable();d.setColor(Color.WHITE);d.setStroke(dp(1),LINE);d.setCornerRadius(dp(12));return d;}
    private int dp(int v){return Math.round(v*getResources().getDisplayMetrics().density);}
    private Spinner localeSpinner(String selected){Spinner s=new Spinner(this);List<String> tags=Arrays.asList(LocaleController.TAGS),labels=new ArrayList<>();for(String tag:tags){Locale locale=Locale.forLanguageTag(tag);labels.add(tag.equals("system")?getString(R.string.language_follow_system):tag.equals("zh-CN")?"简体中文":tag.equals("zh-TW")?"繁體中文":locale.getDisplayName(locale));}s.setAdapter(new ArrayAdapter<>(this,android.R.layout.simple_spinner_dropdown_item,labels));s.setSelection(Math.max(0,tags.indexOf(selected)));return s;}
    private interface TagAction{void run(String tag);}
    private AdapterView.OnItemSelectedListener selection(TagAction action){return new AdapterView.OnItemSelectedListener(){public void onItemSelected(AdapterView<?>p,View v,int position,long id){action.run(LocaleController.TAGS[position]);}public void onNothingSelected(AdapterView<?>p){}};}
}
