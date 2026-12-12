//go:build !darwin && !linux

package ownednode

import (
	"context"
	"github.com/JiahaoAlbus/YNX-Chain/apps/network/localipc"
	"os"
)

type originalStopHandle struct{}

func (m *Manager) originalStopPermitAllowed(*originalStopHandle, string) bool { return false }
func syncOriginalStopFile(*os.File) error                                     { return ErrUnsupported }

func OriginalStopRecoveryAvailable() bool                            { return false }
func OriginalStopBindingMatches(string, Intent, string, string) bool { return false }
func (m *Manager) StopOriginalNative(context.Context, localipc.Peer, string, Intent, string, string, NativeDecisionProducer) error {
	return ErrUnsupported
}
func (m *Manager) OriginalStopLookup(localipc.Peer, string) (string, error) {
	return "", ErrUnsupported
}
func OriginalStopColdLookup(localipc.Peer, string, string) (string, error) { return "", ErrUnsupported }

func (m *Manager) OriginalStopLookupBound(localipc.Peer, string, string) (OriginalStopBoundResult, error) {
	return OriginalStopBoundResult{}, ErrUnsupported
}
func OriginalStopColdLookupBound(localipc.Peer, string, string, string) (OriginalStopBoundResult, error) {
	return OriginalStopBoundResult{}, ErrUnsupported
}
