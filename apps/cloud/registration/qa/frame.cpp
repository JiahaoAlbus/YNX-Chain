// Compile against the pinned, unprivileged SDK R3 DATA implementation.
#include "decision.hpp"
#include <cstdio>
using namespace ynx::sdk::e11;
int main() {
  Registration r{};
  Subject s{};
  std::array<Digest,6> fields{};
  unsigned char n = 1;
  for(auto& d : fields) d.fill(n++);
  r.request=fields[0];
  r.review=reviewDigest(fields);
  for(auto* d : {&r.sourceCurrent,&r.scope,&r.project,&r.publisher,&r.issuer,
       &r.ledgerCurrent,&r.signerProfile,&r.journalIdentity,&r.sdkPrefix,&r.overlay,
       &r.originalGroup,&r.packagedGroup,&r.installedImage,&s.sourceID,&s.instanceID,
       &s.installationID,&s.operationID,&s.receiverRole,&s.submitterPrincipal}) d->fill(n++);
  s.publisherEpoch=0x0102030405060708ULL;
  s.issuerEpoch=0xffeeddbb99887766ULL;
  for(auto b : subjectDigest(r,s)) std::printf("%02x",b);
  std::puts("");
}
