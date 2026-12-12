//go:build darwin

package current4transport

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/internal/accountengine"
	"golang.org/x/sys/unix"
)

// PUBLIC timing opponent only. It links and calls the actual owning C++ mother.
// Capsule replay is fixture-only original-byte passthrough, not a Source/codec.
// No App, proof, selector, key, Root or production startup is provided here.
const captureOrderCPP = `
#include "current4_launch_private.hpp"
#include <array>
#include <cerrno>
#include <cstdio>
#include <cstring>
#include <fcntl.h>
#include <poll.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <thread>
#include <unistd.h>
#include <vector>
using namespace ynx::network::current4launch;
static bool hash(const char*s,std::array<uint8_t,32>&b){if(strlen(s)!=64)return false;for(size_t i=0;i<32;i++){auto h=[](char c){return c>='0'&&c<='9'?c-'0':c>='a'&&c<='f'?c-'a'+10:-1;};int a=h(s[2*i]),v=h(s[2*i+1]);if(a<0||v<0)return false;b[i]=uint8_t(a*16+v);}return true;}
static uint64_t num(const uint8_t*p,unsigned n){uint64_t v=0;while(n--)v=v*256+*p++;return v;}
static bool untilFile(const char*p,Deadline d){while(std::chrono::steady_clock::now()<d){if(access(p,F_OK)==0)return true;poll(nullptr,0,2);}return false;}
static bool firstIO(int fd,char c){int f=fcntl(fd,F_GETFL);if(f<0||fcntl(fd,F_SETFL,f|O_NONBLOCK))return false;int no=1;if(setsockopt(fd,SOL_SOCKET,SO_NOSIGPIPE,&no,sizeof no))return false;if(send(fd,&c,1,0)!=1)return false;char x;ssize_t r=recv(fd,&x,1,MSG_DONTWAIT);return r==0||r==1||(r<0&&(errno==EAGAIN||errno==EWOULDBLOCK));}
int main(int n,char**v){
 if(n!=6)return 80;const bool core=strcmp(v[1],"core")==0;const bool bad=strcmp(v[5],"badimage")==0;Role role=core?Role::CoreProducer:Role::NativeClient;
 IndependentImages pins;if(!hash(v[2],pins.parentCreator)||!hash(v[3],pins.coreChild)||!hash(v[4],pins.nativeChild))return 81;if(core&&bad)pins.nativeChild[0]^=0x80;
 auto deadline=std::chrono::steady_clock::now()+std::chrono::seconds(15);
 std::vector<uint8_t> original;uint8_t buf[2048];while(true){pollfd p{STDIN_FILENO,POLLIN,0};if(poll(&p,1,10000)<=0)return 82;ssize_t k=read(STDIN_FILENO,buf,sizeof buf);if(k<0&&errno==EINTR)continue;if(k<0)return 83;if(!k)break;original.insert(original.end(),buf,buf+k);if(original.size()>13352)return 84;}
 if(original.size()<44||memcmp(original.data(),"YNC4LCH1",8))return 85;int c4=int(num(original.data()+16,4)),account=-1;if(num(original.data()+8,2)==2){account=int(num(original.data()+original.size()-20,4));if(account<3||account==c4)return 86;}
 if(core&&!untilFile("release-capture",deadline))return 87;
 int input[2];if(pipe(input)||dup2(input[0],STDIN_FILENO)<0)return 88;close(input[0]);std::thread pass([&]{size_t at=0;while(at<original.size()){ssize_t k=write(input[1],original.data()+at,original.size()-at);if(k<0&&errno==EINTR)continue;if(k<=0)break;at+=size_t(k);}close(input[1]);});
 auto result=captureOriginalLaunch(role,pins,deadline);pass.join();
 if(core&&bad){if(!result.owner||result.failure!=Failure::IndependentImage||result.owner->takeEndpointOnce()!=-1)return 89;auto d=result.owner->closeLocal();if(!d.physicalComplete||d.remoteCompletionKnown||d.first!=Failure::IndependentImage)return 90;puts("PUBLIC_LATE_CAPTURE_DENIED_INDEPENDENT_OPPOSITE_IMAGE_FIRSTCAUSE_RETAINED");fflush(stdout);return untilFile("release-exit",deadline)?0:91;}
 if(!result.owner||result.failure!=Failure::None||!result.owner->current())return 92;
 int owned=result.owner->takeEndpointOnce();if(owned!=c4)return 93;
 if(!core){if(!firstIO(c4,'E')||(account>=0&&!firstIO(account,'A')))return 94;printf("PUBLIC_EARLY_NATIVE_IO pid=%d c4=%d account=%d authority=false\n",getpid(),c4,account);fflush(stdout);return untilFile("release-exit",deadline)?0:95;}
 char b;if(read(c4,&b,1)!=1||b!='E')return 96;if(account>=0&&(read(account,&b,1)!=1||b!='A'))return 97;
 int peer=0;socklen_t sz=sizeof peer;if(getsockopt(c4,SOL_LOCAL,LOCAL_PEERPID,&peer,&sz))return 98;
 printf("PUBLIC_FIRST_CAPTURE_AFTER_NATIVE_IO peer=%d native=%u authority=false\n",peer,result.owner->readback().nativeChild.pid);fflush(stdout);
 return untilFile("release-exit",deadline)?0:99;
}
`

func TestCurrent4CaptureOrderModule(t *testing.T) {
	cwd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	qa := filepath.Clean(filepath.Join(cwd, "../../qa"))
	dir := canonicalTemp(t)
	source := filepath.Join(dir, "capture-order-public.cpp")
	binaryPath := filepath.Join(dir, "capture-order-public")
	if err = os.WriteFile(source, []byte(captureOrderCPP), 0600); err != nil {
		t.Fatal(err)
	}
	compile := exec.Command("/usr/bin/clang++", "-std=c++17", "-Wall", "-Wextra", "-Werror", "-Wno-deprecated-declarations", "-fsanitize=address,undefined", "-fno-omit-frame-pointer", "-pthread", "-I"+qa, source, filepath.Join(qa, "current4_launch_private.cpp"), filepath.Join(qa, "account_proof_channel_private.cpp"), "-lproc", "-o", binaryPath)
	if raw, err := compile.CombinedOutput(); err != nil {
		t.Fatalf("actual mother timing fixture compile %v %s", err, raw)
	}
	code, err := os.ReadFile(binaryPath)
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(code)
	pin := hex.EncodeToString(sum[:])
	_, parentPin := testImage(t)
	for _, version := range []string{"v1", "v2"} {
		for _, mode := range []string{"positive", "badimage"} {
			t.Run(version+"/"+mode, func(t *testing.T) {
				var commands [2]*exec.Cmd
				var logs [2]string
				for i, role := range []string{"core", "native"} {
					c := exec.Command(binaryPath, role, parentPin, pin, pin, mode)
					c.Dir = canonicalTemp(t)
					c.Env = []string{"ASAN_OPTIONS=halt_on_error=1", "UBSAN_OPTIONS=halt_on_error=1"}
					logs[i] = filepath.Join(c.Dir, "public-timing.log")
					out, err := os.OpenFile(logs[i], os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
					if err != nil {
						t.Fatal(err)
					}
					t.Cleanup(func() { _ = out.Close() })
					c.Stdout = out
					c.Stderr = out
					for range i + 1 {
						f, err := os.Open(os.DevNull)
						if err != nil {
							t.Fatal(err)
						}
						t.Cleanup(func() { _ = f.Close() })
						c.ExtraFiles = append(c.ExtraFiles, f)
					}
					commands[i] = c
				}
				var owner *LaunchOwner
				var account *accountengine.EngineOwner
				if version == "v2" {
					account = prepareAccount(t, commands[0], commands[1], pin)
					owner, err = NewLaunchOwnerWithAccountEngine(context.Background(), ChildSpec{commands[0], pin}, ChildSpec{commands[1], pin}, account)
				} else {
					owner, err = NewLaunchOwner(context.Background(), ChildSpec{commands[0], pin}, ChildSpec{commands[1], pin})
				}
				if err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() {
					ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
					defer cancel()
					_ = owner.Stop(ctx)
				})
				ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
				defer cancel()
				if err = owner.Start(ctx); err != nil {
					t.Fatal(err)
				}
				if err = owner.Start(ctx); !errors.Is(err, ErrState) {
					t.Fatal("same sealed launch started twice", err)
				}
				coreFD := owner.pair.ends[Producer].fd
				var peerRecords []int
				for {
					raw, _ := os.ReadFile(logs[1])
					p, err := unix.GetsockoptInt(coreFD, unix.SOL_LOCAL, unix.LOCAL_PEERPID)
					if err != nil {
						t.Fatal(err)
					}
					ready := p == commands[1].Process.Pid
					peerRecords = []int{p}
					if version == "v2" {
						afd := int(commands[0].ExtraFiles[account.CoreInheritance().FD()-3].Fd())
						q, err := unix.GetsockoptInt(afd, unix.SOL_LOCAL, unix.LOCAL_PEERPID)
						if err != nil {
							t.Fatal(err)
						}
						peerRecords = append(peerRecords, q)
						ready = ready && q == commands[1].Process.Pid
					}
					if ready && strings.Contains(string(raw), "PUBLIC_EARLY_NATIVE_IO") {
						t.Logf("ACTUAL BEFORE FIRST CAPTURE creator=%d native=%d reportedPeers=%v", os.Getpid(), commands[1].Process.Pid, peerRecords)
						break
					}
					select {
					case <-ctx.Done():
						coreRaw, _ := os.ReadFile(logs[0])
						t.Fatalf("actual peer change barrier missing peers=%v native=%s core=%s", peerRecords, raw, coreRaw)
					case <-time.After(2 * time.Millisecond):
					}
				}
				if err = os.WriteFile(filepath.Join(commands[0].Dir, "release-capture"), []byte("PUBLIC actual peer IO observed"), 0600); err != nil {
					t.Fatal(err)
				}
				wanted := "PUBLIC_FIRST_CAPTURE_AFTER_NATIVE_IO"
				if mode == "badimage" {
					wanted = "PUBLIC_LATE_CAPTURE_DENIED_INDEPENDENT_OPPOSITE_IMAGE_FIRSTCAUSE_RETAINED"
				}
				for {
					raw, _ := os.ReadFile(logs[0])
					if strings.Contains(string(raw), "runtime error:") || strings.Contains(string(raw), "ERROR: AddressSanitizer") {
						t.Fatal(string(raw))
					}
					if strings.Contains(string(raw), wanted) {
						t.Log(string(raw))
						break
					}
					select {
					case <-ctx.Done():
						t.Fatalf("real first capture result missing: %s", raw)
					case <-time.After(2 * time.Millisecond):
					}
				}
				if owner.Status().ProductionAdmission || owner.Status().Transport.RemoteCompletionKnown {
					t.Fatal("PUBLIC capture granted Root")
				}
				_ = owner.Stop(ctx)
				if err = owner.Join(ctx); err != nil {
					t.Fatal(err)
				}
				assertLaunchReleased(t, owner, commands[0], commands[1])
			})
		}
	}
	t.Run("partial-native-command-failure-retains-sole-wait-and-firstcause", func(t *testing.T) {
		var commands [2]*exec.Cmd
		for i, role := range []string{"core", "native"} {
			c := exec.Command(binaryPath, role, parentPin, pin, pin, "positive")
			c.Dir = canonicalTemp(t)
			c.Env = []string{"ASAN_OPTIONS=halt_on_error=1", "UBSAN_OPTIONS=halt_on_error=1"}
			commands[i] = c
		}
		owner, err := NewLaunchOwner(context.Background(), ChildSpec{commands[0], pin}, ChildSpec{commands[1], pin})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			_ = owner.Stop(ctx)
		})
		commands[1].Env = append(commands[1].Env, "PUBLIC_MUTATION_AFTER_SEAL=1")
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err = owner.Start(ctx); !errors.Is(err, ErrCommand) {
			t.Fatal("changed Native command did not fail closed", err)
		}
		before := owner.Status()
		if commands[0].Process == nil || commands[1].Process != nil || before.FirstError != ErrCommand.Error() {
			t.Fatal("partial process owner/firstcause discarded", before)
		}
		_ = owner.Stop(ctx)
		if err = owner.Join(ctx); err != nil {
			t.Fatal(err)
		}
		assertLaunchReleased(t, owner, commands[0], commands[1])
		after := owner.Status()
		if !after.CoreWaitComplete || after.NativeWaitComplete || after.FirstError != before.FirstError {
			t.Fatal("failed partial launch doubleWait/lost firstcause", after)
		}
	})

}
