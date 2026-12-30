package circleup.incomingcall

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

    Function("stop") {
      appContext.reactContext?.let(CallRing::stop)
    }
  }
}
