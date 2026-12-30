package circleup.incomingcall

import android.content.Intent
import expo.modules.notifications.service.ExpoFirebaseMessagingService

/**
 * Sees every push before Firebase draws its notice. A call gets the full call page;
 * all other messages, and calls that reach an open app, go the usual way.
 */
class CallMessagingService : ExpoFirebaseMessagingService() {
  override fun handleIntent(intent: Intent) {
    when (intent.getStringExtra("kind")) {
      "call" -> {
        val until = intent.getStringExtra("expiresAt")?.toLongOrNull()
        if (until != null && CallRing.start(this, until)) return
      }
      "call-missed" -> CallRing.stop(this)
    }

    super.handleIntent(intent)
  }
}
