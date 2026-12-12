package cloud

import (
	"mime"
	"net/http"
)

// Untrusted stored content must not become executable in the Cloud origin.
// Other MIME types remain available as byte-identical downloads.
func setBrowserSafeContentHeaders(w http.ResponseWriter, obj Object) {
	mediaType, _, err := mime.ParseMediaType(obj.MIME)
	inline := false
	if err == nil {
		switch mediaType {
		case "text/plain", "image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "audio/mpeg", "audio/ogg", "audio/wav", "video/mp4", "video/webm":
			inline = true
		}
	}
	disposition := "attachment"
	contentType := "application/octet-stream"
	if inline {
		disposition = "inline"
		contentType = obj.MIME
	}
	value := mime.FormatMediaType(disposition, map[string]string{"filename": obj.Name})
	if value == "" {
		value = disposition
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Content-Disposition", value)
	w.Header().Set("Content-Security-Policy", "sandbox; default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
}
