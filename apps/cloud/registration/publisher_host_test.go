//go:build ide_ledger_custodian && ide_publisher_review

package developerauthority

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"testing"
	"time"
)

type publicPublisherLease struct {
	value           publisherSelection
	reads, released int
	fault           error
}

func (p *publicPublisherLease) currentPublisher(ctx context.Context) (publisherSelection, error) {
	p.reads++
	return p.value, ctx.Err()
}
func (p *publicPublisherLease) releasePublisher() error { p.released++; return p.fault }

func TestPublisherHost(t *testing.T) {
	role, decision, authority := publicDecision(t)
	var env firstEnvelope
	if !deploymentV2Canonical(decision, &env) {
		t.Fatal("test decision")
	}
	pin := func(name string, data []byte) OriginalVerifierFile {
		return OriginalVerifierFile{Path: "/PUBLIC/" + name, Bytes: int64(len(data)), SHA256: hash(data)}
	}
	// Empty DB handles must never be used in these pre-access checks.
	s := publisherSelection{expected: env.Statement, roleBytes: string(role), rolePin: pin("role", role),
		decisionPin: pin("decision", decision), ledger: new(sql.DB), review: new(sql.DB), reader: "public_reader",
		reviewDB: "public_review", height: 7, anchor: authority.anchor()}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	for _, read := range []bool{false, true} {
		s.recovery = read
		h, e := s.custody()
		if e != nil || h.recoveryOnly != read || h.operation != s.expected.Operation || h.ref != s.expected.Ref || h.decisionPin != s.decisionPin || h.db != s.ledger {
			t.Fatal("original mapping", e)
		}
	}
	for _, name := range []string{"operation", "reference", "epoch", "current", "review", "role", "authority", "decision", "recovery", "reversed", "unbounded", "cancel", "cleanup"} {
		t.Run(name, func(t *testing.T) {
			p := &publicPublisherLease{value: s}
			host := publisherHost{selected: s, admission: p}
			run := host.observe
			call := ctx
			switch name {
			case "operation":
				p.value.expected.Operation += "X"
			case "reference":
				p.value.expected.Ref.Rev = "2"
			case "epoch":
				p.value.expected.Epoch = "2"
			case "current":
				p.value.expected.Current = "changed"
			case "review":
				p.value.review = new(sql.DB)
			case "role":
				p.value.expected.Role = "changed"
			case "authority":
				p.value.anchor = hash([]byte("other"))
			case "decision":
				p.value.decisionPin.Path += "-changed"
			case "recovery":
				p.value.recovery = false
			case "reversed":
				run = host.register
			case "unbounded":
				call = context.Background()
			case "cancel":
				c, stop := context.WithCancel(ctx)
				stop()
				call = c
			case "cleanup":
				p.value.height++
				p.fault = errors.New("PUBLIC-cleanup")
			}
			err := run(call)
			if !errors.Is(err, ErrDenied) || p.released != 1 {
				t.Fatal(err, p.released)
			}
			if name == "cleanup" && (!errors.Is(err, ErrUnknown) || !errors.Is(err, p.fault) || strings.Contains(err.Error(), "PUBLIC-cleanup")) {
				t.Fatal("cleanup classification")
			}
			if !errors.Is(host.register(ctx), ErrUnknown) || p.released != 1 {
				t.Fatal("second invocation")
			}
		})
	}
}
