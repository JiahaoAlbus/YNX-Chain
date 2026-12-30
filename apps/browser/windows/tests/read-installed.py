"""Read this runner's QA observations without opening any application or profile."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import stat


VERSION = "0.4.3-windows-qa32"
PROBE = "qa32-vm-inputs-1"
LAUNCHER = "0.4.3-windows-vm-qa19"
GUEST = "81.34.1.1"
DEBIAN_INSTALLER = {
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
}
REQUIRED = (
    "freshRunnerAndPayload installAndVerifyShortcut coldStart coldNativeEntry ownedLocalWindowCapture "
    "ownedNewTabPreview nativeVmEntryGuide "
    "nativeModeMenu nativeVmSetupCancel nativeVmArchiveCancel bingRenderedResult bingResultToIana "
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
            "2e40ea93ed7d2561e844cefccb50713250aeee270a843aff95e22df9dc3e01dc", "guest catalog mismatch")
    need = catalog["releases"][GUEST]
    require(catalog["guest"] == need["guestVersion"] == "81.34" and need["version"] == GUEST and
            need["archive"] == f"YNX-Browser-Linux-Offline-{GUEST}.tar" and
            need["archiveSHA256"] == "f5a9e0f8938a2e68f4f5ddebc3259554b16fc0394e7d2a423fe40193ef7b5f08" and
            canonical(need.get("debianInstaller")) == canonical(DEBIAN_INSTALLER) and
            canonical(catalog["releases"]["81.33.1.1"].get("debianInstaller")) == canonical(PRIOR_INSTALLER) and
            all("debianInstaller" not in row for version, row in catalog["releases"].items()
                if version not in (GUEST, "81.33.1.1")) and
            companion["launcher"] == LAUNCHER and companion["rid"] == rid and companion["guest"] == "81.34" and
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
                "modeVmGuideReturnKeyboardObserved", "temporarySearchKeyboardFocusObserved", "ynxSearchKeyboardFocusObserved",
                "ynxSearchOwnedModal", "ynxChineseLocalHit", "ynxEmptyLocalResult", "ynxEnglishLocalHit",
                "ynxDefaultBingPreserved", "ynxReferenceContentObserved", "ynxSingleVisitCommitted",
                *EDITORS, *NARROW, *TAB_CONTROLS, *MEDIA_UI.values()):
        if type(m.get(key)) is bool:
            print(key, m[key])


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


def check(report):
    m, stages = report["metrics"], report["stages"]
    statuses = {name: value["status"] for name, value in stages.items()}
    for stage, metric in MEDIA_UI.items():
        if statuses.get(stage) == "PASSED":
            require(m.get(metric) is True, "missing VM media instructions at " + stage)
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
        require(m.get("coldInitialEditor") in {"address", "notAddress", "changed", "notForeground"},
                "first editor not observed")
    if statuses.get("nativeModeMenu") == "PASSED":
        require(all(m.get(key) is True for key in EDITORS) and
                all(m.get(key) == "verified" for key in EDITOR_OBSERVATIONS) and
                "modeDraftBlockedBeforeEntry" not in m and "modeFirstKeyboardRequest" not in m,
                "private or returning ordinary editors unverified")
    if statuses.get("nativeNarrowModeAndEngine") == "PASSED":
        require(statuses.get("ynxSearchRetire") == "PASSED" and
                statuses.get("nativeModeMenu") == "PASSED" and
                all(m.get(k) is True for k in NARROW), "narrow window or menu focus incomplete")
    if m.get("ynxSearchInput") == "ownedUiaPatterns":
        require(statuses.get("nativeModeMenu") == "FAILED" and statuses.get("modeMenuFailureIsolation") == "PASSED"
                and m.get("modeUnsentKeysOriginalTabRestored") is True
                and all(statuses.get(k) == "NOT_TESTED" for k in
                        ("nativeVmSetupCancel", "nativeVmArchiveCancel", "ynxSearchKeyboardFocus",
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
