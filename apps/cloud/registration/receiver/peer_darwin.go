//go:build darwin && arm64 && cgo && ide_installer_review && ide_installer_receiver

package developerauthority

/*
#cgo LDFLAGS: -framework CoreFoundation -framework Security -lbsm
#include <CoreFoundation/CoreFoundation.h>
#include <Security/Security.h>
#include <bsm/libbsm.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <poll.h>
#include <string.h>
#include <unistd.h>

typedef struct {
    audit_token_t audit;
    uint32_t uid;
    uint8_t cdhash[20];
} ynx_peer;

static int ynx_connected_peer(int fd, audit_token_t *token) {
    struct sockaddr_un addr = {0};
    socklen_t size = sizeof(addr);
    if (getpeername(fd,(struct sockaddr *)&addr,&size) || addr.sun_family != AF_UNIX) return 0;
    int kind = 0;
    size = sizeof(kind);
    if (getsockopt(fd,SOL_SOCKET,SO_TYPE,&kind,&size) || kind != SOCK_STREAM) return 0;
    size = sizeof(*token);
    if (getsockopt(fd,SOL_LOCAL,LOCAL_PEERTOKEN,token,&size) || size!=sizeof(*token)) return 0;
    struct pollfd watch = {.fd=fd,.events=POLLIN};
    if (poll(&watch,1,0)<0 || (watch.revents & (POLLHUP|POLLNVAL|POLLERR))) return 0;
    if (watch.revents & POLLIN) {
        char b;
        if (recv(fd,&b,1,MSG_PEEK|MSG_DONTWAIT)<=0) return 0;
    }
    return audit_token_to_pid(*token)>0 && audit_token_to_pid(*token)!=getpid();
}

// Validate the connected process, never a caller-supplied PID or file name.
// No signing identity, secret or certificate is loaded by this reader.
static int ynx_read_peer(int fd, ynx_peer *out) {
    audit_token_t first, last;
    if (!ynx_connected_peer(fd,&first)) return 0;
    CFDataRef audit = CFDataCreate(NULL,(const UInt8 *)&first,sizeof(first));
    if (!audit) return 0;
    const void *keys[]={kSecGuestAttributeAudit};
    const void *values[]={audit};
    CFDictionaryRef attributes = CFDictionaryCreate(NULL,keys,values,1,
        &kCFTypeDictionaryKeyCallBacks,&kCFTypeDictionaryValueCallBacks);
    CFRelease(audit);
    if (!attributes) return 0;
    SecCodeRef guest = NULL;
    OSStatus status=SecCodeCopyGuestWithAttributes(NULL,attributes,kSecCSDefaultFlags,&guest);
    CFRelease(attributes);
    if(status!=errSecSuccess || !guest) return 0;
    CFDictionaryRef info = NULL;
    int ok=0;
    if (SecCodeCheckValidity(guest,kSecCSDefaultFlags,NULL)==errSecSuccess &&
        SecCodeCopySigningInformation(guest,kSecCSDefaultFlags,&info)==errSecSuccess && info) {
        CFDataRef digest=(CFDataRef)CFDictionaryGetValue(info,kSecCodeInfoUnique);
        if(digest && CFGetTypeID(digest)==CFDataGetTypeID() &&
           CFDataGetLength(digest)==sizeof(out->cdhash) &&
           ynx_connected_peer(fd,&last) && !memcmp(&first,&last,sizeof(first))) {
            out->audit=first;
            out->uid=audit_token_to_euid(first);
            memcpy(out->cdhash,CFDataGetBytePtr(digest),sizeof(out->cdhash));
            ok=1;
        }
    }
    if(info) CFRelease(info);
    CFRelease(guest);
    return ok;
}
*/
import "C"

import (
	"context"
	"crypto/sha256"
	"net"
	"unsafe"
)

// Retained by the local privileged operator. Connection ownership is
// exclusive. Obtain the required pins independently of this observation.
type macPeerFacts struct {
	uid    uint32
	cdhash [20]byte
	audit  [32]byte
}

func observeMacPeer(conn *net.UnixConn) (macPeerFacts, error) {
	var result macPeerFacts
	if conn == nil {
		return result, ErrDenied
	}
	raw, err := conn.SyscallConn()
	if err != nil {
		return result, ErrUnknown
	}
	var v C.ynx_peer
	var ok bool
	if err = raw.Control(func(fd uintptr) { ok = C.ynx_read_peer(C.int(fd), &v) == 1 }); err != nil || !ok {
		return result, ErrUnknown
	}
	result.uid = uint32(v.uid)
	result.cdhash = *(*[20]byte)(unsafe.Pointer(&v.cdhash[0]))
	result.audit = sha256.Sum256(unsafe.Slice((*byte)(unsafe.Pointer(&v.audit)), int(unsafe.Sizeof(v.audit))))
	return result, nil
}

// Keep the authenticated application scope separate from the OS observation.
// Neither a valid process signature nor the Unix uid grants approval.
type retainedPeer struct {
	conn           *net.UnixConn
	expected       macPeerFacts
	owner          originalInstallCustody
	failed, closed bool
}

func (p *retainedPeer) currentInstallerOriginals(ctx context.Context) (heldInstallerOriginals, error) {
	var zero heldInstallerOriginals
	if p == nil || p.failed || p.closed || p.owner == nil {
		return zero, ErrUnknown
	}
	p.failed = true
	if ctx == nil || ctx.Err() != nil || p.expected.audit == [32]byte{} || p.expected.cdhash == [20]byte{} {
		return zero, ErrDenied
	}
	before, e := observeMacPeer(p.conn)
	if e != nil || before != p.expected {
		return zero, ErrDenied
	}
	value, e := p.owner.currentInstallerOriginals(ctx)
	if e != nil {
		return zero, e
	}
	after, e := observeMacPeer(p.conn)
	if e != nil || before != after || ctx.Err() != nil {
		return zero, ErrUnknown
	}
	p.failed = false
	return value, nil
}
func (p *retainedPeer) releaseInstallerOriginals() error {
	if p == nil || p.closed {
		return ErrUnknown
	}
	p.closed = true
	if p.owner == nil {
		return ErrUnknown
	}
	// The operator retains the connection to deliver the read-only result.
	return p.owner.releaseInstallerOriginals()
}
