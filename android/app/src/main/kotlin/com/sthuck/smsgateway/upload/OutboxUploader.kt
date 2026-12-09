package com.sthuck.smsgateway.upload

import com.sthuck.smsgateway.data.local.QueuedMessageDao
import com.sthuck.smsgateway.data.local.QueuedMessageEntity
import com.sthuck.smsgateway.data.remote.DeviceApi
import com.sthuck.smsgateway.data.remote.dto.BatchItemStatus
import com.sthuck.smsgateway.data.remote.dto.DeviceStatusValue
import com.sthuck.smsgateway.data.remote.dto.Problem
import com.sthuck.smsgateway.data.remote.dto.ProblemCodes
import com.sthuck.smsgateway.logging.SmsGwLog
import com.sthuck.smsgateway.logging.SmsGwTags
import com.sthuck.smsgateway.pairing.DeviceRevocationHandler
import com.sthuck.smsgateway.pairing.PairingSession
import com.sthuck.smsgateway.pairing.PairingStateAccess
import com.sthuck.smsgateway.pairing.RePairReason
import com.sthuck.smsgateway.sms.IncomingSmsMapper
import kotlinx.serialization.json.Json
import retrofit2.HttpException
import java.io.IOException
import java.time.Instant
import java.time.format.DateTimeFormatter
import java.util.concurrent.ThreadLocalRandom
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.math.min
import kotlin.math.pow

/** Outcome of one uploader drain pass. */
sealed class UploadPassResult {
    data object NothingToDo : UploadPassResult()
    data object MorePending : UploadPassResult()
    data object Idle : UploadPassResult()
    data class RetryLater(val reason: String) : UploadPassResult()
    data class StopForRePair(val code: String) : UploadPassResult()
}

/**
 * Drains ready outbox rows via `POST /v1/messages:batch`.
 * Signing / clock-skew are handled by OkHttp interceptors.
 * Each cycle probes `GET /v1/devices/me` so a web-UI revoke is noticed
 * even when the outbox is empty (STH-18).
 *
 * Request-level parking is reserved for explicit non-retryable 4xx problem
 * codes (including `invalid_signature` — do not blind-retry; STH-67).
 * Missing/unparsable bodies and 5xx/408/429 never park. Revoke/unknown wipe
 * pairing; `invalid_signature` keeps credentials (STH-18 / STH-49).
 */
@Singleton
class OutboxUploader @Inject constructor(
    private val dao: QueuedMessageDao,
    private val deviceApi: DeviceApi,
    private val credentialStore: PairingStateAccess,
    private val pairingSession: PairingSession,
    private val revocationHandler: DeviceRevocationHandler,
    private val json: Json,
    private val housekeeping: OutboxHousekeeping,
) {
    suspend fun runOnce(nowEpochMs: Long = System.currentTimeMillis()): UploadPassResult {
        if (!credentialStore.current().isPaired) {
            SmsGwLog.d(SmsGwTags.UPLOAD, "runOnce: nothing to do (unpaired)")
            return UploadPassResult.NothingToDo
        }

        when (val probe = probeDeviceMe()) {
            is DeviceMeProbe.Revoked -> {
                revocationHandler.wipeAndPromptRePair(RePairReason.REVOKED)
                SmsGwLog.w(SmsGwTags.UPLOAD, "StopForRePair: devices/me status=revoked")
                return UploadPassResult.StopForRePair(ProblemCodes.DEVICE_REVOKED)
            }
            is DeviceMeProbe.StopForRePair -> {
                // Interceptor already wiped on device_revoked / device_unknown.
                pairingSession.notifyRePairRequired(
                    if (probe.code == ProblemCodes.DEVICE_REVOKED) {
                        RePairReason.REVOKED
                    } else {
                        RePairReason.UNKNOWN
                    },
                )
                SmsGwLog.w(SmsGwTags.UPLOAD, "StopForRePair: problem code=${probe.code}")
                return UploadPassResult.StopForRePair(probe.code)
            }
            is DeviceMeProbe.Ok -> {
                credentialStore.updateDeviceName(probe.name)
                credentialStore.recordTunnelAuthError(null)
            }
            DeviceMeProbe.Continue -> Unit
        }

        housekeeping.enforceLimits(nowEpochMs)

        val ready = dao.getReadyForUpload(nowEpochMs, UploadDefaults.MAX_BATCH_MESSAGES)
        if (ready.isEmpty()) {
            SmsGwLog.d(SmsGwTags.UPLOAD, "runOnce: idle (no ready rows)")
            return UploadPassResult.Idle
        }

        // Park oversized bodies locally (contract body_too_large) without a round-trip.
        val uploadable = mutableListOf<QueuedMessageEntity>()
        for (row in ready) {
            if (IncomingSmsMapper.unicodeLength(row.body) > UploadDefaults.MAX_BODY_CHARS) {
                val reason =
                    "body_too_large: body exceeds ${UploadDefaults.MAX_BODY_CHARS} Unicode characters"
                parkLogged(row, reason, nowEpochMs)
            } else {
                uploadable += row
            }
        }
        if (uploadable.isEmpty()) {
            return if (dao.getReadyForUpload(nowEpochMs, 1).isNotEmpty()) {
                UploadPassResult.MorePending
            } else {
                UploadPassResult.Idle
            }
        }

        val pack = BatchPacker.pack(uploadable, json)
        if (pack.singleItemExceedsLimit) {
            val row = pack.rows.single()
            parkLogged(
                row,
                "payload_too_large: single message JSON exceeds 1 MiB",
                nowEpochMs,
            )
            return UploadPassResult.MorePending
        }
        if (pack.rows.isEmpty()) return UploadPassResult.Idle

        val rowIds = rowIdsFor(pack.rows)
        SmsGwLog.i(
            SmsGwTags.UPLOAD,
            "Batch upload size=${pack.rows.size} rowIds=$rowIds",
        )
        return try {
            val response = deviceApi.ingestMessageBatch(pack.request)
            SmsGwLog.i(
                SmsGwTags.UPLOAD,
                "Batch HTTP 200 results=${response.results.size}",
            )
            val byId = response.results.associateBy { it.deviceMsgId }
            val toDelete = mutableListOf<String>()
            for (row in pack.rows) {
                val item = byId[row.deviceMsgId]
                when (item?.status) {
                    BatchItemStatus.Accepted, BatchItemStatus.Duplicate -> {
                        toDelete += row.deviceMsgId
                    }
                    BatchItemStatus.Rejected -> {
                        val detail = item.error?.let { "${it.code}: ${it.detail}" }
                            ?: "rejected"
                        parkLogged(row, detail, nowEpochMs)
                    }
                    null -> {
                        val delay = backoffMs(row.attemptCount)
                        val rowId = dao.sqliteRowId(row.deviceMsgId) ?: -1L
                        SmsGwLog.w(
                            SmsGwTags.UPLOAD,
                            "Missing result for rowId=$rowId; retry delayMs=$delay",
                        )
                        dao.markRetry(
                            deviceMsgIds = listOf(row.deviceMsgId),
                            nextAttemptAtEpochMs = nowEpochMs + delay,
                            error = "missing_result",
                        )
                    }
                }
            }
            if (toDelete.isNotEmpty()) {
                dao.deleteByIds(toDelete)
                credentialStore.recordSuccessfulSync(nowEpochMs)
                SmsGwLog.d(
                    SmsGwTags.UPLOAD,
                    "Deleted ${toDelete.size} accepted/duplicate row(s)",
                )
            } else {
                credentialStore.recordTunnelAuthError(null)
            }
            if (dao.getReadyForUpload(nowEpochMs, 1).isNotEmpty()) {
                UploadPassResult.MorePending
            } else {
                UploadPassResult.Idle
            }
        } catch (e: HttpException) {
            handleHttp(e, pack.rows, nowEpochMs)
        } catch (_: IOException) {
            scheduleRetry(pack.rows, nowEpochMs, "network_error")
            UploadPassResult.RetryLater("network_error")
        } catch (e: Exception) {
            val reason = e::class.java.simpleName
            scheduleRetry(pack.rows, nowEpochMs, reason)
            UploadPassResult.RetryLater(reason)
        }
    }

    private suspend fun probeDeviceMe(): DeviceMeProbe {
        return try {
            val me = deviceApi.getDeviceMe()
            if (me.status == DeviceStatusValue.Revoked) {
                DeviceMeProbe.Revoked
            } else {
                DeviceMeProbe.Ok(me.name)
            }
        } catch (e: HttpException) {
            val problem = parseProblem(e)
            if (isProxyAuthBlocked(e.code(), problem)) {
                credentialStore.recordTunnelAuthError("HTTP ${e.code()}")
                return DeviceMeProbe.Continue
            }
            when (problem?.code) {
                ProblemCodes.DEVICE_REVOKED, ProblemCodes.DEVICE_UNKNOWN ->
                    DeviceMeProbe.StopForRePair(problem.code)
                // Transient / signature issues: continue; batch path will retry.
                else -> DeviceMeProbe.Continue
            }
        } catch (_: IOException) {
            DeviceMeProbe.Continue
        } catch (_: Exception) {
            DeviceMeProbe.Continue
        }
    }

    private suspend fun handleHttp(
        e: HttpException,
        rows: List<QueuedMessageEntity>,
        nowEpochMs: Long,
    ): UploadPassResult {
        val problem = parseProblem(e)
        val code = problem?.code
        SmsGwLog.w(
            SmsGwTags.UPLOAD,
            "Batch HTTP ${e.code()} problemCode=${code ?: "(none)"} retryable=${problem?.retryable} rows=${rows.size}",
        )
        if (isProxyAuthBlocked(e.code(), problem)) {
            credentialStore.recordTunnelAuthError("HTTP ${e.code()}")
            val reason = code ?: "http_${e.code()}"
            val delay = retryAfterDelayMs(e, nowEpochMs)
                ?: backoffMs(rows.minOf { it.attemptCount })
            scheduleRetry(rows, nowEpochMs, reason, delayMs = delay)
            return UploadPassResult.RetryLater(reason)
        }
        when (code) {
            ProblemCodes.DEVICE_UNKNOWN,
            ProblemCodes.DEVICE_REVOKED,
            -> {
                // Interceptor clears credentials for these; leave outbox pending.
                pairingSession.notifyRePairRequired(
                    if (code == ProblemCodes.DEVICE_REVOKED) {
                        RePairReason.REVOKED
                    } else {
                        RePairReason.UNKNOWN
                    },
                )
                return UploadPassResult.StopForRePair(code)
            }
            ProblemCodes.INVALID_SIGNATURE -> {
                // Spec: do not blind-retry. Park for the status-screen
                // "Retry parked messages" path; keep pairing (STH-67).
                checkNotNull(problem)
                val detail = problem.detail ?: problem.title ?: "signature rejected"
                for (row in rows) {
                    parkLogged(row, "$code: $detail", nowEpochMs)
                }
                return UploadPassResult.MorePending
            }
            ProblemCodes.INVALID_TIMESTAMP, ProblemCodes.REPLAY_DETECTED -> {
                scheduleRetry(rows, nowEpochMs, code, delayMs = 0L)
                return UploadPassResult.RetryLater(code)
            }
            ProblemCodes.PAYLOAD_TOO_LARGE, ProblemCodes.BATCH_TOO_LARGE -> {
                if (rows.size == 1) {
                    parkLogged(
                        rows.single(),
                        "$code: cannot split further",
                        nowEpochMs,
                    )
                    return UploadPassResult.MorePending
                }
                val half = rows.size / 2
                val first = BatchPacker.pack(rows.take(half.coerceAtLeast(1)), json)
                SmsGwLog.i(
                    SmsGwTags.UPLOAD,
                    "Splitting oversized batch; retrying first half size=${first.rows.size}",
                )
                return tryUploadSubset(first.rows, nowEpochMs)
            }
            ProblemCodes.RATE_LIMITED -> {
                val delay = rateLimitedDelayMs(e, nowEpochMs)
                    ?: backoffMs(rows.first().attemptCount)
                scheduleRetry(rows, nowEpochMs, code, delayMs = delay)
                return UploadPassResult.RetryLater(code)
            }
            ProblemCodes.INTERNAL_ERROR, ProblemCodes.SERVICE_UNAVAILABLE -> {
                val delay = retryAfterDelayMs(e, nowEpochMs)
                    ?: backoffMs(rows.minOf { it.attemptCount })
                val reason = code!!
                scheduleRetry(rows, nowEpochMs, reason, delayMs = delay)
                return UploadPassResult.RetryLater(reason)
            }
            else -> {
                if (shouldRetryHttp(e.code(), problem)) {
                    val reason = code ?: "http_${e.code()}"
                    val delay = retryAfterDelayMs(e, nowEpochMs)
                        ?: backoffMs(rows.minOf { it.attemptCount })
                    scheduleRetry(rows, nowEpochMs, reason, delayMs = delay)
                    return UploadPassResult.RetryLater(reason)
                }
                // Explicit non-retryable 4xx problem+json only.
                val detail = problem?.detail ?: problem?.title ?: "http_${e.code()}"
                for (row in rows) {
                    parkLogged(
                        row,
                        "${code ?: "http_${e.code()}"}: $detail",
                        nowEpochMs,
                    )
                }
                return UploadPassResult.MorePending
            }
        }
    }

    private suspend fun tryUploadSubset(
        rows: List<QueuedMessageEntity>,
        nowEpochMs: Long,
    ): UploadPassResult {
        if (rows.isEmpty()) return UploadPassResult.Idle
        val pack = BatchPacker.pack(rows, json)
        return try {
            val response = deviceApi.ingestMessageBatch(pack.request)
            val byId = response.results.associateBy { it.deviceMsgId }
            val toDelete = mutableListOf<String>()
            for (row in pack.rows) {
                when (byId[row.deviceMsgId]?.status) {
                    BatchItemStatus.Accepted, BatchItemStatus.Duplicate -> toDelete += row.deviceMsgId
                    BatchItemStatus.Rejected -> {
                        val err = byId[row.deviceMsgId]?.error
                        parkLogged(
                            row,
                            err?.let { "${it.code}: ${it.detail}" } ?: "rejected",
                            nowEpochMs,
                        )
                    }
                    null -> scheduleRetry(listOf(row), nowEpochMs, "missing_result")
                }
            }
            if (toDelete.isNotEmpty()) {
                dao.deleteByIds(toDelete)
                credentialStore.recordSuccessfulSync(nowEpochMs)
            } else {
                credentialStore.recordTunnelAuthError(null)
            }
            UploadPassResult.MorePending
        } catch (e: HttpException) {
            handleHttp(e, pack.rows, nowEpochMs)
        } catch (_: IOException) {
            scheduleRetry(pack.rows, nowEpochMs, "network_error")
            UploadPassResult.RetryLater("network_error")
        } catch (e: Exception) {
            val reason = e::class.java.simpleName
            scheduleRetry(pack.rows, nowEpochMs, reason)
            UploadPassResult.RetryLater(reason)
        }
    }

    private suspend fun parkLogged(
        row: QueuedMessageEntity,
        reason: String,
        nowEpochMs: Long,
    ) {
        val rowId = dao.sqliteRowId(row.deviceMsgId) ?: -1L
        // Persist full reason for the status UI; log only the code / stable prefix.
        val logReason = reason.substringBefore(':').trim().ifEmpty { reason }
        SmsGwLog.w(SmsGwTags.UPLOAD, "Parked rowId=$rowId reason=$logReason")
        dao.park(row.deviceMsgId, reason, nowEpochMs)
    }

    private suspend fun scheduleRetry(
        rows: List<QueuedMessageEntity>,
        nowEpochMs: Long,
        error: String?,
        delayMs: Long? = null,
    ) {
        if (rows.isEmpty()) return
        val delay = delayMs ?: backoffMs(rows.minOf { it.attemptCount })
        val rowIds = rowIdsFor(rows)
        SmsGwLog.i(
            SmsGwTags.UPLOAD,
            "Retry/backoff rows=${rows.size} delayMs=$delay reason=${error ?: "(none)"} " +
                "rowIds=$rowIds",
        )
        dao.markRetry(
            deviceMsgIds = rows.map { it.deviceMsgId },
            nextAttemptAtEpochMs = nowEpochMs + delay,
            error = error,
        )
    }

    private suspend fun rowIdsFor(rows: List<QueuedMessageEntity>): List<Long> =
        rows.map { dao.sqliteRowId(it.deviceMsgId) ?: -1L }

    private fun parseProblem(e: HttpException): Problem? {
        val body = e.response()?.errorBody()?.string() ?: return null
        return runCatching { json.decodeFromString(Problem.serializer(), body) }.getOrNull()
    }

    private sealed class DeviceMeProbe {
        data object Revoked : DeviceMeProbe()
        data class Ok(val name: String) : DeviceMeProbe()
        data class StopForRePair(val code: String) : DeviceMeProbe()
        data object Continue : DeviceMeProbe()
    }

    companion object {
        /** Codes that permanently fail the whole request (park). */
        private val NON_RETRYABLE_REQUEST_CODES = setOf(
            ProblemCodes.INVALID_REQUEST,
            ProblemCodes.CONTENT_HASH_MISMATCH,
            ProblemCodes.BODY_TOO_LARGE,
        )

        fun isProxyAuthBlocked(httpCode: Int, problem: Problem?): Boolean =
            httpCode in 300..399 || ((httpCode == 401 || httpCode == 403) && problem == null)

        /**
         * Retry when: proxy/tunnel auth block (3xx or non-problem 401/403),
         * 5xx / 408 / 429, missing/unparsable problem body, or
         * problem.retryable == true. Park only for an explicit non-retryable
         * 4xx problem code.
         */
        fun shouldRetryHttp(httpCode: Int, problem: Problem?): Boolean {
            if (isProxyAuthBlocked(httpCode, problem)) return true
            if (httpCode in 500..599 || httpCode == 408 || httpCode == 429) return true
            if (problem == null) return true
            if (problem.retryable) return true
            if (problem.code in NON_RETRYABLE_REQUEST_CODES) return false
            // Unknown non-retryable 4xx with a parsed problem → park.
            return httpCode !in 400..499
        }

        /**
         * Parses `Retry-After` as delta-seconds or HTTP-date (RFC 9110).
         * Returns delay from [nowEpochMs]; null when the header is absent/unparsable.
         */
        fun retryAfterDelayMs(
            e: HttpException,
            nowEpochMs: Long = System.currentTimeMillis(),
        ): Long? {
            val raw = e.response()?.headers()?.get("Retry-After")?.trim().orEmpty()
            return parseRetryAfterRaw(raw, nowEpochMs)
        }

        /**
         * `RateLimit-Reset` is delta-seconds until the window resets
         * (`device-api.yaml` / `semantics.md`). Not an absolute epoch.
         */
        fun rateLimitResetDelayMs(e: HttpException): Long? {
            val raw = e.response()?.headers()?.get("RateLimit-Reset")?.trim().orEmpty()
            return parseRateLimitResetRaw(raw)
        }

        /**
         * 429 delay order (STH-67 / semantics): `Retry-After`, then
         * `RateLimit-Reset`, else null so the caller uses exponential backoff.
         */
        fun rateLimitedDelayMs(
            e: HttpException,
            nowEpochMs: Long = System.currentTimeMillis(),
        ): Long? = retryAfterDelayMs(e, nowEpochMs) ?: rateLimitResetDelayMs(e)

        fun parseRetryAfterRaw(raw: String, nowEpochMs: Long): Long? {
            if (raw.isEmpty()) return null
            raw.toLongOrNull()?.let { return it.coerceAtLeast(0L) * 1000L }
            return runCatching {
                val instant = Instant.from(DateTimeFormatter.RFC_1123_DATE_TIME.parse(raw))
                (instant.toEpochMilli() - nowEpochMs).coerceAtLeast(0L)
            }.getOrNull()
        }

        fun parseRateLimitResetRaw(raw: String): Long? {
            if (raw.isEmpty()) return null
            val seconds = raw.toLongOrNull() ?: return null
            return seconds.coerceAtLeast(0L) * 1000L
        }

        /** Full-jitter exponential backoff from 15s, capped at 15m (contract). */
        fun backoffMs(attemptCount: Int): Long {
            val exp = min(attemptCount, 6)
            val base = (15_000.0 * 2.0.pow(exp.toDouble())).toLong()
            val capped = min(base, UploadDefaults.MAX_RETRY_DELAY_MS)
            if (capped <= 0L) return 0L
            return ThreadLocalRandom.current().nextLong(capped + 1)
        }
    }
}
