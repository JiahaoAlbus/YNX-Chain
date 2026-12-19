package com.ynx.social.matrix

import android.content.Context
import okhttp3.Call
import okhttp3.CookieJar
import okhttp3.Request
import okio.Buffer
import java.nio.ByteBuffer
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/** Public originals only. The caller lends neither a cookie nor a request ID.
 * Valid HTTP framing is never enough to admit an account or select a device. */
internal object VeilQaNativeRegistration {
    const val PATH = "/m1qa/v4/login/native-registration"
    const val MIME = "application/vnd.ynx.social.qa.native.v2"
    private const val MAX_RECORDS = 259
    private const val MAX_DOCUMENT = 16384
    private const val MAX_REPLY = 10L + (4L + MAX_DOCUMENT) * MAX_RECORDS
    private val magic = "YNXSGN02".toByteArray(Charsets.US_ASCII)

    private fun input() = Request.Builder()
        .url(VeilSocialQaLoginTransport.ORIGIN + PATH)
        .get().header("Origin", VeilSocialQaLoginTransport.ORIGIN)
        .header("Accept", MIME).header("Cache-Control", "no-store")
        .header("Accept-Encoding", "identity").header("Connection", "close").build()

    fun requireExact(request: Request) {
        val wanted = input()
        check(request.method == wanted.method && request.url == wanted.url && request.body == null)
        check(request.headers.size == wanted.headers.size && request.headers.names() == wanted.headers.names())
        for (name in wanted.headers.names()) check(request.headers.values(name) == wanted.headers.values(name))
    }

    fun publicOriginals(context: Context, current: () -> Unit): ByteArray {
        current()
        val entered = AtomicBoolean()
        val factory = VeilSocialQaLoginTransport.configure(VeilSocialLoginProfile.M1_QA)
            .cache(null).cookieJar(CookieJar.NO_COOKIES)
            .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
            .callTimeout(8, TimeUnit.SECONDS)
            .addNetworkInterceptor { chain ->
                // A 503 with Retry-After: 0 must not cause another on-wire exchange.
                check(entered.compareAndSet(false, true))
                val r = chain.request()
                check(r.url == input().url && r.method == "GET" && r.body == null)
                check(r.headers.names().all { it in input().headers.names() || it == "Host" || it == "User-Agent" })
                check(r.headers.values("Host") == listOf(r.url.host))
                current()
                chain.proceed(r)
            }.build()
        return read(factory, { VeilQaLoginRegistration.readPackage(context.applicationContext) }, current)
    }

    internal fun read(factory: Call.Factory, installed: () -> VeilQaLoginRegistration.Installation, current: () -> Unit): ByteArray {
        current()
        val app = installed()
        current()
        val request = input()
        val bytes = factory.newCall(request).execute().use { response ->
            current()
            requireExact(response.request)
            check(response.code == 200 && response.priorResponse == null && response.cacheResponse == null)
            for (h in listOf("Set-Cookie", "Content-Encoding", "Content-Range", "Transfer-Encoding",
                "Location", "Trailer", "WWW-Authenticate", "Authentication-Info")) check(response.headers.values(h).isEmpty())
            check(response.headers.values("Content-Type") == listOf(MIME))
            check(response.headers.values("Cache-Control") == listOf("no-store"))
            val body = checkNotNull(response.body)
            val n = body.contentLength()
            check(n in 30L..MAX_REPLY && response.headers.values("Content-Length") == listOf(n.toString()))
            val source = body.source()
            val buffer = Buffer()
            while (buffer.size <= n) {
                val got = source.read(buffer, minOf(65536L, n + 1 - buffer.size))
                if (got < 0) break
                check(got > 0)
                if (buffer.size % 65536 == 0L) current()
            }
            check(buffer.size == n)
            buffer.readByteArray()
        }
        current()
        val wire = ByteBuffer.wrap(bytes)
        check(ByteArray(magic.size).also { wire.get(it) }.contentEquals(magic))
        val count = wire.short.toInt()
        check(count in 4..MAX_RECORDS)
        repeat(count) {
            check(wire.remaining() >= 4)
            val length = wire.int
            check(length in 1..MAX_DOCUMENT && wire.remaining() >= length)
            wire.position(wire.position() + length)
        }
        check(!wire.hasRemaining())
        // Local installation data is kept outside the signed wire frame. It
        // can reject a mismatch, never select a trust root from the service.
        check(installed() == app && app.version > 0)
        val hex = Regex("[0-9a-f]{64}")
        check(app.artifact.matches(hex) && app.certificate.matches(hex))
        val out = ByteBuffer.allocate(132 + bytes.size).putInt(app.version)
            .put(app.artifact.toByteArray(Charsets.US_ASCII))
            .put(app.certificate.toByteArray(Charsets.US_ASCII)).put(bytes).array()
        current()
        return out
    }
}
