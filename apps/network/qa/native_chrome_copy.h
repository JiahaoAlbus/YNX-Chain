#import <Foundation/Foundation.h>

// Display and benign preference data only. No AppKit, process, trust or authority API.
NSArray<NSString *> *QANCChromeLocales(void);
NSArray<NSString *> *QANCChromeKeys(void);
BOOL QANCChromeLocale(id value);
BOOL QANCChromeTheme(id value);
BOOL QANCPreferenceDomain(id value);
NSDictionary *QANCPreferenceValues(id packet);
NSDictionary *QANCPreferenceRead(id defaults, id domain);
BOOL QANCPreferenceStore(id defaults, id domain, id packet);
// Exact placeholder keys, string data only; no recursive substitution or format evaluation.
NSString *QANCChromeText(NSString *key, NSString *locale, NSDictionary *parameters);
// Closed display states: starting, paired, stopped, profileFailure, binaryChanged,
// launchFailure, stopping, saveFailure, startupUnexpected. Proof is configured,
// unconfigured or unavailable. This projection grants no verification or permission.
NSDictionary *QANCChromeModel(NSString *locale, NSString *status, NSDictionary *parameters,
                              NSString *proofState, NSString *contextPath);
BOOL QANCConfirmationUpdatePending(NSDictionary *current, NSDictionary *started);

// Presentation only. Call with complete lines from the original owned helper
// stdout, behind the launcher's process-generation fence. Consumption is terminal
// within a generation; a new normal helper starts with previous=nil.
NSDictionary *QANCChromePairingState(NSDictionary *previous, NSString *line, BOOL active);

// Bounded helper stderr only; never returns or exposes its contents.
BOOL QANCIsEndpointIdentityFailure(NSData *stderrData, BOOL overflow);
