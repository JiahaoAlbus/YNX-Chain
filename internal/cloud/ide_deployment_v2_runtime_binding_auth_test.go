//go:build cloud_auth_v2

package cloud

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/developerauthority"
)

type publicForeignV2Runtime struct{ calls int }

func (a *publicForeignV2Runtime) AuthorizeV2(context.Context, *http.Request, string, IDEDeploymentV2Request) (IDEDeploymentV2Permit, error) {
	return nil, ErrDenied
}
func (a *publicForeignV2Runtime) AuthorizeV2Read(context.Context, *http.Request, IDEDeploymentOperation) error {
	a.calls++
	return nil
}
func (a *publicForeignV2Runtime) AssertProjectRuntimeOrigin(context.Context, string) error {
	a.calls++
	return nil
}
func (a *publicForeignV2Runtime) AuthorizeProjectRuntime(context.Context, *http.Request, IDEDeploymentOperation, string) error {
	a.calls++
	return nil
}

// An outer object can promote an embedded adapter's private methods while
// overriding its public runtime authorization. It is never the checked owner.
type publicEmbeddedV2Runtime struct {
	*AuthIDEDeploymentV2Authority
	calls int
}

func (a *publicEmbeddedV2Runtime) AuthorizeProjectRuntime(context.Context, *http.Request, IDEDeploymentOperation, string) error {
	a.calls++
	return nil
}

func TestP04V2RuntimeOwnerRefusesUnprovenCatalogAndSource(t *testing.T) {
	catalog, otherCatalog := &developerauthority.Catalog{}, &developerauthority.Catalog{}
	source := &developerauthority.OriginalIDEPublicationSourceOwner{}
	base := &AuthIDEDeploymentAuthority{IDEDeveloperCatalogAccess: &IDEDeveloperCatalogAccess{catalog: catalog}, publication: catalog}
	v2 := &AuthIDEDeploymentV2Authority{catalog: otherCatalog, source: source, original: &developerauthority.DeploymentV2Authority{}}
	d := &ideDeploymentService{authority: base, v2Authority: v2}
	if selected, ok := originalIDEV2RuntimeAuthority(d); ok || selected != nil {
		t.Fatal("different catalog matched")
	}
	v2.catalog = catalog
	if selected, ok := originalIDEV2RuntimeAuthority(d); ok || selected != nil {
		t.Fatal("an unbound original Auth owner was treated as proof")
	}
	v2.source = nil
	if selected, ok := originalIDEV2RuntimeAuthority(d); ok || selected != nil {
		t.Fatal("missing original Source matched")
	}
	outer := &publicEmbeddedV2Runtime{AuthIDEDeploymentV2Authority: v2}
	d.v2Authority = outer
	if selected, ok := originalIDEV2RuntimeAuthority(d); ok || selected != nil || outer.calls != 0 {
		t.Fatal("embedding wrapper was accepted as the original authority")
	}
}

func TestP04V2RuntimeDoesNotEnterUnboundAuthority(t *testing.T) {
	s, _, executor, h, _ := publicIDERuntimeFixture(t, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("PUBLIC_RUNTIME")) }))
	const owner, id = "PUBLIC_TEST_ACCOUNT", "request_public_v2_runtime_01"
	content, manifestBinding := ObjectBinding{Bytes: 1}, ObjectBinding{Bytes: 1}
	manifest := IDEDeploymentV2Manifest{Artifact: IDEDeploymentV2File{Content: content, Size: "1"}}
	op, _, err := s.ideDeployments.journal.begin(owner, IDEDeploymentOperation{
		RequestID: id, ManifestVersion: "2", CatalogProjectID: "PUBLIC_PROJECT", ManifestV2: &manifest,
		ManifestBinding: &manifestBinding, ContentBinding: &content, ArtifactSHA256: strings.Repeat("a", 64),
		ManifestSHA256: "PUBLIC_MANIFEST", ApprovalSHA256: "PUBLIC_APPROVAL", PublisherID: "PUBLIC_PUBLISHER", CreatedAt: time.Now(),
	})
	if err != nil {
		t.Fatal("PUBLIC original operation", err)
	}
	op.State, op.DeploymentID, op.RuntimeKind = "running", "PUBLIC_INSTANCE", "node-http-project"
	op.RuntimeURL, op.UpdatedAt = "https://runtime.separate-preview.test/", time.Now()
	if err := s.ideDeployments.journal.recordTerminal(owner, op, func() error { return nil }); err != nil {
		t.Fatal("PUBLIC original observation", err)
	}
	foreign := &publicForeignV2Runtime{}
	s.ideDeployments.v2Authority = foreign
	host := "h" + op.RuntimeHandle + ".runtime.separate-preview.test"
	out := httptest.NewRecorder()
	h.ServeHTTP(out, httptest.NewRequest(http.MethodGet, "https://"+host+"/app", nil))
	if out.Code != 503 || foreign.calls != 0 || executor.roundTrips != 0 {
		t.Fatal("unbound V2 authority or runtime was entered", out.Code, foreign.calls, executor.roundTrips)
	}
}
