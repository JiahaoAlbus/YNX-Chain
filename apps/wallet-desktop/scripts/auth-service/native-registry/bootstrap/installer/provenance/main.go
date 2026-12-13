// Verify only the two public release inputs used to build the isolated service.
// No Wallet trust, authority bootstrap, signing method or key import facility.
package main

import (
	"bytes"
	"crypto"
	"crypto/sha256"
	_ "crypto/sha512"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/ProtonMail/go-crypto/openpgp/packet"
	pgp "github.com/ProtonMail/go-crypto/openpgp/v2"
)

type release struct {
	Name, Primary, Signing, SHA256, Certificate, Signature string
	Hash                                                   crypto.Hash
}

var node = release{
	"node-v26.7.0.tar.xz",
	"5be8a3f6c8a5c01d106c0ad820b1a390b168d356",
	"5be8a3f6c8a5c01d106c0ad820b1a390b168d356",
	"e6b182cbeeab032d1082ca4ac4fe15e3a57de691d3bde78ecf8a761fd56ee356",
	"node-26.asc", "SHASUMS256.txt.sig", crypto.SHA256,
}
var ssl = release{
	"openssl-3.6.4.tar.gz",
	"b146647e45a7b33947ab226b2a2c87d161692d40",
	"c46ed3f2cbefda1fdaada44264ed7b1dcce71cb2",
	"9bffaa1ad1e07b354c21bd3324ec02fa15579f45a7d0494b3e74bc449b7333ef",
	"openssl-public.asc", "openssl-3.6.4.tar.gz.asc", crypto.SHA512,
}

func digest(b []byte) string { return fmt.Sprintf("%x", sha256.Sum256(b)) }
func read(dir, name string, limit int64) []byte {
	path := filepath.Join(dir, name)
	if actual, err := filepath.EvalSymlinks(path); err != nil || actual != path || !filepath.IsAbs(path) {
		panic("public input path")
	}
	s, err := os.Lstat(path)
	if err != nil || !s.Mode().IsRegular() || s.Size() <= 0 || s.Size() > limit {
		panic("public input size")
	}
	b, err := os.ReadFile(path)
	if err != nil || int64(len(b)) != s.Size() {
		panic("public input read")
	}
	return b
}
func verify(rel release, cert, detached, body []byte, now time.Time) (string, error) {
	// The first entry in openssl-library.org/source/pubkeys.asc is the
	// current primary certificate. Refuse a different primary or old keys.
	prefix := []byte("-----BEGIN PGP PUBLIC KEY BLOCK-----")
	start := bytes.Index(cert, prefix)
	if start < 0 {
		return "", errors.New("public certificate")
	}
	keys, err := pgp.ReadArmoredKeyRing(bytes.NewReader(cert[start:]))
	if err != nil || len(keys) != 1 || keys[0].PrivateKey != nil || hex.EncodeToString(keys[0].PrimaryKey.Fingerprint) != rel.Primary {
		return "", errors.New("release primary")
	}
	config := &packet.Config{}
	if _, err = keys[0].VerifyPrimaryKey(now, config); err != nil {
		return "", errors.New("release primary no longer valid")
	}
	method := pgp.VerifyDetachedSignature
	if rel == ssl {
		method = pgp.VerifyArmoredDetachedSignature
	}
	sig, signer, err := method(keys, bytes.NewReader(body), bytes.NewReader(detached), config)
	if err != nil {
		return "", fmt.Errorf("detached verification: %w", err)
	}
	if signer != keys[0] || sig == nil || sig.IssuerKeyId == nil || sig.Hash != rel.Hash || sig.SigType != packet.SigTypeBinary ||
		sig.CreationTime.After(now) || sig.SigExpired(now) || hex.EncodeToString(sig.IssuerFingerprint) != rel.Signing {
		return "", errors.New("release signature attributes")
	}
	for _, at := range []time.Time{sig.CreationTime, now} {
		k, ok := signer.SigningKeyById(at, *sig.IssuerKeyId, config)
		if !ok || hex.EncodeToString(k.PublicKey.Fingerprint) != rel.Signing {
			return "", errors.New("release signing key")
		}
	}
	return sig.CreationTime.UTC().Format(time.RFC3339), nil
}
func check(rel release, src, dir string) (map[string]string, error) {
	raw := read(src, rel.Name, 100<<20)
	if digest(raw) != rel.SHA256 {
		return nil, errors.New("release artifact digest")
	}
	signed := raw
	if rel == node {
		signed = read(dir, "SHASUMS256.txt", 1<<20)
		if bytes.Count(signed, []byte(rel.Name)) != 1 || !bytes.Contains(signed, []byte("\n"+rel.SHA256+"  "+rel.Name+"\n")) {
			return nil, errors.New("node archive selection")
		}
	}
	cert, sig := read(dir, rel.Certificate, 1<<20), read(dir, rel.Signature, 1<<16)
	at, err := verify(rel, cert, sig, signed, time.Now())
	if err != nil {
		return nil, err
	}
	return map[string]string{"archive": rel.Name, "digest": rel.SHA256, "signedAtUTC": at, "primary": rel.Primary,
		"signer": rel.Signing, "keyFileSHA256": digest(cert), "signatureSHA256": digest(sig), "signedSHA256": digest(signed)}, nil
}
func main() {
	if os.Getuid() <= 0 || len(os.Args) != 3 {
		panic("ordinary user, public sources directory and release data directory required")
	}
	reports := []map[string]string{}
	for _, input := range []release{node, ssl} {
		r, err := check(input, os.Args[1], os.Args[2])
		if err != nil {
			fmt.Fprintln(os.Stderr, input.Name, err)
			os.Exit(1)
		}
		reports = append(reports, r)
	}
	if err := json.NewEncoder(os.Stdout).Encode(map[string]any{"verifiedPublicSources": reports, "approvedRuntime": false, "installed": false}); err != nil {
		panic("report")
	}
}
