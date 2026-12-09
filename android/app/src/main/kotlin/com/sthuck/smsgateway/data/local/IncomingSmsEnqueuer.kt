package com.sthuck.smsgateway.data.local

import com.sthuck.smsgateway.logging.SenderMask
import com.sthuck.smsgateway.logging.SmsGwLog
import com.sthuck.smsgateway.logging.SmsGwTags
import com.sthuck.smsgateway.sms.AssembledSms
import com.sthuck.smsgateway.sms.IncomingSmsMapper
import com.sthuck.smsgateway.upload.OutboxHousekeeping
import com.sthuck.smsgateway.upload.UploadWorkScheduler
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.util.UUID
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Inserts an assembled inbound SMS into the local outbox and schedules
 * the WorkManager uploader. Duplicate [QueuedMessageEntity.deviceMsgId]
 * values are a no-op (idempotent retries). Ordinals come from a persistent
 * content-key counter so uploads that delete rows do not reset the sequence.
 *
 * Log correlation uses a per-attempt [corr] UUID before insert and the Room
 * SQLite `rowid` afterward — never `device_msg_id` / `contentKey` (STH-117).
 */
@Singleton
class IncomingSmsEnqueuer @Inject constructor(
    private val dao: QueuedMessageDao,
    private val uploadScheduler: UploadWorkScheduler,
    private val housekeeping: OutboxHousekeeping,
) {
    private val mutex = Mutex()

    /**
     * @param corr opaque per-message correlation id for logcat (defaults to a new UUID).
     * @return the persisted `device_msg_id` (for callers that need it; not for logs).
     */
    suspend fun enqueue(
        message: AssembledSms,
        nowEpochMs: Long = System.currentTimeMillis(),
        corr: String = UUID.randomUUID().toString(),
    ): String =
        mutex.withLock {
            housekeeping.enforceLimits(nowEpochMs)
            val ordinal = dao.allocateOrdinal(message.contentKey)
            val deviceMsgId = IncomingSmsMapper.deviceMsgId(message.contentKey, ordinal)
            val senderMasked = SenderMask.mask(message.sender)
            val bodyLen = IncomingSmsMapper.unicodeLength(message.body)
            try {
                SmsGwLog.d(
                    SmsGwTags.QUEUE,
                    "Inserting corr=$corr sender=$senderMasked bodyLen=$bodyLen ordinal=$ordinal",
                )
                val rowId = dao.insert(
                    QueuedMessageEntity(
                        deviceMsgId = deviceMsgId,
                        contentKey = message.contentKey,
                        sender = message.sender,
                        body = message.body,
                        receivedAt = message.receivedAt,
                        direction = message.direction,
                        simSlot = message.simSlot,
                        createdAtEpochMs = nowEpochMs,
                    ),
                )
                if (rowId == -1L) {
                    val existingRowId = dao.sqliteRowId(deviceMsgId)
                    SmsGwLog.i(
                        SmsGwTags.QUEUE,
                        "Insert IGNORE corr=$corr rowId=${existingRowId ?: "n/a"} " +
                            "sender=$senderMasked bodyLen=$bodyLen",
                    )
                } else {
                    SmsGwLog.i(
                        SmsGwTags.QUEUE,
                        "Insert OK rowId=$rowId corr=$corr ordinal=$ordinal " +
                            "sender=$senderMasked bodyLen=$bodyLen",
                    )
                }
            } catch (e: Exception) {
                SmsGwLog.e(
                    SmsGwTags.QUEUE,
                    "Insert failed corr=$corr: ${e::class.java.simpleName}",
                    e,
                )
                throw e
            }
            // Delay 0 → REPLACE so this SMS is not queued behind a backoff delay.
            uploadScheduler.enqueueUpload()
            deviceMsgId
        }
}
