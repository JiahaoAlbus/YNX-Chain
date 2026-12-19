package com.ynxweb4.wallet

import android.os.SystemClock
import android.util.JsonReader
import android.util.JsonToken
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableMap
import com.facebook.react.common.LifecycleState
import java.io.InputStream
import java.io.OutputStream
import java.io.IOException
import java.io.StringReader
import java.net.SocketTimeoutException
import javax.net.ssl.SSLException
import java.util.concurrent.Semaphore
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread

// Shared bounded Gateway reader. Each variant compiles exactly one transport.
internal class LedgerObserver(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    companion object {
        const val NAME = "YNXIsolatedLedger"
        private val active = Semaphore(2)
        private val bound = AtomicReference<String>()
    }

    override fun getName() = NAME
    override fun getConstants() = mutableMapOf<String, Any>(
        "transport" to LabTransport.presentation, "buildType" to BuildConfig.BUILD_TYPE
    )

    @ReactMethod
    fun observe(owner: String, promise: Promise) {
        if (!owner.matches(Regex("0x[0-9a-f]{40}")) || reactApplicationContext.lifecycleState != LifecycleState.RESUMED ||
            !active.tryAcquire()) {
            promise.reject("LAB_UNAVAILABLE", "Account read unavailable")
            return
        }
        thread(name = "YNX-lab-read") {
            val deadline = SystemClock.elapsedRealtime() + 4000
            try {
                val value = read(owner, deadline)
                if (SystemClock.elapsedRealtime() >= deadline) throw SocketTimeoutException()
                check(reactApplicationContext.lifecycleState == LifecycleState.RESUMED)
                promise.resolve(value)
            } catch (_: LinkageError) {
                promise.reject("LAB_RUNTIME", "Test library unavailable")
            } catch (_: SocketTimeoutException) {
                promise.reject("LAB_TIMEOUT", "Account read timed out")
            } catch (_: SSLException) {
                promise.reject("LAB_TLS", "Ledger server could not be verified")
            } catch (_: IOException) {
                // Android LocalSocket may surface SO_RCVTIMEO expiry as
                // IOException (EAGAIN), without SocketTimeoutException.
                if (SystemClock.elapsedRealtime() >= deadline)
                    promise.reject("LAB_TIMEOUT", "Account read timed out")
                else promise.reject("LAB_UNAVAILABLE", "Local ledger disconnected")
            } catch (_: Exception) {
                promise.reject("LAB_INVALID", "Account observation rejected")
            } finally {
                active.release()
            }
        }
    }

    private fun read(owner: String, deadline: Long): WritableMap =
        LabTransport.use(reactApplicationContext, deadline) { pins, input, output, setDeadline ->
            exchange(owner, pins, input, output, setDeadline)
        }

    private fun exchange(owner: String, pins: String, stream: InputStream, output: OutputStream,
                         setDeadline: () -> Unit): WritableMap {
        fun fill(bytes: ByteArray) {
            var pos = 0
            while (pos < bytes.size) {
                setDeadline()
                val n = stream.read(bytes, pos, bytes.size - pos)
                if (n <= 0) throw IOException("Disconnected")
                pos += n
            }
        }
        check(pins.matches(Regex("[0-9a-f]{192}")) && pins.chunked(64).all { it.any { c -> c != '0' } })
        bound.compareAndSet(null, pins)
        check(bound.get() == pins)
        val (native, comet, state) = pins.chunked(64)
        val query = "nativeGenesisHash=$native&cometGenesisSHA256=$comet&migrationStateHash=$state"
        val path = "/accounts/$owner/committed-observation?$query"
        val request = "GET $path HTTP/1.0\r\nHost: ${LabTransport.httpHost}\r\nAccept: application/json\r\nConnection: close\r\n\r\n"
        setDeadline()
        output.write(request.toByteArray(Charsets.US_ASCII))

        // This Gateway uses a fixed-length, uncompressed HTTP response.
        val buffer = ByteArray(4096)
        var end = 0
        while (true) {
            if (end >= buffer.size) error("Headers too large")
            if (stream.available() == 0) setDeadline()
            val octet = stream.read()
            if (octet < 0) throw IOException("Disconnected")
            buffer[end++] = octet.toByte()
            if (end >= 4 && buffer[end-4] == 13.toByte() && buffer[end-3] == 10.toByte() &&
                buffer[end-2] == 13.toByte() && buffer[end-1] == 10.toByte()) break
        }
        val lines = String(buffer, 0, end-4, Charsets.US_ASCII).split("\r\n")
        if (lines.first() != "HTTP/1.0 200 OK") throw IOException("Gateway unavailable")
        val fields = lines.drop(1).groupBy { it.substringBefore(':').lowercase() }
        fun field(key: String) = fields.getValue(key).single().substringAfter(':').trim()
        check("transfer-encoding" !in fields && "content-encoding" !in fields)
        check(field("content-type").substringBefore(';') == "application/json" && field("cache-control") == "no-store")
        val size = field("content-length").toInt()
        check(size in 1..16384)
        val body = ByteArray(size).also(::fill)
        check(body.all { it.toInt() in 0..127 })
        val value = JsonReader(StringReader(body.toString(Charsets.US_ASCII))).use {
            val result = readObject(it, 0)
            check(it.peek() == JsonToken.END_DOCUMENT)
            result
        }
        return Arguments.createMap().apply {
            putString("pins", pins)
            putMap("value", value)
        }
    }

    private fun readObject(reader: JsonReader, depth: Int): WritableMap {
        check(depth <= 1)
        val keys = mutableSetOf<String>()
        val out = Arguments.createMap()
        reader.beginObject()
        while (reader.hasNext()) {
            val key = reader.nextName()
            check(key.matches(Regex("[a-zA-Z][a-zA-Z0-9]{0,40}")) && key != "constructor" && keys.add(key))
            when (reader.peek()) {
                JsonToken.STRING -> out.putString(key, reader.nextString())
                JsonToken.BEGIN_OBJECT -> out.putMap(key, readObject(reader, depth + 1))
                JsonToken.BOOLEAN -> out.putBoolean(key, reader.nextBoolean())
                JsonToken.NULL -> { reader.nextNull(); out.putNull(key) }
                else -> error("Unexpected account field")
            }
        }
        reader.endObject()
        return out
    }
}

internal typealias LabExchange<T> = (String, InputStream, OutputStream, () -> Unit) -> T

internal fun timeLeft(deadline: Long): Int {
    val remaining = deadline - SystemClock.elapsedRealtime()
    if (remaining <= 0) throw SocketTimeoutException()
    return remaining.toInt()
}
