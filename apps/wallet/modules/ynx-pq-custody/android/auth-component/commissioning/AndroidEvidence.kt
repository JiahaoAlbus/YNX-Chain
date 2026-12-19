package com.ynxweb4.wallet

import com.google.gson.Strictness
import com.google.gson.stream.JsonReader
import com.google.gson.stream.JsonToken
import org.bouncycastle.asn1.*
import java.security.cert.*
import java.util.Base64
import java.util.Date

private const val OID = "1.3.6.1.4.1.11129.2.1.17"
private fun der(bytes: ByteArray): ASN1Primitive {
    require(bytes.size in 1..65536)
    val item = ASN1Primitive.fromByteArray(bytes)
    require(item.getEncoded(ASN1Encoding.DER).contentEquals(bytes))
    return item
}

private fun ASN1Encodable.integer() = (this as ASN1Integer).value.longValueExact()
private fun ASN1Encodable.enum() = (this as ASN1Enumerated).value.intValueExact()
private fun ASN1Encodable.bytes() = (this as ASN1OctetString).octets
private fun ASN1Encodable.only() = (this as ASN1Set).also { require(it.size() == 1) }.getObjectAt(0)
private fun ASN1Encodable.sequence(n: Int) = (this as ASN1Sequence).also { require(it.size() == n) }
private fun ASN1Encodable.authorizations(): Map<Int, ASN1Object> {
    val tags = linkedMapOf<Int, ASN1Object>()
    var previous = 0
    for (value in this as ASN1Sequence) {
        val tag = value as ASN1TaggedObject
        require(tag.tagClass == BERTags.CONTEXT_SPECIFIC && tag.isExplicit && tag.tagNo > previous)
        previous = tag.tagNo
        tags[tag.tagNo] = tag.explicitBaseObject
    }
    return tags
}

internal data class HardwareLevels(val attestation: Int, val keyMint: Int)
internal data class DeviceEvidence(val spkiHash: String, val levels: HardwareLevels)

// Check the KeyDescription on the device approval signing certificate only.
// Never seek a more favorable extension elsewhere in the submitted chain.
internal fun hardwareDescription(extension: ByteArray, ticket: DeviceChallenge, version: Long, signer: String): HardwareLevels {
    require(matchesAttestation(extension, ticket))
    val desc = der(der(extension).bytes()).sequence(8)
    val versions = mapOf(3L to 4L, 4L to 41L, 100L to 100L, 200L to 200L,
                         300L to 300L, 400L to 400L, 500L to 500L)
    require(versions[desc.getObjectAt(0).integer()] == desc.getObjectAt(2).integer())
    require(ticket.level in 2..3)
    // Android KeyDescription uses TEE=1 and StrongBox=2. Wallet uses 2 and 3.
    fun walletLevel(index: Int): Int {
        val raw = desc.getObjectAt(index).enum()
        require(raw in (ticket.level - 1)..2)
        return raw + 1
    }
    val levels = HardwareLevels(walletLevel(1), walletLevel(3))
    require(desc.getObjectAt(4).bytes().contentEquals(ticket.value))
    require(desc.getObjectAt(5).bytes().isEmpty())
    val sw = desc.getObjectAt(6).authorizations()
    val hw = desc.getObjectAt(7).authorizations()
    require(sw.keys.intersect(hw.keys).isEmpty() && 600 !in sw && 600 !in hw)
    require(hw.getValue(1).only().integer() == 2L) // SIGN only
    require(hw.getValue(2).integer() == 3L && hw.getValue(3).integer() == 256L)
    require(hw.getValue(5).only().integer() == 4L && hw.getValue(10).integer() == 1L)
    require(hw.getValue(508) is ASN1Null && hw.getValue(702).integer() == 0L)
    val root = hw.getValue(704).sequence(4)
    require(root.getObjectAt(0).bytes().any { it.toInt() != 0 })
    require((root.getObjectAt(1) as ASN1Boolean).isTrue && root.getObjectAt(2).enum() == 0)
    require(root.getObjectAt(3).bytes().any { it.toInt() != 0 })
    val id = der(sw.getValue(709).bytes()).sequence(2)
    val app = id.getObjectAt(0).only().sequence(2)
    require(app.getObjectAt(0).bytes().contentEquals("com.ynxweb4.wallet".toByteArray()))
    require(app.getObjectAt(1).integer() == version)
    require(id.getObjectAt(1).only().bytes().hex() == originalHash(signer))
    return levels
}

// Use the complete reviewed Google status list. Any listed serial is blocked,
// including SUSPENDED, regardless of reason or a claimed expiry.
internal fun checkStatus(raw: ByteArray, serials: Set<String>) {
    require(observeStatus(raw, serials) == SerialListing.NO_LIST_MATCH)
}

// A list observation never implies a valid certificate, device or registration.
internal enum class SerialListing { NO_LIST_MATCH, REVOKED, SUSPENDED, REVOKED_AND_SUSPENDED }

internal fun observeStatus(raw: ByteArray, serials: Set<String>): SerialListing {
    require(serials.isNotEmpty())
    val serial = Regex("[1-9a-f][0-9a-f]*")
    val entries = hashSetOf<String>()
    var revoked = false
    var suspended = false
    JsonReader(raw.decodeToString(throwOnInvalidSequence = true).reader()).use { reader ->
        reader.strictness = Strictness.STRICT
        reader.beginObject()
        require(reader.nextName() == "entries")
        reader.beginObject()
        while (reader.hasNext()) {
            val number = reader.nextName()
            require(serial.matches(number) && entries.add(number))
            reader.beginObject()
            val keys = hashSetOf<String>()
            while (reader.hasNext()) {
                val name = reader.nextName()
                require(keys.add(name) && reader.peek() == JsonToken.STRING)
                val value = reader.nextString()
                when (name) {
                    "status" -> when (value) {
                        "REVOKED" -> if (number in serials) revoked = true
                        "SUSPENDED" -> if (number in serials) suspended = true
                        else -> error("Unsupported listing")
                    }
                    "reason", "expires", "comment" -> Unit
                    else -> error("Unsupported status field")
                }
            }
            require("status" in keys)
            reader.endObject()
        }
        reader.endObject()
        reader.endObject()
        require(reader.peek() == JsonToken.END_DOCUMENT)
    }
    return when {
        revoked && suspended -> SerialListing.REVOKED_AND_SUSPENDED
        revoked -> SerialListing.REVOKED
        suspended -> SerialListing.SUSPENDED
        else -> SerialListing.NO_LIST_MATCH
    }
}

// Reuse only the original challenge binding and serials. Never change the
// validation date or substitute this for checkChain, even on an empty list.
internal fun archivedListing(chain: List<X509Certificate>, ticket: DeviceChallenge, snapshot: Snapshot): SerialListing {
    require(fingerprint(chain.last().encoded) == snapshot.root)
    require(matchesAttestation(checkNotNull(chain.first().getExtensionValue(OID)), ticket))
    require(chain.all { it.serialNumber.signum() > 0 })
    return observeStatus(snapshot.bytes, chain.map { it.serialNumber.toString(16) }.toSet())
}

internal fun exportedChain(pem: ByteArray): List<X509Certificate> {
    val factory = CertificateFactory.getInstance("X.509", "SUN")
    val chain = mutableListOf<X509Certificate>()
    val lines = pem.toString(Charsets.US_ASCII).split('\n')
    var at = 0
    while (at < lines.lastIndex) {
        require(chain.size < 12 && lines[at++] == "-----BEGIN CERTIFICATE-----")
        val start = at
        while (at < lines.lastIndex && lines[at] != "-----END CERTIFICATE-----") at++
        require(at < lines.lastIndex && at > start)
        val body = lines.subList(start, at++)
        val raw = Base64.getDecoder().decode(body.joinToString(""))
        require(Base64.getEncoder().encodeToString(raw).chunked(64) == body)
        val cert = factory.generateCertificate(raw.inputStream()) as X509Certificate
        require(raw.contentEquals(cert.encoded) && cert !in chain)
        chain += cert
    }
    require(lines.last().isEmpty() && chain.size in 2..12)
    return chain
}

internal fun checkChain(pem: ByteArray, approvedRoot: String, status: ByteArray,
                        ticket: DeviceChallenge, version: Long, signer: String): DeviceEvidence {
    val chain = exportedChain(pem)
    val root = chain.last()
    require(fingerprint(root.encoded) == originalHash(approvedRoot))
    require(root.basicConstraints >= 0 && root.issuerX500Principal == root.subjectX500Principal)
    val now = Date()
    require(ticket.live(now.time / 1000))
    chain.forEach { it.checkValidity(now) }
    root.verify(root.publicKey)
    val leaf = chain.first()
    require(leaf.basicConstraints == -1 && leaf.keyUsage?.firstOrNull() == true)
    require(leaf.keyUsage.drop(1).none { it })
    require(chain.drop(1).none { it.getExtensionValue(OID) != null })
    val path = CertificateFactory.getInstance("X.509", "SUN").generateCertPath(chain.dropLast(1))
    val params = PKIXParameters(setOf(TrustAnchor(root, null)))
    params.date = now
    // Android key attestation uses Google's custom JSON serial list, not
    // X.509 CRL distribution points. The independent snapshot is mandatory.
    checkStatus(status, chain.map { it.serialNumber.toString(16) }.toSet())
    params.isRevocationEnabled = false
    CertPathValidator.getInstance("PKIX", "SUN").validate(path, params)
    val spki = leaf.publicKey.encoded
    require(spki.size == 91 && spki.hex().startsWith("3059301306072a8648ce3d020106082a8648ce3d03010703420004"))
    val levels = hardwareDescription(checkNotNull(leaf.getExtensionValue(OID)), ticket, version, signer)
    return DeviceEvidence(fingerprint(spki), levels)
}
