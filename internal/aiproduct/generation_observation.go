package aiproduct

import (
	"errors"
	"net/http"
	"os"
	"strings"
)

var errGenerationObservationAmbiguous = errors.New("generation history is ambiguous")

// GenerationObservation is a local, read-only history observation. The
// generation ID and input/output association are local metadata, not an Auth
// receipt or proof of remote completion, consumption, or durable commit.
type GenerationObservation struct {
	GenerationID                  string   `json:"generationId"`
	State                         string   `json:"state"`
	InputMessageID                string   `json:"inputMessageId"`
	Output                        *Message `json:"output,omitempty"`
	Scope                         string   `json:"scope"`
	Binding                       string   `json:"binding"`
	Durability                    string   `json:"durability"`
	ContentMayBePolicyPlaceholder bool     `json:"contentMayBePolicyPlaceholder"`
}

func (s *Store) ObserveGeneration(account, conversationID, generationID string) (GenerationObservation, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, ok := s.state.Conversations[conversationID]
	if !ok || c.Account != account || generationID == "" {
		return GenerationObservation{}, os.ErrNotExist
	}
	var input *storedMessage
	var output *storedMessage
	inputIndex, outputIndex := -1, -1
	for id, messages := range s.state.Messages {
		owner, ok := s.state.Conversations[id]
		if !ok || owner.Account != account {
			continue
		}
		for i := range messages {
			m := messages[i]
			if m.GenerationID != generationID {
				continue
			}
			if id != conversationID || m.ConversationID != id || m.ID == "" {
				return GenerationObservation{}, errGenerationObservationAmbiguous
			}
			switch m.Role {
			case "user":
				if input != nil {
					return GenerationObservation{}, errGenerationObservationAmbiguous
				}
				copy := m
				input = &copy
				inputIndex = i
			case "assistant":
				if output != nil {
					return GenerationObservation{}, errGenerationObservationAmbiguous
				}
				copy := m
				output = &copy
				outputIndex = i
			default:
				return GenerationObservation{}, errGenerationObservationAmbiguous
			}
		}
	}
	if input == nil {
		if output != nil {
			return GenerationObservation{}, errGenerationObservationAmbiguous
		}
		return GenerationObservation{}, os.ErrNotExist
	}
	observation := GenerationObservation{GenerationID: generationID, State: "INPUT_OBSERVED_OUTCOME_UNCONFIRMED", InputMessageID: input.ID, Scope: "LOCAL_HISTORY_ONLY", Binding: "UNVERIFIED_LOCAL_METADATA", Durability: "NOT_PROVEN", ContentMayBePolicyPlaceholder: true}
	if output == nil {
		return observation, nil
	}
	if outputIndex <= inputIndex || output.InputMessageID != input.ID || output.Status != "complete" {
		return GenerationObservation{}, errGenerationObservationAmbiguous
	}
	plain, err := s.decrypt(account, *output)
	if err != nil {
		return GenerationObservation{}, err
	}
	result := output.Message
	result.Content = plain
	observation.Output = &result
	observation.State = "OUTPUT_OBSERVED"
	return observation, nil
}

func (s *Server) handleGenerationObservation(w http.ResponseWriter, r *http.Request, session ProductSession) {
	w.Header().Set("Cache-Control", "no-store")
	values, ok := r.URL.Query()["generationId"]
	if !ok || len(values) != 1 || values[0] == "" || strings.TrimSpace(values[0]) != values[0] || len([]rune(values[0])) > 100 {
		writeError(w, http.StatusBadRequest, "one exact generationId is required")
		return
	}
	view, err := s.store.ObserveGeneration(session.Account, r.PathValue("id"), values[0])
	if errors.Is(err, os.ErrNotExist) {
		writeError(w, http.StatusNotFound, "generation not observed in retained history; outcome remains unconfirmed")
		return
	}
	if errors.Is(err, errGenerationObservationAmbiguous) {
		writeError(w, http.StatusConflict, "generation history is ambiguous; outcome remains unconfirmed")
		return
	}
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "generation history could not be read; outcome remains unconfirmed")
		return
	}
	writeJSON(w, http.StatusOK, view)
}
