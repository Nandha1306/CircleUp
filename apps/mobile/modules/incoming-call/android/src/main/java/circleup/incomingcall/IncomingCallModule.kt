package circleup.incomingcall

import android.content.Intent
import android.net.Uri
import android.provider.Settings
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** Connects the call page with the app's own code. */
class IncomingCallModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("IncomingCall")
    Events("choice")

    OnCreate { CallRing.onChoice = { sendEvent("choice") } }
    OnDestroy { CallRing.onChoice = null }

    Function("takeChoice") {
      CallRing.takeChoice()?.let { mapOf("answer" to it.answer, "ringsUntil" to it.expiresAt.toDouble()) }
    }

    /** May the call page open while another app is in use? */
    Function("coversApps") {
      appContext.reactContext?.let(Settings::canDrawOverlays) ?: false
    }

    /** Only the member can allow it, on Android's own settings page. */
    Function("openCoverSettings") {
      appContext.reactContext?.let {
        it.startActivity(
          Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + it.packageName))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
      }
    }

    Function("stop") {
      appContext.reactContext?.let(CallRing::stop)
    }
  }
}
