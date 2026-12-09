package com.sthuck.smsgateway.logging

/**
 * Privacy-safe sender rendering for logs (STH-117).
 *
 * Rules (applied consistently everywhere):
 * - **Phone-like** (optional `+`, then mostly digits with spaces/`-`/`()`/`./`):
 *   last 4 digits only, prefixed with `***` (e.g. `+15551234567` → `***4567`).
 * - **Alphanumeric / short-code that is not phone-like**: logged as-is
 *   (e.g. `VERIFY`, `AX-OTP`).
 * - Blank / null → `(blank)`.
 *
 * Never returns the full MSISDN for phone-like inputs.
 */
object SenderMask {
    private val PHONE_CHARS = Regex("""^[\d\s\-()./+]+$""")
    private val DIGITS = Regex("""\d""")

    fun mask(sender: String?): String {
        if (sender.isNullOrBlank()) return "(blank)"
        val trimmed = sender.trim()
        return if (isPhoneLike(trimmed)) {
            val digits = trimmed.filter { it.isDigit() }
            val tail = if (digits.length <= 4) digits else digits.takeLast(4)
            "***$tail"
        } else {
            trimmed
        }
    }

    /**
     * Phone-like: optional leading `+`, only phone punctuation/digits remaining,
     * and at least 7 digits (avoids treating tiny numeric short codes as MSISDNs).
     */
    fun isPhoneLike(sender: String): Boolean {
        val t = sender.trim()
        if (t.isEmpty() || !PHONE_CHARS.matches(t)) return false
        val digitCount = DIGITS.findAll(t).count()
        return digitCount >= 7
    }
}
