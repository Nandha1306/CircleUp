package circleup.incomingcall

import android.app.Activity
import android.app.KeyguardManager
import android.content.Intent
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.TextView

/** The call page. It may cover a locked phone, so it shows no circle and no name. */
class IncomingCallActivity : Activity() {
  private val close: () -> Unit = { finishAndRemoveTask() }
  private var ringsUntil = 0L
  private var declining = false

  override fun onCreate(state: Bundle?) {
    super.onCreate(state)

    // Older phones do not know these two settings from the manifest.
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O_MR1) {
      @Suppress("DEPRECATION")
      window.addFlags(
        WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON,
      )
    }
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    CallRing.closePage = close
    setContentView(page())
    follow(intent)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    follow(intent)
  }

  override fun onDestroy() {
    if (CallRing.closePage === close) CallRing.closePage = null
    super.onDestroy()
  }

  /** Back silences this phone without declining the call for the member. */
  @Deprecated("Android 13 has a new way, but still calls this one")
  override fun onBackPressed() = CallRing.stop(this)

  private fun follow(intent: Intent) {
    val until = intent.getLongExtra(EXPIRES_AT, 0L)
    if (!CallRing.isCurrent(until)) {
      // A stale PendingIntent must not hide the newer call that this single-instance page now shows.
      if (!CallRing.isCurrent(ringsUntil) && CallRing.expiresAt <= System.currentTimeMillis()) close()
      return
    }
    if (ringsUntil != until) declining = false
    ringsUntil = until
    when (intent.action) {
      ANSWER -> answer()
      DECLINE -> decline()
    }
  }

  /** A locked phone is unlocked first. Until then the call keeps ringing. */
  private fun answer() {
    if (declining || !CallRing.isCurrent(ringsUntil)) return
    val until = ringsUntil
    val lock = getSystemService(KeyguardManager::class.java)
    if (!lock.isKeyguardLocked) return join(until)

    lock.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
      override fun onDismissSucceeded() = join(until)
    })
  }

  private fun join(until: Long) {
    if (getSystemService(KeyguardManager::class.java).isKeyguardLocked || !CallRing.isCurrent(until)) return
    CallRing.openApp(this)
    CallRing.choose(this, answer = true, until = until)
  }

  /** A warm app can reject now; a cold app needs its authenticated handler, behind the same unlock gate. */
  private fun decline() {
    if (declining || !CallRing.isCurrent(ringsUntil)) return
    val until = ringsUntil
    if (CallRing.onChoice != null) {
      CallRing.choose(this, answer = false, until = until)
      return
    }

    declining = true
    if (!CallRing.silence(this, until)) return close()
    val lock = getSystemService(KeyguardManager::class.java)
    if (!lock.isKeyguardLocked) return completeDecline(until)

    lock.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
      override fun onDismissSucceeded() = completeDecline(until)
      override fun onDismissCancelled() {
        if (ringsUntil == until && CallRing.isCurrent(until)) declining = false
      }
      override fun onDismissError() {
        if (ringsUntil == until && CallRing.isCurrent(until)) declining = false
      }
    })
  }

  private fun completeDecline(until: Long) {
    // An old unlock callback may arrive after this page was reused for a different call.
    if (ringsUntil != until || !CallRing.isCurrent(until)) return
    val lock = getSystemService(KeyguardManager::class.java)
    if (lock.isKeyguardLocked) {
      declining = false
      return
    }
    // Queue before mounting Expo: the authenticated JS listener takes this choice once.
    CallRing.choose(this, answer = false, until = until)
    CallRing.openApp(this)
  }

  private fun page(): View = column(Gravity.CENTER).apply {
    setBackgroundColor(Color.parseColor("#ffcc2f"))
    addView(text("CircleUp", 34f, bold = true))
    addView(text("Incoming call", 18f))
    addView(
      LinearLayout(context).apply {
        gravity = Gravity.CENTER
        setPadding(0, dp(72), 0, 0)
        addView(button("Decline", "✕", "#c62f26") { decline() })
        addView(View(context), LinearLayout.LayoutParams(dp(72), 1))
        addView(button("Answer", "✓", "#17192f") { answer() })
      },
    )
  }

  private fun button(label: String, sign: String, colour: String, press: () -> Unit): View =
    column(Gravity.CENTER_HORIZONTAL).apply {
      contentDescription = label
      isClickable = true
      isFocusable = true
      setOnClickListener { press() }
      addView(
        text(sign, 30f, bold = true).apply {
          setTextColor(Color.WHITE)
          background = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(Color.parseColor(colour))
          }
        },
        LinearLayout.LayoutParams(dp(80), dp(80)),
      )
      addView(text(label, 16f, bold = true).apply { setPadding(0, dp(8), 0, 0) })
    }

  private fun column(place: Int) = LinearLayout(this).apply {
    orientation = LinearLayout.VERTICAL
    gravity = place
  }

  private fun text(value: String, size: Float, bold: Boolean = false) = TextView(this).apply {
    text = value
    textSize = size
    gravity = Gravity.CENTER
    setTextColor(Color.parseColor("#17192f"))
    if (bold) setTypeface(typeface, android.graphics.Typeface.BOLD)
  }

  private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()

  companion object {
    const val ANSWER = "circleup.incomingcall.ANSWER"
    const val DECLINE = "circleup.incomingcall.DECLINE"
    const val EXPIRES_AT = "circleup.incomingcall.EXPIRES_AT"
  }
}
