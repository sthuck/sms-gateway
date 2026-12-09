package com.sthuck.smsgateway.logging

import android.util.Log
import com.sthuck.smsgateway.BuildConfig

/**
 * Single logging entry point for the capture/upload pipeline (STH-117).
 *
 * Call sites must pass only privacy-safe strings: body **length**, [SenderMask]
 * output, Room `rowId` / pre-insert `corr` UUID, HTTP status/codes, counts.
 * Never pass message bodies, full phone numbers, `device_msg_id`, `contentKey`,
 * credentials, signatures, access headers, exception messages, or wire bodies.
 *
 * DEBUG/VERBOSE are gated by [debugEnabled] (defaults to [BuildConfig.DEBUG]).
 * INFO/WARN/ERROR stay on in release (body-free).
 *
 * [sink] is replaceable for tests; the default Android Log sink swallows the
 * JVM unit-test stub's "not mocked" [RuntimeException].
 */
object SmsGwLog {
    fun interface Sink {
        fun log(priority: Int, tag: String, message: String, throwable: Throwable?)
    }

    @Volatile
    var sink: Sink = Sink(::androidLog)

    /** When false, [d] / [v] are no-ops. Defaults to [BuildConfig.DEBUG]. */
    @Volatile
    var debugEnabled: Boolean = BuildConfig.DEBUG

    fun v(tag: String, message: String) {
        if (!debugEnabled) return
        sink.log(Log.VERBOSE, tag, message, null)
    }

    fun d(tag: String, message: String) {
        if (!debugEnabled) return
        sink.log(Log.DEBUG, tag, message, null)
    }

    fun i(tag: String, message: String) {
        sink.log(Log.INFO, tag, message, null)
    }

    fun w(tag: String, message: String, throwable: Throwable? = null) {
        sink.log(Log.WARN, tag, message, throwable)
    }

    fun e(tag: String, message: String, throwable: Throwable? = null) {
        sink.log(Log.ERROR, tag, message, throwable)
    }

    private fun androidLog(
        priority: Int,
        tag: String,
        message: String,
        throwable: Throwable?,
    ) {
        try {
            when (priority) {
                Log.VERBOSE -> if (throwable != null) Log.v(tag, message, throwable) else Log.v(tag, message)
                Log.DEBUG -> if (throwable != null) Log.d(tag, message, throwable) else Log.d(tag, message)
                Log.INFO -> if (throwable != null) Log.i(tag, message, throwable) else Log.i(tag, message)
                Log.WARN -> if (throwable != null) Log.w(tag, message, throwable) else Log.w(tag, message)
                Log.ERROR -> if (throwable != null) Log.e(tag, message, throwable) else Log.e(tag, message)
                else -> if (throwable != null) {
                    Log.println(priority, tag, message + "\n" + Log.getStackTraceString(throwable))
                } else {
                    Log.println(priority, tag, message)
                }
            }
        } catch (_: RuntimeException) {
            // android.jar unit-test stubs throw "Method X in android.util.Log not mocked".
        }
    }
}
