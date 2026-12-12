package main

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/contribution"
	"github.com/JiahaoAlbus/YNX-Chain/apps/network/localipc"
	"github.com/JiahaoAlbus/YNX-Chain/apps/network/resourceauthority"
)

func nativeResourceHistory(ctx context.Context, runner *contribution.Runner, request localipc.Request, source *resourceauthority.Owner) (localipc.Result, error) {
	in, err := localipc.DecodeResourceHistoryPayload(request.Operation, request.Payload)
	if err != nil {
		return localipc.Result{}, err
	}
	response := map[string]any{"code": "NOT_SUPPLIED", "historical": true, "authority": false, "productionEnabled": false, "rewards": "NOT_AUTHORIZED", "capabilities": resourceCapabilities(runner, source)}
	if request.Operation == "resource_list" {
		response["entries"] = []contribution.HistorySummary{}
	} else {
		response["entry"] = nil
	}
	if runner != nil {
		if request.Operation == "resource_list" {
			var page contribution.HistoryPage
			page, err = runner.ListHistory(ctx, in.Cursor, in.Limit)
			if err == nil {
				response["entries"] = page.Entries
				if page.NextCursor != "" {
					response["nextCursor"] = page.NextCursor
				}
			}
		} else {
			var value contribution.HistoryDetail
			var found bool
			value, found, err = runner.GetHistory(ctx, in.ID)
			if err == nil {
				if found {
					response["entry"] = value
				} else {
					response["code"] = "NOT_FOUND"
				}
			}
		}
		if err == nil && response["code"] != "NOT_FOUND" {
			response["code"] = "OK"
		}
		switch {
		case errors.Is(err, contribution.ErrHistoryStale):
			response["code"] = "STALE"
		case errors.Is(err, contribution.ErrInvalid):
			response["code"] = "INVALID"
		case err != nil:
			response["code"] = "UNAVAILABLE"
		}
		if err != nil {
			caps := resourceCapabilitySet{}
			response["capabilities"] = caps
		}
	}
	raw, err := json.Marshal(response)
	if err != nil {
		return localipc.Result{}, err
	}
	if len(raw) > contribution.MaxResourceHistoryWireBytes {
		return localipc.Result{}, errors.New("resource history exceeds original8KiB wire bound")
	}
	return localipc.Result{Payload: raw}, nil
}
