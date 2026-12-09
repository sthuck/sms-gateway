package com.sthuck.smsgateway.sms

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony
import com.sthuck.smsgateway.data.local.IncomingSmsEnqueuer
import com.sthuck.smsgateway.logging.SenderMask
import com.sthuck.smsgateway.logging.SmsGwLog
import com.sthuck.smsgateway.logging.SmsGwTags
import dagger.hilt.android.AndroidEntryPoint
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import java.util.UUID
import javax.inject.Inject

/**
 * Receives incoming SMS, reassembles multipart PDUs, and enqueues them locally.
 * No networking is done here.
 */
@AndroidEntryPoint
class SmsReceiver : BroadcastReceiver() {

    @Inject
    lateinit var enqueuer: IncomingSmsEnqueuer

    @Inject
    lateinit var simSlotResolver: SimSlotResolver

    @Inject
    lateinit var permissionStore: SmsPermissionStore

    override fun onReceive(context: Context, intent: Intent) {
        try {
            val action = intent.action ?: "(null)"
            // Telephony.Sms.Intents.EXTRA_FORMAT == "format" (3gpp / 3gpp2).
            val format = intent.getStringExtra("format") ?: "(unknown)"
            @Suppress("DEPRECATION")
            val rawPduCount = (intent.extras?.get("pdus") as? Array<*>)?.size
            val simSlot = simSlotResolver.resolve(intent)
            val subscriptionExtra = if (intent.hasExtra("subscription")) {
                intent.getIntExtra("subscription", -1).toString()
            } else {
                "n/a"
            }

            SmsGwLog.i(
                SmsGwTags.RECEIVER,
                "onReceive action=$action format=$format rawPduCount=${rawPduCount ?: "n/a"} " +
                    "simSlot=${simSlot ?: "null"} subscription=$subscriptionExtra",
            )

            if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) {
                SmsGwLog.d(SmsGwTags.RECEIVER, "Ignoring non-SMS_RECEIVED action")
                return
            }

            val missing = permissionStore.missingPermissions(context)
            if (missing.isNotEmpty()) {
                SmsGwLog.w(
                    SmsGwTags.RECEIVER,
                    "Dropping SMS_RECEIVED: missing permission(s)=${missing.joinToString(",")}",
                )
                return
            }

            val pdus = Telephony.Sms.Intents.getMessagesFromIntent(intent)
            if (pdus == null) {
                SmsGwLog.w(SmsGwTags.RECEIVER, "getMessagesFromIntent returned null")
                return
            }
            SmsGwLog.d(SmsGwTags.RECEIVER, "Parsed PDU count=${pdus.size}")

            val parts = pdus.map { message ->
                SmsPduPart(
                    originatingAddress = message.displayOriginatingAddress
                        ?: message.originatingAddress,
                    body = message.messageBody ?: message.displayMessageBody.orEmpty(),
                    timestampMillis = message.timestampMillis,
                )
            }
            if (parts.isEmpty()) {
                SmsGwLog.w(SmsGwTags.RECEIVER, "No PDU parts after parse")
                return
            }

            val pending = goAsync()
            scope.launch {
                try {
                    IncomingSmsMapper.reassemble(parts, simSlot).forEach { assembled ->
                        val corr = UUID.randomUUID().toString()
                        SmsGwLog.d(
                            SmsGwTags.RECEIVER,
                            "Enqueue assembled corr=$corr " +
                                "sender=${SenderMask.mask(assembled.sender)} " +
                                "bodyLen=${IncomingSmsMapper.unicodeLength(assembled.body)} " +
                                "simSlot=${assembled.simSlot}",
                        )
                        enqueuer.enqueue(assembled, corr = corr)
                    }
                } catch (e: Exception) {
                    SmsGwLog.e(
                        SmsGwTags.RECEIVER,
                        "Failed while reassembling/enqueueing SMS: ${e::class.java.simpleName}",
                        e,
                    )
                } finally {
                    pending.finish()
                }
            }
        } catch (e: Exception) {
            SmsGwLog.e(
                SmsGwTags.RECEIVER,
                "onReceive failed: ${e::class.java.simpleName}",
                e,
            )
        }
    }

    private companion object {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    }
}
