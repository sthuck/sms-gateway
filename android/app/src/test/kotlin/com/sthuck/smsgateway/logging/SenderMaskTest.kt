package com.sthuck.smsgateway.logging

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SenderMaskTest {

    @Test
    fun masksE164ToLastFourDigits() {
        assertEquals("***4567", SenderMask.mask("+15551234567"))
        assertEquals("***4567", SenderMask.mask("15551234567"))
        assertEquals("***4567", SenderMask.mask("+1 (555) 123-4567"))
    }

    @Test
    fun shortDigitRunsStillMaskedWhenPhoneLike() {
        // 7+ digits → phone-like
        assertEquals("***4567", SenderMask.mask("5554567"))
    }

    @Test
    fun alphanumericShortCodesPassThrough() {
        assertEquals("VERIFY", SenderMask.mask("VERIFY"))
        assertEquals("AX-OTP", SenderMask.mask("AX-OTP"))
        assertEquals("12345", SenderMask.mask("12345")) // <7 digits, not phone-like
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
        assertTrue(masked.startsWith("***"))
        assertTrue(SenderMask.isPhoneLike(full))
        assertFalse(SenderMask.isPhoneLike("Google"))
    }
}
