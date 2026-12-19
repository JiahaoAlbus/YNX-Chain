Run from apps/wallet using JDK 17 and Kotlin 2.1.20 in a private directory.

~~~sh
D=android/app/src/withCustody/java/com/ynxweb4/wallet
kotlinc "$D/DeviceChallenge.kt" "$D/IssuerChallenge.kt" "$D/EnrollmentRequest.kt" \
  scripts/android-approval/device-test/EnrollmentRequestTest.kt -d "$PRIVATE/device-test.jar"
kotlin -classpath "$PRIVATE/device-test.jar" com.ynxweb4.wallet.EnrollmentRequestTestKt
~~~

The controls cover public request parsing and the app's hardware requirement
decision. They cannot establish live device capabilities or enrollment.

The same control now covers the fixed enrollment-artifact projection:
every filename is probed, a missing sibling never clears an earlier observed
file, and an I/O failure returns unknown. These are isolated decision controls,
not reads of device storage or proof that a device is enrolled. The Android
entry separately checks only regular single-link files owned by its app UID;
it does not read their contents or access a Keystore alias.
