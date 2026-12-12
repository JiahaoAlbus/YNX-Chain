package ownednode

import (
	"context"
	"encoding/binary"
	"errors"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/internal/accountengine"
	"github.com/JiahaoAlbus/YNX-Chain/apps/network/internal/current4transport"
)

// This child is only a PUBLIC cooperating-runtime transport fixture. Its ACK
// is not an actual Native Source/SDK closure or production qualification.
func TestOwnedNodeFreshBrokerStopChild(t *testing.T) {
	role := os.Getenv("YNX_PUBLIC_BROKER_STOP_CHILD")
	if role == "" {
		return
	}
	interrupt := make(chan os.Signal, 1)
	signal.Notify(interrupt, os.Interrupt)
	raw, err := io.ReadAll(io.LimitReader(os.Stdin, 16385))
	if err != nil || len(raw) < 112 || len(raw) > 16384 || string(raw[:8]) != "YNC4LCH1" || binary.BigEndian.Uint16(raw[8:10]) != 4 || int(binary.BigEndian.Uint32(raw[12:16])) != len(raw)-16 {
		os.Exit(61)
	}
	generation := binary.BigEndian.Uint64(raw[20:28])
	stop := raw[len(raw)-24:]
	if binary.BigEndian.Uint32(stop[:4]) != 4 {
		os.Exit(62)
	}
	if err = os.WriteFile("PUBLIC-broker-child-ready", []byte(role), 0600); err != nil {
		os.Exit(63)
	}
	if role == "core" {
		if binary.BigEndian.Uint32(stop[4:8]) != 0 {
			os.Exit(64)
		}
		<-interrupt
		os.Exit(0)
	}
	fd := binary.BigEndian.Uint32(stop[4:8])
	if fd < 3 {
		os.Exit(65)
	}
	channel := os.NewFile(uintptr(fd), "PUBLIC fresh STOP only")
	var request [32]byte
	if _, err = io.ReadFull(channel, request[:]); err != nil || string(request[:8]) != "YNXSDRN1" || binary.BigEndian.Uint16(request[8:10]) != 1 || request[10] != 1 || request[11] != 0 || binary.BigEndian.Uint32(request[12:16]) != 16 || binary.BigEndian.Uint64(request[16:24]) != generation {
		os.Exit(66)
	}
	if err = os.WriteFile("PUBLIC-original-stop-nonce", []byte(strconv.FormatUint(binary.BigEndian.Uint64(request[24:32]), 10)), 0600); err != nil {
		os.Exit(67)
	}
	if role == "native-noack" {
		<-interrupt // Original request remains unacknowledged; no resend is accepted.
		os.Exit(0)
	}
	if role == "native-exit" {
		os.Exit(81) // Actual held Native exits before any drain ACK.
	}
	ack := make([]byte, 56)
	copy(ack[:8], "YNXSDRN1")
	binary.BigEndian.PutUint16(ack[8:10], 1)
	ack[10] = 2
	binary.BigEndian.PutUint32(ack[12:16], 40)
	copy(ack[16:32], request[16:32])
	binary.BigEndian.PutUint32(ack[32:36], 1) // local drain fact, not Source proof
	binary.BigEndian.PutUint32(ack[44:48], 1) // original failure present/code0
	if _, err = channel.Write(ack); err != nil {
		os.Exit(68)
	}
	<-interrupt
	os.Exit(0)
}

func TestFreshScopeManagerStopSeparatesGracefulAckFromNativeExitUnknown(t *testing.T) {
	for _, nativeRole := range []string{"native-ack", "native-exit", "native-noack"} {
		t.Run(nativeRole, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
			defer cancel()
			exe, err := os.Executable()
			if err != nil {
				t.Fatal(err)
			}
			exe, err = filepath.EvalSymlinks(exe)
			if err != nil {
				t.Fatal(err)
			}
			raw, err := os.ReadFile(exe)
			if err != nil {
				t.Fatal(err)
			}
			pin := hostTestPin(raw)
			makeCmd := func(role string) *exec.Cmd {
				dir, e := filepath.EvalSymlinks(t.TempDir())
				if e != nil {
					t.Fatal(e)
				}
				c := exec.Command(exe, "-test.run=^TestOwnedNodeFreshBrokerStopChild$", "-test.count=1")
				c.Dir, c.Env = dir, []string{"LC_ALL=C", "LANG=C", "YNX_PUBLIC_BROKER_STOP_CHILD=" + role}
				return c
			}
			core, native := makeCmd("core"), makeCmd(nativeRole)
			account, err := accountengine.Prepare(ctx, core, pin)
			if err != nil {
				t.Fatal(err)
			}
			if _, err = account.AttachNativeHost(ctx, native, pin); err != nil {
				t.Fatal(err)
			}
			owner, err := current4transport.NewLaunchOwnerWithSourceBroker(ctx, current4transport.ChildSpec{Command: core, ImageSHA256: pin}, current4transport.ChildSpec{Command: native, ImageSHA256: pin}, account)
			if owner != nil {
				defer func() {
					cleanup, stop := context.WithTimeout(context.Background(), 5*time.Second)
					defer stop()
					_ = owner.Stop(cleanup)
				}()
			}
			if err != nil {
				t.Fatal(err)
			}
			if err = owner.Start(ctx); err != nil {
				t.Fatal(err)
			}
			for _, cmd := range []*exec.Cmd{core, native} {
				for {
					if _, e := os.Stat(filepath.Join(cmd.Dir, "PUBLIC-broker-child-ready")); e == nil {
						break
					}
					select {
					case <-ctx.Done():
						t.Fatal("PUBLIC child never reached its normal inherited control", ctx.Err())
					case <-time.After(time.Millisecond):
					}
				}
			}
			running := &child{cmd: core, current4: owner, done: make(chan struct{})}
			m := &Manager{process: running, sourceBroker: true, accountEngine: true, stopGrace: time.Second, state: persistentState{Stage: "stopping"}}
			go func() { _ = owner.ProducerWait(context.Background()); close(running.done) }()
			started := time.Now()
			stopCtx := ctx
			if nativeRole == "native-noack" {
				var stop context.CancelFunc
				stopCtx, stop = context.WithTimeout(ctx, 100*time.Millisecond)
				defer stop()
			}
			err = m.terminate(stopCtx, running)
			if nativeRole != "native-ack" && !errors.Is(err, ErrReconcile) {
				t.Fatal("Native exit without ACK was reported as graceful", err)
			}
			if nativeRole == "native-ack" && err != nil {
				t.Fatal("original local drain ACK blocked normal Core stop", err)
			}
			_ = owner.Stop(ctx)
			if !owner.LocalPhysicalReleased() || time.Since(started) > 8*time.Second {
				t.Fatal("owned local shutdown hung or lost physical custody", owner.Status())
			}
			status := owner.Status()
			if status.BrokerDrain == nil || !status.BrokerDrain.LocalProcessReclaimed || !status.BrokerDrain.NativeWaitComplete {
				t.Fatal("same actual child waits not recorded", status)
			}
			if nativeRole != "native-ack" {
				if status.BrokerDrain.GracefulNativeDrained || !status.BrokerDrain.Unknown || m.state.FirstCause == "" {
					t.Fatal("local process reclaim washed UNKNOWN/first cause", status)
				}
			} else if !status.BrokerDrain.GracefulNativeDrained || !status.BrokerDrain.OriginalAuthFailurePresent || status.BrokerDrain.OriginalAuthFailureCode != 0 || status.BrokerDrain.Unknown {
				t.Fatal("failure present/code0 lost or actual drain called UNKNOWN", status)
			}
		})
	}
}
