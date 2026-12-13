R6.3 Linux service delta. Apply once at the R6.2 module root. The public
increment is not a full copy of the restricted original Linux build.
The optional sg-qa-local-v1 transport route is solely for co-located QA
services. Keep the external hostname unchanged. TCP uses the same-host QA
listener only when explicitly selected. There is no retry through DNS.
The check-m1qa-courier mode uses the service transport for one public GET of
login flows with certificate chain, hostname, TLS 1.3 and SPKI validation.
It opens no account, credentials, store, signer or application listener.
No release approval, activation, Android change or device grant is included.
