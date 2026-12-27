export interface SpeechRecognitionFeedback {
  type: 'error' | 'status';
  message: string;
}

export function getSpeechRecognitionFeedback(
  error: string | null
): SpeechRecognitionFeedback {
  switch (error) {
    case 'not-allowed':
    case 'service-not-allowed':
      return {
        type: 'error',
        message: 'Microphone permission was denied. Allow microphone access in your browser settings and try again.',
      };
    case 'no-speech':
      return {
        type: 'status',
        message: 'The speech service did not detect speech from the selected microphone. Try again or type your question.',
      };
    case 'audio-capture':
      return {
        type: 'error',
        message: 'No microphone was found. Connect a microphone or type your question.',
      };
    case 'network':
      return {
        type: 'error',
        message: 'The browser speech-recognition service could not be reached. Check your internet connection and try again.',
      };
    case 'aborted':
      return {
        type: 'status',
        message: 'Speech recognition stopped. Start listening again or type your question.',
      };
    case null:
      return {
        type: 'status',
        message: 'Recognition ended without returning text. Check the microphone input and speech-service connection, then try again.',
      };
    default:
      return {
        type: 'error',
        message: 'Speech recognition is unavailable right now. Try again or type your question.',
      };
  }
}

export function getRecognitionEndFeedback(
  audioStarted: boolean,
  speechStarted: boolean
): SpeechRecognitionFeedback {
  if (!audioStarted) {
    return {
      type: 'error',
      message: 'Speech recognition ended before microphone audio started. Check microphone permission and input device.',
    };
  }
  if (!speechStarted) {
    return getSpeechRecognitionFeedback('no-speech');
  }
  return {
    type: 'error',
    message: 'Speech was detected, but the browser returned no transcript. Check the speech service connection and try again.',
  };
}

export function getMicrophoneAccessFeedback(
  errorName: string,
  errorMessage = ''
): SpeechRecognitionFeedback {
  if (errorName === 'NotAllowedError' || errorName === 'SecurityError') {
    return {
      type: 'error',
      message: 'Microphone permission was denied. Allow microphone access in your browser settings and try again.',
    };
  }
  if (errorName === 'TimeoutError') {
    return {
      type: 'error',
      message: 'Microphone access timed out. Allow the browser permission request and try again.',
    };
  }
  if (errorName === 'NotFoundError' || errorMessage.includes('No active microphone')) {
    return {
      type: 'error',
      message: 'No active microphone input was found. Connect or select a microphone, then try again.',
    };
  }
  if (errorName === 'NotReadableError') {
    return {
      type: 'error',
      message: 'The microphone is unavailable or being used by another app. Close other apps using it and retry.',
    };
  }
  return {
    type: 'error',
    message: 'Could not start speech recognition. Check microphone access and try again, or type your question.',
  };
}
