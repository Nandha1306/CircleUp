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
    if (CallRing.expiresAt <= System.currentTimeMillis()) close()
    else if (intent.action == ANSWER) answer()
  }

  /** A locked phone is unlocked first. Until then the call keeps ringing. */
  private fun answer() {
    val lock = getSystemService(KeyguardManager::class.java)
    if (!lock.isKeyguardLocked) return join()

    lock.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
      override fun onDismissSucceeded() = join()
    })
  }

  private fun join() {
    CallRing.openApp(this)
    CallRing.choose(this, answer = true)
  }

  private fun page(): View = column(Gravity.CENTER).apply {
    setBackgroundColor(Color.parseColor("#ffcc2f"))
    addView(text("CircleUp", 34f, bold = true))
    addView(text("Incoming call", 18f))
    addView(
      LinearLayout(context).apply {
        gravity = Gravity.CENTER
        setPadding(0, dp(72), 0, 0)
        addView(button("Decline", "✕", "#c62f26") { CallRing.choose(context, answer = false) })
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
  }
}
