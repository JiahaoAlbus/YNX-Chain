export function originalStoreProducts(storeID,response){
 if(typeof storeID!=='string'||!storeID||!response||response.StoreID!==storeID||response.QueryOnly!==true||!Array.isArray(response.products))throw new Error('Original store catalog unavailable.');
 if(response.products.some(product=>!product||product.StoreID!==storeID))throw new Error('Original store catalog changed.');
 return response.products;
}
