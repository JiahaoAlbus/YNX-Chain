package explorer

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"strconv"
	"unicode/utf8"
)

// indexerPageError contains only a recognized code and status. No upstream
// message or cursor bytes are exposed through Explorer's public response.
type indexerPageError struct {
	status     int
	code       string
	retryAfter string
}

func (e *indexerPageError) Error() string { return "indexer page: " + e.code }

// readIndexerPageError extends the 531 account-cursor parser to the two
// original pagination endpoints and the explicit v4 warming/capacity codes.
// The bounded JSON object must contain exactly one code and one message.
func readIndexerPageError(resp *http.Response) *indexerPageError {
	if resp.StatusCode != http.StatusBadRequest && resp.StatusCode != http.StatusServiceUnavailable && resp.StatusCode != http.StatusTooManyRequests {
		return nil
	}
	contentTypes := resp.Header.Values("Content-Type")
	if len(contentTypes) != 1 {
		return nil
	}
	media, _, err := mime.ParseMediaType(contentTypes[0])
	if err != nil || media != "application/json" {
		return nil
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4097))
	if err != nil || len(raw) > 4096 || !utf8.Valid(raw) {
		return nil
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	token, err := d.Token()
	if err != nil || token != json.Delim('{') {
		return nil
	}
	seen := map[string]bool{}
	code := ""
	for d.More() {
		token, err = d.Token()
		name, ok := token.(string)
		if err != nil || !ok || (name != "code" && name != "message") || seen[name] {
			return nil
		}
		seen[name] = true
		var decoded any
		if d.Decode(&decoded) != nil {
			return nil
		}
		value, ok := decoded.(string)
		if !ok {
			return nil
		}
		if name == "code" {
			code = value
		}
	}
	if token, err = d.Token(); err != nil || token != json.Delim('}') || d.Decode(&struct{}{}) != io.EOF || !seen["code"] || !seen["message"] {
		return nil
	}
	valid := false
	switch resp.StatusCode {
	case http.StatusBadRequest:
		valid = code == "invalid_cursor" || code == "legacy_cursor_expired"
	case http.StatusServiceUnavailable:
		valid = code == "capacity_exhausted" || code == "snapshot_warming" || code == "snapshot_capacity_exhausted" || code == "snapshot_canceled" || code == "snapshot_limit_exceeded" || code == "snapshot_unavailable" || code == "store_unavailable"
	case http.StatusTooManyRequests:
		valid = code == "rate_limited"
	}
	if !valid {
		return nil
	}
	retry := "1"
	values := resp.Header.Values("Retry-After")
	if len(values) == 1 {
		if n, err := strconv.ParseUint(values[0], 10, 32); err == nil && n >= 1 && n <= 3600 && strconv.FormatUint(n, 10) == values[0] {
			retry = values[0]
		}
	}
	return &indexerPageError{status: resp.StatusCode, code: code, retryAfter: retry}
}

type indexerStatusError struct {
	status int
}

func (e *indexerStatusError) Error() string { return fmt.Sprintf("indexer returned %d", e.status) }

func (c *client) getIndexerJSON(ctx context.Context, path string, out any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+path, nil)
	if err != nil {
		return err
	}
	// The configured Indexer is the selected source for this observation.
	// A redirect must not transfer the read or source claim to another host.
	httpClient := *c.httpClient
	httpClient.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	resp, err := httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		if e := readIndexerPageError(resp); e != nil {
			return e
		}
		return &indexerStatusError{status: resp.StatusCode}
	}
	return json.NewDecoder(resp.Body).Decode(out)
}
func writeIndexerPageError(w http.ResponseWriter, err error) bool {
	var e *indexerPageError
	if !errors.As(err, &e) {
		return false
	}
	if e.status == http.StatusServiceUnavailable || e.status == http.StatusTooManyRequests {
		w.Header().Set("Retry-After", e.retryAfter)
	}
	message := "Indexed history is temporarily unavailable. Retry shortly."
	if e.status == http.StatusBadRequest {
		message = "The pagination cursor is invalid or expired. Restart pagination."
	}
	writePublicError(w, e.status, e.code, message)
	return true
}

func writeIndexerDetailError(w http.ResponseWriter, err error, notFoundCode, notFoundMessage string) {
	var status *indexerStatusError
	if errors.As(err, &status) && status.status == http.StatusNotFound {
		writePublicError(w, http.StatusNotFound, notFoundCode, notFoundMessage)
		return
	}
	var retry *indexerPageError
	if errors.As(err, &retry) && (retry.status == http.StatusServiceUnavailable || retry.status == http.StatusTooManyRequests) {
		writeIndexerPageError(w, retry)
		return
	}
	writePublicError(w, http.StatusBadGateway, "indexer_unavailable", "The canonical index is temporarily unavailable.")
}
