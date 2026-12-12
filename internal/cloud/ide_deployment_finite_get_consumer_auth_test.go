//go:build cloud_auth_v2 && cloud_auth_finite_get

package cloud

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/developerauthority"
)

// A context type may be comparable while one of its interface members holds
// a non-comparable dynamic value. It must fail closed without a panic.
type publicCompositeContext struct {
	context.Context
	payload any
}

func TestP04FiniteGETConsumerRejectsUncomparableContext(t *testing.T) {
	ctx := publicCompositeContext{Context: context.Background(), payload: []int{1}}
	r := httptest.NewRequest(http.MethodGet, "/api/v1/ide/deployments/req_PUBLIC_CONTEXT_00001", nil).WithContext(ctx)
	r.Pattern = "GET /api/v1/ide/deployments/{request}"
	r.SetPathValue("request", "req_PUBLIC_CONTEXT_00001")
	selected := captureOriginalIDEReadRequest(r)
	if err := selected.current(r); !errors.Is(err, ErrDenied) {
		t.Fatal("uncomparable context entered the read fence", err)
	}
	s := &Server{ideDeployments: &ideDeploymentService{}}
	if hold, err := s.BorrowOriginalIDEFiniteGETConsumer(ctx, r); hold != nil || !errors.Is(err, ErrDenied) {
		t.Fatal("uncomparable context borrowed a child", hold, err)
	}
}

func TestP04FiniteGETCleanupRequiresSameOriginalOwner(t *testing.T) {
	const id = "req_PUBLIC_CLEANUP_00001"
	r := httptest.NewRequest(http.MethodGet, "/api/v1/ide/deployments/"+id, nil)
	r.Pattern = "GET /api/v1/ide/deployments/{request}"
	r.SetPathValue("request", id)
	catalog, otherCatalog := &developerauthority.Catalog{}, &developerauthority.Catalog{}
	base := &AuthIDEDeploymentAuthority{IDEDeveloperCatalogAccess: &IDEDeveloperCatalogAccess{catalog: catalog}, publication: catalog}
	auth := &authIDEFiniteGETReadOwner{source: &developerauthority.OriginalIDEPublicationSourceOwner{}, catalog: catalog, original: &developerauthority.OriginalFiniteGETReadOwner{}}
	d := &ideDeploymentService{authority: base}
	if d.captureOriginalIDEReadDebt(r) {
		t.Fatal("missing read cleanup owner allowed finite admission")
	}
	d.finiteReadOwner = auth
	base.publication = otherCatalog
	if d.captureOriginalIDEReadDebt(r) {
		t.Fatal("different original catalog allowed finite admission")
	}
	base.publication = catalog
	if !d.captureOriginalIDEReadDebt(r) || d.readRequestDebts.pending[r] == nil {
		t.Fatal("matching original owner was not retained before admission")
	}
	other := &authIDEFiniteGETReadOwner{source: &developerauthority.OriginalIDEPublicationSourceOwner{}, catalog: catalog, original: &developerauthority.OriginalFiniteGETReadOwner{}}
	d.finiteReadOwner = other
	if d.captureOriginalIDEReadDebt(r) {
		t.Fatal("original request debt was rebound to another owner")
	}
}

func TestP04FiniteGETConsumerDoesNotAdmitMissingOriginal(t *testing.T) {
	const id = "req_PUBLIC_CONSUMER_0000001"
	r := httptest.NewRequest(http.MethodGet, "/api/v1/ide/deployments/"+id, nil)
	r.Pattern = "GET /api/v1/ide/deployments/{request}"
	r.SetPathValue("request", id)
	if !originalIDEDeploymentReadTarget(r) {
		t.Fatal("PUBLIC request is not an original finite GET")
	}
	catalog := &developerauthority.Catalog{}
	base := &AuthIDEDeploymentAuthority{IDEDeveloperCatalogAccess: &IDEDeveloperCatalogAccess{catalog: catalog}, publication: catalog}
	auth := &authIDEFiniteGETReadOwner{source: &developerauthority.OriginalIDEPublicationSourceOwner{}, catalog: catalog, original: &developerauthority.OriginalFiniteGETReadOwner{}}
	d := &ideDeploymentService{authority: base, finiteReadOwner: auth, journal: &ideDeploymentJournal{}}
	s := &Server{ideDeployments: d}
	if hold, err := s.BorrowOriginalIDEFiniteGETConsumer(r.Context(), r); hold != nil || !errors.Is(err, ErrDenied) {
		t.Fatal("missing original request debt was accepted", hold, err)
	}
	d.readRequestDebts.capture(r, auth)
	if hold, err := s.BorrowOriginalIDEFiniteGETConsumer(context.Background(), r.Clone(r.Context())); hold != nil || !errors.Is(err, ErrDenied) {
		t.Fatal("cloned request borrowed an original child", hold, err)
	}
	d.finiteGETRefused = true
	if hold, err := s.BorrowOriginalIDEFiniteGETConsumer(r.Context(), r); hold != nil || !errors.Is(err, ErrDenied) {
		t.Fatal("refused receiver borrowed an original child", hold, err)
	}
	d.finiteGETRefused = false
	if hold, err := s.BorrowOriginalIDEFiniteGETConsumer(r.Context(), r); hold != nil || !errors.Is(err, developerauthority.ErrFiniteGETNotSupplied) {
		t.Fatal("unadmitted original request entered Auth", hold, err)
	}
	if hold, err := s.BorrowOriginalIDEFiniteGETConsumer(r.Context(), r); hold != nil || !errors.Is(err, ErrDenied) {
		t.Fatal("failed selection was retried", hold, err)
	}
	if done, err := d.readRequestDebts.drain(); done || !errors.Is(err, developerauthority.ErrFiniteGETNotSupplied) {
		t.Fatal("unbound PUBLIC cleanup did not stay pending or lost its first cause", done, err)
	}
}

func TestP04FiniteGETReadOwnerAttachmentRequiresOriginalParents(t *testing.T) {
	catalog := &developerauthority.Catalog{}
	other := &developerauthority.Catalog{}
	source := &developerauthority.OriginalIDEPublicationSourceOwner{}
	base := &AuthIDEDeploymentAuthority{IDEDeveloperCatalogAccess: &IDEDeveloperCatalogAccess{catalog: catalog}, publication: catalog}
	s := &Server{ideDeployments: &ideDeploymentService{authority: base}}
	if err := s.AttachOriginalIDEFiniteGETReadOwner(context.Background(), other, source); !errors.Is(err, ErrDenied) || s.ideDeployments.finiteReadOwner != nil {
		t.Fatal("a different catalog was attached", err)
	}
	if err := s.AttachOriginalIDEFiniteGETReadOwner(context.Background(), catalog, nil); !errors.Is(err, ErrDenied) || s.ideDeployments.finiteReadOwner != nil {
		t.Fatal("a missing original Source was attached", err)
	}
	if err := s.AttachOriginalIDEFiniteGETReadOwner(context.Background(), catalog, source); err == nil || s.ideDeployments.finiteReadOwner != nil {
		t.Fatal("an unbound PUBLIC Source was attached", err)
	}
}

type publicForeignV2Read struct{ calls int }

func (a *publicForeignV2Read) AuthorizeV2(context.Context, *http.Request, string, IDEDeploymentV2Request) (IDEDeploymentV2Permit, error) {
	return nil, ErrDenied
}

func (a *publicForeignV2Read) AuthorizeV2Read(context.Context, *http.Request, IDEDeploymentOperation) error {
	a.calls++
	return nil
}

func TestP04FiniteGETV2ReadRequiresSameOriginalOwners(t *testing.T) {
	id := "req_PUBLIC_SAME_SOURCE_01"
	r := httptest.NewRequest(http.MethodGet, "/api/v1/ide/deployments/"+id, nil)
	r.Pattern = "GET /api/v1/ide/deployments/{request}"
	r.SetPathValue("request", id)
	catalog, otherCatalog := &developerauthority.Catalog{}, &developerauthority.Catalog{}
	source, otherSource := &developerauthority.OriginalIDEPublicationSourceOwner{}, &developerauthority.OriginalIDEPublicationSourceOwner{}
	base := &AuthIDEDeploymentAuthority{IDEDeveloperCatalogAccess: &IDEDeveloperCatalogAccess{catalog: catalog}, publication: catalog}
	read := &authIDEFiniteGETReadOwner{source: source, catalog: catalog, original: &developerauthority.OriginalFiniteGETReadOwner{}}
	v2 := &AuthIDEDeploymentV2Authority{source: source, catalog: catalog, original: &developerauthority.DeploymentV2Authority{}}
	d := &ideDeploymentService{authority: base, finiteReadOwner: read, v2Authority: v2}
	if originalIDEV2ReadOwnerMatches(d, r) {
		t.Fatal("matching wrapper pointers manufactured an unbound Auth owner")
	}
	v2.source = otherSource
	if originalIDEV2ReadOwnerMatches(d, r) {
		t.Fatal("a different original Source matched")
	}
	v2.source, v2.catalog = source, otherCatalog
	if originalIDEV2ReadOwnerMatches(d, r) {
		t.Fatal("a different original Catalog matched")
	}
	foreign := &publicForeignV2Read{}
	d.v2Authority = foreign
	if err := d.authorizeOperationRead(r.Context(), r, IDEDeploymentOperation{ManifestVersion: "2"}); !errors.Is(err, ErrDenied) || foreign.calls != 0 {
		t.Fatal("foreign V2 owner was called before same-Source check", err, foreign.calls)
	}
	r.URL.RawQuery = "changed=1" // malformed reads must not bypass the guard
	if err := d.authorizeOperationRead(r.Context(), r, IDEDeploymentOperation{ManifestVersion: "2"}); !errors.Is(err, ErrDenied) || foreign.calls != 0 {
		t.Fatal("malformed GET bypassed the same-Source check", err, foreign.calls)
	}
	post := httptest.NewRequest(http.MethodPost, "/api/v1/ide/deployments", nil)
	if err := d.authorizeOperationRead(post.Context(), post, IDEDeploymentOperation{ManifestVersion: "2"}); err != nil || foreign.calls != 1 {
		t.Fatal("finite GET gate unexpectedly changed unrelated legacy path", err, foreign.calls)
	}
}
