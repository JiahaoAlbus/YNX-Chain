#pragma once
#include "ProtectedMobilePQ.h"
#include <string>

struct YNXMobilePQSelectedOriginal;
namespace ynx::mobilepq::android_selection {
// Public UI constraints may only reject a transfer. Authority, message,
// network, nonce and the prompt always come from the selected Auth row.
struct TransferIntent {
 std::string from,to,amount,fee,chainId;
 bool valid()const {
  auto address=[](const std::string& s){
   return s.size()==42&&s.compare(0,2,"0x")==0&&
     s.find_first_not_of("0123456789abcdef",2)==std::string::npos&&
     s.find_first_not_of('0',2)!=std::string::npos;
  };
  return address(from)&&address(to)&&from!=to&&chainId=="6423"&&fee=="1"&&
    !amount.empty()&&amount.size()<=19&&amount[0]!='0'&&
    amount.find_first_not_of("0123456789")==std::string::npos&&
    (amount.size()!=19||amount<="9223372036854775806");
 }
};
__attribute__((visibility("hidden"))) std::string reviewedTransferNetwork()noexcept;
__attribute__((visibility("hidden"))) int32_t captureTransfer(const TransferIntent&,YNXMobilePQCapture**);
__attribute__((visibility("hidden"))) int32_t selectTransfer(const TransferIntent&,YNXMobilePQSelectedOriginal**)noexcept;
}
