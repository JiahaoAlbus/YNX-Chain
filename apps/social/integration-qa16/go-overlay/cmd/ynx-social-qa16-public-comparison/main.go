// Offline cross-check of public data only. Neither result selects a service profile.
package main

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	cb "github.com/JiahaoAlbus/YNX-Chain/internal/centralbrowserfamily"
	"os"
)

type publicBody struct {
	cb.SocialM1QAProfileBinding
	BackendPublicKey string
}

func fingerprint(b publicBody) string {
	raw, e := base64.RawURLEncoding.Strict().DecodeString(b.BackendPublicKey)
	if e != nil || len(raw) != 32 {
		panic("public key shape")
	}
	c, e := json.Marshal(struct {
		Version       string
		Binding       cb.SocialM1QAProfileBinding
		BackendPublic []byte
	}{"ynx-social-m1qa-journal-binding/v1", b.SocialM1QAProfileBinding, raw})
	if e != nil {
		panic("public binding serialization")
	}
	h := sha256.Sum256(c)
	return hex.EncodeToString(h[:])
}
func main() {
	var old struct{ Body publicBody }
	var candidate publicBody
	b, e := os.ReadFile(os.Args[1])
	if e != nil || json.Unmarshal(b, &old) != nil {
		panic("historical public data")
	}
	b, e = os.ReadFile(os.Args[2])
	if e != nil || json.Unmarshal(b, &candidate) != nil {
		panic("candidate body")
	}
	fmt.Println(fingerprint(old.Body) + ":" + fingerprint(candidate))
}
