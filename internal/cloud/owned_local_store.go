package cloud

import (
	"bytes"
	"context"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

// ownedLocalObjectStore confines the normal local store to the original data
// inode. Absolute refs remain compatible with older snapshots and restores;
// their content-addressed suffix is resolved only within this original root.
type ownedLocalObjectStore struct {
	local LocalObjectStore
	owner *cloudDataOwner
}

func (s ownedLocalObjectStore) Boundary() string { return s.local.Boundary() }

func syncOwnedRoot(root *os.Root) error {
	f, err := root.Open(".")
	if err != nil {
		return err
	}
	err = f.Sync()
	closeErr := f.Close()
	return errors.Join(err, closeErr)
}

func (s ownedLocalObjectStore) openRoot(create bool) (*os.Root, error) {
	data, err := openRecoveryRoot(s.owner)
	if err != nil {
		return nil, err
	}
	defer data.Close()
	name := filepath.Base(filepath.Clean(s.local.Root))
	info, err := data.Lstat(name)
	if errors.Is(err, os.ErrNotExist) && create {
		if err = data.Mkdir(name, 0700); err != nil && !errors.Is(err, os.ErrExist) {
			return nil, err
		}
		info, err = data.Lstat(name)
	}
	if err != nil {
		return nil, err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return nil, ErrInvalid
	}
	if create {
		if err = syncOwnedRoot(data); err != nil {
			return nil, err
		}
		if s.local.directorySync != nil {
			if err = s.local.directorySync(filepath.Dir(s.local.Root)); err != nil {
				return nil, err
			}
		}
	}
	root, err := data.OpenRoot(name)
	if err != nil {
		return nil, err
	}
	pinned, err := root.Stat(".")
	if err != nil || !os.SameFile(info, pinned) {
		_ = root.Close()
		return nil, errors.Join(ErrInvalid, err)
	}
	return root, nil
}

func openOwnedChild(parent *os.Root, name string, create bool) (*os.Root, error) {
	info, err := parent.Lstat(name)
	if errors.Is(err, os.ErrNotExist) && create {
		if err = parent.Mkdir(name, 0700); err != nil && !errors.Is(err, os.ErrExist) {
			return nil, err
		}
		info, err = parent.Lstat(name)
	}
	if err != nil {
		return nil, err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return nil, ErrInvalid
	}
	if create {
		if err = syncOwnedRoot(parent); err != nil {
			return nil, err
		}
	}
	child, err := parent.OpenRoot(name)
	if err != nil {
		return nil, err
	}
	pinned, err := child.Stat(".")
	if err != nil || !os.SameFile(info, pinned) {
		_ = child.Close()
		return nil, errors.Join(ErrInvalid, err)
	}
	return child, nil
}

func (s ownedLocalObjectStore) Put(ctx context.Context, hash string, body []byte) (string, error) {
	return s.put(ctx, "", hash, body)
}

func (s ownedLocalObjectStore) PutScoped(ctx context.Context, scope, hash string, body []byte) (string, error) {
	if !validObjectScope(scope) {
		return "", ErrInvalid
	}
	return s.put(ctx, scope, hash, body)
}

func (s ownedLocalObjectStore) put(ctx context.Context, scope, hash string, body []byte) (string, error) {
	if ctx == nil {
		return "", ErrInvalid
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if len(hash) != 64 || hash != strings.ToLower(hash) || hashBytes(body) != hash {
		return "", ErrInvalid
	}
	if _, err := hex.DecodeString(hash); err != nil {
		return "", ErrInvalid
	}
	root, err := s.openRoot(true)
	if err != nil {
		return "", err
	}
	defer root.Close()
	parts := []string{}
	if scope != "" {
		parts = append(parts, "scoped", scope)
	}
	parts = append(parts, hash[:2])
	cur := root
	for _, name := range parts {
		next, err := openOwnedChild(cur, name, true)
		if cur != root {
			_ = cur.Close()
		}
		if err != nil {
			return "", err
		}
		cur = next
	}
	defer cur.Close()
	ref := filepath.Join(append([]string{s.local.Root}, append(parts, hash)...)...)
	verifyExisting := func() (string, error) {
		f, err := cur.OpenFile(hash, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
		if err != nil {
			return "", err
		}
		info, statErr := f.Stat()
		if statErr != nil || !info.Mode().IsRegular() {
			_ = f.Close()
			return "", errors.Join(ErrInvalid, statErr)
		}
		existing, readErr := io.ReadAll(io.LimitReader(f, int64(len(body))+1))
		closeErr := f.Close()
		if readErr != nil || closeErr != nil {
			return "", errors.Join(readErr, closeErr)
		}
		if !bytes.Equal(existing, body) || hashBytes(existing) != hash {
			return "", errors.New("existing object integrity mismatch")
		}
		if err = syncOwnedRoot(cur); err != nil {
			return "", err
		}
		if s.local.directorySync != nil {
			if err = s.local.directorySync(filepath.Dir(ref)); err != nil {
				return "", err
			}
		}
		return ref, nil
	}
	if _, err = cur.Lstat(hash); err == nil {
		return verifyExisting()
	} else if !errors.Is(err, os.ErrNotExist) {
		return "", err
	}
	tmp := ".cloud-blob-" + newID("tmp")
	f, err := cur.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return "", err
	}
	defer cur.Remove(tmp)
	n, err := f.Write(body)
	if err == nil && n != len(body) {
		err = io.ErrShortWrite
	}
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil || closeErr != nil {
		return "", errors.Join(err, closeErr)
	}
	if err = cur.Link(tmp, hash); errors.Is(err, os.ErrExist) {
		return verifyExisting()
	} else if err != nil {
		return "", err
	}
	if err = syncOwnedRoot(cur); err != nil {
		return "", err
	}
	if s.local.directorySync != nil {
		if err = s.local.directorySync(filepath.Dir(ref)); err != nil {
			return "", err
		}
	}
	return ref, nil
}

func (s ownedLocalObjectStore) relativeRef(ref, hash string) (string, error) {
	if len(hash) != 64 || hash != strings.ToLower(hash) {
		return "", ErrInvalid
	}
	if _, err := hex.DecodeString(hash); err != nil {
		return "", ErrInvalid
	}
	clean := filepath.Clean(ref)
	if !filepath.IsAbs(clean) {
		return "", ErrDenied
	}
	parts := strings.Split(clean, string(filepath.Separator))
	var relative []string
	if n := len(parts); n >= 4 && parts[n-4] == "scoped" {
		if !validObjectScope(parts[n-3]) || parts[n-2] != hash[:2] || parts[n-1] != hash {
			return "", ErrDenied
		}
		relative = parts[n-4:]
	} else if n >= 2 && parts[n-2] == hash[:2] && parts[n-1] == hash {
		relative = parts[n-2:]
	} else {
		return "", ErrDenied
	}
	return filepath.ToSlash(filepath.Join(relative...)), nil
}

func (s ownedLocalObjectStore) read(root *os.Root, rel, hash string) ([]byte, error) {
	body, err := readRecoveryRootFile(root, rel, MaxMultipartBytes)
	if err != nil {
		return nil, err
	}
	if hashBytes(body) != hash {
		return nil, errors.New("object integrity verification failed")
	}
	return body, nil
}

func (s ownedLocalObjectStore) mappedRef(ref, hash string) (string, error) {
	rel, err := s.relativeRef(ref, hash)
	if err != nil {
		return "", err
	}
	if _, err = validLocalBlobRef(s.local.Root, ref, hash); err != nil {
		// Restore may relocate a previously recorded root. Only an explicit
		// binding installed from the verified recovery manifest permits that
		// mapping; it grants no account or object authorization.
		suffix := string(filepath.Separator) + filepath.FromSlash(rel)
		clean := filepath.Clean(ref)
		if !strings.HasSuffix(clean, suffix) {
			return "", ErrDenied
		}
		originalRoot := filepath.Clean(strings.TrimSuffix(clean, suffix))
		digest := hashBytes([]byte(originalRoot))
		data, openErr := openRecoveryRoot(s.owner)
		if openErr != nil {
			return "", openErr
		}
		binding, readErr := readRecoveryRootFile(data, ".ynx-cloud-restore-roots/"+digest, 0)
		closeErr := data.Close()
		if readErr != nil || closeErr != nil || len(binding) != 0 {
			return "", errors.Join(ErrDenied, closeErr)
		}
	}
	return rel, nil
}

func (s ownedLocalObjectStore) Get(_ context.Context, ref, hash string) ([]byte, error) {
	rel, err := s.mappedRef(ref, hash)
	if err != nil {
		return nil, err
	}
	root, err := s.openRoot(false)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	return s.read(root, rel, hash)
}

func (s ownedLocalObjectStore) Delete(_ context.Context, ref, hash string) error {
	rel, err := s.mappedRef(ref, hash)
	if err != nil {
		return err
	}
	root, err := s.openRoot(false)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer root.Close()
	if _, err = s.read(root, rel, hash); errors.Is(err, os.ErrNotExist) {
		return nil
	} else if err != nil {
		return err
	}
	return root.Remove(rel)
}
