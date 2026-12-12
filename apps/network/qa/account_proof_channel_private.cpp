#include "account_proof_channel_private.hpp"
#include <algorithm>
#include <atomic>
#include <cerrno>
#include <climits>
#include <condition_variable>
#include <fcntl.h>
#include <mutex>
#include <poll.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <unistd.h>

namespace ynx::network::accountproof {
namespace {
bool alive(Deadline d) { return std::chrono::steady_clock::now() < d; }
Deadline checkDeadline(Deadline requested) {
  return std::min(requested, std::chrono::steady_clock::now() + std::chrono::seconds(2));
}
size_t payloadLength(const uint8_t* h) {
  size_t n = 0;
  for (size_t i = originalHeaderBytes - 4; i < originalHeaderBytes; ++i) n = (n << 8) | h[i];
  return n;
}
bool sameSocket(int fd, uint64_t device, uint64_t inode) {
  struct stat st{};
  return fd >= 3 && fstat(fd, &st) == 0 && S_ISSOCK(st.st_mode) &&
         uint64_t(st.st_dev) == device && uint64_t(st.st_ino) == inode && inode != 0;
}
}
struct GenuineAccountChannel::Impl {
  mutable std::mutex mutex;
  std::condition_variable joined;
  int fd;
  uint64_t device, inode;
  current4launch::Readback data;
  current4launch::IndependentImages pins;
  std::atomic<bool> retired{false};
  bool active = false, closed = false, closeUnknown = false;
  bool nativeCreated=false;
  Failure first = Failure::None;
  Impl(int f, uint64_t d, uint64_t i, const current4launch::Readback& r,
       const current4launch::IndependentImages& p): fd(f),device(d),inode(i),data(r),pins(p) {}
  void fail(Failure f) { if (first == Failure::None) first = f; }
  bool validate(Deadline d) {
    if (!alive(d)) { fail(Failure::Deadline); return false; }
    if (!sameSocket(fd,device,inode)) { fail(Failure::Custody); return false; }
    const int status=fcntl(fd,F_GETFL), flags=fcntl(fd,F_GETFD);
    if (status<0||!(status&O_NONBLOCK)||flags<0||!(flags&FD_CLOEXEC)) { fail(Failure::Custody); return false; }
    const bool valid=nativeCreated?current4launch::detail::validateNativeCreatedScopeEndpoint(data,pins,fd,device,inode,checkDeadline(d)):current4launch::detail::validateInheritedEndpoint(data,pins,fd,device,inode,checkDeadline(d));
    if (!valid) {
      fail(Failure::Identity); return false;
    }
    return true;
  }
  LocalDrain drain() const { return {!active,closed&&!closeUnknown,false,false,first}; }
  void shutdownOriginal() {
    if (sameSocket(fd,device,inode)) {
      if (shutdown(fd,SHUT_RDWR) && errno != ENOTCONN) { closeUnknown = true; fail(Failure::CloseUnknown); }
    } else if (!closed) { closeUnknown = true; fail(Failure::Custody); }
  }
};
GenuineAccountChannel::GenuineAccountChannel(int fd,uint64_t dev,uint64_t ino,
    const current4launch::Readback& data,const current4launch::IndependentImages& pins)
    : impl_(new Impl(fd,dev,ino,data,pins)) {}
GenuineAccountChannel::GenuineAccountChannel(int fd,uint64_t dev,uint64_t ino,
 const current4launch::Readback&data,const current4launch::IndependentImages&pins,
 const freshscope::NativeCreatorOrigin&):impl_(new Impl(fd,dev,ino,data,pins)){impl_->nativeCreated=true;}
GenuineAccountChannel::~GenuineAccountChannel() {
  // A destructor must not free mutex/state while the real I/O flight is still
  // unwinding. Retirement interrupts nonblocking poll/read; keep its debt held.
  retire();
  { std::unique_lock<std::mutex> l(impl_->mutex); impl_->joined.wait(l,[this]{return !impl_->active;}); }
  (void)close(std::chrono::steady_clock::now()+std::chrono::seconds(2));
}
bool GenuineAccountChannel::current() { return current(std::chrono::steady_clock::now()+std::chrono::seconds(2)); }
bool GenuineAccountChannel::current(Deadline d) {
  std::lock_guard<std::mutex> l(impl_->mutex);
  auto& i=*impl_;
  if (i.retired || i.closed || i.first!=Failure::None) return false;
  if (!i.validate(d)) { i.retired=true; i.shutdownOriginal(); return false; }
  return true;
}
void GenuineAccountChannel::retire() {
  std::lock_guard<std::mutex> l(impl_->mutex);
  impl_->retired=true;
  if (!impl_->closed) impl_->shutdownOriginal();
  impl_->joined.notify_all();
}
LocalDrain GenuineAccountChannel::join(Deadline d) {
  std::unique_lock<std::mutex> l(impl_->mutex);
  if (!impl_->retired) return {false,false,false,false,Failure::Retired};
  if (!impl_->joined.wait_until(l,d,[this]{return !impl_->active;})) return impl_->drain();
  return impl_->drain();
}
LocalDrain GenuineAccountChannel::close(Deadline d) {
  retire();
  auto result=join(d);
  if (!result.localUsersDrained) return result;
  std::lock_guard<std::mutex> l(impl_->mutex);
  auto& i=*impl_;
  if (!i.closed) {
    if (!sameSocket(i.fd,i.device,i.inode)) { i.closeUnknown=true; i.fail(Failure::Custody); }
    else {
      // Never retry an ambiguous close: its descriptor might have been reused.
      const int fd=i.fd; i.fd=-1;
      if (::close(fd)) { i.closeUnknown=true; i.fail(Failure::CloseUnknown); }
      else i.closed=true;
    }
  }
  return i.drain();
}
bool GenuineAccountChannel::isClosed() const { std::lock_guard<std::mutex> l(impl_->mutex); return impl_->closed&&!impl_->active&&!impl_->closeUnknown; }
Failure GenuineAccountChannel::firstFailure() const { std::lock_guard<std::mutex> l(impl_->mutex); return impl_->first; }
ExchangeResult GenuineAccountChannel::originalFrameExchange(const Bytes& request,Bytes& reply,Deadline deadline) {
  ExchangeResult result;
  auto& i=*impl_;
  {
    std::lock_guard<std::mutex> l(i.mutex);
    if (i.retired||i.closed||i.first!=Failure::None) { result.failure=Failure::Retired; return result; }
    if (i.active) { result.failure=Failure::Busy; return result; }
    if (request.size()<originalHeaderBytes || request.size()>maxOriginalFrameBytes ||
        payloadLength(request.data())>maxOriginalPayloadBytes ||
        payloadLength(request.data())!=request.size()-originalHeaderBytes) {
      result.failure=Failure::FrameBound; return result;
    }
    if (!i.validate(deadline)) { i.retired=true; i.shutdownOriginal(); result.failure=i.first; return result; }
    i.active=true;
  }
  Bytes candidate;
  Failure failure=Failure::None;
  auto transfer=[&](uint8_t* bytes,size_t count,bool writing,size_t& total)->bool {
    while (count) {
      if (i.retired) { failure=Failure::Retired; return false; }
      if (!alive(deadline)) { failure=Failure::Deadline; return false; }
      if (!sameSocket(i.fd,i.device,i.inode)) { failure=Failure::Custody; return false; }
      const int status=fcntl(i.fd,F_GETFL);
      if (status<0||!(status&O_NONBLOCK)) { failure=Failure::Custody; return false; }
      ssize_t n;
      if (writing) {
#ifdef MSG_NOSIGNAL
        n=send(i.fd,bytes,count,MSG_NOSIGNAL);
#else
        n=send(i.fd,bytes,count,0);
#endif
      } else n=recv(i.fd,bytes,count,0);
      if (n>0) { total+=size_t(n); bytes+=n; count-=size_t(n); continue; }
      if (n<0&&errno==EINTR) continue;
      if (n==0 || (errno!=EAGAIN&&errno!=EWOULDBLOCK)) { failure=Failure::Unknown; return false; }
      const auto left=std::chrono::duration_cast<std::chrono::milliseconds>(deadline-std::chrono::steady_clock::now()).count();
      pollfd p{i.fd,short(writing?POLLOUT:POLLIN),0};
      int r=poll(&p,1,int(std::max<int64_t>(1,std::min<int64_t>(50,left))));
      if (r<0&&errno!=EINTR) { failure=Failure::Unknown; return false; }
      if (r>0&&(p.revents&POLLNVAL)) { failure=Failure::Custody; return false; }
    }
    return true;
  };
  try {
    if (transfer(const_cast<uint8_t*>(request.data()),request.size(),true,result.requestBytesWritten)) {
      candidate.resize(originalHeaderBytes);
      if (transfer(candidate.data(),candidate.size(),false,result.replyBytesRead)) {
        const size_t body=payloadLength(candidate.data());
        if (body>maxOriginalPayloadBytes) failure=Failure::FrameBound;
        else {
          candidate.resize(originalHeaderBytes+body);
          if (body) (void)transfer(candidate.data()+originalHeaderBytes,body,false,result.replyBytesRead);
        }
      }
    }
  } catch (...) { failure=Failure::Unknown; }
  {
    std::lock_guard<std::mutex> l(i.mutex);
    // Validate original physical ownership after all bytes, before publishing.
    // Native/Auth must additionally AND their SAME Source before/after window.
    try {
      if (failure==Failure::None && (i.retired||!i.validate(deadline))) failure=i.retired?Failure::Retired:i.first;
    } catch (...) { failure=Failure::Unknown; }
    if (failure==Failure::None) { reply.swap(candidate); result.complete=true; }
    else {
      result.unknown=result.requestBytesWritten!=0;
      result.failure=failure;
      i.fail(failure); i.retired=true; i.shutdownOriginal();
    }
    i.active=false;
    i.joined.notify_all();
  }
  return result;
}
}
