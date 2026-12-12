//go:build darwin || linux

package ownednode

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"strconv"
)

// Binding is a semantic identity checksum, not an authorization, source
// signature, original host-wire hash or a receipt of execution.
func originalStopBindingDigest(id string, intent Intent, run string) (string, error) {
	if !stopOriginalID.MatchString(id) || !stopOriginalRunID.MatchString(run) || !stopOriginalRunID.MatchString(intent.ManagerID) || !stopOriginalSHA.MatchString(intent.ArtifactSHA256) || intent.Generation == 0 || intent.Action != "stop" || intent.NodeID != NodeID {
		return "", errStopOriginalConflict
	}
	fields := []string{id, intent.ManagerID, intent.NodeID, intent.Action, intent.ArtifactSHA256, strconv.FormatUint(intent.Generation, 10), run}
	h := sha256.New()
	_, _ = h.Write([]byte("YNX-NETWORK-STOP-BINDING/v2\x00"))
	for _, field := range fields {
		if len(field) > 128 {
			return "", errStopOriginalConflict
		}
		var size [4]byte
		binary.BigEndian.PutUint32(size[:], uint32(len(field)))
		_, _ = h.Write(size[:])
		_, _ = h.Write([]byte(field))
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}
