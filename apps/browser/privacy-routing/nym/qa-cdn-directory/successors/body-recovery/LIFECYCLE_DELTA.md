# Directory consumer lifecycle delta

The vendor HTTP source, Cargo.lock,1.1.88 artifacts and da35 offline resume plan are unchanged. This delta repairs the real Python QA consumer only.

Reproduced against real harmless owned children: the old normal CLI failed its implicit resource-helper import and did not bind `public_recovery`; decode/cleanup expiry or cancellation could still produce return0+completedDirectory; optional recovery-observation failure could replace the original nonzero child failure. An unconfirmed child-outcome record could return1 while leaving firstFailure null and completedDirectory present.

The actual entry now imports the same hash-pinned resource policy independently of cwd/PYTHONPATH, constructs the pinned body/recovery/epoch observer, checks the original wall+monotonic capture deadline and cancellation after decoding and cleanup, requires confirmed original ownership, and clears completedDirectory on rejection. Optional diagnostic errors retain only stage/type and preserve the original failure. No expiry restamping or resource-threshold change is introduced.

`test_directory_consumer_lifecycle.py --out <new external directory>` uses the actual subprocess/pipe/custody/decoder path with a tiny fixture executable. It bypasses only supply construction and capacity for that harmless fixture; it supplies no vendor, TLS, network, identity, Root or normal route proof.9 lifecycle controls passed; one separate actual-child epoch diagnostic control confirmed stale epoch stays rejected. The fixture clock is a module-local test object, never a system clock change. The real120s default is retained and no long empty wait is used.

`test_resource_measurement.py --out <new external directory>` tests the unchanged original guard's `statvfs.f_bavail * f_frsize`, exact2GiB boundary and below-floor rejection even when owned allocation growth is zero.3 controls passed. The original guard intentionally samples every5s; the fixture sets only its last-sample timestamp to enter that branch immediately.

These actual-custody tests require the hash-pinned original guard source and P05 source layout. They do not claim portable hosted CI provisioning of the WD guard/SDK cohort. The workflow owner may run them in the existing source-supplied macOS Nym job; no new CI job or workflow is written here.
