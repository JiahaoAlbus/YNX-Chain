// Feed the unsigned body through the exact Android canonical DATA parser.
// This does not link a signer or produce a registration or attestation.
#include "MobileCanonicalDATA.hpp"
#include <cassert>
#include <iostream>
#include <iterator>
namespace data=ynx::auth::mobile::qualified::data;
int main(){
 std::vector<uint8_t> input((std::istreambuf_iterator<char>(std::cin)),{});
 auto e=data::parseCanonical(input,65536);
 e.keys({"version","purpose","rootId","rootOwner","sourceId","service","productId","platform","applicationId",
   "gatewayOrigin","registryDigest","profileOwner","currentOwner","endpoint","spki","currentStatePath",
   "operations","issuedAtMs","expiresAtMs"});
 assert(e.at("platform").text()=="android"&&e.at("productId").text()=="wallet");
 assert(e.at("applicationId").text()=="com.ynxweb4.wallet");
 assert(e.at("operations").a.size()==3);
 std::cout<<data::canonical(e);
}
