# SMS Gateway — Android

Kotlin / Jetpack Compose app that reads incoming SMS and will forward it to the
SMS Gateway backend. This tree includes the STH-7 skeleton and the STH-10 SMS
permission flow, incoming receiver, and local outbox.

The Gradle project root is this `android/` directory, so it can sit in the
`sms-gateway` monorepo with path-filtered CI.

## Prerequisites

- JDK 17
- Android SDK with platform 37.2 and Build-Tools 36.0.0 (AGP 9.5 + current Compose BOM need API 37; platform 35 is enough only if you pin an older BOM)
- Point `android/local.properties` at your SDK, or set `ANDROID_HOME`
- An Android emulator (API 26+). Physical devices are not required for this
  skeleton.

```bash
cd android
./gradlew assembleDevDebug lintDevDebug testDevDebugUnitTest
```

The dev debug APK is written to:

`app/build/outputs/apk/dev/debug/app-dev-debug.apk`

Install on an emulator:

```bash
./gradlew installDevDebug
```

## Flavours

| Flavour | `applicationId` | Default `BuildConfig.BACKEND_URL` |
| --- | --- | --- |
| `dev` (default) | `com.sthuck.smsgateway.dev` | `http://10.0.2.2:4010` |
| `prod` | `com.sthuck.smsgateway` | `https://sms.example.com` (HTTPS only) |

Override a URL at build time without editing source:

```bash
./gradlew assembleDevDebug -PdevBackendUrl=http://10.0.2.2:4010
./gradlew assembleProdRelease -PprodBackendUrl=https://sms.example.com
```

`dev` ships a network security config that allows cleartext HTTP only to
`10.0.2.2`, `localhost`, and `127.0.0.1`. `prod` explicitly forbids
cleartext.

## Architecture

Single-activity Compose app (`MainActivity`). Unpaired devices land on the
pairing screen (QR via CameraX + ML Kit, manual short code, or
`smsgw://pair?code=…&server=…` deep link). After pairing, the status screen
shows SMS permission state, queue depth, and an unpair action. Hilt wires the
graph. OkHttp rewrites the backend base URL from stored credentials (flavour
default until a QR/`server` override) and signs every device request per
STH-5. Incoming SMS is written to a Room outbox; WorkManager drains it to
`POST /v1/messages:batch` (STH-13) with network constraints, exponential
backoff, per-item park on non-retryable errors, and stop-on-revoke.

Package: `com.sthuck.smsgateway`

- `pairing` — URI parse, DataStore credentials, pair/unpair repository
- `crypto` — Android Keystore ES256 (P-256) key, canonical string, clock skew
- `sms` — permission state, `SmsReceiver`, PDU reassembly, `device_msg_id` mapping
- `data/remote` — `DeviceApi`, signing interceptor, backend URL interceptor
- `data/local` — Room outbox (`queued_messages`) and enqueue helper.
  Schema JSON is exported to `app/schemas/` (committed). Release builds
  never use destructive migration; bump `AppDatabase` version only with
  an explicit Migration / AutoMigration and a `MigrationTestHelper` case.
- `upload` — WorkManager unique work, batch packer (≤100 msgs / ≤1 MiB),
  outbox uploader (retry / park / re-pair). Defaults live in
  `UploadDefaults` (15s exponential backoff, 15m cap).
- `keepalive` — `specialUse` foreground service, battery-exemption + OEM
  setup checklist, optional signed heartbeat behind
  `BuildConfig.HEARTBEAT_ENABLED` (default false). See
  `docs/android-keepalive.md`.
- `di` — Hilt modules for network and database
- `ui` — pairing screen, status screen, permission rationale, and theme

Signing matches `docs/contracts/device-signing.md` and is unit-tested against
`docs/contracts/examples/test-vector.json` (including `devHostVector`).
Keystore generation is covered by an instrumented test. Outbox encryption
at rest (SQLCipher) is deferred; the queue stores plaintext bodies today.

### Incoming SMS and `device_msg_id`

`SmsReceiver` listens for `android.provider.Telephony.SMS_RECEIVED` (manifest
registration, `android:exported="true"`, permission `BROADCAST_SMS`). It
reassembles multipart PDUs with `Telephony.Sms.Intents.getMessagesFromIntent`,
concatenates parts that share an originating address, and uses the first part's
SMSC timestamp. The receiver only writes to Room (`goAsync()` + `Dispatchers.IO`);
it does not call the network. Outgoing SMS is not captured.

Each queued row uses the STH-5 message shape: `device_msg_id`, `sender` (E.164
or raw alphanumeric, leading `+` kept), `body`, `received_at` (UTC ISO 8601
with `Z`), `sim_slot` (zero-based, or null if unknown), `direction=inbound`.

`device_msg_id` is `sms-{contentKey}-{ordinal}`:

- `contentKey` is the first 32 lowercase hex characters of SHA-256 over a
  length-prefixed encoding of `(direction, sender, SMSC timestamp in seconds,
  body)`. Length-prefixing avoids collisions when a body or sender contains
  delimiters.
- `ordinal` is 0-based among messages that share that content key (genuine
  identical SMS in the same SMSC second). The live receiver uses the number of
  matching rows already in the queue. A later inbox backfill should group by
  the same key, sort by provider `_id` ascending, and assign 0, 1, 2… so the
  id is stable across restarts and matches a subsequent backfill. See KDoc on
  `IncomingSmsMapper`.

## Mock backend

The source of truth is **`docs/contracts/device-api.yaml`** (STH-5 v1 draft 2).
Do not keep a second copy under `android/`. Preferred local mock (Docker):

```bash
# from repo root — see docs/local-dev.md
docker compose --profile mock up mock-api
# → http://localhost:4010  (emulator: http://10.0.2.2:4010)
```

Or Prism via npx (same contract, Node.js required):

```bash
cd android/mock-backend
./run-mock.sh
# equivalent:
# npx --yes @stoplight/prism-cli mock -h 0.0.0.0 -p 4010 \
#   ../../docs/contracts/device-api.yaml
```

Prism listens on `http://127.0.0.1:4010`. The Android emulator reaches the
host loopback at **`10.0.2.2`**, which is why the `dev` flavour defaults to
`http://10.0.2.2:4010`. Do not use `127.0.0.1` inside the emulator — that is
the emulator itself, not your laptop.

Prism validates request **shape** only; it does not verify ES256 signatures
(see `docs/local-dev.md`). Instrumented and unit tests can also use the small
`DeviceApiMock` helper (MockWebServer) in `app/src/sharedTest/`. It serves the
same example payloads and `application/problem+json` errors as the spec.


## Debugging capture (STH-117)

End-to-end SMS capture/upload diagnostics use a shared logcat tag prefix
`SmsGw/` (`SmsGw/Receiver`, `SmsGw/Mapper`, `SmsGw/Queue`, `SmsGw/Work`,
`SmsGw/Upload`, `SmsGw/App` + `SmsGw/Keepalive`). Bodies, `device_msg_id`,
and `contentKey` are never logged. Correlation uses a pre-insert `corr=` UUID
and the Room SQLite `rowId=` after insert. Senders go through `SenderMask`:
every run of **5+** digits becomes `***` + last 4 (e.g. `Bank1234567` →
`Bank***4567`, `5551234567@txt.att.net` → `***4567@txt.att.net`); short codes
with **4 or fewer** digits stay as-is. DEBUG/VERBOSE are gated off in release
(`BuildConfig.DEBUG`); body-free INFO/WARN/ERROR remain.

```bash
# Whole pipeline
adb logcat -s 'SmsGw/*'

# Or grep if your logcat build lacks -s globbing
adb logcat | grep SmsGw/
```

Example receive → upload (debug build):

```
I SmsGw/App: start versionName=… permissionsGranted=true …
I SmsGw/Receiver: onReceive action=android.provider.Telephony.SMS_RECEIVED format=3gpp rawPduCount=1 simSlot=0 subscription=2
D SmsGw/Mapper: reassemble parts=1 simSlot=0
D SmsGw/Mapper: Joined 1 part(s) sender=***4567 bodyLen=18 receivedAt=2026-12-09T20:00:00Z
D SmsGw/Receiver: Enqueue assembled corr=a1b2c3d4-… sender=***4567 bodyLen=18 simSlot=0
D SmsGw/Queue: Inserting corr=a1b2c3d4-… sender=***4567 bodyLen=18 ordinal=0
I SmsGw/Queue: Insert OK rowId=1 corr=a1b2c3d4-… ordinal=0 sender=***4567 bodyLen=18
I SmsGw/Work: Enqueue upload work name=sms_gateway_message_upload policy=REPLACE initialDelayMs=0
I SmsGw/Work: Upload worker start id=… attempt=0
I SmsGw/Upload: Batch upload size=1 rowIds=[1]
I SmsGw/Upload: Batch HTTP 200 results=1
I SmsGw/Work: Upload worker finish outcome=success pass=Idle
```

After installing the app and granting SMS permissions, inject a test SMS and
follow the tags from `Receiver` → `Mapper` → `Queue` → `Work` → `Upload`.
A permission drop or skipped PDU part logs at **WARN**.

## OTP messages on Android 17

Android 17 withholds some OTP messages from most apps for three hours. The
gateway gets no `SMS_RECEIVED` broadcast for them, so nothing is queued or
uploaded and no `SmsGw/Receiver` line is logged. Inbox queries are filtered
during the delay too, and we found no code in Android that sends the broadcast
again afterwards.

| Message type | Example | Withheld from this app? |
| --- | --- | --- |
| WebOTP | Last line is `@example.com #123456` | Yes |
| SMS Retriever | Ends with an 11-character app hash | Yes |
| Ordinary OTP text | `Your code is 123456` | No, while `targetSdk` is below 37 |

Raising `targetSdk` to 37 would delay ordinary OTP texts as well.

### Allow OTP messages with adb

Run this once per phone. It needs neither root nor a new build:

```bash
adb shell cmd appops set --uid com.sthuck.smsgateway READ_OTP_SMS allow

# Check: should print "Uid mode: READ_OTP_SMS: allow"
adb shell cmd appops get --uid com.sthuck.smsgateway READ_OTP_SMS
```

**Keep `--uid`.** Android uses the UID-level setting to decide who gets the
broadcast; without the flag, only inbox queries are unlocked. The SMS
permissions are still required. For the dev build, use
`com.sthuck.smsgateway.dev`. To undo it, run the first command with `default`
instead of `allow`.

This was confirmed on a Samsung phone running Android 17. How long the setting
lasts comes from reading the Android source and has not been tested:

| Event | Setting kept? |
| --- | --- |
| App update (installed over the existing app) | Yes |
| Reboot | Should be |
| Uninstall and reinstall | No, run the command again |
| "Reset app preferences" in Android settings | Probably not |
| Major Android upgrade | Probably; check afterwards |

### Detecting the setting in the app (not implemented)

The app does not check this setting yet. It could do so without any extra
permission, and show a setup prompt when OTP messages are blocked:

```kotlin
fun canReceiveOtpSms(context: Context): Boolean {
    if (Build.VERSION.SDK_INT < 37) return true
    val appOps = context.getSystemService(AppOpsManager::class.java)
    return try {
        appOps.unsafeCheckOpNoThrow(
            "android:read_otp_sms", Process.myUid(), context.packageName,
        ) == AppOpsManager.MODE_ALLOWED
    } catch (e: IllegalArgumentException) {
        false // this phone does not recognise the setting
    }
}
```

- The name is a string because the constant is not in the public SDK.
- The check also returns `true` if the setting was applied without `--uid`, even
  though the broadcast is still withheld.
- The app cannot change the setting itself, so a prompt would have to show the
  adb command.

Sources: Android 17 behaviour changes for
[all apps](https://developer.android.com/about/versions/17/behavior-changes-all)
and [apps targeting API 37](https://developer.android.com/about/versions/17/behavior-changes-17),
and the trusted app list in
[`SmsManager.java`](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/android17-release/telephony/java/android/telephony/SmsManager.java).

## Testing incoming SMS on the emulator

Install the dev build, open the app, and grant **Receive SMS** and **Read SMS**
(or grant them from the shell). The status screen shows the permission state
and will update if you later revoke access in system settings (it re-checks
on resume).

```bash
./gradlew installDevDebug
adb shell pm grant com.sthuck.smsgateway.dev android.permission.RECEIVE_SMS
adb shell pm grant com.sthuck.smsgateway.dev android.permission.READ_SMS
```

Inject a message into the running emulator (keep the `+` if you want to
assert E.164 forwarding):

```bash
adb emu sms send +15551234567 "Your code is 123456"
```

A message longer than 160 GSM characters is delivered as a concatenated
multipart SMS. The receiver should enqueue **one** row whose body is the
full text:

```bash
adb emu sms send +15551234567 "$(python3 -c 'print("A"*200)')"
```

`adb emu` only works against an emulator, not a physical device. If more
than one device is connected, set `$ANDROID_SERIAL` or pass `-s emulator-5554`.

### Checking the queue

The status screen lists the pending count and the most recent ids, senders,
timestamps, and slot index (bodies are not shown). After a test SMS, that
list should gain a row without talking to the mock backend.

To inspect the database from the host:

```bash
adb exec-out run-as com.sthuck.smsgateway.dev   cat databases/sms-gateway.db > /tmp/sms-gateway.db
sqlite3 /tmp/sms-gateway.db   "SELECT deviceMsgId, sender, receivedAt, simSlot, length(body) FROM queued_messages;"
```

Sending the same text twice in the same SMSC second produces ids that share a
content key and differ by ordinal (`…-0`, `…-1`). Sending it again after a
restart keeps using the next free ordinal already stored in the queue.

## Release builds and distribution (STH-19)

Prod `release` builds enable R8 minify/shrink. Signing uses env / Gradle
properties (`ANDROID_KEYSTORE_FILE`, `ANDROID_KEYSTORE_PASSWORD`,
`ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`); if any are missing a **local/PR**
build still succeeds with an unsigned APK and a clear log line. Tag workflow
`.github/workflows/android-release.yml` (`v*` push only) **requires** the four
GitHub secrets, runs `apksigner verify`, and fails without publishing if
signing is incomplete.

Version scheme, keystore generation, Obtainium (private-repo token), install
page, and Play-policy notes: [`docs/android/`](../docs/android/). There is
**no in-app update checker** — Obtainium notifications cover updates.

## Instrumented tests and CI

`.github/workflows/android-ci.yml` (monorepo root) runs when `android/**` or
the workflow file changes.

- `build` compiles `assembleDevDebug`, runs `lintDevDebug` and
  `testDevDebugUnitTest`, and uploads the dev debug APK.
- `instrumented` (needs `build`) boots an API 34 `google_apis` x86_64
  emulator on `ubuntu-latest` (KVM udev rule + AVD cache) and runs
  `scripts/run-connected-dev-debug.sh`.

The connected-test script is the reliable way to inject SMS: `adb emu sms
send` only works from the **host** talking to the emulator console, not from
inside the app process. The flow is:

1. The script writes a unique token to `debug.smsgateway.e2e_token` and
   starts `./gradlew connectedDevDebugAndroidTest`.
2. In the background it waits until `com.sthuck.smsgateway.dev` is
   installed, grants `RECEIVE_SMS` and `READ_SMS`, starts `MainActivity`
   (so the app is not in the stopped state), then after a short delay
   sends two messages:
   - `adb emu sms send +15551234567 "Your code is 123456 [$token]"`
   - a 200-character body (`A` × 200 plus the token) to `+15559876543`,
     which the emulator delivers as concatenated multipart SMS.
3. `IncomingSmsReceiptTest` polls the Room outbox for up to 30 seconds
   for those exact sender/body pairs (the token avoids false passes from
   a cached AVD). The multipart case asserts **one** row with the full
   body. `QueuedMessageDaoTest` covers insert + ignored duplicate
   `device_msg_id` on an in-memory database and does not need a real SMS.

`GrantPermissionRule` also grants the two SMS permissions inside the
tests, as a second line of defence.

To run the same suite locally, start an emulator, then:

```bash
cd android
./scripts/run-connected-dev-debug.sh
```

Do not call `./gradlew connectedDevDebugAndroidTest` alone for the receipt
tests — they fail fast if the e2e token property is missing.
