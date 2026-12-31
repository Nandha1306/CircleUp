package circleup.incomingcall

import android.app.ActivityManager
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat

/** What the member pressed on the call page. The app carries it out as soon as it can. */
data class CallChoice(val answer: Boolean, val expiresAt: Long)

/** One ringing call on this phone: its notice, vibration and page. */
object CallRing {
  // The same names as in phone-push.ts and PhoneNotifications.tsx, so "Missed call" replaces the ringing notice.
  private const val CHANNEL = "circleup-ringing"
  private const val TAG = "circleup-call"
  private const val LONGEST_RING = 60_000L

  private val main = Handler(Looper.getMainLooper())
  private var end: Runnable? = null
  private var choice: CallChoice? = null

  var expiresAt = 0L
    private set

  /** Closes the call page, when it is on screen. */
  var closePage: (() -> Unit)? = null

  /** Tells a running app about a choice. */
  var onChoice: (() -> Unit)? = null

  /** Ring for a call. Returns false when the usual notice should be used instead. */
  @Synchronized
  fun start(context: Context, until: Long): Boolean {
    val app = context.applicationContext
    val left = until - System.currentTimeMillis()
    val notices = app.getSystemService(NotificationManager::class.java)
    val channel = notices.getNotificationChannel(CHANNEL)

    if (left <= 0 || left > LONGEST_RING + 5_000 || appIsOpen(app)) return false
    if (channel == null || channel.importance == NotificationManager.IMPORTANCE_NONE) return false
    if (!NotificationManagerCompat.from(app).areNotificationsEnabled()) return false

    expiresAt = until
    choice = null
    notices.notify(TAG, 0, notice(app, left))
    // Android opens the page for the notice above on a locked phone, but not in another app, and some phones
    // never do. With the member's permission we open it ourselves. Twice is harmless: there is only one page.
    if (Settings.canDrawOverlays(app)) app.startActivity(page(app))
    // The member's "Do not disturb" also counts for vibration.
    if (notices.currentInterruptionFilter == NotificationManager.INTERRUPTION_FILTER_ALL) vibrate(app, left)

    end?.let(main::removeCallbacks)
    end = Runnable { stop(app) }.also { main.postDelayed(it, left) }
    return true
  }

  /** End the vibration, the page and the ringing notice. "Missed call" uses the same name and must stay. */
  @Synchronized
  fun stop(context: Context) {
    val app = context.applicationContext
    end?.let(main::removeCallbacks)
    end = null
    expiresAt = 0
    quiet(app)
    main.post { closePage?.invoke() }
  }

  /** Silence a cold Decline while unlock is pending, without extending or discarding its deadline. */
  @Synchronized
  fun silence(context: Context, until: Long): Boolean {
    if (!isCurrent(until)) return false
    quiet(context.applicationContext)
    return true
  }

  @Synchronized
  fun isCurrent(until: Long): Boolean = until > System.currentTimeMillis() && expiresAt == until

  private fun quiet(app: Context) {
    val notices = app.getSystemService(NotificationManager::class.java)
    vibrator(app)?.cancel()
    if (notices.activeNotifications.any { it.tag == TAG && it.notification.channelId == CHANNEL }) {
      notices.cancel(TAG, 0)
    }
  }

  /** Keep the choice for the app, then stop ringing. */
  @Synchronized
  fun choose(context: Context, answer: Boolean, until: Long = expiresAt) {
    if (!isCurrent(until)) return
    choice = CallChoice(answer, until)
    stop(context)
    onChoice?.invoke()
  }

  /** The app takes a choice once. A choice about a call that has ended is worth nothing. */
  @Synchronized
  fun takeChoice(): CallChoice? =
    choice.also { choice = null }?.takeIf { it.expiresAt > System.currentTimeMillis() }

  /** Bring the app itself to the front. */
  fun openApp(context: Context) {
    context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
      context.startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
  }

  /** An app on screen shows its own call page, which also knows who is calling. */
  private fun appIsOpen(app: Context): Boolean {
    if (isLocked(app)) return false
    val state = ActivityManager.RunningAppProcessInfo()
    ActivityManager.getMyMemoryState(state)
    return state.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
  }

  private fun isLocked(app: Context) = app.getSystemService(KeyguardManager::class.java).isKeyguardLocked

  private fun page(app: Context) =
    Intent(app, IncomingCallActivity::class.java)
      .putExtra(IncomingCallActivity.EXPIRES_AT, expiresAt)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

  private fun notice(app: Context, left: Long): Notification {
    val page = page(app)
    val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    val open = PendingIntent.getActivity(app, 0, page, flags)
    val answer = PendingIntent.getActivity(
      app, 1, Intent(page).setAction(IncomingCallActivity.ANSWER), flags,
    )
    // A user action starts the Activity directly; a receiver cannot be a notification trampoline.
    val decline = PendingIntent.getActivity(
      app, 2, Intent(page).setAction(IncomingCallActivity.DECLINE), flags,
    )
    val removed = PendingIntent.getBroadcast(
      app, 3, Intent(app, CallNoticeReceiver::class.java).setAction(CallNoticeReceiver.REMOVED), flags,
    )

    // No names here: a lock screen can be read by anybody.
    return NotificationCompat.Builder(app, CHANNEL)
      .setSmallIcon(app.applicationInfo.icon)
      .setContentTitle("CircleUp")
      .setContentText("Incoming call")
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setPriority(NotificationCompat.PRIORITY_MAX)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setContentIntent(open)
      .setFullScreenIntent(open, true)
      .setDeleteIntent(removed)
      .addAction(0, "Decline", decline)
      .addAction(0, "Answer", answer)
      .setTimeoutAfter(left)
      .setOngoing(true)
      .build()
  }

  /**
   * Vibrate as a phone call. Then the phone's setting for calls counts, not the one for notices,
   * and Android allows it while the app is closed. The pattern has an end, so it can never run on.
   */
  private fun vibrate(app: Context, left: Long) {
    val rounds = (left / 3_000).toInt().coerceAtLeast(1)
    val pattern = LongArray(rounds * 4) { longArrayOf(0, 600, 300, 600)[it % 4] }
    for (round in 1 until rounds) pattern[round * 4] = 1_500
    val effect = VibrationEffect.createWaveform(pattern, -1)
    val vibrator = vibrator(app) ?: return

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      vibrator.vibrate(effect, VibrationAttributes.createForUsage(VibrationAttributes.USAGE_RINGTONE))
    } else {
      @Suppress("DEPRECATION")
      vibrator.vibrate(
        effect,
        AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).build(),
      )
    }
  }

  private fun vibrator(app: Context): Vibrator? =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      app.getSystemService(VibratorManager::class.java)?.defaultVibrator
    } else {
      @Suppress("DEPRECATION")
      app.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
    }
}
