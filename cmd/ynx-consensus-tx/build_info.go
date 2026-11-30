package main

import (
	"encoding/json"
	"io"
	"runtime/debug"
)

type transactionCLIBuildInfo struct {
	GoVersion string `json:"goVersion"`
	Commit    string `json:"commit,omitempty"`
	Modified  *bool  `json:"modified,omitempty"`
}

func writeTransactionCLIBuildInfo(output io.Writer) error {
	report := transactionCLIBuildInfo{}
	if info, ok := debug.ReadBuildInfo(); ok {
		report.GoVersion = info.GoVersion
		for _, setting := range info.Settings {
			switch setting.Key {
			case "vcs.revision":
				report.Commit = setting.Value
			case "vcs.modified":
				if setting.Value == "true" || setting.Value == "false" {
					modified := setting.Value == "true"
					report.Modified = &modified
				}
			}
		}
	}
	return json.NewEncoder(output).Encode(report)
}
