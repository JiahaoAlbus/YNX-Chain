package com.ynxweb4.shop;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import static org.junit.Assert.*;

public class CartPricingTest {
 @Test public void missingCatalogRecoversWithoutChangingTheOriginalCart()throws Exception{
  JSONArray cart=new JSONArray().put(new JSONObject().put("ProductID","product").put("VariantID","variant").put("Quantity",2));String original=cart.toString();
  assertFalse(CartPricing.calculate(cart,new JSONArray()).complete);
  JSONArray catalog=new JSONArray().put(new JSONObject().put("ID","product").put("Title","Original item").put("Variants",new JSONArray().put(new JSONObject().put("ID","variant").put("PriceYNXT",24))));
  CartPricing.Result result=CartPricing.calculate(cart,catalog);assertTrue(result.complete);assertEquals(48,result.total);assertEquals("Original item",result.lines.get(0).title);assertEquals(original,cart.toString());
 }
 @Test public void ambiguousOrOverflowingAmountsNeverBecomeACompleteTotal()throws Exception{
  JSONObject item=new JSONObject().put("ProductID","p").put("VariantID","v").put("Quantity",2),variant=new JSONObject().put("ID","v").put("PriceYNXT",Long.MAX_VALUE),product=new JSONObject().put("ID","p").put("Title","Item").put("Variants",new JSONArray().put(variant));
  assertFalse(CartPricing.calculate(new JSONArray().put(item),new JSONArray().put(product)).complete);
  variant.put("PriceYNXT",1);assertFalse(CartPricing.calculate(new JSONArray().put(item),new JSONArray().put(product).put(new JSONObject(product.toString()))).complete);
  product.getJSONArray("Variants").put(new JSONObject(variant.toString()));assertFalse(CartPricing.calculate(new JSONArray().put(item),new JSONArray().put(product)).complete);
 }
}
