R6.3.2 source delta for Social QA16
Apply once at the matching R6.3.1 module root. See from-r631.json for input
and output digests. Preserve existing account data and never reissue a registration
when the original outcome is unknown. TestR9 covers original lookup isolation,
reopen, allowed rollover, terminal dispositions and append/sync accounting.
Linux x86_64 tests in an isolated VM passed with the unregistered image.
This does not install or approve a service. No protected C inputs included.
