package current4transport

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
)

type imagePin struct {
	path, sha string
	info      os.FileInfo
}

func readImage(ctx context.Context, path, expected string, prior *imagePin) (imagePin, error) {
	var zero imagePin
	decoded, e := hex.DecodeString(expected)
	if ctx == nil || e != nil || len(decoded) != 32 || hex.EncodeToString(decoded) != expected || !filepath.IsAbs(path) || filepath.Clean(path) != path {
		return zero, ErrIdentity
	}
	real, e := filepath.EvalSymlinks(path)
	if e != nil || real != path {
		return zero, ErrIdentity
	}
	info, e := os.Lstat(path)
	if e != nil || !info.Mode().IsRegular() || !ownedExecutable(info) || info.Mode().Perm()&0022 != 0 || info.Mode().Perm()&0111 == 0 || info.Mode()&(os.ModeSetuid|os.ModeSetgid) != 0 || info.Size() < 1 || info.Size() > 512<<20 {
		return zero, ErrIdentity
	}
	if prior != nil && (!os.SameFile(prior.info, info) || info.Mode() != prior.info.Mode() || info.Size() != prior.info.Size() || !info.ModTime().Equal(prior.info.ModTime())) {
		return zero, ErrIdentity
	}
	file, e := os.Open(path)
	if e != nil {
		return zero, e
	}
	defer file.Close()
	actual, e := file.Stat()
	if e != nil || !os.SameFile(info, actual) {
		return zero, ErrIdentity
	}
	hash := sha256.New()
	buf := make([]byte, 64<<10)
	var total int64
	for {
		if e = ctx.Err(); e != nil {
			return zero, e
		}
		n, err := file.Read(buf)
		if n > 0 {
			total += int64(n)
			if total > 512<<20 {
				return zero, ErrIdentity
			}
			_, _ = hash.Write(buf[:n])
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			return zero, err
		}
	}
	after, e := os.Lstat(path)
	if e != nil || !os.SameFile(info, after) || after.Mode() != info.Mode() || after.Size() != info.Size() || !after.ModTime().Equal(info.ModTime()) || total != info.Size() || hex.EncodeToString(hash.Sum(nil)) != expected {
		return zero, ErrIdentity
	}
	return imagePin{path, expected, info}, nil
}

type commandSpec struct {
	path, dir  string
	args, env  []string
	extra      []*os.File
	extraInfo  []os.FileInfo
	extraFD    []uintptr
	io         [3]any
	attributes []byte
	waitDelay  int64
	cancel     uintptr
}

func freezeCommand(cmd *exec.Cmd) (commandSpec, error) {
	var zero commandSpec
	if cmd == nil || cmd.Process != nil || cmd.ProcessState != nil || cmd.Err != nil || cmd.Env == nil || !filepath.IsAbs(cmd.Dir) || filepath.Clean(cmd.Dir) != cmd.Dir {
		return zero, ErrCommand
	}
	real, e := filepath.EvalSymlinks(cmd.Dir)
	if e != nil || real != cmd.Dir {
		return zero, ErrCommand
	}
	if len(cmd.Args) == 0 || cmd.Args[0] != cmd.Path {
		return zero, ErrCommand
	}
	attrs, e := json.Marshal(cmd.SysProcAttr)
	if e != nil {
		return zero, ErrCommand
	}
	spec := commandSpec{path: cmd.Path, dir: cmd.Dir, args: append([]string(nil), cmd.Args...), env: append(make([]string, 0, len(cmd.Env)), cmd.Env...), extra: append([]*os.File(nil), cmd.ExtraFiles...), io: [3]any{cmd.Stdin, cmd.Stdout, cmd.Stderr}, attributes: attrs, waitDelay: int64(cmd.WaitDelay)}
	if cmd.Cancel != nil {
		spec.cancel = reflect.ValueOf(cmd.Cancel).Pointer()
	}
	for _, f := range spec.extra {
		if f == nil {
			return zero, ErrCommand
		}
		info, e := f.Stat()
		if e != nil {
			return zero, ErrCommand
		}
		spec.extraInfo = append(spec.extraInfo, info)
		spec.extraFD = append(spec.extraFD, f.Fd())
	}
	return spec, nil
}
func sameIO(a, b any) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	if reflect.TypeOf(a) != reflect.TypeOf(b) || !reflect.TypeOf(a).Comparable() {
		return false
	}
	return a == b
}
func (s commandSpec) check(cmd *exec.Cmd) error {
	if cmd == nil || cmd.Path != s.path || cmd.Dir != s.dir || !reflect.DeepEqual(cmd.Args, s.args) || !reflect.DeepEqual(cmd.Env, s.env) || len(cmd.ExtraFiles) != len(s.extra) || int64(cmd.WaitDelay) != s.waitDelay {
		return ErrCommand
	}
	for i, f := range s.extra {
		if cmd.ExtraFiles[i] != f || f == nil {
			return ErrCommand
		}
		info, e := f.Stat()
		if e != nil || f.Fd() != s.extraFD[i] || !os.SameFile(info, s.extraInfo[i]) || info.Mode() != s.extraInfo[i].Mode() {
			return ErrCommand
		}
	}
	if !sameIO(cmd.Stdin, s.io[0]) || !sameIO(cmd.Stdout, s.io[1]) || !sameIO(cmd.Stderr, s.io[2]) {
		return ErrCommand
	}
	attrs, e := json.Marshal(cmd.SysProcAttr)
	if e != nil || !reflect.DeepEqual(attrs, s.attributes) {
		return ErrCommand
	}
	var cancel uintptr
	if cmd.Cancel != nil {
		cancel = reflect.ValueOf(cmd.Cancel).Pointer()
	}
	if cancel != s.cancel {
		return ErrCommand
	}
	return nil
}
