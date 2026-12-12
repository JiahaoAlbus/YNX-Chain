import Testing
@testable import YNXBrowserCore

@Suite @MainActor struct OwnedBackendExitObservationTests {
    @Test func earlyExitIsDeliveredSynchronouslyAndRetainedAfterEOF() {
        let observation = OwnedBackendLivenessObservation()
        let child = BackendProcessExit(pid: 73, code: 0, signal: nil, childReaped: true)
        var calls = 0
        func checkExit(_ loss: OwnedBackendLivenessLoss) {
            guard case .childExited(let exit) = loss else {
                Issue.record("Expected the original child exit")
                return
            }
            #expect(exit.pid == child.pid && exit.code == 0 && exit.childReaped)
            calls += 1
        }
        observation.observe { loss in
            checkExit(loss)
            observation.observe(checkExit)
        }
        #expect(calls == 0)
        observation.receive(.childExited(child))
        #expect(calls == 2)
        observation.receive(.childExited(child)) // Final receipt after drain.
        observation.receive(.controlClosed)
        observation.observe(checkExit)
        #expect(calls == 3)
    }

    @Test func controlEOFDoesNotClaimAChildExitOrAffectAReplacement() {
        let original = OwnedBackendLivenessObservation(), replacement = OwnedBackendLivenessObservation()
        var originalEOFs = 0, replacementExits = 0
        func checkClosure(_ loss: OwnedBackendLivenessLoss) {
            if case .controlClosed = loss { originalEOFs += 1 }
            else { Issue.record("Control closure must preserve the unknown child status") }
        }
        original.observe(checkClosure)
        replacement.observe { if case .childExited = $0 { replacementExits += 1 } }
        let exit = BackendProcessExit(pid: 61, code: nil, signal: 15, childReaped: true)
        original.receive(.controlClosed)
        original.receive(.childExited(exit))
        original.observe(checkClosure)
        #expect(originalEOFs == 2 && replacementExits == 0)
        replacement.receive(.childExited(exit))
        #expect(replacementExits == 1)
    }
}
