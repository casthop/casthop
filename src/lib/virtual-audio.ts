/** Device labels that often sit in front of the real mic and drop or mute on air. */
const VIRTUAL_AUDIO = [
  /voicemod/i,
  /vb[\s-]?audio/i,
  /vb[\s-]?cable/i,
  /blackhole/i,
  /krisp/i,
  /nvidia broadcast/i,
];

export function isVirtualAudioDevice(label: string): boolean {
  const name = label.trim();
  if (!name) return false;
  return VIRTUAL_AUDIO.some((re) => re.test(name));
}
