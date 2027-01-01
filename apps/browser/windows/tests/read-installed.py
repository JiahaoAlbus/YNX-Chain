"""Read this runner's QA observations without opening any application or profile."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import stat


VERSION = "0.4.3-windows-qa51"
PROBE = "qa51-live-source-1"
LAUNCHER = "0.4.3-windows-vm-qa32"
GUEST = "81.40.1.1"
DEBIAN_INSTALLER = {
  "name": "ynx-browser-vm-qa_81.40.1.1-1_all.deb",
  "bytes": 794368192,
  "sha256": "dd4c72e4e1e2a9a150f1c16556a3dd79d54dac3f9a654efe7f61eea768021294",
  "dataTarOffset": 10432
}
VM27_INSTALLER = {
  "name": "ynx-browser-vm-qa_81.39.1.1-1_all.deb",
  "bytes": 796928192,
  "sha256": "5455249eb5eff5c6d3707357bd8e8d9649aac53152f6dfc1598beb7df1e59932",
  "dataTarOffset": 10432
}
VM26_INSTALLER = {
  "name": "ynx-browser-vm-qa_81.38.1.1-1_all.deb",
  "bytes": 794634432,
  "sha256": "1a155726a53c7ee29dcc50226c9a8f010c2033550b1c20d93c82889a7af46ba5",
  "dataTarOffset": 10432
}
VM24_INSTALLER = {
  "name": "ynx-browser-vm-qa_81.37.1.1-1_all.deb",
  "bytes": 795279552,
  "sha256": "1fa793537b3d58535c02d255afc6ce46f0b10b26ceb81b9ed1c9986dfd46cc84",
  "dataTarOffset": 10432
}
VM23_INSTALLER = {
  "name": "ynx-browser-vm-qa_81.36.1.1-1_all.deb",
  "bytes": 795146432,
  "sha256": "af919563a361386e48810291bbdfa3828f28cdc79849f22d0750f8a1e04955c8",
  "dataTarOffset": 10432
}
VM21_INSTALLER = {
  "name": "ynx-browser-vm-qa_81.35.1.1-1_all.deb",
  "bytes": 795545792,
  "sha256": "6776bcd552feb9d6f4eb97e8389345d210cdf8784e8b144a2faf2e5598e9f8ab",
  "dataTarOffset": 10432
}
VM20_INSTALLER = {
  "name": "ynx-browser-vm-qa_81.34.1.1-1_all.deb",
  "bytes": 794890432,
  "sha256": "46b0b2a327611262cf2437b3460abc359e71e7de7ab33604e815b5a083e1df99",
  "dataTarOffset": 10432
}
PRIOR_INSTALLER = {
    "name": "ynx-browser-vm-qa_81.33.1.1-1_all.deb",
    "bytes": 795146432,
    "sha256": "1bb482985d50f156aa028b2a0d67374f1a68542344967dd86d8c2b4e16405755",
    "dataTarOffset": 10432,
}
MEDIA_UI = {
    "installAndVerifyShortcut": "setupVmMediaChoice",
    "nativeVmEntryGuide": "vmGuideMediaChoice",
    "nativeModeMenu": "modeVmGuideMediaChoice",
    "nativeVmSetupCancel": "vmPickerMediaChoice",
    "nativeVmArchiveCancel": "vmArchiveMediaChoice",
    "nativeVmVerifyCancel": "vmVerifyMediaChoice",
}
REQUIRED = (
    "freshRunnerAndPayload installAndVerifyShortcut coldStart coldNativeEntry ownedLocalWindowCapture "
    "nativeVmEntryGuide nativeVmInstalledCheck "
    "nativeModeMenu nativeVmSetupCancel nativeVmArchiveCancel nativeVmVerifyCancel nativeOnionReturn ownedNewTabPreview bingRenderedResult bingResultToIana "
    "retireSearchTabs ianaDirectHttps bookmarkVisibleOnSave newStandardTab downloadCsv completedDownloadLibrary "
    "privateTabSwitchAndClose onionAddressBoundary saveOwnedSecondaryTab exit closedProfile restartFromShortcut "
    "restoredIanaDocument restoredRecords deferredTabActivation reopenClosedTabReview edgePairedIana "
    "postComparisonRecords bookmarkAfterRestart cancelAndRemoveOwnedBookmark historyToIana "
    "refusedNavigationOnLocalOrigin stopBeforeHeadersOnLocalOrigin "
    "ynxSearchLocal ynxSearchReference ynxSearchRetire nativeNarrowModeAndEngine exitAfterRestart"
).split()
EDITORS = ("modePrivateEscapePreservedDraft", "modePrivateEditorsReady",
           "modeStandardEscapePreservedDraft", "modeOrdinaryEditorsRestored")
TAB_CONTROLS = ("ownedPrivateEmptyEditors", "ownedPrivateChoicesIsolated",
                "ownedPrivateClosedToStandard", "ownedTabsOriginalAndHistoryPreserved")
EDITOR_FIELDS = ("identity type framework label disabled notFocusable offscreen bounds "
                 "noPattern noReadOnly readOnly noValue valueChanged replaced verified")
EDITOR_GUARD = ("entry entryFocus entryTab beforeRead editors returnTab engine "
                "popup returnFocus deadline foreground verified")
EDITOR_OBSERVATIONS = {
    "mode" + mode + part: EDITOR_GUARD if part == "EditorGuard" else EDITOR_FIELDS
    for mode in ("Private", "Ordinary")
    for part in ("EditorGuard", "AddressState", "HomeState")
}
NARROW = ("narrowEditorUsable", "modeShortcutAdvertised", "modeEnterOpenedOwnedMenu",
          "modeEscapeReturnedToButton", "privateLocalEngineKeptDraft", "privateEnginePreservedBing",
          "narrowWindowRestored")


class Rejected(Exception):
    """Only static local reason codes may be sent to the runner log."""


def require(ok, field):
    if not ok:
        raise Rejected(field)


def unique(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs), "duplicate field")
    return result


def regular(path, limit):
    for entry in (path.parent.parent, path.parent, path):
        info = entry.lstat()
        require(not getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
                and (stat.S_ISREG if entry == path else stat.S_ISDIR)(info.st_mode), "redirected input")
    require(0 < info.st_size <= limit, "unexpected input size")
    return path


def digest(path):
    with regular(path, 512 * 1024 * 1024).open("rb") as stream:
        sha = hashlib.sha256()
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            sha.update(block)
        return sha.hexdigest()


def load(path):
    return json.loads(regular(path, 1024 * 1024).read_bytes(), object_pairs_hook=unique)


def canonical(value):
    # JSON booleans and numbers must remain distinct even though Python's
    # dict equality would accept True in place of profile schema number 1.
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)


def check_media(rid, vm, files, companion):
    # Compare the checkout to the browser inventory, independent launcher
    # receipt and both external media options. This does not assert a guest boot.
    catalog_path = Path(__file__).resolve().parents[1] / "vm" / "supply.json"
    raw = regular(catalog_path, 1024 * 1024).read_bytes()
    catalog = json.loads(raw, object_pairs_hook=unique)
    require(hashlib.sha256(raw.replace(b"\r\n", b"\n")).hexdigest() ==
            "bfba5033defed83e23d984cc7b9deff1469dc270bacde3441a8b84cc3e8a4728", "guest catalog mismatch")
    need = catalog["releases"][GUEST]
    require(catalog["guest"] == need["guestVersion"] == "81.40" and need["version"] == GUEST and
            need["archive"] == f"YNX-Browser-Linux-Offline-{GUEST}.tar" and
            need["archiveSHA256"] == "2623a48db3fc45a11f4fb363623e4e4bc51f65582952d40f73ebaee75b81ee5d" and
            canonical(need.get("debianInstaller")) == canonical(DEBIAN_INSTALLER) and
            canonical(catalog["releases"]["81.39.1.1"].get("debianInstaller")) == canonical(VM27_INSTALLER) and
            canonical(catalog["releases"]["81.38.1.1"].get("debianInstaller")) == canonical(VM26_INSTALLER) and
            canonical(catalog["releases"]["81.37.1.1"].get("debianInstaller")) == canonical(VM24_INSTALLER) and
            canonical(catalog["releases"]["81.36.1.1"].get("debianInstaller")) == canonical(VM23_INSTALLER) and
            canonical(catalog["releases"]["81.35.1.1"].get("debianInstaller")) == canonical(VM21_INSTALLER) and
            canonical(catalog["releases"]["81.34.1.1"].get("debianInstaller")) == canonical(VM20_INSTALLER) and
            canonical(catalog["releases"]["81.33.1.1"].get("debianInstaller")) == canonical(PRIOR_INSTALLER) and
            all("debianInstaller" not in row for version, row in catalog["releases"].items()
                if version not in (GUEST, "81.39.1.1", "81.38.1.1", "81.37.1.1", "81.36.1.1", "81.35.1.1", "81.34.1.1", "81.33.1.1")) and
            companion["launcher"] == LAUNCHER and companion["rid"] == rid and companion["guest"] == "81.40" and
            companion["sha256"] == vm["sha256"] and companion["filename"] == vm["archive"] and
            canonical(companion["requiredOfflineMedia"]) == canonical(vm["requiredOfflineMedia"]) == canonical(need) and
            canonical(companion["supportedGuestMedia"]) == canonical(catalog["releases"]) and
            companion["files"]["supply.json"] == files["RouteVM/supply.json"] == hashlib.sha256(raw).hexdigest()
            and companion["qemuIncluded"] is False and companion["sealedGuestIncluded"] is False and companion["windowsGuestBootVerified"] is False
            and companion["privacyRoutesVerified"] is False, "companion media mismatch")


def bind(root, rid, commit):
    seal = root / "seal"
    package, source = load(seal / "PACKAGE.json"), load(seal / "SOURCE.json")
    report = load(root / "observations/result.json")
    archive = f"YNX-Browser-{VERSION}-{rid}.zip"
    require(re.fullmatch("[a-f0-9]{40}", commit) and source["commit"] == commit and
            source["sdk"] == "8.0.428" and source["rid"] == package["rid"] == report["architecture"] == rid
            and package["version"] == report["version"] == VERSION and report["schema"] == 1
            and report["probeRevision"] == PROBE, "checkout, package, architecture or probe mismatch")
    require(package["archive"] == archive and package["signedByYNX"] is False and
            package["sha256"] == source["archive"] == digest(seal / archive) and
            package["bytes"] == (seal / archive).stat().st_size, "archive mismatch")
    vm = package["routeVM"]
    require(canonical(vm) == canonical(source["routeVM"]) and vm["rid"] == rid and vm["launcher"] == LAUNCHER
            and vm["archive"] == f"YNX-Browser-VM-{LAUNCHER}-{rid}.zip"
            and vm["pinsSHA256"] == source["inputs"]["RouteVM.Pins.json"], "launcher mismatch")
    check_media(rid, vm, package["files"], load(root / "launcher" / "kit" / "PACKAGE.json"))
    m = report["metrics"]
    require(m["nativeProbeSha256"] == digest(root / "test/NativeUi.dll") and m["bundledVmRid"] == rid
            and m["manifestSha256"] == package["installerPayloadSHA256"], "probe or manifest mismatch")
    for suffix in ("exe", "dll"):
        for name in ("YNXBrowser." + suffix, "Install-YNXBrowserQA." + suffix):
            require(m[name + ".sha256"] == package["files"][name], "binary mismatch")
        require(m["bundledVm" + suffix.title() + "Sha256"] == package["files"]["RouteVM/YNXBrowser.VM." + suffix],
                "bundled launcher mismatch")
    return report


def log_focus(m):
    # Emit only known categories and boolean observations. Never log free-form window data.
    categories = "dialog terminal shellSurface taskbar fileManager appFrame chromiumSurface wpfSurface formsSurface otherShellWindow other changed unknown"
    choices = {phase + "ExternalCategory": categories for phase in
               ("beforeInstaller", "coldBeforeShortcut", "coldUiReady", "modeBlocked", "restartUiReady", "ynxSearchBefore")}
    choices.update(EDITOR_OBSERVATIONS)
    for phase in ("modePrivate", "modeOrdinary"):
        choices[phase + "PopupPhase"] = "entry afterEditors"
        choices[phase + "PopupKind"] = ("dockedGuide toolTip modeMenu otherMenu list multiple "
                                         "otherWpf noLongerVisible ownerChanged unconfirmed")
    choices.update(shortcutShowCommand="normal maximized minimized other",
                   modeBlockedBrowserSurface="minimized disabled popup visible",
                   modeFirstKeyboardRequest="notSentExternalForeground",
                   modeDraftEntryGuard="visibleWpfPopup tabOrDraftChanged verified unownedForeground waitingForBrowser checkingLocalTab checkingButton awaitingKeyboardFocus checkingFocusTarget",
                   modePrivateBeforeEscapeGuard="visibleWpfPopup tabOrDraftChanged verified unownedForeground waitingForBrowser checkingLocalTab checkingButton awaitingKeyboardFocus checkingFocusTarget",
                   ynxSearchInput="keyboardFocusAndUia ownedUiaPatterns")
    for key, allowed in choices.items():
        if m.get(key) in allowed.split():
            print(key, m[key])
    for key in ("modeBlockedSameAsBeforeInstall", "modeBlockedSameAsBeforeShortcut", "modeUnsentKeysOriginalTabRestored",
                "modeDraftBlockedBeforeEntry", "modePrivatePopupHandleMatched", "modeOrdinaryPopupHandleMatched",
                "modeStartupTabRestoredBeforePreview", "previewRetiredToFreshBlank",
                "modeVmGuideReturnKeyboardObserved", "temporarySearchKeyboardFocusObserved", "ynxSearchKeyboardFocusObserved",
                "ynxSearchOwnedModal", "ynxChineseLocalHit", "ynxEmptyLocalResult", "ynxEnglishLocalHit",
                "ynxDefaultBingPreserved", "ynxReferenceContentObserved", "ynxSingleVisitCommitted",
                "vmInstalledCheckReadOnlyResult", "vmInstalledCheckNoMediaDirectory", "vmInstalledCheckOriginalTab",
                *EDITORS, *NARROW, *TAB_CONTROLS, *MEDIA_UI.values()):
        if type(m.get(key)) is bool:
            print(key, m[key])


def blocked_target(metrics):
    # These observations never authorize input. Missing, stale and untrusted
    # values cannot stand in for the installed user's foreground.
    if metrics.get("modeFirstKeyboardRequest") != "notSentExternalForeground":
        return "unobserved"
    known = ("ownerLost", "inactiveSurface", "popupOrGuide", "localStateChanged", "missing",
             "wrongControl", "disabled", "notFocusable", "notVisible", "focusConflict",
             "surfaceChanged", "readyWithoutFocus", "sampleChanged", "unavailable")
    state = metrics.get("modeBlockedLocalTarget")
    return state if state in known else "unobserved"


def log_mode_focus_boundary(report):
    """Summarize existing samples only. Never infer ownership from a class name."""
    stage = report["stages"].get("nativeModeMenu", {})
    if stage.get("status") != "FAILED" or stage.get("reason") != "ModeButtonFocusMissing":
        return
    m = report["metrics"]

    def same_owner(point, *, launched=True):
        # The probe compares HWND, GUI thread and process in memory. No IDs
        # leave it. These are discrete samples, not a continuous recording.
        return (m.get(point + "Foreground") == "external" and
                m.get(point + "SameAsBeforeInstall") is True and
                (not launched or (m.get(point + "SameAsBeforeShortcut") is True and
                                  m.get(point + "BrowserSurface") == "visible")))

    print("modeBlockedLocalTarget", blocked_target(m))
    # Samples of a stable failure, never an assertion of keyboard ownership.
    if blocked_target(m) in ("focusConflict", "readyWithoutFocus"):
        for key, categories in (
                ("modeBlockedInputDesktop", ("bothInput", "bothNonInput", "inconsistent", "unknown")),
                ("modeBlockedBrowserQueue", ("main", "noFocus", "inactive", "captureOrMenu",
                                             "browserChild", "otherTarget", "unknown")),
                ("modeBlockedPresentation", ("notCloaked", "cloaked", "unknown")),
                ("modeBlockedButtonCenter", ("browserMain", "browserChild", "otherWindow", "noTarget", "notMeasured"))):
            if m.get(key) in categories:
                print(key, m[key])
    samples = m.get("modeFirstKeyboardObservations")
    before_draft = (
        m.get("modeFirstKeyboardRequest") == "notSentExternalForeground" and
        type(samples) is int and samples >= 2 and m.get("modeDraftBlockedBeforeEntry") is True and
        m.get("modeDraftEntryGuard") == "unownedForeground" and
        m.get("modeDraftEntryInitial") == m.get("modeDraftEntryLast") == "external" and
        m.get("modeVmGuideReturnOwnedButton") is True and m.get("modeVmGuideReturnKeyboardObserved") is False and
        not any(key in m for key in ("modeDraftEntryRequested", "modeStandardTabInvoked", "modePrivateTabInvoked")) and
        m.get("shortcutShowCommand") == "normal" and m.get("beforeInstallerForeground") == "external" and
        same_owner("afterInstaller", launched=False) and same_owner("coldBeforeShortcut", launched=False) and
        all(same_owner(point) for point in ("coldWindow", "coldUiReady", "modeBlocked")))
    if before_draft:
        print("modeFocusBoundary", "sameExternalAtStartupAndDraftGate")
        if (same_owner("restartBeforeShortcut", launched=False) and same_owner("restartWindow") and
                same_owner("restartUiReady")):
            print("modeFocusRecheck", "sameExternalAtRestart")
    else:
        # Do not label a local button defect, an interrupted ownership
        # observation or a later menu failure as a runner-wide condition.
        print("modeFocusBoundary", "externalContinuityUnconfirmed")


def check_verify_picker(statuses, m):
    # The new non-importing picker must have its own foreground-bound trip.
    # Neither the ordinary archive dialog nor the standalone VM can attest it.
    require(all(statuses.get(name) == "PASSED" for name in
                ("nativeModeMenu", "nativeVmSetupCancel", "nativeVmArchiveCancel", "nativeVmVerifyCancel")),
            "missing launcher prerequisite")
    observed = ("DirectChildFromInstalledRouteVM", "InitiallyUnselected", "MediaChoice",
                "StatusRunningAtSelection", "DialogOwned", "ClosePosted", "NoMediaDirectoryCreated",
                "StatusClearedAfterExit", "OriginalMenuUsable", "PreservedTabAddressAndMode")
    require(all(m.get("vmVerify" + suffix) is True for suffix in observed) and
            m.get("vmVerifyReleaseNeedingImport") == m.get("vmVerifySelectedRelease") == GUEST and
            m.get("vmVerifyFocusGuard") == m.get("vmVerifyReturnGuard") == "verified" and
            m.get("vmVerifyPhase") == "cancelledAndExited" and
            type(m.get("vmVerifyExitCode")) is int and m["vmVerifyExitCode"] == 0 and
            all(type(m.get(key)) is int and m[key] >= 0 for key in
                ("vmVerifyToPickerMs", "vmVerifyToArchiveMs", "vmVerifyCancelToExitMs")),
            "unverified read-only VM picker")


def check_onion_return(statuses, m):
    # This is a closed chooser, not proof of a running VM or a Tor visit.
    require(statuses.get("nativeVmVerifyCancel") == statuses.get("nativeOnionReturn") == "PASSED",
            "missing installed onion launcher observation")
    flags = ("DirectChildFromInstalledRouteVM", "InitiallyUnselected", "MediaChoice",
             "StatusRunningAtSelection", "StatusClearedAfterExit", "NoMediaDirectoryCreated",
             "DraftAndFocusRestored", "EmptyTabRestored")
    require(all(m.get("vmOnion" + name) is True for name in flags) and
            m.get("vmOnionAddressState") == m.get("vmOnionHomeState") == "verified" and
            m.get("vmOnionPhase") == "cancelledAndResumed" and m.get("vmOnionReleaseNeedingImport") == GUEST and
            type(m.get("vmOnionExitCode")) is int and m["vmOnionExitCode"] == 0 and
            all(type(m.get(name)) is int and m[name] >= 0 for name in
                ("vmOnionToPickerMs", "vmOnionCancelToExitMs")), "incomplete installed onion return")


def check_installed_files(m):
    require(m.get("vmInstalledCheckRid") in ("win-x64", "win-arm64") and
            m["vmInstalledCheckRid"] == m.get("bundledVmRid") and
            type(m.get("vmInstalledCheckFiles")) is int and m["vmInstalledCheckFiles"] == 191 and
            all(m.get("vmInstalledCheck" + key) is True for key in
                ("OwnedMenu", "ReadOnlyResult", "NoMediaDirectory", "OriginalTab")),
            "unverified installed launcher files")


def check(report):
    m, stages = report["metrics"], report["stages"]
    statuses = {name: value["status"] for name, value in stages.items()}
    if statuses.get("privateTabSwitchAndClose") == "PASSED":
        require(m.get("onionPrivateHomeGuard") == "cancelledAndRetired",
                "missing private Home .onion cancellation and edit check")
    if statuses.get("onionAddressBoundary") == "PASSED":
        require(m.get("onionOrdinaryAddressGuard") == "cancelledAndRetired" and
                m.get("onionMalformedHostRejected") is True,
                "missing .onion address-bar prompt or invalid host check")
    for stage, metric in MEDIA_UI.items():
        if statuses.get(stage) == "PASSED":
            require(m.get(metric) is True, "missing VM media instructions at " + stage)
    if statuses.get("nativeVmInstalledCheck") == "PASSED":
        check_installed_files(m)
    if statuses.get("nativeVmVerifyCancel") == "PASSED":
        check_verify_picker(statuses, m)
    if statuses.get("nativeOnionReturn") == "PASSED":
        check_onion_return(statuses, m)
    if statuses.get("ownedPrivateTabControls") == "PASSED":
        # Supplemental observations never replace keyboard checks.
        require(all(m.get(key) is True for key in TAB_CONTROLS) and
                statuses.get("nativeModeMenu") == "FAILED" and
                stages["nativeModeMenu"].get("reason") == "ModeButtonFocusMissing" and
                statuses.get("modeMenuFailureIsolation") == statuses.get("ynxSearchRetire") == "PASSED" and
                statuses.get("privateTabSwitchAndClose") == statuses.get("onionAddressBoundary") == "NOT_TESTED" and
                m.get("modeDraftBlockedBeforeEntry") is True and m.get("modeUnsentKeysOriginalTabRestored") is True and
                m.get("modeFirstKeyboardRequest") == "notSentExternalForeground",
                "unverified control-only tab observation")
    if report["state"] == "PASSED":
        require(m.get("shortcutShowCommand") == "normal", "unexpected shortcut show command")
        require(m.get("coldInitialEditor") in {"address", "notAddress", "changed", "notForeground"},
                "first editor not observed")
    if statuses.get("nativeModeMenu") == "PASSED":
        require(all(m.get(key) is True for key in EDITORS) and
                all(m.get(key) == "verified" for key in EDITOR_OBSERVATIONS) and
                "modeDraftBlockedBeforeEntry" not in m and "modeFirstKeyboardRequest" not in m and
                "modeBlockedLocalTarget" not in m,
                "private or returning ordinary editors unverified")
    if statuses.get("nativeNarrowModeAndEngine") == "PASSED":
        require(statuses.get("ynxSearchRetire") == "PASSED" and
                statuses.get("nativeModeMenu") == "PASSED" and
                all(m.get(k) is True for k in NARROW), "narrow window or menu focus incomplete")
    if m.get("ynxSearchInput") == "ownedUiaPatterns":
        require(statuses.get("nativeModeMenu") == "FAILED" and statuses.get("modeMenuFailureIsolation") == "PASSED"
                and m.get("modeUnsentKeysOriginalTabRestored") is True
                and all(statuses.get(k) == "NOT_TESTED" for k in
                        ("nativeVmSetupCancel", "nativeVmArchiveCancel", "nativeVmVerifyCancel", "ynxSearchKeyboardFocus",
                         "nativeNarrowModeAndEngine"))
                and "ynxSearchKeyboardFocusObserved" not in m, "unverified keyboard boundary")
    if statuses.get("ynxSearchLocal") == "PASSED":
        require(all(m.get(k) is True for k in ("ynxSearchOwnedModal", "ynxChineseLocalHit",
                                               "ynxEmptyLocalResult", "ynxEnglishLocalHit")), "local result incomplete")
    if statuses.get("ynxSearchReference") == "PASSED":
        require(statuses.get("ynxSearchLocal") == "PASSED" and all(m.get(k) is True for k in
                ("ynxDefaultBingPreserved", "ynxReferenceContentObserved", "ynxSingleVisitCommitted")), "reference incomplete")
    require(report["state"] == "PASSED" and statuses.keys() == set(REQUIRED)
            and set(statuses.values()) == {"PASSED"}, "installed flow incomplete")
    require(m.get("ynxSearchInput") == "keyboardFocusAndUia" and m.get("ynxSearchKeyboardFocusObserved") is True
            and m.get("temporarySearchKeyboardFocusObserved") is True, "keyboard focus unverified")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--rid", choices=["win-arm64", "win-x64"], required=True)
    parser.add_argument("--commit", required=True)
    args = parser.parse_args()
    try:
        result = bind(args.root, args.rid, args.commit)
        print("Bound observations", VERSION, PROBE, args.rid)
        log_focus(result["metrics"])
        log_mode_focus_boundary(result)
        check(result)
    except (OSError, KeyError, ValueError, TypeError, AttributeError, RecursionError):
        raise SystemExit("Missing or malformed QA observations") from None
    except Rejected as error:
        raise SystemExit(str(error)) from None
