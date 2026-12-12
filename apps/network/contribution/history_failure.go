package contribution

import "context"

// A reason is display DATA derived from the original durable first cause, not
// an execution outcome, retry permission, cleanup acknowledgement or authority.
// Exact matches only: untrusted/private errors, wrapped text and strings merely
// containing a known word are never reflected or interpreted as that reason.
// No migration/write is needed; old journals retain their original raw cause.
func publicHistoryFailure(record Record) *string {
	cause := record.Failure
	if original := record.Original; original != nil {
		if original.FirstCause != "" {
			cause = original.FirstCause // never replace a first cause with cleanup error
		} else if cause == "" {
			cause = original.CleanupFailure
		}
	}
	if cause == "" {
		return nil
	}
	code := "UNKNOWN"
	switch cause {
	case ErrLimit.Error():
		code = "LIMIT"
	case context.Canceled.Error():
		code = "CANCELLED"
	case context.DeadlineExceeded.Error():
		code = "DEADLINE"
	case ErrStopped.Error():
		code = "STOPPED"
	case ErrDenied.Error():
		code = "DENIED"
	case ErrInvalid.Error():
		code = "INVALID_REPORT"
	case ErrOSLimits.Error():
		code = "OS_LIMITS_UNAVAILABLE"
	case "prior process stopped; usage is a lower bound, no automatic replay":
		code = "PROCESS_INTERRUPTED"
	}
	return &code
}
