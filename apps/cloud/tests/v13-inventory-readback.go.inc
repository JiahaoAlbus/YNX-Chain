	// Read exactly the journaled original. No DNS or redirects, even for
	// the project hostname. Only the Host field selects the runtime router.
	entry, err := url.Parse(prior.RuntimeURL)
	if err != nil || entry.Scheme != "https" || entry.Path != "/" || entry.User != nil || entry.RawQuery != "" || entry.Fragment != "" {
		t.Fatal("invalid original entry")
	}
	checkOriginal := func() {
		journal := server.ideDeployments.journal
		byID, err := journal.lookup("PUBLIC_OWNER", op.RequestID)
		if err != nil {
			t.Fatal(err)
		}
		byHandle, err := journal.lookupRuntime(prior.RuntimeHandle)
		if err != nil {
			t.Fatal(err)
		}
		for _, row := range []IDEDeploymentOperation{byID, byHandle} {
			if row.RequestID != "req_public_inventory_v2_001" || row.ArtifactSHA256 != productHash(body) || row.ManifestSHA256 != productHash(wire.Payload) ||
				row.ApprovalSHA256 != productHash([]byte("PUBLIC_APPROVAL")) || row.DeploymentID != op.DeploymentID || row.ResourceID != cfg.ResourceID ||
				row.State != "running" || row.RuntimeURL != state.RuntimeURL || row.RuntimeHandle != prior.RuntimeHandle || row.SlotRevision != "1" ||
				row.ContentBinding == nil || *row.ContentBinding != cb {
				t.Fatal("journal binding changed")
			}
		}
		live, x := e.ObserveOriginal(ctx, byID)
		if x != nil || live.State != "running" || live.DeploymentID != byID.DeploymentID || live.RuntimeURL != entry.String() {
			t.Fatal("live identity changed", x)
		}
	}
	checkOriginal()
	listener := httptest.NewServer(server.WrapIDEProjectRuntime(server.Handler()))
	defer listener.Close()
	httpClient := &http.Client{Transport: &http.Transport{DisableKeepAlives: true}, Timeout: 12 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	basePath := "/api/v1/ide/deployments/" + prior.RequestID
	type sample struct {
		Route  string
		Status int
		Code   string
	}
	reads := []sample{}
	for _, route := range []string{"entry", "runtime", "status", "logs", "runtime"} {
		path := basePath
		switch route {
		case "entry":
			path = "/inventory"
		case "runtime", "logs":
			path += "/" + route
		}
		req, x := http.NewRequestWithContext(ctx, "GET", listener.URL+path, nil)
		if x != nil {
			t.Fatal(x)
		}
		if route == "entry" {
			req.Host = entry.Host
		} else {
			req.Header.Set("X-P04-Public-Read", "PUBLIC_V2_ORIGINAL_READER")
			req.Header.Set("X-P04-CI-Identity", "PUBLIC_OWNER")
		}
		res, x := httpClient.Do(req)
		if x != nil {
			t.Fatal(x)
		}
		data, x := io.ReadAll(io.LimitReader(res.Body, 131073))
		closeErr := res.Body.Close()
		if x != nil || closeErr != nil || len(data) > 131072 {
			t.Fatal("read failed", x, closeErr)
		}
		var response struct {
			Code, RequestID, DeploymentID, ResourceID, SlotRevision, RuntimeURL, State, ArtifactSHA256, ApprovalSHA256, RuntimeLogSource, RuntimeLogs string
			ContentBinding                                                                                                                            *ObjectBinding
		}
		if json.Unmarshal(data, &response) != nil {
			t.Errorf("invalid %s response", route)
		}
		reads = append(reads, sample{route, res.StatusCode, response.Code})
		if res.StatusCode != 200 {
			t.Errorf("protected %s HTTP %d %s", route, res.StatusCode, response.Code)
			continue
		}
		if route == "entry" {
			if !bytes.Equal(data, expected) {
				t.Error("wrong project response")
			}
			continue
		}
		if response.RequestID != prior.RequestID || response.DeploymentID != prior.DeploymentID || response.ResourceID != prior.ResourceID ||
			response.SlotRevision != "1" || response.ContentBinding == nil || *response.ContentBinding != cb {
			t.Errorf("%s wrong identity", route)
		}
		if route == "logs" {
			if response.RuntimeLogSource != "original-resource" || !bytes.Contains([]byte(response.RuntimeLogs), []byte("inventory-v2 inventory read")) {
				t.Error("wrong runtime logs")
			}
		} else if response.State != "running" || response.RuntimeURL != prior.RuntimeURL || response.ArtifactSHA256 != prior.ArtifactSHA256 || response.ApprovalSHA256 != prior.ApprovalSHA256 {
			t.Errorf("%s wrong operation", route)
		}
	}
	checkOriginal()
	report, x := json.Marshal(map[string]any{"scope": "PUBLIC isolated OCI only", "requestId": prior.RequestID, "artifactSHA256": prior.ArtifactSHA256, "deploymentId": prior.DeploymentID, "resourceId": prior.ResourceID, "slotRevision": prior.SlotRevision, "runtimeURL": prior.RuntimeURL, "state": prior.State, "executorLogsSHA256": productHash(liveLogs), "catalogSHA256": productHash(raw), "reads": reads})
	if x != nil {
		t.Fatal(x)
	}
	t.Logf("READBACK %s", report)
	defer checkOriginal()
