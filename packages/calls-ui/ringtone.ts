/** Play a soft two-note ring every three seconds and return the function that stops it. */
export function startRingtone(): () => void {
  let context: AudioContext;

  try {
    context = new AudioContext();
  } catch {
    // No sound device: the ringing bar on the screen still works.
    return () => {};
  }

  /** Play one note that fades in and out, so it does not click. */
  function note(pitch: number, delay: number) {
    const start = context.currentTime + delay;
    const sound = context.createOscillator();
    const volume = context.createGain();

    sound.frequency.value = pitch;
    volume.gain.setValueAtTime(0, start);
    volume.gain.linearRampToValueAtTime(0.15, start + 0.05);
    volume.gain.linearRampToValueAtTime(0, start + 0.4);
    sound.connect(volume).connect(context.destination);
    sound.start(start);
    sound.stop(start + 0.4);
  }

  /** Play both notes once. */
  function ring() {
    // Browsers keep sound off until the first click; skip, or the notes would pile up.
    if (context.state !== 'running') return void context.resume().catch(() => {});

    note(660, 0);
    note(880, 0.45);
  }

  ring();
  const timer = setInterval(ring, 3000);

  return () => {
    clearInterval(timer);
    void context.close().catch(() => {});
  };
}
