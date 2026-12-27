import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  getMicrophoneAccessFeedback,
  getRecognitionEndFeedback,
  getSpeechRecognitionFeedback,
} from '../../client/src/lib/speechRecognitionFeedback.js';
import { clearSpeechRecognitionHandlers } from '../../client/src/lib/speechRecognitionLifecycle.js';

describe('speech recognition feedback', () => {
  it('distinguishes no-speech, missing audio, and speech-service network failures', () => {
    assert.match(getSpeechRecognitionFeedback('no-speech').message, /did not detect speech/i);
    assert.match(getSpeechRecognitionFeedback('audio-capture').message, /microphone was found/i);
    assert.match(getSpeechRecognitionFeedback('network').message, /service could not be reached/i);
    assert.equal(getSpeechRecognitionFeedback('network').type, 'error');
  });

  it('distinguishes microphone denial, missing devices, busy devices, and access timeouts', () => {
    assert.match(getMicrophoneAccessFeedback('NotAllowedError').message, /permission was denied/i);
    assert.match(getMicrophoneAccessFeedback('NotFoundError').message, /no active microphone/i);
    assert.match(getMicrophoneAccessFeedback('NotReadableError').message, /unavailable or being used/i);
    assert.match(getMicrophoneAccessFeedback('TimeoutError').message, /access timed out/i);
  });

  it('does not label a result-less recognition end as confirmed silence', () => {
    const feedback = getSpeechRecognitionFeedback(null);
    assert.equal(feedback.type, 'status');
    assert.match(feedback.message, /ended without returning text/i);
    assert.match(feedback.message, /microphone input and speech-service connection/i);
  });

  it('uses lifecycle events to distinguish missing audio from speech-service transcript failure', () => {
    const noAudio = getRecognitionEndFeedback(false, false);
    assert.equal(noAudio.type, 'error');
    assert.match(noAudio.message, /before microphone audio started/i);

    const silentInput = getRecognitionEndFeedback(true, false);
    assert.match(silentInput.message, /did not detect speech/i);

    const missingTranscript = getRecognitionEndFeedback(true, true);
    assert.equal(missingTranscript.type, 'error');
    assert.match(missingTranscript.message, /speech was detected, but.*no transcript/i);
  });

  it('detaches every native recognition event handler during cleanup', () => {
    const handler = () => {};
    const recognition = {
      onstart: handler,
      onaudiostart: handler,
      onspeechstart: handler,
      onspeechend: handler,
      onresult: handler,
      onerror: handler,
      onend: handler,
    };

    clearSpeechRecognitionHandlers(recognition);

    assert.deepEqual(recognition, {
      onstart: null,
      onaudiostart: null,
      onspeechstart: null,
      onspeechend: null,
      onresult: null,
      onerror: null,
      onend: null,
    });
  });
});
