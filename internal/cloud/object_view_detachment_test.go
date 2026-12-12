package cloud

import (
	"context"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestP04ObjectViewsCannotAlterLegalHold(t *testing.T) {
	for _, source := range []string{"input", "create", "get", "list", "page", "star", "trash", "once", "content", "link", "put", "restore", "access", "export"} {
		t.Run(source, func(t *testing.T) {
			s := p04Service(t)
			defer s.Close()
			artifact := &Artifact{Type: "dataset", Product: "cloud", Retention: "legal-hold"}
			req := CreateObjectRequest{Kind: KindFile, Name: "PUBLIC hold", Content: []byte("PUBLIC"), Artifact: artifact}
			var obj Object
			var err error
			if source == "once" {
				obj, err = s.CreateObjectOnce(context.Background(), p04Owner, "PUBLIC_hold_once_001", req)
			} else {
				obj, err = s.Create(context.Background(), p04Owner, req)
			}
			if err != nil {
				t.Fatal(err)
			}
			switch source {
			case "input":
				artifact.Retention = "standard"
			case "create", "once":
				obj.Artifact.Retention = "standard"
			case "get":
				view, e := s.Get(p04Owner, obj.ID)
				if e != nil {
					t.Fatal(e)
				}
				view.Artifact.Retention = "standard"
			case "list":
				list, e := s.List(p04Owner, ListOptions{Product: "cloud"})
				if e != nil {
					t.Fatal(e)
				}
				list[0].Artifact.Retention = "standard"
			case "page":
				page, e := s.ListPage(p04Owner, ListOptions{Product: "cloud"})
				if e != nil {
					t.Fatal(e)
				}
				page.Items[0].Artifact.Retention = "standard"
			case "star":
				view, e := s.SetStar(p04Owner, obj.ID, true)
				if e != nil {
					t.Fatal(e)
				}
				view.Artifact.Retention = "standard"
			case "trash":
				view, e := s.SetTrash(p04Owner, obj.ID, true)
				if e != nil {
					t.Fatal(e)
				}
				view.Artifact.Retention = "standard"
			case "content":
				view, _, e := s.Content(p04Owner, obj.ID, 0)
				if e != nil {
					t.Fatal(e)
				}
				view.Artifact.Retention = "standard"
			case "link":
				_, token, e := s.CreateLink(p04Owner, obj.ID, "viewer", s.cfg.Now().Add(time.Hour))
				if e != nil {
					t.Fatal(e)
				}
				view, e := s.ResolveLink(token)
				if e != nil {
					t.Fatal(e)
				}
				view.Artifact.Retention = "standard"
			case "put":
				view, e := s.PutObjectVersion(context.Background(), p04Owner, obj.ID, 1, strings.NewReader("PUBLIC later"), nil)
				if e != nil {
					t.Fatal(e)
				}
				view.Artifact.Retention = "standard"
			case "restore":
				view, e := s.RestoreObjectVersion(context.Background(), p04Owner, obj.ID, 1, 1)
				if e != nil {
					t.Fatal(e)
				}
				view.Artifact.Retention = "standard"
			case "access":
				view, e := s.SetShareAccessOnce(context.Background(), p04Owner, obj.ID, p04Other, true, 1, "PUBLIC_hold_access_001")
				if e != nil {
					t.Fatal(e)
				}
				view.Artifact.Retention = "standard"
			case "export":
				_, manifest, e := s.ExportOwnedData(context.Background(), p04Owner, "cloud")
				if e != nil {
					t.Fatal(e)
				}
				manifest.Objects[0].Artifact.Retention = "standard"
			}
			if source != "trash" {
				if _, err = s.SetTrash(p04Owner, obj.ID, true); err != nil {
					t.Fatal(err)
				}
			}
			if err = s.DeleteObject(p04Owner, obj.ID); err == nil || !strings.Contains(err.Error(), "legal hold") {
				t.Fatal("caller changed legal hold", err)
			}
		})
	}
}

func TestP04ObjectViewsConcurrentAndColdHold(t *testing.T) {
	s := p04Service(t)
	artifact := &Artifact{Type: "dataset", Product: "cloud", Retention: "legal-hold"}
	obj, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC hold", Content: []byte("PUBLIC"), Artifact: artifact})
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		for i := 0; i < 1000; i++ {
			obj.Artifact.Retention = "standard"
		}
	}()
	go func() {
		defer wg.Done()
		for i := 0; i < 1000; i++ {
			view, e := s.Get(p04Owner, obj.ID)
			if e != nil || view.Artifact.Retention != "legal-hold" {
				t.Error("hold changed during read", e)
				return
			}
		}
	}()
	wg.Wait()
	artifact.Retention = "standard"
	if _, err = s.SetTrash(p04Owner, obj.ID, true); err != nil {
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
	if err = reopened.DeleteObject(p04Owner, obj.ID); err == nil || !strings.Contains(err.Error(), "legal hold") {
		t.Fatal("cold snapshot lost hold", err)
	}
}

func TestP04ObjectViewsDirectUploadKeepsArtifact(t *testing.T) {
	dir := t.TempDir()
	body := []byte("PUBLIC direct metadata")
	store := directTestStore{LocalObjectStore: LocalObjectStore{Root: filepath.Join(dir, "objects")}, Body: body}
	s, err := New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: store.Root, ObjectStore: store, QuotaBytes: 1 << 20})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	artifact := &Artifact{Type: "dataset", Product: "cloud", Retention: "legal-hold"}
	u, _, err := s.InitiateDirectUpload(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC direct", Artifact: artifact}, int64(len(body)), hashBytes(body))
	if err != nil {
		t.Fatal(err)
	}
	artifact.Retention = "standard"
	u.Artifact.Retention = "standard"
	view, err := s.GetDirectUpload(p04Owner, u.ID)
	if err != nil {
		t.Fatal(err)
	}
	view.Artifact.Retention = "standard"
	obj, err := s.CompleteDirectUpload(context.Background(), p04Owner, u.ID)
	if err != nil {
		t.Fatal(err)
	}
	obj.Artifact.Retention = "standard"
	if _, err = s.SetTrash(p04Owner, obj.ID, true); err != nil {
		t.Fatal(err)
	}
	if err = s.DeleteObject(p04Owner, obj.ID); err == nil || !strings.Contains(err.Error(), "legal hold") {
		t.Fatal("direct upload lost original hold", err)
	}
}

func TestP04ObjectViewsCannotMutateVersionBinding(t *testing.T) {
	for _, source := range []string{"create", "get", "list", "page", "versions", "export"} {
		t.Run(source, func(t *testing.T) {
			s := p04Service(t)
			defer s.Close()
			obj := p04File(t, s, p04Owner)
			var binding *ObjectBinding
			switch source {
			case "create":
				binding = obj.Binding
			case "get":
				v, e := s.Get(p04Owner, obj.ID)
				if e != nil {
					t.Fatal(e)
				}
				binding = v.Binding
			case "list":
				v, e := s.List(p04Owner, ListOptions{Product: "cloud"})
				if e != nil {
					t.Fatal(e)
				}
				binding = v[0].Binding
			case "page":
				v, e := s.ListPage(p04Owner, ListOptions{Product: "cloud"})
				if e != nil {
					t.Fatal(e)
				}
				binding = v.Items[0].Binding
			case "versions":
				v, e := s.Versions(p04Owner, obj.ID)
				if e != nil {
					t.Fatal(e)
				}
				binding = v[0].Binding
			case "export":
				_, manifest, e := s.ExportOwnedData(context.Background(), p04Owner, "cloud")
				if e != nil {
					t.Fatal(e)
				}
				binding = manifest.Versions[0].Binding
			}
			binding.SHA3512 = strings.Repeat("0", 128)
			if _, _, err := s.Content(p04Owner, obj.ID, 0); err != nil {
				t.Fatal("caller corrupted stored binding", err)
			}
		})
	}
}

func TestP04ObjectViewsEmptyFolderVersionsRemainNil(t *testing.T) {
	s := p04Service(t)
	defer s.Close()
	folder, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFolder, Name: "PUBLIC folder"})
	if err != nil {
		t.Fatal(err)
	}
	versions, err := s.Versions(p04Owner, folder.ID)
	if err != nil || versions != nil {
		t.Fatal("empty legacy versions response changed", versions, err)
	}
}

func TestP04ObjectViewsRetentionEndDetached(t *testing.T) {
	for _, source := range []string{"input", "returned"} {
		t.Run(source, func(t *testing.T) {
			s := p04Service(t)
			defer s.Close()
			until := s.cfg.Now().Add(time.Hour)
			artifact := &Artifact{Type: "dataset", Product: "cloud", Retention: "ephemeral", RetentionEnds: &until}
			obj, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC retention", Content: []byte("PUBLIC"), Artifact: artifact})
			if err != nil {
				t.Fatal(err)
			}
			if source == "input" {
				until = s.cfg.Now().Add(-time.Hour)
			} else {
				view, e := s.Get(p04Owner, obj.ID)
				if e != nil {
					t.Fatal(e)
				}
				*view.Artifact.RetentionEnds = s.cfg.Now().Add(-time.Hour)
			}
			if _, err = s.SetTrash(p04Owner, obj.ID, true); err != nil {
				t.Fatal(err)
			}
			if err = s.DeleteObject(p04Owner, obj.ID); err == nil || !strings.Contains(err.Error(), "retention prevents deletion") {
				t.Fatal("retention deadline changed", err)
			}
		})
	}
}
