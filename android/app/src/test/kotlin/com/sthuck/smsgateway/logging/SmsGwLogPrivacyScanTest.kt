package com.sthuck.smsgateway.logging

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Static privacy guard for STH-117: main sources must not call android.util.Log
 * outside [SmsGwLog], and each SmsGwLog call's full argument span (balanced
 * parentheses, including multi-line) must not interpolate bodies, unmasked
 * senders, device_msg_id / contentKey, or exception messages.
 */
class SmsGwLogPrivacyScanTest {

    @Test
    fun noRawAndroidUtilLogOutsideWrapper() {
        val offenders = mutableListOf<String>()
        for (file in mainKotlinFiles()) {
            file.readLines().forEachIndexed { index, line ->
                val trimmed = line.trim()
                if (trimmed.startsWith("//") || trimmed.startsWith("*")) return@forEachIndexed
                if (
                    "android.util.Log" in line ||
                    Regex("""\bLog\.(d|i|w|e|v|wtf)\s*\(""").containsMatchIn(line) ||
                    Regex("""\bprintln\s*\(""").containsMatchIn(line)
                ) {
                    if (file.name != "SmsGwLog.kt") {
                        offenders += "${rel(file)}:${index + 1}: $trimmed"
                    }
                }
            }
        }
        assertTrue(
            "Raw android.util.Log / println outside SmsGwLog.kt:\n${offenders.joinToString("\n")}",
            offenders.isEmpty(),
        )
    }

    @Test
    fun smsGwLogCallsDoNotInterpolateBodyOrUnmaskedSender() {
        val offenders = mutableListOf<String>()
        for (file in mainKotlinFiles()) {
            val source = file.readText()
            for (call in extractSmsGwLogCalls(source)) {
                offenders += scanCall(call, locPrefix = rel(file))
            }
        }
        assertTrue(
            "Privacy-unsafe SmsGwLog call sites:\n${offenders.joinToString("\n")}",
            offenders.isEmpty(),
        )
    }

    @Test
    fun scannerFlagsDeliberatelyBadFixture() {
        val findings = scanCall(BAD_FIXTURE, locPrefix = "fixture")
        assertTrue(
            "Expected BAD_FIXTURE to be flagged; got: $findings",
            findings.isNotEmpty(),
        )
        assertTrue(findings.any { "deviceMsgId" in it || "device_msg_id" in it })
        assertTrue(findings.any { "contentKey" in it })
        assertTrue(findings.any { "e.message" in it || "exception message" in it.lowercase() })
        assertTrue(findings.any { "body" in it.lowercase() || "\$body" in it || "\${row}" in it })
        assertFalse(
            "Clean multi-line call must not be flagged",
            scanCall(CLEAN_MULTILINE_FIXTURE, locPrefix = "clean").isNotEmpty(),
        )
    }

    private fun scanCall(call: String, locPrefix: String): List<String> {
        val offenders = mutableListOf<String>()
        val loc = "$locPrefix:${call.lineNumberHint()}"

        if (BARE_BODY_DOLLAR.containsMatchIn(call)) {
            offenders += "$loc: bare \$body interpolated"
        }
        if (BODY_TEMPLATE.containsMatchIn(call) && !call.contains("unicodeLength(")) {
            offenders += "$loc: body interpolated without unicodeLength()"
        }
        if (ENTITY_TEMPLATE.containsMatchIn(call)) {
            offenders += "$loc: entity/row interpolated (may embed body)"
        }
        if (ADDRESS_TEMPLATE.containsMatchIn(call) || BARE_ORIGINATING in call) {
            offenders += "$loc: originatingAddress logged (must mask via SenderMask)"
        }
        if (SENDER_TEMPLATE.containsMatchIn(call) && !call.contains("SenderMask.mask(")) {
            offenders += "$loc: sender interpolated without SenderMask.mask()"
        }
        if (EXCEPTION_MESSAGE.containsMatchIn(call) || EXCEPTION_TO_STRING.containsMatchIn(call)) {
            offenders += "$loc: exception message / toString() logged (use simpleName + status/code)"
        }
        for (forbidden in FORBIDDEN_TOKENS) {
            if (forbidden in call) {
                offenders += "$loc: forbidden token '$forbidden' in SmsGwLog call"
            }
        }
        return offenders
    }

    private fun String.lineNumberHint(): String =
        takeWhile { it != '\n' }.take(48).replace(Regex("""\s+"""), " ")

    private fun mainKotlinFiles(): List<File> {
        val roots = listOf(
            File("src/main/kotlin"),
            File("app/src/main/kotlin"),
            File("../app/src/main/kotlin"),
        )
        val root = roots.firstOrNull { it.isDirectory }
            ?: error("Could not locate app/src/main/kotlin from ${File(".").absolutePath}")
        return root.walkTopDown().filter { it.isFile && it.extension == "kt" }.toList()
    }

    private fun rel(file: File): String =
        file.path.substringAfter("src/main/kotlin/")

    companion object {
        private val BARE_BODY_DOLLAR = Regex("""(?<!\{)\${'$'}body\b""")
        private val BODY_TEMPLATE = Regex("""\${'$'}\{[^}]*\b(body|messageBody)\b[^}]*\}""")
        // Bare entity interpolation (`${row}`) dumps toString (includes body).
        // Property access like `${assembled.simSlot}` is fine.
        private val ENTITY_TEMPLATE =
            Regex("""\${'$'}\{(row|message|assembled|entity|part|sms)\}""")
        private val ADDRESS_TEMPLATE =
            Regex("""\${'$'}\{[^}]*\.(originatingAddress|displayOriginatingAddress)\b""")
        private val SENDER_TEMPLATE = Regex("""\${'$'}\{[^}]*\.sender\b""")
        private val EXCEPTION_MESSAGE = Regex("""\be\.message\b|\bthrowable\.message\b""")
        private val EXCEPTION_TO_STRING = Regex("""\be\.toString\s*\(|\bthrowable\.toString\s*\(""")
        private const val BARE_ORIGINATING = "originatingAddress"

        val FORBIDDEN_TOKENS = listOf(
            "deviceMsgId",
            "device_msg_id",
            "contentKey",
            "accessHeaders",
            "CF-Access-Client",
            "publicKey",
            "public_key",
            "X-Signature",
            "X-Content-SHA256",
            "pairingCode",
            "keystore",
            "SecretBox",
        )

        /**
         * Deliberate multi-line bad sample: must be flagged by [scanCall].
         * Not compiled — string fixture only.
         */
        const val BAD_FIXTURE = """
            SmsGwLog.i(
                SmsGwTags.QUEUE,
                "leak deviceMsgId=${'$'}{row.deviceMsgId} contentKey=${'$'}{assembled.contentKey} " +
                    "body=${'$'}body row=${'$'}{row} addr=${'$'}{part.originatingAddress} " +
                    "err=${'$'}{e.message}",
            )
        """

        const val CLEAN_MULTILINE_FIXTURE = """
            SmsGwLog.i(
                SmsGwTags.QUEUE,
                "Insert OK rowId=${'$'}rowId corr=${'$'}corr " +
                    "sender=${'$'}{SenderMask.mask(message.sender)} " +
                    "bodyLen=${'$'}{IncomingSmsMapper.unicodeLength(message.body)}",
            )
        """

        /**
         * Extract each `SmsGwLog.` call through its balanced closing `)`,
         * respecting string literals (including Kotlin `"""` raw strings).
         */
        fun extractSmsGwLogCalls(source: String): List<String> {
            val results = mutableListOf<String>()
            var i = 0
            while (i < source.length) {
                val start = source.indexOf("SmsGwLog.", i)
                if (start < 0) break
                val open = source.indexOf('(', start)
                if (open < 0) break
                val end = findBalancedClose(source, open) ?: break
                results += source.substring(start, end + 1)
                i = end + 1
            }
            return results
        }

        private fun findBalancedClose(source: String, openParenIndex: Int): Int? {
            var depth = 0
            var j = openParenIndex
            var inString = false
            var stringDelim = '"'
            var rawTriple = false
            var escaped = false
            while (j < source.length) {
                val c = source[j]
                if (inString) {
                    if (rawTriple) {
                        if (c == '"' &&
                            j + 2 < source.length &&
                            source[j + 1] == '"' &&
                            source[j + 2] == '"'
                        ) {
                            inString = false
                            rawTriple = false
                            j += 2
                        }
                    } else if (escaped) {
                        escaped = false
                    } else if (c == '\\') {
                        escaped = true
                    } else if (c == stringDelim) {
                        inString = false
                    }
                } else {
                    when {
                        c == '"' &&
                            j + 2 < source.length &&
                            source[j + 1] == '"' &&
                            source[j + 2] == '"' -> {
                            inString = true
                            rawTriple = true
                            stringDelim = '"'
                            j += 2
                        }
                        c == '"' || c == '\'' -> {
                            inString = true
                            rawTriple = false
                            stringDelim = c
                        }
                        c == '(' -> depth++
                        c == ')' -> {
                            depth--
                            if (depth == 0) return j
                        }
                    }
                }
                j++
            }
            return null
        }
    }
}
