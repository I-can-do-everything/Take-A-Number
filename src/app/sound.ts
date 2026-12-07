/**
 * Two tones from the browser's own audio engine, so the app ships no sound
 * file. A browser that blocks audio until a tap simply stays silent; the screen
 * has already changed by then.
 */
export function chime(): void {
  try {
    const context = new AudioContext();
    for (const [index, frequency] of [880, 1174.66].entries()) {
      const start = context.currentTime + index * 0.22;
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.2, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.18);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(start);
      oscillator.stop(start + 0.2);
    }
    window.setTimeout(() => void context.close(), 1_200);
  } catch {
    // Sound is a courtesy, not the delivery.
  }
}

const DIGITS: Record<string, string> = {
  '0': 'zero',
  '1': 'one',
  '2': 'two',
  '3': 'three',
  '4': 'four',
  '5': 'five',
  '6': 'six',
  '7': 'seven',
  '8': 'eight',
  '9': 'nine',
};

/** "B-006" is read out as "B, zero, zero, six": a wall has to be understood, not decoded. */
export function spokenNumber(number: string): string {
  return [...number].map((letter) => DIGITS[letter] ?? letter).join(' ');
}

/** The browser's own voice, so there is no audio file and no speech service. */
export function speak(text: string): void {
  if (!('speechSynthesis' in window)) return;
  window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
}
