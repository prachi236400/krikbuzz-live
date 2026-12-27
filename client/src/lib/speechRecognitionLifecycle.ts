export interface SpeechRecognitionEventHandlers {
  onstart: unknown;
  onaudiostart: unknown;
  onspeechstart: unknown;
  onspeechend: unknown;
  onresult: unknown;
  onerror: unknown;
  onend: unknown;
}

export function clearSpeechRecognitionHandlers(
  recognition: SpeechRecognitionEventHandlers
): void {
  Object.assign(recognition, {
    onstart: null,
    onaudiostart: null,
    onspeechstart: null,
    onspeechend: null,
    onresult: null,
    onerror: null,
    onend: null,
  });
}
