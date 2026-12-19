package com.ynxweb4.wallet;

import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.List;

// Single-use offline JVM entry. No release/commissioning or signing API.
// Reuse EvidenceReviewKt.main rather than interpreting terminal output as an
// issuer verdict. A failed comparison ends this process before the final line.
public final class FirstRequest {
    private FirstRequest() {}

    private static void check(boolean ok) {
        if (!ok) throw new IllegalArgumentException();
    }

    private static String hash(String digest) {
        return OriginalLedgerKt.originalHash(digest);
    }

    private static String id(String decimal) {
        check(ReviewedIssuerKt.decimal(decimal) <= Integer.MAX_VALUE);
        return decimal;
    }

    static final class Candidate {
        final byte[] review;
        final String packetHash;

        Candidate(byte[] input) {
            check(input.length <= 4096);
            List<String> lines = ReviewedIssuerKt.asciiLines(input, 14);
            review = (String.join("\n", lines.subList(0,4)) + "\n").getBytes(StandardCharsets.US_ASCII);
            check(review.length <= 2048);
            EvidenceInputs evidence = new EvidenceInputs(review, false, false);
            String[] root = lines.get(4).split(" ", -1);
            String[] install = lines.get(5).split(" ", -1);
            check(root.length == 8 && root[0].equals("YNX2-DIRECTORY-SCOPE"));
            check(install.length == 4 && install[0].equals("YNX2-LOCATION"));
            check(root[4].matches("[a-zA-Z0-9_.:-]{1,128}"));
            for (int i = 5; i < 8; i++)
                check(root[i].matches("[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}"));
            String expected = "YNX-ANDROID-FIRST-DIRECTORIES-REQUEST/v1\ncom.ynxweb4.wallet\n" +
                evidence.getRequest() + " " + evidence.getReference() + " " + hash(install[1]) + "\n" +
                hash(root[1]) + " " + hash(root[2]) + " " + hash(root[3]) + " " + root[4] + "\n" +
                id(install[2]) + " " + id(install[3]) + "\n1 source " + root[5] +
                "\n2 journal " + root[6] + "\n3 slot " + root[7] + "\n";
            byte[] original = (String.join("\n",lines.subList(6,14)) + "\n").getBytes(StandardCharsets.US_ASCII);
            check(Arrays.equals(original, expected.getBytes(StandardCharsets.US_ASCII)));
            packetHash = IssuerChallengeKt.fingerprint(original);
        }
    }

    public static void main(String[] paths) {
        String stage = "SCOPE_OR_PACKET";
        try {
            check(paths.length == 4);
            ReviewedIssuer.Companion.requireSoftwareVerification();
            Candidate draft = new Candidate(System.in.readNBytes(4097));
            stage = "ORIGINAL_LIVE_COMPARISON";
            // The original tool only reads these four lines on stdin. No
            // shell, secondary interpreter, applicant-selected mode or callback.
            System.setIn(new ByteArrayInputStream(draft.review));
            EvidenceReviewKt.main(new String[]{"compare", paths[0], paths[1], paths[2], paths[3]});
            stage = "OUTPUT";
            System.out.println("PENDING_DIRECTORY_REQUEST_SHA256=" + draft.packetHash +
                " DELEGATION=NOT_ESTABLISHED HISTORY=UNKNOWN NO_AUTHORITY_NO_ISSUANCE");
            check(!System.out.checkError());
        } catch (Exception e) {
            System.err.println("BLOCKED=" + stage + " HISTORY=UNKNOWN PRESERVE_ORIGINALS NO_RETRY");
            System.exit(2);
        }
    }
}
