package com.sthuck.smsgateway.logging

import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Static privacy guard for STH-117: main sources must not call android.util.Log
 * outside [SmsGwLog], and SmsGwLog call sites must not interpolate message bodies
 * or unmasked senders / originating addresses.
 */
class SmsGwLogPrivacyScanTest {

    @Test
    fun noRawAndroidUtilLogOutsideWrapper() {
        val offenders = mutableListOf<String>()
        for (file in mainKotlinFiles()) {
            file.readLines().forEachIndexed { index, line ->
                val trimmed = line.trim()
                if (trimmed.startsWith("//") || trimmed.startsWith("*")) return@forEachIndexed
                if ("android.util.Log" in line || Regex("""\bLog\.[diwev]\s*\(""").containsMatchIn(line)) {
                    if (file.name != "SmsGwLog.kt") {
                        offenders += "${rel(file)}:${index + 1}: $trimmed"
                    }
                }
            }
        }
        assertTrue(
            "Raw android.util.Log outside SmsGwLog.kt:\n${offenders.joinToString("\n")}",
            offenders.isEmpty(),
        )
    }

    @Test
    fun smsGwLogCallsDoNotInterpolateBodyOrUnmaskedSender() {
        val offenders = mutableListOf<String>()
        val bodyInterp = Regex("""\$\{[^}]*\.(body|messageBody)\b""")
        val addressInterp = Regex("""\$\{[^}]*\.(originatingAddress|displayOriginatingAddress)\b""")
        val senderInterp = Regex("""\$\{[^}]*\.sender\b""")

        for (file in mainKotlinFiles()) {
            // Allow multi-line SmsGwLog by scanning a sliding window of lines that
            // start with SmsGwLog. and continue while the previous line ends with +
            val lines = file.readLines()
            var i = 0
            while (i < lines.size) {
                val start = lines[i]
                if (!start.contains("SmsGwLog.")) {
                    i++
                    continue
                }
                val block = StringBuilder(start)
                var j = i
                while (j + 1 < lines.size && lines[j].trimEnd().endsWith("+")) {
                    j++
                    block.append('\n').append(lines[j])
                }
                val text = block.toString()
                val loc = "${rel(file)}:${i + 1}"

                if (bodyInterp.containsMatchIn(text) && !text.contains("unicodeLength(")) {
                    offenders += "$loc: body interpolated without unicodeLength()"
                }
                if (addressInterp.containsMatchIn(text)) {
                    offenders += "$loc: originatingAddress logged (must mask via SenderMask)"
                }
                if (senderInterp.containsMatchIn(text) && !text.contains("SenderMask.mask(")) {
                    offenders += "$loc: sender interpolated without SenderMask.mask()"
                }
                // Credentials / CF Access / signatures must never appear in log calls.
                for (forbidden in FORBIDDEN_TOKENS) {
                    if (forbidden in text) {
                        offenders += "$loc: forbidden token '$forbidden' in SmsGwLog call"
                    }
                }
                i = j + 1
            }
        }
        assertTrue(
            "Privacy-unsafe SmsGwLog call sites:\n${offenders.joinToString("\n")}",
            offenders.isEmpty(),
        )
    }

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

    private companion object {
        val FORBIDDEN_TOKENS = listOf(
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
    }
}
