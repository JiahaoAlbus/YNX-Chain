package com.ynxweb4.cloud;

/** Pure decision used on the UI thread immediately before starting the chooser. */
final class CloudShareActivityGuard {
  private CloudShareActivityGuard() {}

  static boolean permits(boolean sameActivity, boolean finishing, boolean destroyed, boolean snapshotCurrent) {
    return sameActivity && !finishing && !destroyed && snapshotCurrent;
  }
}
