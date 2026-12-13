package com.ynxweb4.wallet

import java.security.Security
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate

// Diagnostics only. Never resolve a PKCS#11 provider, open a session, claim
// an operation, accept an alias, load provider files or expose their paths.
internal class IssuerPreflight {
    enum class Declaration { MISSING, TEMPLATE_ONLY, CONFIG_ARGUMENT }

    companion object {
        fun declaration(entries: Sequence<String>): Declaration {
            var result = Declaration.MISSING
            for (value in entries) {
                val parts = value.trim().split(Regex("\\s+"), limit = 2)
                if (parts.first() !in setOf("SunPKCS11", "sun.security.pkcs11.SunPKCS11")) continue
                if (parts.size == 2 && parts.last().isNotBlank()) return Declaration.CONFIG_ARGUMENT
                result = Declaration.TEMPLATE_ONLY
            }
            return result
        }

        fun publicLeaf(der: ByteArray): X509Certificate {
            require(der.size in 1..16384)
            val leaf = CertificateFactory.getInstance("X.509", "SUN")
                .generateCertificate(der.inputStream()) as X509Certificate
            require(leaf.encoded.contentEquals(der))
            return leaf
        }
    }

    fun run(op: String?, withCertificate: Boolean): Boolean {
        val progress = ReviewedIssuer.Progress()
        println("TOKEN=NOT_PROBED ISSUANCE=NOT_AUTHORIZED")
        try {
            val module = ModuleLayer.boot().findModule("jdk.crypto.cryptoki").isPresent
            val entries = generateSequence(1) { it + 1 }
                .map { Security.getProperty("security.provider.$it") }
                .takeWhile { it != null }.filterNotNull()
            val config = declaration(entries)
            println("JDK_CRYPTOKI=$module SUNPKCS11_DECLARATION=$config")

            val deployment = ReviewedIssuer.open(progress)
            progress.stage = "DEPLOYMENT_WINDOW"
            val window = IssueWindow(deployment.validFrom, deployment.validTo)
            window.checkLive()
            progress.stage = "APPROVAL_DIRECTORY"
            deployment.approvalDirectory()
            progress.stage = "JOURNAL"
            deployment.ledger.checkDeployment()
            println("DEPLOYMENT=VERIFIED")

            if (withCertificate) {
                progress.stage = "PUBLIC_CERTIFICATE"
                deployment.matchCertificate(publicLeaf(System.`in`.bounded(16384)))
                println("PUBLIC_CERTIFICATE=MATCH")
            } else println("PUBLIC_CERTIFICATE=NOT_SUPPLIED")

            if (op != null) {
                progress.stage = "JOURNAL"
                if (!deployment.ledger.untouched(op)) {
                    println("BLOCKED=OPERATION_OCCUPIED_OR_UNKNOWN ACTION=LOOKUP_ONLY")
                    return false
                }
                progress.stage = "ORIGINAL_APPROVAL"
                val review = deployment.approved(op)
                progress.stage = "OPERATION_WINDOW"
                IssueWindow(review.start, review.end).checkLive()
                progress.stage = "JOURNAL"
                val conflict = deployment.ledger.conflict(review.ledgerKey)
                if (conflict != null) {
                    println("BLOCKED=${conflict}_OCCUPIED_OR_UNKNOWN ACTION=LOOKUP_ONLY")
                    return false
                }
                println("ORIGINAL_APPROVAL=VERIFIED CLAIMS=NOT_OBSERVED")
            } else println("ORIGINAL_APPROVAL=NOT_REQUESTED")

            progress.stage = "DEPLOYMENT_WINDOW"
            window.checkLive()
            progress.stage = "PKCS11_DECLARATION"
            check(module && config == Declaration.CONFIG_ARGUMENT)
            println("OFFLINE_CHECKS=PASS PROVIDER_IDENTITY=UNVERIFIED")
            return true
        } catch (_: Exception) {
            println("BLOCKED=${progress.stage}")
            return false
        }
    }
}
