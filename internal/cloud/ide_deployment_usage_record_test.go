package cloud

import (
	"encoding/json"
	"fmt"
	"os"
	"testing"
	"time"
)

func TestP04OriginalUsageRecordsColdIntegrity(t *testing.T) {
	for _, mode := range []string{"latest-old", "sequence-time", "foreign-instance", "counter-reset", "wrong-size", "wrong-key"} {
		t.Run(mode, func(t *testing.T) {
			// PUBLIC authority port, real normal route and persistent journal. No Pay,
			// signer, live account or genuine Source is supplied by this fixture.
			s, a, _, h := publicIDEFixture(t)
			body, manifest, _ := ideArtifactData(t)
			id := "request_usage_integrity_0001"
			if out := publicIDESubmit(t, h, body, manifest, id); out.Code != 201 {
				t.Fatal(out.Code, out.Body.String())
			}
			file := s.ideDeployments.journal.file(a.principal, id)
			raw, err := os.ReadFile(file)
			if err != nil {
				t.Fatal(err)
			}
			var original ideDeploymentRecord
			if err = json.Unmarshal(raw, &original); err != nil {
				t.Fatal(err)
			}
			original.Operation.DeploymentID = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
			raw, _ = json.Marshal(original)
			if err = os.WriteFile(file, raw, 0600); err != nil {
				t.Fatal(err)
			}
			op := original.Operation
			at := time.Date(2026, 11, 7, 0, 0, 0, 1, time.UTC)
			sample := func(tick time.Time, cpu string) IDEUsageSample {
				return IDEUsageSample{InstanceID: op.DeploymentID, Period: tick.Format("2006-01-02"), SampleSeq: fmt.Sprint(tick.UnixNano()), CPUNanos: cpu, CPUms: map[string]string{"1000000": "1", "2000000": "2"}[cpu], MemoryBytes: "4096", StoredBytes: fmt.Sprint(len(body)), EgressBytes: "3", ObservedAt: tick}
			}
			first, latest := sample(at, "1000000"), sample(at.Add(time.Second), "2000000")
			key := func(s IDEUsageSample) string { return s.Period + "/" + s.SampleSeq }
			record := IDEUsageRecord{Version: 1, OwnerHash: productHash([]byte(a.principal)), RequestID: id, InstanceID: op.DeploymentID, Samples: map[string]IDEUsageSample{key(first): first, key(latest): latest}, Latest: latest, BillingState: "UNPRICED"}
			raw, _ = json.Marshal(record)
			if err = os.WriteFile(file+".usage", raw, 0600); err != nil {
				t.Fatal(err)
			}
			if err = s.service.Close(); err != nil {
				t.Fatal(err)
			}
			next, err := New(s.service.cfg)
			if err != nil {
				t.Fatal(err)
			}
			defer next.Close()
			cold := NewServer(next)
			if err = cold.EnableIDEDeployments(a, s.ideDeployments.executor); err != nil {
				t.Fatal(err)
			}
			h = cold.Handler()
			path := "/api/v1/ide/deployments/" + id + "/usage/records"
			if out := publicIDERead(h, path); out.Code != 200 {
				t.Fatal("healthy cold record refused", out.Code, out.Body.String())
			}
			switch mode {
			case "latest-old":
				record.Latest = first
			case "sequence-time":
				delete(record.Samples, key(latest))
				latest.SampleSeq = "1"
				record.Samples[key(latest)] = latest
				record.Latest = latest
			case "foreign-instance":
				first.InstanceID = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
				record.Samples[key(first)] = first
			case "counter-reset":
				latest.CPUNanos = "0"
				latest.CPUms = "0"
				record.Samples[key(latest)] = latest
				record.Latest = latest
			case "wrong-size":
				first.StoredBytes = "999"
				record.Samples[key(first)] = first
			case "wrong-key":
				delete(record.Samples, key(first))
				record.Samples["foreign-key"] = first
			}
			raw, _ = json.Marshal(record)
			if err = os.WriteFile(file+".usage", raw, 0600); err != nil {
				t.Fatal(err)
			}
			out := publicIDERead(h, path)
			if out.Code == 200 {
				t.Fatal("corrupt cold usage record published", mode, out.Body.String())
			}
			after, err := os.ReadFile(file + ".usage")
			if err != nil || string(after) != string(raw) {
				t.Fatal("read mutated original usage journal", err)
			}
		})
	}
}
