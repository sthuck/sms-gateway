package com.sthuck.smsgateway.logging

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SenderMaskTest {

    @Test
    fun masksContiguousDigitRunsOfFiveOrMore() {
        assertEquals("+***4567", SenderMask.mask("+15551234567"))
        assertEquals("***4567", SenderMask.mask("15551234567"))
        assertEquals("***4567", SenderMask.mask("5554567"))
    }

    @Test
    fun masksFormattedPhoneLikeToLastFour() {
        // Digits split by punctuation still expose a full MSISDN → collapse.
        assertEquals("***4567", SenderMask.mask("+1 (555) 123-4567"))
    }

    @Test
    fun masksAlphanumericEmbeddedDigitRuns() {
        assertEquals("Bank***4567", SenderMask.mask("Bank1234567"))
        assertEquals("***4567@txt.att.net", SenderMask.mask("5551234567@txt.att.net"))
    }

    @Test
    fun shortCodesWithFourOrFewerDigitsStayAsIs() {
        assertEquals("VERIFY", SenderMask.mask("VERIFY"))
        assertEquals("AX-OTP", SenderMask.mask("AX-OTP"))
        assertEquals("1234", SenderMask.mask("1234"))
        assertEquals("8800", SenderMask.mask("8800"))
    }

    @Test
    fun fiveDigitRunIsMasked() {
        assertEquals("***2345", SenderMask.mask("12345"))
    }

    @Test
    fun blankAndNull() {
        assertEquals("(blank)", SenderMask.mask(null))
        assertEquals("(blank)", SenderMask.mask(""))
        assertEquals("(blank)", SenderMask.mask("   "))
    }

    @Test
    fun neverReturnsFullMsisdn() {
        val full = "+15559876543"
        val masked = SenderMask.mask(full)
        assertFalse(masked.contains("15559876543"))
        assertFalse(masked.contains(full))
        assertTrue(masked.contains("***"))
        assertTrue(SenderMask.isPhoneLike(full))
        assertFalse(SenderMask.isPhoneLike("Google"))
        assertFalse(SenderMask.isPhoneLike("Bank1234567"))
    }
}
