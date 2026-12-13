// Runs only on disposable isolated ledgers. The four participants are fresh
// account owners proving possession, never issuers, users or registered services.
package registry

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/accountaddress"
	"github.com/JiahaoAlbus/YNX-Chain/internal/api"
	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxauth"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxbatch"
	"github.com/decred/dcrd/dcrec/secp256k1/v4"
	sec "github.com/decred/dcrd/dcrec/secp256k1/v4/ecdsa"
	"golang.org/x/crypto/sha3"
)

func must(t *testing.T, e error) {
	t.Helper()
	if e != nil {
		t.Fatal(e)
	}
}

type participant struct {
	Owner  string `json:"owner"`
	A      string `json:"pkA"`
	B      string `json:"pkB"`
	revoke []byte
}

func register(t *testing.T, d *chain.Devnet, network []byte) participant {
	classic, e := secp256k1.GeneratePrivateKey()
	must(t, e)
	defer classic.Zero()
	h := sha3.NewLegacyKeccak256()
	h.Write(classic.PubKey().SerializeUncompressed()[1:])
	owner, e := accountaddress.FromBytes(h.Sum(nil)[12:])
	must(t, e)
	k, p, e := ynxbatch.KeyGen()
	must(t, e)
	defer k.Destroy()
	_, e = d.Faucet(owner, 1000)
	must(t, e)
	intent := ynxauth.RegistrationIntent{ChainID: network, Owner: owner, PKA: p.PKA, PKB: p.PKB, NewRevision: 1, LedgerNonce: 1, ActivateAt: 2}
	msg, e := intent.SigningBytes()
	must(t, e)
	sign := func(purpose string, msg []byte, member bool) []byte {
		batch, e := ynxbatch.BatchSign(k, ynxbatch.Metadata{ChainID: network, Owner: owner, Purpose: purpose}, [][]byte{msg}, ynxbatch.SignOptions{Optimized: true})
		must(t, e)
		defer batch.Discard()
		if member {
			item, e := ynxbatch.Extract(batch, 0)
			must(t, e)
			raw, e := ynxbatch.EncodeMember(item)
			must(t, e)
			return bytes.Clone(raw)
		}
		raw, e := batch.WholeWire()
		must(t, e)
		return bytes.Clone(raw)
	}
	digest := sha256.Sum256(msg)
	wire, e := (ynxauth.Migration{Intent: intent, ClassicPublicKey: classic.PubKey().SerializeCompressed(), ClassicSignature: sec.Sign(classic, digest[:]).Serialize(), NewKeyProof: sign(ynxauth.MigrationPurpose, msg, false)}).Encode()
	must(t, e)
	tx, replay, e := d.SubmitAccountMigration(wire)
	must(t, e)
	if replay || tx.Nonce != 1 || tx.Fee != 1 {
		t.Fatal("not a first native migration")
	}
	r := ynxauth.RevocationIntent{ChainID: network, Owner: owner, PKA: p.PKA, PKB: p.PKB, AuthorizingRevision: 1, ThroughRevision: 1, LedgerNonce: 2, ExecuteAt: 3, RevokeAt: 4}
	msg, e = r.SigningBytes()
	must(t, e)
	revoke, e := (ynxauth.Revocation{Intent: r, CurrentPQProof: sign(ynxauth.RevocationPurpose, msg, true)}).Encode()
	must(t, e)
	return participant{owner, hex.EncodeToString(p.PKA), hex.EncodeToString(p.PKB), revoke}
}
func observe(t *testing.T, dir, phase string) {
	raw, e := os.ReadFile(filepath.Join(dir, "public.json"))
	must(t, e)
	var owners []participant
	must(t, json.Unmarshal(raw, &owners))
	if len(owners) != 4 {
		t.Fatal("bad cohort")
	}
	d, e := chain.NewPersistentDevnet(chain.DefaultNetworkConfig("testnet"), dir)
	must(t, e)
	detail := d.AccountAuthorizationDetails(owners[0].Owner)
	if detail.State == nil || detail.CheckpointStatus != "durable" {
		t.Fatal("missing durable chain")
	}
	// Unique loopback TLS leaf for this process. No installation into a trust store.
	key, e := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	must(t, e)
	leaf := &x509.Certificate{SerialNumber: big.NewInt(1), NotBefore: time.Now().Add(-time.Minute), NotAfter: time.Now().Add(5 * time.Minute), IPAddresses: []net.IP{net.ParseIP("127.0.0.1")}, KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	der, e := x509.CreateCertificate(rand.Reader, leaf, leaf, &key.PublicKey, key)
	must(t, e)
	ca := filepath.Join(dir, phase+".pem")
	must(t, os.WriteFile(ca, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0600))
	pub, e := x509.MarshalPKIXPublicKey(&key.PublicKey)
	must(t, e)
	auth := api.NewServer(d)
	permitted := regexp.MustCompile("^/accounts/0x[0-9a-f]{40}/authorization$")
	listener := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || !permitted.MatchString(r.RequestURI) {
			http.NotFound(w, r)
			return
		}
		auth.ServeHTTP(w, r)
	}))
	listener.TLS = &tls.Config{MinVersion: tls.VersionTLS13, Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: key}}}
	listener.StartTLS()
	defer listener.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	defer cancel()
	c := exec.CommandContext(ctx, "node", os.Getenv("WALLET_PROBE"), os.Getenv("WALLET_STAGE"), phase, listener.URL, fmt.Sprintf("%x", sha256.Sum256(pub)), hex.EncodeToString(detail.State.NetworkID), filepath.Join(dir, "public.json"))
	c.Env = []string{"PATH=" + os.Getenv("PATH"), "NODE_EXTRA_CA_CERTS=" + ca}
	c.Stdout = os.Stdout
	c.Stderr = os.Stderr
	must(t, c.Run())
}

// No RPC mutations. Child processes reopen the actual native chain on disk.
func TestNativeRegistry(t *testing.T) {
	if os.Getenv("WALLET_PROBE") == "" || os.Getenv("WALLET_STAGE") == "" {
		t.Fatal("supply exact Wallet observer and service6")
	}
	dir := t.TempDir()
	cfg := chain.DefaultNetworkConfig("testnet")
	d, e := chain.NewPersistentDevnet(cfg, dir)
	must(t, e)
	must(t, d.EnableAccountPQ(1))
	var owners []participant
	for range 4 {
		s, _ := d.AccountAuthorization("0x0000000000000000000000000000000000000000")
		owners = append(owners, register(t, d, s.NetworkID))
	}
	raw, e := json.Marshal(owners)
	must(t, e)
	must(t, os.WriteFile(filepath.Join(dir, "public.json"), raw, 0600))
	cold := func(phase string) {
		ctx, cancel := context.WithTimeout(context.Background(), 55*time.Second)
		defer cancel()
		c := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestReadProcess$")
		c.Env = append(os.Environ(), "WALLET_REGISTRY_CHILD=1")
		payload, e := json.Marshal([2]string{dir, phase})
		must(t, e)
		c.Stdin = bytes.NewReader(payload)
		c.Stdout = os.Stdout
		c.Stderr = os.Stderr
		must(t, c.Run())
	}
	d.ProduceBlock()
	cold("pending")
	d, e = chain.NewPersistentDevnet(cfg, dir)
	must(t, e)
	d.ProduceBlock()
	cold("active")
	checkpoint := func() map[string]json.RawMessage {
		buf, e := os.ReadFile(filepath.Join(dir, "devnet-state.json"))
		must(t, e)
		var obj map[string]json.RawMessage
		must(t, json.Unmarshal(buf, &obj))
		return obj
	}
	first := checkpoint()
	cold("reopened")
	second := checkpoint()
	if len(first) != len(second) {
		t.Fatal("checkpoint field count drift")
	}
	for k, v := range first {
		if !bytes.Equal(v, second[k]) {
			if k != "savedAt" && k != "stateIntegrity" {
				t.Fatal("unexpected cold drift", k)
			}
			t.Log("reopen changed field", k)
		}
	}
	d, e = chain.NewPersistentDevnet(cfg, dir)
	must(t, e)
	_, again, e := d.SubmitAccountRevocation(owners[0].revoke)
	must(t, e)
	if again {
		t.Fatal("replayed")
	}
	d.ProduceBlock()
	cold("revoking")
	d, e = chain.NewPersistentDevnet(cfg, dir)
	must(t, e)
	d.ProduceBlock()
	cold("revoked")
}
func TestReadProcess(t *testing.T) {
	if os.Getenv("WALLET_REGISTRY_CHILD") == "1" {
		var job [2]string
		must(t, json.NewDecoder(os.Stdin).Decode(&job))
		if !filepath.IsAbs(job[0]) || !regexp.MustCompile("^TestNativeRegistry[0-9]+$").MatchString(filepath.Base(filepath.Dir(job[0]))) ||
			!regexp.MustCompile("^(pending|active|reopened|revoking|revoked)$").MatchString(job[1]) {
			t.Fatal("expected isolated registry")
		}
		observe(t, job[0], job[1])
	}
}
