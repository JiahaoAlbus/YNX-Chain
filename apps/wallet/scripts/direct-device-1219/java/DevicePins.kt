package com.ynxweb4.wallet

import java.io.OutputStream
import java.security.MessageDigest
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import javax.net.ssl.SSLPeerUnverifiedException

// This object is private to the read-only deviceLab source set. Its only
// production caller supplies a compiled record and the same reviewed assets.
internal class DevicePins(record: String, ledger: ByteArray, spkiAsset: ByteArray) {
    private val fields = record.split('|')
    private val binding = ledger.toString(Charsets.US_ASCII).split('\n')
    val host = fields[1]
    val prefix = fields[2].toInt()
    val port = fields[3].toInt()
    private val issued = fields[4].toLong()
    val expires = fields[5].toLong()
    private val leafDigest = fields[7]
    private val spki = fields[8]
    val pins = binding[1]
    val core = binding[2]
    val authority = "$host:$port"
    private val target = ipv4(host)
    private val bytes = target.map { it.toByte() }.toByteArray()
    val address get() = bytes.clone()

    init {
        require(fields.size == 10 && fields[0] == "YNX-ANDROID-DEVICE-LAB/v1")
        require(prefix in 24..30 && fields[2] == prefix.toString())
        require(port in 38013..47992 && fields[3] == port.toString())
        require(issued > 0 && expires > issued && expires - issued <= 86_400_000L)
        require(fields.drop(6).all(::digest))
        require(binding.size == 4 && binding[0] == (port-1).toString() && binding[3].isEmpty())
        require(core == "d9c1910bd22dde95bae01dc6e876f8831350027fc0027a050c0c0ed49ac08034")
        require(sha(ledger) == fields[9] && spkiAsset.contentEquals(spki.toByteArray(Charsets.US_ASCII)))
        require(pins.length == 192 && pins.chunked(64).all(::digest))
        val config = "{\"port\":${port-1},\"nativeGenesisHash\":\"${pins.take(64)}\"," +
            "\"cometGenesisSHA256\":\"${pins.substring(64,128)}\",\"migrationStateHash\":\"${pins.takeLast(64)}\"}\n"
        require(sha(config.toByteArray(Charsets.US_ASCII)) == fields[6])
        require((target[0] == 10 || target[0] == 172 && target[1] in 16..31 ||
            target[0] == 192 && target[1] == 168) && host != "10.0.2.2")
        require(usable(target.last()))
    }

    private fun usable(last: Int): Boolean {
        val size = 1 shl (32-prefix)
        return last % size in 1..(size-2)
    }

    fun sameLink(local: ByteArray, actualPrefix: Int): Boolean =
        actualPrefix == prefix && local.size == 4 && !local.contentEquals(bytes) &&
            (0..2).all { local[it] == bytes[it] } && usable(local[3].toInt() and 255) &&
            ((local[3].toInt() xor bytes[3].toInt()) and 255) < (1 shl (32-prefix))

    fun validTime(now: Long) {
        if (now < issued || now >= expires) throw SSLPeerUnverifiedException("Device lab interval")
    }

    fun verifyLeaf(der: ByteArray, now: Long): X509Certificate {
        validTime(now)
        try {
            check(der.size in 1..4096 && sha(der) == leafDigest)
            val leaf = CertificateFactory.getInstance("X.509").generateCertificate(der.inputStream()) as X509Certificate
            check(leaf.encoded.contentEquals(der) && leaf.subjectX500Principal == leaf.issuerX500Principal)
            check(leaf.notBefore.time == issued && leaf.notAfter.time == expires)
            check(leaf.version == 3 && leaf.basicConstraints < 0 && !leaf.hasUnsupportedCriticalExtension())
            check(leaf.criticalExtensionOIDs.containsAll(listOf("2.5.29.19", "2.5.29.15")))
            val usage = checkNotNull(leaf.keyUsage)
            check(usage.first() && usage.drop(1).none { it })
            check(leaf.extendedKeyUsage == listOf("1.3.6.1.5.5.7.3.1"))
            check(leaf.subjectAlternativeNames?.single() == listOf(7, host))
            check(leaf.sigAlgOID == "1.2.840.10045.4.3.2")
            val publicKey = leaf.publicKey
            check(publicKey.algorithm == "EC" && sha(publicKey.encoded) == spki)
            // id-ecPublicKey with the prime256v1 named curve, uncompressed point.
            check(publicKey.encoded.size == 91 && hex(publicKey.encoded.copyOf(27)) ==
                "3059301306072a8648ce3d020106082a8648ce3d03010703420004")
            leaf.verify(publicKey)
            return leaf
        } catch (_: Exception) {
            throw SSLPeerUnverifiedException("Device lab leaf rejected")
        }
    }

    // LedgerObserver supplies the account. No URL or transaction body is
    // ever accepted from it. A second write cannot retry even an uncertain IO.
    fun oneGet(output: OutputStream, beforeWrite: () -> Unit) = object : OutputStream() {
        private var used = false
        override fun write(b: Int) { error("Expected single account read") }
        override fun write(data: ByteArray, offset: Int, count: Int) {
            check(!used && offset == 0 && count == data.size && count in 1..1024)
            used = true
            val exact = data.clone()
            val owner = exact.toString(Charsets.US_ASCII).substringAfter("GET /accounts/","").substringBefore('/')
            check(owner.matches(Regex("0x[0-9a-f]{40}")) && owner.drop(2).any { it != '0' })
            val (native, comet, state) = pins.chunked(64)
            val request = "GET /accounts/$owner/committed-observation?nativeGenesisHash=$native" +
                "&cometGenesisSHA256=$comet&migrationStateHash=$state HTTP/1.0\r\n" +
                "Host: $authority\r\nAccept: application/json\r\nConnection: close\r\n\r\n"
            check(exact.contentEquals(request.toByteArray(Charsets.US_ASCII)))
            beforeWrite()
            output.write(exact)
        }
    }

    private companion object {
        fun ipv4(host: String): List<Int> {
            val parts = host.split('.').map { it.toInt() }
            require(parts.size == 4 && parts.all { it in 0..255 } && parts.joinToString(".") == host)
            return parts
        }
        fun digest(value: String) = value.matches(Regex("[0-9a-f]{64}")) && value.any { it != '0' }
        fun sha(bytes: ByteArray) = hex(MessageDigest.getInstance("SHA-256").digest(bytes))
        fun hex(bytes: ByteArray) = bytes.joinToString("") { (it.toInt() and 255).toString(16).padStart(2,'0') }
    }
}
