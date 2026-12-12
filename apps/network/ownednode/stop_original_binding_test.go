//go:build darwin || linux

package ownednode

import (
	"strings"
	"testing"
)

func TestOriginalStopBindingInteroperableVector(t *testing.T) {
	id := "n_" + strings.Repeat("a", 32)
	run := strings.Repeat("b", 48)
	intent := Intent{ManagerID: strings.Repeat("c", 48), NodeID: NodeID, Action: "stop", ArtifactSHA256: strings.Repeat("d", 64), Generation: 19}
	got, err := originalStopBindingDigest(id, intent, run)
	if err != nil || got != "da7adef29c5d1cdd30b048d90c0596c5ed961ccbafc190d65fd68ed051a7dfca" {
		t.Fatalf("binding %s: %v", got, err)
	}
	changed := intent
	changed.Generation++
	other, err := originalStopBindingDigest(id, changed, run)
	if err != nil || other == got {
		t.Fatal("changed original intent not bound", err)
	}
}
