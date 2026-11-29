//go:build unix

package consensus

import (
	"bytes"
	"crypto/rand"
	"encoding/binary"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxauth"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxbatch"
)

// This tests the actual synthetic vault writer/open path only. It builds no
// Whole, starts no node, performs no signature, and uses no existing account.
func TestPQLabSelectedOpenPublicNoWhole(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(root, "workload")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	network := bytes.Repeat([]byte{0x19}, 32)
	policy := ynxauth.State{Version: ynxauth.PolicyVersion, NetworkID: network, EnableAt: 1}
	manifest := PQLabWorkloadManifest{Version: PQLabWorkloadVersion, SyntheticOnly: true, NativeChainID: "642399", Mode: "online", SourceHeight: "1"}
	materials := make([]ynxbatch.KeyMaterial, 0, 2)
	t.Cleanup(func() {
		for i := range materials {
			materials[i].Clear()
		}
	})
	for i, digit := range []string{"1", "2"} {
		key, public, err := ynxbatch.KeyGen()
		if err != nil {
			t.Fatal(err)
		}
		material, err := ynxbatch.ExportKeyMaterial(key)
		key.Destroy()
		if err != nil {
			t.Fatal(err)
		}
		materials = append(materials, material)
		owner := "0x" + strings.Repeat(digit, 40)
		manifest.Owners = append(manifest.Owners, PQLabWorkloadOwner{Index: i, Owner: owner})
		policy.Records = append(policy.Records, ynxauth.Record{AlgorithmVersion: ynxbatch.Version, Owner: owner, PKA: public.PKA, PKB: public.PKB, Revision: 1, RegisteredAt: 1, ActiveFrom: 2, LedgerNonce: 1})
	}
	policyRaw, err := json.Marshal(policy)
	if err != nil {
		t.Fatal(err)
	}
	manifest.Policy = pqLabFile("policy.json", policyRaw)
	if err := os.WriteFile(filepath.Join(dir, "policy.json"), policyRaw, 0600); err != nil {
		t.Fatal(err)
	}
	manifestRaw, err := json.Marshal(manifest)
	if err != nil {
		t.Fatal(err)
	}
	if err := writePQLabSenderVault(dir, manifest, manifestRaw, materials, nil); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "PUBLIC-WORKLOAD.json"), manifestRaw, 0600); err != nil {
		t.Fatal(err)
	}
	credential, err := os.ReadFile(filepath.Join(dir, "private-senders", "recovery.raw"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { clear(credential) })
	pin := pqLabSHA(manifestRaw)
	for i := range manifest.Owners {
		sender, err := OpenPQLabSender(dir, pin, i, credential)
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(sender.public.PKA, materials[i].PKA) || !bytes.Equal(sender.public.PKB, materials[i].PKB) {
			t.Fatal("different owner public pair")
		}
		if err := sender.Close(); err != nil {
			t.Fatal(err)
		}
	}
	vaultPath := filepath.Join(dir, "private-senders", "keys.vault")
	vault, err := os.ReadFile(vaultPath)
	if err != nil {
		t.Fatal(err)
	}
	head, err := ynxbatch.DecodeFields(vault, 8, 8<<20)
	if err != nil {
		t.Fatal(err)
	}
	aead, err := pqLabSenderAEAD(credential, head[5])
	if err != nil {
		t.Fatal(err)
	}
	aad, err := ynxbatch.EncodeFields(head[:7]...)
	if err != nil {
		t.Fatal(err)
	}
	plain, err := aead.Open(nil, head[6], head[7], aad)
	if err != nil {
		t.Fatal(err)
	}
	defer clear(plain)
	fields, err := ynxbatch.DecodeFields(plain, 3, 8<<20)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		for _, f := range fields {
			clear(f)
		}
	}()
	writePlain := func(p []byte) {
		t.Helper()
		if _, err := rand.Read(head[6]); err != nil {
			t.Fatal(err)
		}
		aad, err := ynxbatch.EncodeFields(head[:7]...)
		if err != nil {
			t.Fatal(err)
		}
		head[7] = aead.Seal(nil, head[6], p, aad)
		wire, err := ynxbatch.EncodeFields(head...)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(vaultPath, wire, 0600); err != nil {
			t.Fatal(err)
		}
	}
	badTail := bytes.Clone(plain)
	defer clear(badTail)
	lastLen := 4 + 4 + len(fields[0]) + 4 + len(fields[1])
	binary.BigEndian.PutUint32(badTail[lastLen:], ^uint32(0))
	writePlain(badTail)
	if sender, err := OpenPQLabSender(dir, pin, 0, credential); err == nil {
		sender.Close()
		t.Fatal("invalid unselected outer frame admitted")
	} else if err.Error() != "synthetic key material profile invalid" {
		t.Fatalf("wrong frame first cause: %v", err)
	}
	unusedBad, err := ynxbatch.EncodeFields(fields[0], fields[1], []byte("bad inner frame"))
	if err != nil {
		t.Fatal(err)
	}
	defer clear(unusedBad)
	writePlain(unusedBad)
	sender, err := OpenPQLabSender(dir, pin, 0, credential)
	if err != nil {
		t.Fatalf("unselected inner frame changed original behavior: %v", err)
	}
	if err := sender.Close(); err != nil {
		t.Fatal(err)
	}
	if sender, err := OpenPQLabSender(dir, pin, 1, credential); err == nil {
		sender.Close()
		t.Fatal("invalid selected inner frame admitted")
	} else if err.Error() != "synthetic owner material malformed" {
		t.Fatalf("wrong inner frame first cause: %v", err)
	}
}
