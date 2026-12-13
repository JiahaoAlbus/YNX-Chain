Run from apps/wallet using JDK 17 and Kotlin 2.1.20 in a private directory.

~~~sh
D=android/app/src/withCustody/java/com/ynxweb4/wallet
kotlinc "$D/DeviceChallenge.kt" "$D/IssuerChallenge.kt" "$D/EnrollmentRequest.kt" \
  scripts/android-approval/device-test/EnrollmentRequestTest.kt -d "$PRIVATE/device-test.jar"
kotlin -classpath "$PRIVATE/device-test.jar" com.ynxweb4.wallet.EnrollmentRequestTestKt
~~~

The controls cover public request parsing and the app's hardware requirement
decision. They cannot establish live device capabilities or enrollment.
