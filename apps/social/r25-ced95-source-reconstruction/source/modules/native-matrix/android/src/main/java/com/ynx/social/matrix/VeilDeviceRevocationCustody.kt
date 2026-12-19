package com.ynx.social.matrix

import com.ynx.social.matrix.VeilDeviceReviewSource.Borrow
import com.ynx.social.matrix.VeilDeviceReviewSource.Held
import com.ynx.social.matrix.VeilDeviceReviewSource.Inspectable
import com.ynx.social.matrix.VeilSocialMessagingCoordinator.Request

/** Same-worker device inspection. The production callback is private to the
 * original Matrix Source. There is no bridge setter, mutable grant or JS
 * argument selecting an actor. A directory row has no promotion operation. */
internal class VeilDeviceRevocationCustody(
    private val matrix: Inspectable,
    private val checkAccount: (String) -> Unit,
    private val borrow: (String) -> Selection?,
) : Inspectable {
    private val worker = Thread.currentThread()
    private var busy = false

    sealed interface Selection { val actor: Actor }
    // No target ID from Java is passed to Native. All fields are from the
    // selected actor and the original directory. Never returned to Expo.
    class Actor private constructor(
        val account: String, val device: String, val generation: ULong, val epoch: ULong,
        val sequence: ULong, private val rowDigest: String, private val root: String,
    ) : Selection, Borrow {
        override val actor: Actor get() = this
        fun same(other: Actor) = account == other.account && device == other.device &&
            generation == other.generation && epoch == other.epoch && sequence == other.sequence &&
            rowDigest == other.rowDigest && root == other.root

        companion object {
            private val hash = Regex("[0-9a-f]{64}")
            fun decode(wire: ByteArray): Actor {
                require(wire.size in 1..512 && wire.all { it.toInt() == 10 || it.toInt() in 33..126 })
                val f = wire.toString(Charsets.US_ASCII).split('\n')
                require(f.size == 8 && f[0] == "1" && f[1].length in 1..128 && f[2].length in 1..128)
                fun number(n: Int): ULong = f[n].toULong().also { require(it.toString() == f[n]) }
                val generation = number(3)
                val epoch = number(4)
                val sequence = number(5)
                require(generation > 0uL && epoch > 0uL && epoch < ULong.MAX_VALUE && sequence < ULong.MAX_VALUE)
                for (i in 6..7) require(hash.matches(f[i]) && f[i].any { it != '0' })
                return Actor(f[1], f[2], generation, epoch, sequence, f[6], f[7])
            }
        }
    }

    // Consumer for an independently held F06 authority. The current actor
    // reader supplies only Actor. An authority must already possess the
    // original operation, full target evidence, dialog and result routes.
    class WithOriginal(override val actor: Actor, val owner: Inspectable) : Selection

    private class Loan(val source: WithOriginal, val held: Held)
    private var inspection: Loan? = null
    private var launched: Loan? = null
    private var actor: Actor? = null
    private var actorSelected = false
    private var retired = false
    private var actorFailure: Throwable? = null

    private inline fun <T> serial(block: () -> T): T {
        check(worker === Thread.currentThread() && !busy)
        busy = true
        return try { block() } finally { busy = false }
    }

    // Runs exactly once as part of a scoped user-selected directory read.
    // This is a read of the signed local DEVICE. No action, target, body,
    // decision or additional HTTP request can be selected by this callback.
    fun captureScopedActor(account: String) = serial {
        if (retired || actorSelected) return@serial
        actorSelected = true
        try {
            checkAccount(account)
            val found = checkNotNull(borrow(account)).actor
            check(found.account == account)
            checkAccount(account)
            check(!retired)
            actor = found
        } catch (failure: Exception) {
            // An absent or expired actor precludes management. A successful
            // directory is independently rechecked before its rows can leave.
            actorFailure = failure
        } catch (failure: LinkageError) {
            actorFailure = IllegalStateException("VEIL_REVIEW_NATIVE_REQUIRED", failure)
        }
    }

    fun retireDirectory() {
        check(worker === Thread.currentThread())
        retired = true
        actor = null
        inspection = null
        // Keep launched for exact read-only result/stop and drain observation.
    }

    private fun selected(account: String): Selection? {
        if (retired || !actorSelected) return null
        actorFailure?.let { throw it }
        val prior = actor ?: return null
        if (account != prior.account) return null
        try {
            checkAccount(account)
            val actual = checkNotNull(borrow(account))
            check(!retired && prior.same(actual.actor))
            checkAccount(account)
            check(!retired)
            return if (actual is Actor) prior else actual
        } catch (failure: LinkageError) {
            val original = IllegalStateException("VEIL_REVIEW_NATIVE_REQUIRED", failure)
            if (actorFailure == null) actorFailure = original
            throw original
        } catch (failure: Throwable) {
            if (actorFailure == null) actorFailure = failure
            throw failure
        }
    }

    override fun retainedDeviceReview(request: Request): Borrow? = serial {
        val command = request.command ?: return@serial null
        val inspect = command["type"] == "inspectDeviceReview"
        if (!inspect && command["type"] != "reviewDevice") return@serial null
        val before = inspection
        inspection = null
        val account = request.context["accountViewRef"] as? String ?: return@serial null
        val revision = request.context["viewRevision"] as? String ?: return@serial null
        if (command["viewRevision"] != revision) return@serial null
        if (!inspect && (before == null || !request.followsDeviceInspection(before.held.request,
                before.held.reference))) return@serial null
        // The native SourceSlot owns one F06 review. A terminal display or
        // close is not permission to substitute a new operation in this slot.
        if (launched != null) return@serial null
        val actual = selected(account) ?: return@serial null
        // This version can independently identify this device only.
        if (command["deviceId"] != actual.actor.device) return@serial null
        if (actual is Actor) return@serial if (inspect) actual else null
        val source = actual as WithOriginal
        check(source.owner !== this && source.owner !== matrix)
        if (!inspect && before?.source?.owner !== source.owner) return@serial null
        val held = source.owner.retainedDeviceReview(request) as? Held ?: return@serial null
        val target = held.original.target
        if (held.request !== request || held.original.worker !== worker ||
            held.accountViewRef != account || held.viewRevision != revision ||
            target.display.original.sourceOriginal !== matrix ||
            target.original.device != actual.actor.device ||
            target.original.directoryEpoch != actual.actor.epoch.toString()) return@serial null
        if (!inspect && (before == null || held.original !== before.held.original ||
                held.reference != before.held.reference)) return@serial null
        val loan = Loan(source, held)
        if (inspect) inspection = loan else launched = loan
        held
    }

    private fun loan(held: Held): Loan {
        val original = launched?.takeIf { it.held === held } ?: inspection?.takeIf { it.held === held }
        return checkNotNull(original).also {
            check(held.original.worker === worker && held.original.target.display.original.sourceOriginal === matrix)
        }
    }

    override fun eligibleForReview(held: Held): Boolean = serial {
        val bound = loan(held)
        fun live(): Boolean {
            val now = selected(held.accountViewRef) as? WithOriginal ?: return false
            return now.owner === bound.source.owner && now.actor.same(bound.source.actor)
        }
        live() && bound.source.owner.eligibleForReview(held) && live()
    }

    // The receipt can outlive the signing window, original directory and
    // target's active status. Never select a new target for a result query.
    private fun association(held: Held, request: Request): Loan {
        val bound = loan(held)
        check(request.context["accountViewRef"] == held.accountViewRef)
        if (request !== held.request) {
            check(bound === launched)
            val command = checkNotNull(request.command)
            check(held.matchesStatus(request) ||
                (command["type"] == "reviewRecovery" && command["originalOperationRef"] == held.reference))
        }
        checkAccount(held.accountViewRef)
        bound.source.owner.requireReviewCurrent(held, request)
        checkAccount(held.accountViewRef)
        return bound
    }

    private inline fun <T> query(held: Held, read: (Inspectable) -> T): T = serial {
        val bound = association(held, held.request)
        check(bound === launched)
        val value = read(bound.source.owner)
        check(association(held, held.request) === bound)
        value
    }

    override fun requireReviewCurrent(held: Held, request: Request) = serial { association(held, request); Unit }
    override fun originalReviewState(held: Held) = query(held) { it.originalReviewState(held) }
    override fun deviceReviewDrained(held: Held) = query(held) { it.deviceReviewDrained(held) }
}
