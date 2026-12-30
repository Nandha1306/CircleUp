package circleup.incomingcall

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Handles "Decline" on the notice, and a notice that was swiped away. */
class CallNoticeReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    when (intent.action) {
      DECLINE -> CallRing.choose(context, answer = false)
      // Swiping only silences this phone, like Back on the call page.
      REMOVED -> CallRing.stop(context)
    }
  }

  companion object {
    const val DECLINE = "circleup.incomingcall.DECLINE"
    const val REMOVED = "circleup.incomingcall.REMOVED"
  }
}
