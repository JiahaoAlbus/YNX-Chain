// Public data only. This target excludes WalletConfirmation.mm and its
// Keychain, LocalAuthentication and Node bindings.
#include "Proposal.hpp"
#include <cassert>
#include <iostream>
#ifdef NDEBUG
#error Assertions must remain enabled
#endif
using namespace ynx::wallet::confirmation;
template<class F> static void refused(F f){try{f();assert(false);}catch(const Failure&){}}
static void rows(){
  const string uid="501",cd=string(40,'a');
  const auto enrollment=encode({authorization,uid,wallet,cd,"enroll","first"});
  const auto point="04"+string(128,'a');
  const auto active=encode({authorization,uid,wallet,cd,"active",point});
  assert(Approval(enrollment,501,Action::create).enrolling);
  assert(Approval(enrollment,501,Action::read).pin=="first");
  assert(!Approval(active,501,Action::read).enrolling);
  assert(Approval(active,501,Action::sign).pin==point);
  refused([&]{Approval row(active,501,Action::create);});
  refused([&]{Approval row(enrollment,501,Action::sign);});
  refused([&]{Approval row(active,502,Action::sign);});
  refused([&]{Approval row(active+"\n",501,Action::sign);});
  refused([&]{Approval row(encode({authorization,uid,wallet,cd,"active","first"}),501,Action::read);});
  refused([&]{Approval row(encode({authorization,uid,"developer",cd,"active",point}),501,Action::sign);});
  refused([&]{Approval row(encode({authorization,uid,wallet,string(40,'0'),"active",point}),501,Action::sign);});
}
int main(int argc,char** argv){
  @autoreleasepool{
    rows();
    if(argc!=4)return 2;
    try{
      std::string packet((std::istreambuf_iterator<char>(std::cin)),{});
      auto review=inspect(argv[1],packet,ynx::wallet::profile::decimal(argv[3]));
      std::cout<<confirmationMessage("501",argv[2],argv[1],packet)<<"\n"<<text(review.display())<<"\n";
      return 0;
    }catch(const Failure& e){std::cerr<<e.code<<"\n";return 1;}
  }
}
