package com.sthuck.smsgateway.logging

/**
 * Privacy-safe sender rendering for logs (STH-117).
 *
 * Rules:
 * - Every contiguous run of **5 or more Unicode digits** (`\p{Nd}`) is replaced
 *   with `***` + that run's last 4 digits
 *   (e.g. `+15551234567` → `+***4567`, `Bank1234567` → `Bank***4567`,
 *   `5551234567@txt.att.net` → `***4567@txt.att.net`).
 * - Runs of 4 or fewer digits stay as-is (short codes).
 * - Formatted phone-like strings whose digits are split by punctuation
 *   (e.g. `+1 (555) 123-4567`) still expose ≥5 digits overall → whole value
 *   collapses to `***` + last 4 digits of all digits present.
 * - Blank / null → `(blank)`.
 *
 * Never returns a full phone-number digit sequence of length ≥ 5.
 */
object SenderMask {
    private val DIGIT_RUN_5_PLUS = Regex("""\p{Nd}{5,}""")
    private val PHONE_LIKE = Regex("""^[\p{Nd}\s+\-().]+$""")

    fun mask(sender: String?): String {
        if (sender.isNullOrBlank()) return "(blank)"
        val trimmed = sender.trim()
        val runMasked = DIGIT_RUN_5_PLUS.replace(trimmed) { match ->
            "***${match.value.takeLast(4)}"
        }
        val allDigits = extractDigits(runMasked)
        if (allDigits.length >= 5 && isPhoneLike(runMasked)) {
            return "***${allDigits.takeLast(4)}"
        }
        return runMasked
    }

    /** True when [value] contains only phone punctuation and digits (after run masking). */
    fun isPhoneLike(value: String): Boolean {
        if (value.isBlank()) return false
        // Allow `*` from prior run masking so formatted phones still classify.
        val normalized = value.replace("*", "")
        if (normalized.isBlank()) return false
        return PHONE_LIKE.matches(normalized)
    }

    private fun extractDigits(value: String): String = buildString {
        for (ch in value) {
            if (Character.getType(ch) == Character.DECIMAL_DIGIT_NUMBER.toInt()) {
                append(ch)
            }
        }
    }
}
