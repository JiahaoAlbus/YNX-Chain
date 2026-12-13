R6.3.1 server delta for QA16. Apply once at the matching R6.3 module root.
The expiry check follows the last device validation for both persisted and
freshly issued transport credentials. Issued rows cannot reenter enrollment
when the time boundary falls between two observations. No protected base
sources, account information, device authorization or deployment is included.
Linux amd64 regression TestCourierQAExpiryWhileRecheckingDevice uses only
an isolated transport fixture. The QA16 APK is unchanged.
