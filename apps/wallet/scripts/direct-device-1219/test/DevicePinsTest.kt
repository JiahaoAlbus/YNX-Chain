package com.ynxweb4.wallet

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.OutputStream

// Pure public-byte and subnet checks. No socket or Android service.
fun main(args: Array<String>) {
    val record = DeviceDeployment.RECORD
    val fields = record.split('|')
    val issued = fields[4].toLong()
    val expires = fields[5].toLong()
    val ledger = File(args[0]).readBytes()
    val spki = File(args[1]).readBytes()
    val leaf = File(args[2]).readBytes()
    val pins = DevicePins(record, ledger, spki)
    var rejected = 0
    fun refuses(block: () -> Unit) {
        check(runCatching { block() }.isFailure)
        rejected++
    }
    pins.verifyLeaf(leaf, System.currentTimeMillis())
    pins.verifyLeaf(leaf, issued)
    pins.verifyLeaf(leaf, expires - 1)
    refuses { pins.verifyLeaf(leaf, issued - 1) }
    refuses { pins.verifyLeaf(leaf, expires) }
    fun ByteArray.changed() = clone().also { it[it.lastIndex] = (it.last().toInt() xor 1).toByte() }
    refuses { pins.verifyLeaf(leaf.changed(), issued) }
    refuses { DevicePins(record, ledger.changed(), spki) }
    refuses { DevicePins(record, ledger, spki.changed()) }
    for (i in listOf(6,7,8,9)) {
        val replacement = fields.toMutableList().also { it[i] = "f".repeat(64) }
        refuses { DevicePins(replacement.joinToString("|"),ledger,spki).verifyLeaf(leaf, issued) }
    }
    val address = pins.address
    val size = 1 shl (32-pins.prefix)
    val last = address.last().toInt() and 255
    val start = last - last%size
    for (b in 0..255) {
        val other = address.clone().also { it[3] = b.toByte() }
        check(pins.sameLink(other,pins.prefix) == (b != last && b > start && b < start+size-1))
        check(!pins.sameLink(other,pins.prefix+1))
        check(!pins.sameLink(other.also { it[2] = (it[2].toInt() xor 1).toByte() },pins.prefix))
    }
    val (native,comet,state) = pins.pins.chunked(64)
    val owner = "0x" + "1".repeat(40)
    val request = "GET /accounts/$owner/committed-observation?nativeGenesisHash=$native&cometGenesisSHA256=$comet&migrationStateHash=$state HTTP/1.0\r\nHost: ${pins.authority}\r\nAccept: application/json\r\nConnection: close\r\n\r\n"
    val output = ByteArrayOutputStream()
    val bytes = request.toByteArray()
    var gates = 0
    val single = pins.oneGet(output) { gates++ }
    single.write(bytes)
    refuses { single.write(bytes) }
    check(gates == 1 && output.toByteArray().contentEquals(bytes))
    val empty = ByteArrayOutputStream()
    for (bad in listOf(request.replace("GET","POST"),request.replace(owner,"0x"+"0".repeat(40)),
        request.replace(native,"0".repeat(64)),request.replace(pins.host,"127.0.0.1"),request+request,request+"X")) {
        refuses { pins.oneGet(empty) { gates++ }.write(bad.toByteArray()) }
    }
    check(empty.size()==0 && gates==1)
    val revoked = pins.oneGet(empty) { throw IOException("changed link") }
    refuses { revoked.write(bytes) }
    check(empty.size()==0)
    var attempts = 0
    val broken = pins.oneGet(object : OutputStream() {
        override fun write(value: Int) { attempts++; throw IOException("connection lost") }
    }) {}
    refuses { broken.write(bytes) }
    refuses { broken.write(bytes) }
    check(attempts == 1)
    println("PASS device-lab: exact public leaf and interval, 768 link decisions, single committed GET, $rejected refusal controls")
}
