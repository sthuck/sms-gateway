package com.sthuck.smsgateway.logging

/**
 * Consistent logcat tag prefix for the SMS capture → upload path (STH-117).
 *
 * Filter with: `adb logcat -s 'SmsGw/Receiver' 'SmsGw/Mapper' …`
 * or `adb logcat | grep SmsGw/`.
 */
object SmsGwTags {
    const val PREFIX = "SmsGw/"
    const val RECEIVER = PREFIX + "Receiver"
    const val MAPPER = PREFIX + "Mapper"
    const val QUEUE = PREFIX + "Queue"
    const val WORK = PREFIX + "Work"
    const val UPLOAD = PREFIX + "Upload"
    const val APP = PREFIX + "App"
    const val KEEPALIVE = PREFIX + "Keepalive"
}
