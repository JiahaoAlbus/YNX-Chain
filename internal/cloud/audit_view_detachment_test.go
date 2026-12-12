package cloud

import (
	"context"
	"fmt"
	"sync"
	"testing"
	"time"
)

func TestP04AuditViewsCannotRewriteOriginalEvent(t *testing.T) {
	for _, source := range []string{"audit", "export"} {
		t.Run(source, func(t *testing.T) {
			s := p04Service(t)
			obj, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC audit", Content: []byte("PUBLIC"), Artifact: &Artifact{Type: "dataset", Product: "cloud", Retention: "legal-hold"}})
			if err != nil {
				t.Fatal(err)
			}
			var events []AuditEvent
			if source == "audit" {
				events, err = s.Audit(p04Owner, "cloud")
			} else {
				_, manifest, e := s.ExportOwnedData(context.Background(), p04Owner, "cloud")
				err = e
				events = manifest.Audit
			}
			if err != nil {
				t.Fatal(err)
			}
			var details map[string]any
			for _, event := range events {
				if event.Action == "object.create" && event.ObjectID == obj.ID {
					details = event.Details
					break
				}
			}
			if details == nil {
				t.Fatal("original audit missing")
			}
			details["kind"] = "altered"
			artifact, ok := details["artifact"].(*Artifact)
			if !ok {
				t.Fatal("hot audit artifact type changed")
			}
			artifact.Retention = "standard"
			check := func(service *Service) {
				t.Helper()
				observed, e := service.Audit(p04Owner, "cloud")
				if e != nil {
					t.Fatal(e)
				}
				for _, event := range observed {
					if event.Action == "object.create" && event.ObjectID == obj.ID {
						if fmt.Sprint(event.Details["kind"]) != "file" {
							t.Fatal("caller rewrote audit kind")
						}
						switch a := event.Details["artifact"].(type) {
						case *Artifact:
							if a.Retention != "legal-hold" {
								t.Fatal("caller rewrote audit retention")
							}
						case map[string]any:
							if a["retention"] != "legal-hold" {
								t.Fatal("cold audit retention changed")
							}
						default:
							t.Fatalf("unexpected audit artifact %T", a)
						}
						return
					}
				}
				t.Fatal("original audit disappeared")
			}
			check(s)
			if _, err = s.SetStar(p04Owner, obj.ID, true); err != nil {
				t.Fatal(err)
			}
			cfg := s.cfg
			if err = s.Close(); err != nil {
				t.Fatal(err)
			}
			reopened, err := New(cfg)
			if err != nil {
				t.Fatal(err)
			}
			defer reopened.Close()
			check(reopened)
		})
	}
}

type p04AuditMutatingSink struct{ done chan struct{} }

func (p *p04AuditMutatingSink) Boundary() string { return "PUBLIC-test" }
func (p *p04AuditMutatingSink) Record(_ context.Context, event TrustEvent) error {
	if event.Action == "object.create" {
		event.Details["kind"] = "sink-change"
		if a, ok := event.Details["artifact"].(*Artifact); ok {
			a.Retention = "standard"
		}
		close(p.done)
	}
	return nil
}

func TestP04AuditViewsSinkAndConcurrentReaders(t *testing.T) {
	s := p04Service(t)
	defer s.Close()
	sink := &p04AuditMutatingSink{done: make(chan struct{})}
	s.cfg.TrustSink = sink
	obj, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC audit sink", Content: []byte("PUBLIC"), Artifact: &Artifact{Type: "dataset", Product: "cloud", Retention: "legal-hold"}})
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-sink.done:
	case <-time.After(3 * time.Second):
		t.Fatal("test sink did not receive event")
	}
	events, err := s.Audit(p04Owner, "cloud")
	if err != nil {
		t.Fatal(err)
	}
	var original AuditEvent
	for _, event := range events {
		if event.Action == "object.create" && event.ObjectID == obj.ID {
			original = event
			break
		}
	}
	if fmt.Sprint(original.Details["kind"]) != "file" || original.Details["artifact"].(*Artifact).Retention != "legal-hold" {
		t.Fatal("sink mutated authoritative audit")
	}
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		for i := 0; i < 1000; i++ {
			original.Details["kind"] = "external"
			original.Details["artifact"].(*Artifact).Retention = "standard"
		}
	}()
	go func() {
		defer wg.Done()
		for i := 0; i < 1000; i++ {
			view, e := s.Audit(p04Owner, "cloud")
			if e != nil {
				t.Error(e)
				return
			}
			for _, event := range view {
				if event.Action == "object.create" && event.ObjectID == obj.ID && (fmt.Sprint(event.Details["kind"]) != "file" || event.Details["artifact"].(*Artifact).Retention != "legal-hold") {
					t.Error("concurrent caller rewrote audit")
					return
				}
			}
		}
	}()
	wg.Wait()
}
