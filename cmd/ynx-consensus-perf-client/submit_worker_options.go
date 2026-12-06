package main

import (
	"errors"
	"math"
)

// Measurement is opt-in and belongs only to paced ordinary rounds. It does not
// alter the PQ or ready-pool execution and receipt paths.
func validateSubmitWorkerOptions(enabled, pq bool, senderMode string, offeredRate float64) error {
	if !enabled {
		return nil
	}
	if pq || (senderMode != "" && senderMode != "rounds") || math.IsNaN(offeredRate) || math.IsInf(offeredRate, 0) || offeredRate <= 0 {
		return errors.New("submit-worker reporting requires paced rounds")
	}
	return nil
}
