package contribution

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"io"
	"time"
)

const BoundedComputeKind = "bounded_compute"
const ComputeHistogram = "byte-histogram-v1"
const ComputeFNV1a32 = "fnv1a32-v1"

// A closed PUBLIC byte task, never module/code/import/host-capability input.
// Its complete canonical envelope is bound by the original Work.Input. This
// controlled profile does not extend the original SDK/Source admission domain.
type ComputeInput struct {
	Version   int    `json:"version"`
	Algorithm string `json:"algorithm"`
	Data      string `json:"data"`
}

func decodeCompute(raw []byte) (ComputeInput, []byte, error) {
	var in ComputeInput
	if len(raw) == 0 || len(raw) > MaxInputBytes {
		return in, nil, ErrLimit
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if d.Decode(&in) != nil || d.Decode(new(any)) != io.EOF || in.Version != 1 || (in.Algorithm != ComputeHistogram && in.Algorithm != ComputeFNV1a32) {
		return in, nil, ErrInvalid
	}
	canonical, err := json.Marshal(in)
	if err != nil || !bytes.Equal(raw, canonical) || base64.StdEncoding.DecodedLen(len(in.Data)) > HistogramMaxInputBytes+2 {
		return in, nil, ErrInvalid
	}
	data, err := base64.StdEncoding.Strict().DecodeString(in.Data)
	if err != nil || len(data) == 0 || len(data) > HistogramMaxInputBytes || base64.StdEncoding.EncodeToString(data) != in.Data {
		return in, nil, ErrInvalid
	}
	return in, data, nil
}

func computeOutputBytes(algorithm string) int {
	if algorithm == ComputeHistogram {
		return HistogramOutputBytes
	}
	if algorithm == ComputeFNV1a32 {
		return 4
	}
	return 0
}

func (e *PinnedWASMExecutor) executeCompute(ctx context.Context, raw []byte, limits Limits) ([]byte, Usage, error) {
	in, data, err := decodeCompute(raw)
	if err != nil {
		return nil, Usage{}, err
	}
	// Persistent storage and egress are absent from both fixed WASM profiles.
	if limits.StorageBytes != "0" || limits.EgressBytes != "0" {
		return nil, Usage{}, ErrLimit
	}
	return e.executeProfile(ctx, data, limits, in.Algorithm)
}

// Receipt verification uses independent Go code and the original PUBLIC input,
// never a worker checksum or its claimed work/CPU counters. FNV is an output
// algorithm only; the receipt binding remains SHA3-512 plus SHA-512.
func independentCompute(ctx context.Context, raw []byte, cpu uint64) ([]byte, Usage, error) {
	in, data, err := decodeCompute(raw)
	if err != nil {
		return nil, Usage{}, err
	}
	if in.Algorithm == ComputeHistogram {
		return independentHistogram(ctx, data, cpu)
	}
	var usage Usage
	if ctx == nil || cpu == 0 || cpu > 1000 {
		return nil, usage, ErrInvalid
	}
	start := time.Now()
	var active time.Duration
	value := uint32(2166136261)
	for pos := 0; pos < len(data); {
		if err := ctx.Err(); err != nil {
			return nil, usage, err
		}
		end := pos + chunkBytes
		if end > len(data) {
			end = len(data)
		}
		before := time.Now()
		for _, b := range data[pos:end] {
			value = (value ^ uint32(b)) * 16777619
		}
		active += time.Since(before)
		usage.BytesRead += uint64(end - pos)
		pos = end
		delay := active*time.Duration(1000)/time.Duration(cpu) - time.Since(start)
		if delay > 0 {
			timer := time.NewTimer(delay)
			select {
			case <-ctx.Done():
				timer.Stop()
				return nil, usage, ctx.Err()
			case <-timer.C:
			}
		}
	}
	usage.WallMicros = uint64(time.Since(start).Microseconds())
	if err := ctx.Err(); err != nil {
		return nil, usage, err
	}
	out := make([]byte, 4)
	binary.LittleEndian.PutUint32(out, value)
	return out, usage, nil
}
