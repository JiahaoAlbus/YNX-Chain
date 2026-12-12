package com.ynxweb4.cloud;

/** Host control of the actual pure predicate; not an Android lifecycle test. */
public final class CloudShareActivityGuardCheck {
  public static void main(String[] args) {
    for (int mask = 0; mask < 16; mask++) {
      boolean same = (mask & 1) != 0;
      boolean finishing = (mask & 2) != 0;
      boolean destroyed = (mask & 4) != 0;
      boolean snapshotCurrent = (mask & 8) != 0;
      boolean expected = mask == 9;
      if (CloudShareActivityGuard.permits(same, finishing, destroyed, snapshotCurrent) != expected) {
        throw new AssertionError("Activity guard failed for " + mask);
      }
    }
    System.out.println("PUBLIC activity and snapshot guard: 16 cases PASS");
  }
}
