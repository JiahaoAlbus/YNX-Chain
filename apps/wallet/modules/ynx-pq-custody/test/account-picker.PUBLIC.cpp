// PUBLIC UI callback seam only. No real account inventory, Root, Source,
// approval, credential, OS UI or protected selected7 factory is exercised.
#include "NativeAccountPicker.h"
#include "PendingSelection.h"
#include <atomic>
#include <cassert>
#include <functional>
#include <future>
#include <iostream>
#include <thread>
using namespace ynx::mobilepq::picker;
namespace {
std::atomic<int>shows{0},dismisses{0};int32_t showCode=0;
std::function<void(uint64_t)>onShow;
std::vector<std::string>lastLabels;
const AccountChoice choice{"0x"+std::string(40,'a'),std::string(64,'b'),"PUBLIC-original"};
uint64_t sequence=1;
struct Fixture {
 const uint64_t binding=sequence++;
 Fixture(){shows=0;dismisses=0;showCode=0;onShow={};lastLabels.clear();assert(bindRuntime(binding));}
 ~Fixture(){retireRuntime(binding);assert(releaseRuntime(binding));}
 uint64_t openOne(uint32_t timeout=10000){uint64_t ticket=0;assert(!open(binding,{choice},timeout,&ticket)&&ticket);return ticket;}
 void dispose(uint64_t ticket){assert(close(ticket)==pending);assert(releaseClosed(ticket)==pending);presentationClosed(ticket);assert(!close(ticket)&&!releaseClosed(ticket));}
};
template<class F>void control(const char*label,F run){run();std::cout<<"PASS "<<label<<"\n";}
}
namespace ynx::mobilepq::picker {
int32_t platformShow(uint64_t ticket,const std::vector<std::string>&rows)noexcept {++shows;lastLabels=rows;if(onShow)onShow(ticket);return showCode;}
void platformDismiss(uint64_t)noexcept {++dismisses;}
}
int main(){
 control("unbound runtime never posts a picker",[]{uint64_t id=0;assert(open(1,{choice},1000,&id)==unavailable&&!id&&!shows);assert(!bindRuntime(0));});
 control("runtime binding cannot be replaced or rewound",[]{Fixture f;assert(bindRuntime(f.binding));assert(!bindRuntime(f.binding+1));retireRuntime(f.binding);assert(!bindRuntime(f.binding));});
 control("only finite canonical public choices reach platform UI",[]{Fixture f;for(auto bad:{AccountChoice{"17",choice.network,choice.originalOperation},AccountChoice{choice.account,"0x"+choice.network,choice.originalOperation},AccountChoice{choice.account,choice.network,"a\nb"}}){uint64_t id=0;assert(open(f.binding,{bad},1000,&id)==invalid&&!id);}uint64_t id=0;assert(open(f.binding,{},1000,&id)==invalid);assert(open(f.binding,{choice,choice},1000,&id)==invalid);assert(open(f.binding,std::vector<AccountChoice>(21,choice),1000,&id)==invalid);assert(open(f.binding,{choice},999,&id)==invalid);assert(open(f.binding,{choice},120001,&id)==invalid);assert(open(f.binding,{choice},1000,nullptr)==invalid);id=17;assert(open(f.binding,{choice},1000,&id)==invalid&&id==17);assert(!shows);});
 control("selection returns only original row index and preserves public labels",[]{Fixture f;uint64_t id=f.openOne();assert(lastLabels.size()==1&&lastLabels[0].find(choice.account)!=std::string::npos&&lastLabels[0].find(choice.network)!=std::string::npos&&lastLabels[0].find(choice.originalOperation)!=std::string::npos);assert(presentationCurrent(id));assert(selected(id,0,0));uint32_t row=99;assert(!wait(id,&row)&&row==0);assert(!presentationCurrent(id)&&!selected(id,0,0));f.dispose(id);});
 control("ticket is adopted before a synchronous platform callback",[]{Fixture f;onShow=[](uint64_t id){assert(presentationCurrent(id)&&selected(id,0,0));presentationClosed(id);};uint64_t id=f.openOne();uint32_t row=99;assert(!wait(id,&row)&&row==0);assert(!close(id)&&!releaseClosed(id));});
 control("invalid row cannot become a response",[]{Fixture f;uint64_t id=f.openOne();assert(!selected(id,1,0)&&presentationCurrent(id));assert(selected(id,0,cancelled));uint32_t row=99;assert(wait(id,&row)==cancelled&&row==99);f.dispose(id);});
 control("user dismissal without choice yields cancellation only",[]{Fixture f;auto id=f.openOne();presentationClosed(id);uint32_t row=99;assert(wait(id,&row)==cancelled&&row==99);assert(releaseClosed(id)==pending);assert(!close(id)&&!releaseClosed(id));});
 control("close request is not a platform closed ACK",[]{Fixture f;auto id=f.openOne();assert(close(id)==pending);assert(dismisses==1&&!presentationCurrent(id));assert(releaseClosed(id)==pending);retireRuntime(f.binding);assert(!releaseRuntime(f.binding));presentationClosed(id);assert(!releaseClosed(id));});
 control("platform failure before posting still adopts closeable original",[]{Fixture f;showCode=unavailable;uint64_t id=0;assert(open(f.binding,{choice},1000,&id)==unavailable&&id);uint32_t row=99;assert(wait(id,&row)==cancelled&&row==99);assert(!close(id)&&!releaseClosed(id));});
 control("foreign thread cannot wait close or release an original picker",[]{Fixture f;auto id=f.openOne();std::thread peer([&]{uint32_t row=99;assert(wait(id,&row)==wrongThread&&row==99);assert(close(id)==wrongThread&&releaseClosed(id)==wrongThread);});peer.join();assert(presentationCurrent(id));f.dispose(id);});
 control("retired runtime ignores late selection and blocks new work",[]{Fixture f;auto id=f.openOne();retireRuntime(f.binding+1);assert(presentationCurrent(id));retireRuntime(f.binding);assert(!selected(id,0,0)&&!presentationCurrent(id));uint64_t extra=0;assert(open(f.binding,{choice},1000,&extra)==unavailable&&!extra);uint32_t row=99;assert(wait(id,&row)==cancelled&&row==99);f.dispose(id);});
 control("app retire wakes a blocked native actor without freeing UI debt",[]{Fixture f;std::promise<uint64_t>opened;std::promise<void>retained,ack;auto gate=ack.get_future();std::thread actor([&]{auto id=f.openOne();opened.set_value(id);uint32_t row=99;assert(wait(id,&row)==cancelled&&row==99);assert(close(id)==pending&&releaseClosed(id)==pending);retained.set_value();gate.wait();assert(!close(id)&&!releaseClosed(id));});auto id=opened.get_future().get();retireRuntime(f.binding);retained.get_future().get();assert(!releaseRuntime(f.binding));presentationClosed(id);ack.set_value();actor.join();});
 control("expiry dismisses original UI and cannot select or erase debt",[]{Fixture f;auto id=f.openOne(1000);uint32_t row=99;assert(wait(id,&row)==expired&&row==99);assert(!selected(id,0,0)&&!presentationCurrent(id)&&dismisses>0);f.dispose(id);});
 control("bounded UI debt cannot be hidden by opening replacement",[]{Fixture f;std::vector<uint64_t>ids;for(int i=0;i<32;++i)ids.push_back(f.openOne());uint64_t extra=0;assert(open(f.binding,{choice},1000,&extra)==capacity&&!extra);retireRuntime(f.binding);assert(!releaseRuntime(f.binding));for(auto id:ids)f.dispose(id);});
 control("released ticket callbacks cannot target a later picker",[]{Fixture f;auto old=f.openOne();f.dispose(old);auto current=f.openOne();assert(current!=old&&!selected(old,0,0));presentationClosed(old);assert(presentationCurrent(current));uint32_t row=99;assert(wait(old,&row)==invalid&&close(old)==invalid&&releaseClosed(old)==invalid);f.dispose(current);});
 control("closed old runtime cannot release or cancel new runtime",[]{const auto old=sequence-1;Fixture f;retireRuntime(old);assert(!releaseRuntime(old)&&!bindRuntime(old));auto id=f.openOne();assert(presentationCurrent(id));f.dispose(id);});
 control("dismissal and epoch required before a row is adopted",[]{
  Fixture f;auto original=snapshot(),epoch=original;auto id=f.openOne();
  assert(current(original)&&selected(id,0,0));
  std::thread ui([id]{presentationClosed(id);});
  uint32_t row=99;assert(!takeDismissed(id,epoch,&row)&&row==0);ui.join();
  assert(!current(original)&&current(epoch));assert(takeDismissed(id,epoch,&row)==cancelled);
  assert(!close(id)&&!releaseClosed(id));invalidateSelections();assert(!current(epoch));
 });
 control("revocation between row selection and dismissal suppresses delivery",[]{
  Fixture f;auto epoch=snapshot();auto id=f.openOne();assert(selected(id,0,0));invalidateSelections();
  uint32_t row=98;assert(takeDismissed(id,epoch,&row)==cancelled&&row==98&&!current(epoch));f.dispose(id);
 });
 control("prior epoch or foreign actor cannot consume a later choice",[]{
  Fixture f;auto old=snapshot();invalidateSelections();auto now=snapshot();auto id=f.openOne();
  assert(selected(id,0,0));presentationClosed(id);
  uint32_t row=97;assert(takeDismissed(id,old,&row)==cancelled&&row==97);
  std::thread other([&]{assert(takeDismissed(id,now,&row)==wrongThread);});other.join();
  assert(takeDismissed(id,now,&row)==0&&row==0);assert(!close(id)&&!releaseClosed(id));
 });
 control("cancel and subsequent physical UI closure can drain in one worker close",[]{
  Fixture f;auto epoch=snapshot();const auto id=f.openOne();uint32_t row=51;
  assert(selected(id,0,cancelled)&&takeDismissed(id,epoch,&row)==cancelled&&row==51);
  std::thread ui([id]{while(!dismisses.load())std::this_thread::yield();presentationClosed(id);});
  const auto rc=closeAwaitDismissal(id,2000);ui.join();
  assert(rc==ok&&dismisses==1&&releaseClosed(id)==ok);
 });
 control("missing dismissal never fabricates release or a second selection",[]{
  Fixture f;auto id=f.openOne();assert(closeAwaitDismissal(id,0)==invalid);
  std::thread foreign([id]{assert(closeAwaitDismissal(id,1)==wrongThread);});foreign.join();
  assert(closeAwaitDismissal(id,5)==pending&&releaseClosed(id)==pending);
  assert(!selected(id,0,0));presentationClosed(id);assert(!releaseClosed(id));
 });
 control("revoking a queued transfer prevents first presentation",[]{
  Fixture f;auto selection=std::make_shared<PendingSelection>();
  selection->stop();PendingSelectionScope scope(selection);
  uint64_t id=0;assert(open(f.binding,{choice},1000,&id)==cancelled&&!id&&!shows&&!dismisses);
 });
 control("revocation wakes its ticket only and still requires physical closure",[]{
  Fixture f;auto other=f.openOne();auto selection=std::make_shared<PendingSelection>();
  PendingSelectionScope scope(selection);auto id=f.openOne();auto epoch=snapshot();
  std::thread revoker([&]{selection->stop();selection->stop();});
  uint32_t row=57;assert(takeDismissed(id,epoch,&row)==cancelled&&row==57);revoker.join();
  assert(dismisses==1&&!presentationCurrent(id)&&!selected(id,0,0)&&releaseClosed(id)==pending);
  assert(presentationCurrent(other));f.dispose(id);f.dispose(other);
 });
 control("revocation after a choice cannot be superseded by its dismissal callback",[]{
  Fixture f;auto selection=std::make_shared<PendingSelection>();PendingSelectionScope scope(selection);
  auto id=f.openOne();auto epoch=snapshot();assert(selected(id,0,0));selection->stop();
  presentationClosed(id);uint32_t row=56;assert(takeDismissed(id,epoch,&row)==cancelled&&row==56);
  assert(!close(id)&&!releaseClosed(id));
 });
 control("after dismissal only the pending first review loses its actor epoch",[]{
  Fixture f;auto selection=std::make_shared<PendingSelection>();auto epoch=snapshot();
  {
   PendingSelectionScope scope(selection);auto id=f.openOne();assert(selected(id,0,0));
   presentationClosed(id);uint32_t row=55;assert(!takeDismissed(id,epoch,&row)&&row==0);
   assert(!close(id)&&!releaseClosed(id)&&current(epoch));
   std::thread revoker([&]{selection->stop();});revoker.join();
   assert(!current(epoch)&&!dismisses);
  }
  assert(current(epoch));auto next=f.openOne();selection->stop();assert(presentationCurrent(next));f.dispose(next);
 });
 std::cout<<"25 PUBLIC picker lifetime controls passed; no real UI/account/Source/approval claim\n";
}
