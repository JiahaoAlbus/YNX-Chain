//go:build darwin && arm64 && cgo && ((ide_installer_review && ide_installer_receiver) || ide_reservation_reader)

package developerauthority

type reservationRead struct {
	RequestID  string `json:"requestId"`
	RequestSHA string `json:"requestIdSHA256"`
	ReviewSHA  string `json:"reviewSHA256"`
	Recovery   string `json:"recovery"`
}
