package com.ynxweb4.wallet;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

public final class CheckRequest {
    private static void reject(String value) {
        try {
            new FirstRequest.Candidate(value.getBytes(StandardCharsets.US_ASCII));
        } catch (IllegalArgumentException expected) {
            return;
        }
        throw new AssertionError("unexpected match");
    }
    public static void main(String[] args) throws Exception {
        byte[] bytes = Files.readAllBytes(Path.of(args[0]));
        var candidate = new FirstRequest.Candidate(bytes);
        String all = new String(bytes, StandardCharsets.US_ASCII);
        int start = all.indexOf("YNX-ANDROID-FIRST-DIRECTORIES-REQUEST/v1");
        String proposal = all.substring(start);
        if (!candidate.packetHash.equals(IssuerChallengeKt.fingerprint(proposal.getBytes(StandardCharsets.US_ASCII))))
            throw new AssertionError();
        if (candidate.review.length != all.indexOf("YNX2-DIRECTORY-SCOPE")) throw new AssertionError();
        for (String part : new String[]{"1","2","3","4","5","6","7","8","9","a","b","c","d","e","f"})
            reject(all.replaceFirst(part.repeat(64),"0" + part.repeat(63)));
        reject(all.replaceFirst("PUBLIC","Another"));
        reject(all.replaceFirst("YNX2-LOCATION .{64}", "YNX2-LOCATION " + "f".repeat(64)));
        reject(all.replaceFirst("YNX2-LOCATION (.{64}) [0-9]+ ", "YNX2-LOCATION $1 0 "));
        reject(all.replace("Source","../src"));
        reject(all.replaceFirst("2 journal Journal","2 journal Slot"));
        reject(all.replaceFirst("1 source Source","3 source Source"));
        reject(all.replaceFirst("com.ynxweb4.wallet","com.ynxweb4.wallet.lab"));
        reject(all.replaceFirst("YNX2-ORIGINAL","YNX2-APPROVE"));
        reject(all + "\n");
        reject(all.substring(0, all.length()-1));
        System.out.println("PASS public prepare + held FDs + cold comparison + mismatches. No live review or delegation.");
    }
}
