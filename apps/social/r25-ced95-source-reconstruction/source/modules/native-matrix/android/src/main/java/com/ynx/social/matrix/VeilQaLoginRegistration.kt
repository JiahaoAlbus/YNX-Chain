package com.ynx.social.matrix

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import okhttp3.Call
import okhttp3.CookieJar
import okhttp3.Request
import okio.Buffer
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

/** A read-only compatibility check before selecting a NEW QA login. This
 * never authorizes a user or device, selects a trust root or supplies an
 * original operation. An already selected login uses its original path. */
internal class VeilQaLoginRegistration(
    private val installed: () -> Installation,
    private val factory: () -> Call.Factory,
    private val now: () -> Long = System::currentTimeMillis
) {
    data class Installation(val version: Int, val artifact: String, val certificate: String)
    enum class Decision {
        MATCH, INSTALLATION_NOT_REGISTERED, SIGN_IN_SERVICE_EXPIRED, SIGN_IN_CHECK_UNAVAILABLE
    }

    fun checkBeforeStart(): Decision {
        return try {
            val app = installed()
            val request = Request.Builder()
                .url(VeilSocialQaLoginTransport.ORIGIN + PATH)
                .get().header("Origin", VeilSocialQaLoginTransport.ORIGIN)
                .header("Accept", "application/json")
                .header("Cache-Control", "no-store")
                .header("Accept-Encoding", "identity").build()
            val raw = factory().newCall(request).execute().use { response ->
                require(response.request.url == request.url && response.request.method == "GET" &&
                    response.priorResponse == null && response.cacheResponse == null &&
                    response.code == 200 && response.headers.values("Set-Cookie").isEmpty() &&
                    response.headers.values("Content-Type") == listOf("application/json") &&
                    response.headers.values("Content-Encoding").isEmpty() && response.cacheControl.noStore)
                val body = checkNotNull(response.body)
                require(body.contentLength() in -1L..LIMIT)
                val source = body.source()
                val buf = Buffer()
                while (buf.size < LIMIT + 1) {
                    val n = source.read(buf, LIMIT + 1 - buf.size)
                    if (n < 0) break
                    require(n > 0)
                }
                require(buf.size in 1..LIMIT && (body.contentLength() == -1L || buf.size == body.contentLength()))
                buf.readUtf8()
            }
            compare(raw, app, now())
        } catch (_: Exception) { Decision.SIGN_IN_CHECK_UNAVAILABLE }
    }

    companion object {
        const val PATH = "/m1qa/v4/login/registration"
        private const val LIMIT = 1536L
        private const val SHA = "([a-f0-9]{64})"
        // The service emits a single canonical, bounded public projection.
        // Duplicate fields, escaped names and coercible numbers are invalid.
        private val wire = Regex("""\{"version":1,"versionCode":([1-9][0-9]{0,8}),"targetArtifactDigest":"$SHA","certificateDigest":"$SHA","callbackManifestDigest":"$SHA","registryDigest":"$SHA","profileDigest":"$SHA","validFromMs":([1-9][0-9]{0,15}),"validUntilMs":([1-9][0-9]{0,15})\}""")
        private fun compare(s: String, app: Installation, at: Long): Decision {
            val fields = wire.matchEntire(s)?.groupValues ?: return Decision.SIGN_IN_CHECK_UNAVAILABLE
            val from = fields[7].toLong()
            val until = fields[8].toLong()
            if (from >= until || until > 9007199254740991L) return Decision.SIGN_IN_CHECK_UNAVAILABLE
            if (at < from || at >= until) return Decision.SIGN_IN_SERVICE_EXPIRED
            if (fields[1].toInt() != app.version || fields[2] != app.artifact || fields[3] != app.certificate)
                return Decision.INSTALLATION_NOT_REGISTERED
            return Decision.MATCH
        }

        fun forApplication(context: Context): VeilQaLoginRegistration {
            val app = context.applicationContext
            return VeilQaLoginRegistration({ readPackage(app) }, {
                VeilSocialQaLoginTransport.configure(VeilSocialLoginProfile.M1_QA)
                    .cache(null).cookieJar(CookieJar.NO_COOKIES)
                    .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
                    .callTimeout(10, TimeUnit.SECONDS).build()
            })
        }

        private fun hex(raw: ByteArray) = raw.joinToString("") { "%02x".format(java.util.Locale.ROOT, it.toInt() and 255) }

        @Suppress("DEPRECATION")
        private fun readPackage(context: Context): Installation {
            val id = "com.ynx.social.m1qa"
            require(context.packageName == id)
            val modern = Build.VERSION.SDK_INT >= 28
            val flags = if (modern) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
            val pm = context.packageManager
            val pkg = pm.getPackageInfo(id, flags)
            require(pkg.packageName == id && pkg.splitNames.isNullOrEmpty())
            val signer = if (modern) checkNotNull(pkg.signingInfo).apkContentsSigners.single() else checkNotNull(pkg.signatures).single()
            val code = if (modern) pkg.longVersionCode else pkg.versionCode.toLong()
            require(code in 1..Int.MAX_VALUE.toLong())
            val source = checkNotNull(pkg.applicationInfo).sourceDir
            require(source == context.applicationInfo.sourceDir)
            val file = File(source)
            require(file.isFile && file.length() in 1..512L*1024*1024)
            val sha = MessageDigest.getInstance("SHA-256")
            val length = file.length()
            var read = 0L
            file.inputStream().use { input ->
                val buffer = ByteArray(65536)
                while (true) {
                    val n = input.read(buffer)
                    if (n < 0) break
                    read += n
                    require(n > 0 && read <= length)
                    sha.update(buffer, 0, n)
                }
            }
            val latest = pm.getPackageInfo(id, flags)
            require(read == length && file.length() == length && pkg.lastUpdateTime == latest.lastUpdateTime &&
                checkNotNull(latest.applicationInfo).sourceDir == source && pkg.versionCode == latest.versionCode)
            return Installation(code.toInt(), hex(sha.digest()), hex(sha.digest(signer.toByteArray())))
        }
    }
}
