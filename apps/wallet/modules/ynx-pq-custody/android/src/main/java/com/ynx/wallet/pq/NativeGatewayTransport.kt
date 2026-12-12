package com.ynx.wallet.pq

import android.util.Base64
import okhttp3.CertificatePinner
import okhttp3.ConnectionPool
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.RequestBody
import okio.BufferedSink
import org.json.JSONObject
import java.io.IOException
import java.net.Proxy
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

// Neither an RN module nor a user-supplied networking callback. Native retains
// the capture, reviewed Member, approvals and durable admission on this actor.
internal object NativeGatewayTransport {
    @JvmStatic private external fun begin(host: String, spki: String, size: Int): Boolean
    @JvmStatic private external fun beforeHeaders(): Boolean
    @JvmStatic private external fun takeOriginal(): ByteArray?
    @JvmStatic private external fun record(observation: ByteArray): Boolean

    private fun sha(data: ByteArray) = MessageDigest.getInstance("SHA-256").digest(data)
    private fun requireIO(ok: Boolean) {
        if (!ok) throw IOException("WALLET_ORIGINAL_GATEWAY_UNAVAILABLE")
    }

    private class OriginalBody(private val size: Int) : RequestBody() {
        var wire: ByteArray? = null
            private set
        override fun contentType() = "application/octet-stream".toMediaType()
        override fun contentLength() = size.toLong()
        override fun isOneShot() = true
        override fun writeTo(sink: BufferedSink) {
            requireIO(wire == null)
            val bytes = takeOriginal() ?: throw IOException("WALLET_ORIGINAL_RETIRED")
            requireIO(bytes.size == size)
            wire = bytes
            sink.write(bytes)
        }
    }

    private fun matches(raw: ByteArray, wire: ByteArray, digest: ByteArray): Boolean {
        val hash = "0x" + digest.joinToString("") { "%02x".format(it) }
        val data = JSONObject(Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(raw)).toString())
        return data.get("type") == "pq_transfer" && data.get("source") == "comet-rpc" &&
            data.get("status") == "committed" && data.get("committed") == true &&
            data.get("nativeTransactionHash") == hash &&
            data.get("readbackUrl") == "/transactions/pq/originals/$hash" &&
            data.get("wire") == Base64.encodeToString(wire, Base64.NO_WRAP)
    }

    @JvmStatic fun publish(host: String, spki: String, size: Int): Boolean {
        if (size !in 1..65536 || !spki.matches(Regex("[0-9a-f]{64}"))) return false
        if (!begin(host, spki, size)) return false
        val pin = ByteArray(32) { spki.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
        val pool = ConnectionPool(0, 1, TimeUnit.SECONDS)
        return try {
            val body = OriginalBody(size)
            val request = Request.Builder().url("https://$host/transactions/pq/broadcast")
                .header("Accept-Encoding", "identity").post(body).build()
            requireIO(request.url.host == host && request.url.port == 443)
            // The Gateway authenticates the signed Member. Source18 credentials,
            // cookies and approval data never cross the network.
            var admitted = false
            val client = OkHttpClient.Builder()
                .connectionPool(pool).protocols(listOf(Protocol.HTTP_1_1))
                .proxy(Proxy.NO_PROXY).retryOnConnectionFailure(false)
                .followRedirects(false).followSslRedirects(false)
                .certificatePinner(CertificatePinner.Builder()
                    .add(host, "sha256/" + Base64.encodeToString(pin, Base64.NO_WRAP)).build())
                .connectTimeout(4, TimeUnit.SECONDS).callTimeout(12, TimeUnit.SECONDS)
                .addNetworkInterceptor { chain ->
                    val tls = chain.connection()?.handshake()
                    val leaf = tls?.peerCertificates?.firstOrNull()
                    requireIO(!admitted && leaf != null && MessageDigest.isEqual(sha(leaf.publicKey.encoded), pin))
                    requireIO(chain.request().url == request.url && chain.request().body === body)
                    admitted = true
                    requireIO(beforeHeaders())
                    chain.proceed(chain.request())
                }.build()
            client.newCall(request).execute().use { response ->
                val original = body.wire ?: return false
                val source = response.body?.source() ?: return false
                // Never read an unbounded body. An absent, malformed or
                // uncorrelated response cannot become a successful operation.
                requireIO(!source.request(2097153L))
                val raw = source.readByteArray()
                val digest = sha(original)
                val correlated = response.code == 200 && runCatching {
                    matches(raw, original, digest)
                }.getOrDefault(false)
                val observation = ByteBuffer.allocate(71)
                    .putInt(0x594e5801).putShort(response.code.toShort())
                    .put(if (correlated) 1.toByte() else 0.toByte())
                    .put(digest).put(sha(raw)).array()
                // A matched reply is an observation only. The public outcome
                // remains submission-unknown pending independent finality.
                record(observation) && correlated
            }
        } catch (_: Exception) { false }
        finally { pool.evictAll() }
    }
}
