package com.ynxweb4.shop;

import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

// Presentation only: the server remains authoritative for checkout pricing.
final class CartPricing {
 static final class Line {final String title;final long quantity,amount;Line(String title,long quantity,long amount){this.title=title;this.quantity=quantity;this.amount=amount;}}
 static final class Result {final List<Line> lines;final long total;final boolean complete;Result(List<Line> lines,long total,boolean complete){this.lines=lines;this.total=total;this.complete=complete;}}
 static Result calculate(JSONArray cart,JSONArray catalog){
  List<Line> lines=new ArrayList<>();long total=0;boolean complete=cart!=null&&catalog!=null;
  if(cart==null)return new Result(lines,0,false);
  for(int i=0;i<cart.length();i++){
   Line line=null;
   try{
    JSONObject item=cart.getJSONObject(i),product=null,variant=null;String productID=item.getString("ProductID"),variantID=item.getString("VariantID");
    if(catalog==null)throw new IllegalArgumentException("catalog unavailable");
    for(int j=0;j<catalog.length();j++){JSONObject candidate=catalog.getJSONObject(j);if(productID.equals(candidate.getString("ID"))){if(product!=null)throw new IllegalArgumentException("ambiguous product");product=candidate;}}
    if(product==null)throw new IllegalArgumentException("product unavailable");JSONArray variants=product.getJSONArray("Variants");
    for(int j=0;j<variants.length();j++){JSONObject candidate=variants.getJSONObject(j);if(variantID.equals(candidate.getString("ID"))){if(variant!=null)throw new IllegalArgumentException("ambiguous variant");variant=candidate;}}
    if(variant==null)throw new IllegalArgumentException("variant unavailable");long price=variant.getLong("PriceYNXT"),quantity=item.getLong("Quantity");if(price<=0||quantity<1||quantity>20)throw new IllegalArgumentException("invalid amount");
    long amount=Math.multiplyExact(price,quantity);total=Math.addExact(total,amount);line=new Line(product.getString("Title"),quantity,amount);
   }catch(Exception invalid){complete=false;}
   lines.add(line);
  }
  return new Result(lines,total,complete);
 }
 private CartPricing(){}
}
