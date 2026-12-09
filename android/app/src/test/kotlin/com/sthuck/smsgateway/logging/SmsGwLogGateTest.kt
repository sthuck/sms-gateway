package com.sthuck.smsgateway.logging

import android.util.Log
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class SmsGwLogGateTest {

    private data class Entry(
        val priority: Int,
        val tag: String,
        val message: String,
    )

    private val recorded = mutableListOf<Entry>()
    private lateinit var previousSink: SmsGwLog.Sink
    private var previousDebugEnabled: Boolean = true

    @Before
    fun setUp() {
        previousSink = SmsGwLog.sink
        previousDebugEnabled = SmsGwLog.debugEnabled
        recorded.clear()
        SmsGwLog.sink = SmsGwLog.Sink { priority, tag, message, _ ->
            recorded += Entry(priority, tag, message)
        }
    }

    @After
    fun tearDown() {
        SmsGwLog.sink = previousSink
        SmsGwLog.debugEnabled = previousDebugEnabled
    }

    @Test
    fun debugAndVerboseAreNoOpsWhenGatedOff() {
        SmsGwLog.debugEnabled = false
        SmsGwLog.v(SmsGwTags.APP, "verbose-should-drop")
        SmsGwLog.d(SmsGwTags.APP, "debug-should-drop")
        SmsGwLog.i(SmsGwTags.APP, "info-should-keep")
        SmsGwLog.w(SmsGwTags.APP, "warn-should-keep")
        SmsGwLog.e(SmsGwTags.APP, "error-should-keep")

        assertEquals(
            listOf(
                Entry(Log.INFO, SmsGwTags.APP, "info-should-keep"),
                Entry(Log.WARN, SmsGwTags.APP, "warn-should-keep"),
                Entry(Log.ERROR, SmsGwTags.APP, "error-should-keep"),
            ),
            recorded,
        )
    }

    @Test
    fun debugAndVerboseEmitWhenGatedOn() {
        SmsGwLog.debugEnabled = true
        SmsGwLog.v(SmsGwTags.APP, "verbose-ok")
        SmsGwLog.d(SmsGwTags.APP, "debug-ok")
        assertTrue(recorded.any { it.priority == Log.VERBOSE && it.message == "verbose-ok" })
        assertTrue(recorded.any { it.priority == Log.DEBUG && it.message == "debug-ok" })
    }
}
