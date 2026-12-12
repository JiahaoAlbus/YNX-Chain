package com.ynx.social.matrix

import android.app.Activity
import okhttp3.Call
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class VeilLoginOriginalObservationTest {
    @Test fun absentAndDestroyedAreOnlyProcessObservations() {
        val absent = VeilSocialLoginCoordinator.noOriginalSelection(false)
        assertEquals(setOf("version", "scope", "originalState", "originalCase", "status", "deviceAuthorization"), absent.keys)
        assertEquals("PROCESS", absent["scope"])
        assertEquals("ABSENT", absent["originalState"])
        assertNull(absent["originalCase"])
        assertEquals("REQUIRED", absent["deviceAuthorization"])
        val closed = VeilSocialLoginCoordinator.noOriginalSelection(true)
        assertEquals("UNAVAILABLE", closed["originalState"])
        assertEquals("CLOSED", closed["status"])
    }

    @Test fun repeatedReadsRetainTheExistingCaseWithoutBrowserOrHttpWork() {
        val http = AtomicInteger()
        val reserves = AtomicInteger()
        val reserved = CountDownLatch(1)
        val client = VeilSocialLoginClient.publicFixture(Call.Factory { http.incrementAndGet(); error("unexpected HTTP") })
        val browser = object : VeilLoginBrowserAccess {
            override fun reserve(activity: Activity?, callback: (() -> Pair<VeilSocialLoginClient.BrowserHandoff, String>?) -> Unit): Boolean {
                reserves.incrementAndGet(); reserved.countDown(); return false
            }
            override fun open(activity: Activity?, handoff: VeilSocialLoginClient.BrowserHandoff): Boolean = error("unexpected open")
            override fun retire() {}
        }
        val coordinator = VeilSocialLoginCoordinator.publicFixture(client, browser)
        try {
            assertEquals("ABSENT", coordinator.observeOriginalSelection()["originalState"])
            assertEquals(0, reserves.get())
            coordinator.beginPublicControl("B")
            assertTrue(reserved.await(2, TimeUnit.SECONDS))
            repeat(20) {
                val observed = coordinator.observeOriginalSelection()
                assertEquals("B", observed["originalCase"])
                assertEquals("RETAINED", observed["originalState"])
                assertEquals("REQUIRED", observed["deviceAuthorization"])
            }
            assertEquals(1, reserves.get()); assertEquals(0, http.get())
        } finally { coordinator.close() }
        val closed = coordinator.observeOriginalSelection()
        assertEquals("B", closed["originalCase"])
        assertEquals("CLOSED", closed["status"])
        assertEquals("REQUIRED", closed["deviceAuthorization"])
    }
}
