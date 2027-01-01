//go:build ide_review_intake && ide_installer_review

package developerauthority

import (
	"context"
	"errors"
	"os"
)

// The independent reviewer supplies the original file pins. Neither the
// submitted envelope nor a receipt lookup may select the files or their order.
type heldDecisions struct {
	files []verifierHeldFile
	raw   [2]string
}

func (h *heldDecisions) acquire(ctx context.Context, d *reviewDesk, pins ...OriginalVerifierFile) error {
	if d == nil || !d.used.CompareAndSwap(false, true) {
		return ErrUnknown
	}
	if ctx == nil || ctx.Err() != nil || len(pins) < 1 || len(pins) > 2 || h.files != nil {
		return ErrDenied
	}
	if _, ok := ctx.Deadline(); !ok {
		return ErrDenied
	}
	if len(pins) == 2 && (pins[0].Path == pins[1].Path || pins[0].SHA256 == pins[1].SHA256) {
		return ErrDenied
	}
	for i, p := range pins {
		if !originalVerifierPath(p.Path) || p.Bytes < 1 || p.Bytes > 393216 || !validInstallDigest(p.SHA256) {
			return ErrDenied
		}
		info, err := os.Lstat(p.Path)
		if err != nil || !info.Mode().IsRegular() || info.Size() != p.Bytes {
			return ErrUnknown
		}
		f, err := verifierOpen(p)
		if f.file != nil {
			h.files = append(h.files, f)
		}
		if err != nil {
			return ErrUnknown
		}
		data := make([]byte, int(p.Bytes))
		n, e := f.file.ReadAt(data, 0)
		if e != nil || n != len(data) || hash(data) != p.SHA256 {
			return ErrUnknown
		}
		h.raw[i] = string(data)
	}
	return h.current(ctx)
}
func (h *heldDecisions) current(ctx context.Context) error {
	if len(h.files) == 0 || ctx == nil || ctx.Err() != nil {
		return ErrUnknown
	}
	for i := range h.files {
		if h.files[i].check() != nil || ctx.Err() != nil {
			return ErrUnknown
		}
	}
	return nil
}
func (h *heldDecisions) release(result *error) {
	for i := len(h.files) - 1; i >= 0; i-- {
		if h.files[i].file.Close() != nil {
			*result = errors.Join(ErrUnknown, *result)
		}
	}
	*h = heldDecisions{}
}
