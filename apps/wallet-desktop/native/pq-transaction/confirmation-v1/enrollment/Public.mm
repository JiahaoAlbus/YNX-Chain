// Public parser only. No signing or Keychain implementation is linked here.
#include "Protocol.hpp"
#include <iostream>
int main(int argc,char** argv){
  using namespace ynx::wallet::profile;
  using ynx::wallet::confirmation::enrollment::Challenge;
  @autoreleasepool{
    @try {
      try{
        require(argc==5,argument);
        std::string line,packet;
        require(std::getline(std::cin,line)&&std::getline(std::cin,packet)&&std::cin.peek()==EOF,argument);
        ynx::wallet::confirmation::enrollment::checkProbe(line+"\n",argv[4]);
        const Challenge request(line+"\n",packet,argv[1],argv[2]);
        request.active(ynx::wallet::profile::decimal(argv[3]));
        std::cout<<request.message;
        return 0;
      }catch(const Failure& e){std::cerr<<e.code<<"\n";return 1;}
    }@catch(NSException*){return 2;}
  }
}
