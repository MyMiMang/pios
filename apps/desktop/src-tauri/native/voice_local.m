#import <AVFoundation/AVFoundation.h>
#import <Foundation/Foundation.h>
#import <Speech/Speech.h>
#include <stdint.h>
#include <string.h>

// Status values and the bounded PCM/text ABI are shared with voice_local_native.rs.
enum { VoiceOK, VoiceUnavailable, VoiceDenied, VoicePermissionPending, VoiceFailed };
enum { VoiceNoText, VoicePartial, VoiceFinal };
enum { VoicePCMMax = 2560, VoiceTextMax = 8192 };

API_AVAILABLE(macos(10.15))
@interface PiOSVoiceCapture : NSObject
@property(nonatomic, strong) SFSpeechRecognizer *recognizer;
@property(nonatomic, strong) SFSpeechAudioBufferRecognitionRequest *request;
@property(nonatomic, strong) SFSpeechRecognitionTask *task;
@property(nonatomic, strong) AVAudioFormat *format;
@property(nonatomic, strong) NSData *text;
@property(nonatomic) int textKind;
@property(nonatomic) BOOL failed;
@property(nonatomic) BOOL closed;
@end

@implementation PiOSVoiceCapture
@end

API_AVAILABLE(macos(10.15))
static int voice_status(const char *locale, SFSpeechRecognizer **out) {
    if (strcmp(locale, "zh-CN") != 0 && strcmp(locale, "en-US") != 0) return VoiceUnavailable;
    SFSpeechRecognizerAuthorizationStatus auth = [SFSpeechRecognizer authorizationStatus];
    if (auth == SFSpeechRecognizerAuthorizationStatusDenied ||
        auth == SFSpeechRecognizerAuthorizationStatusRestricted) return VoiceDenied;
    NSLocale *language = [[NSLocale alloc] initWithLocaleIdentifier:@(locale)];
    SFSpeechRecognizer *recognizer = [[SFSpeechRecognizer alloc] initWithLocale:language];
    if (!recognizer.available || !recognizer.supportsOnDeviceRecognition) return VoiceUnavailable;
    if (out != NULL) *out = recognizer;
    return VoiceOK;
}

int pios_voice_probe(const char *locale) {
    @autoreleasepool {
        if (@available(macOS 10.15, *)) return voice_status(locale, NULL);
        return VoiceUnavailable;
    }
}

API_AVAILABLE(macos(10.15))
static void voice_store(PiOSVoiceCapture *capture, SFSpeechRecognitionResult *result, NSError *error) {
    if (capture == nil) return;
    @synchronized (capture) {
        if (capture.closed || capture.failed || capture.textKind == VoiceFinal) return;
        NSString *text = result.bestTranscription.formattedString;
        // Do not retain or transfer an oversized result, even as a partial.
        NSData *utf8 = text.length <= VoiceTextMax ? [text dataUsingEncoding:NSUTF8StringEncoding] : nil;
        if ((error != nil && !result.isFinal) || (result != nil && (utf8 == nil || utf8.length > VoiceTextMax))) {
            capture.failed = YES;
            capture.text = nil;
        } else if (result != nil) {
            capture.text = utf8;
            capture.textKind = result.isFinal ? VoiceFinal : VoicePartial;
        }
    }
}

int pios_voice_begin(const char *locale, void **out) {
    @autoreleasepool {
        *out = NULL;
        if (@available(macOS 10.15, *)) {
            SFSpeechRecognizer *recognizer = nil;
            int status = voice_status(locale, &recognizer);
            if (status != VoiceOK) return status;
            SFSpeechRecognizerAuthorizationStatus auth = [SFSpeechRecognizer authorizationStatus];
            if (auth == SFSpeechRecognizerAuthorizationStatusNotDetermined) {
                if ([[NSBundle mainBundle] objectForInfoDictionaryKey:@"NSSpeechRecognitionUsageDescription"] == nil)
                    return VoiceUnavailable;
                // Explicit begin only. A later begin must revalidate Scope/focus;
                // this callback never creates a task or handles audio.
                [SFSpeechRecognizer requestAuthorization:^(SFSpeechRecognizerAuthorizationStatus granted) {
                    (void)granted;
                }];
                return VoicePermissionPending;
            }
            if (auth != SFSpeechRecognizerAuthorizationStatusAuthorized) return VoiceDenied;

            PiOSVoiceCapture *capture = [PiOSVoiceCapture new];
            capture.recognizer = recognizer;
            capture.format = [[AVAudioFormat alloc] initWithCommonFormat:AVAudioPCMFormatInt16
                sampleRate:16000 channels:1 interleaved:NO];
            capture.request = [SFSpeechAudioBufferRecognitionRequest new];
            if (capture.format == nil || capture.request == nil) return VoiceFailed;
            capture.request.requiresOnDeviceRecognition = YES;
            capture.request.shouldReportPartialResults = YES;
            __weak PiOSVoiceCapture *weakCapture = capture;
            capture.task = [recognizer recognitionTaskWithRequest:capture.request
                resultHandler:^(SFSpeechRecognitionResult *result, NSError *error) {
                    voice_store(weakCapture, result, error);
                }];
            if (capture.task == nil) return VoiceFailed;
            *out = (__bridge_retained void *)capture;
            return VoiceOK;
        }
        return VoiceUnavailable;
    }
}

int pios_voice_push(void *handle, const uint8_t *pcm, size_t length, uint8_t finalize,
                    uint8_t *text, size_t *textLength, int *textKind) {
    @autoreleasepool {
        if (@available(macOS 10.15, *)) {
            PiOSVoiceCapture *capture = (__bridge PiOSVoiceCapture *)handle;
            if (length > VoicePCMMax || length % 2 != 0 || (finalize && length != 0)) return VoiceFailed;
            *textLength = 0;
            *textKind = VoiceNoText;
            @synchronized (capture) {
                if (capture.failed || capture.closed) return VoiceFailed;
            }
            // Do not hold the callback lock while calling into Speech.
            if (length != 0) {
                AVAudioFrameCount frames = (AVAudioFrameCount)(length / sizeof(int16_t));
                AVAudioPCMBuffer *buffer = [[AVAudioPCMBuffer alloc] initWithPCMFormat:capture.format frameCapacity:frames];
                if (buffer == nil || buffer.int16ChannelData == NULL) return VoiceFailed;
                buffer.frameLength = frames;
                memcpy(buffer.int16ChannelData[0], pcm, length);
                [capture.request appendAudioPCMBuffer:buffer];
            }
            if (finalize) [capture.request endAudio];
            @synchronized (capture) {
                if (capture.failed || capture.closed) return VoiceFailed;
                NSData *latest = capture.text;
                if (latest.length != 0) memcpy(text, latest.bytes, latest.length);
                *textLength = latest.length;
                *textKind = capture.textKind;
            }
            return VoiceOK;
        }
        return VoiceUnavailable;
    }
}

void pios_voice_cancel(void *handle) {
    @autoreleasepool {
        if (@available(macOS 10.15, *)) {
            PiOSVoiceCapture *capture = (__bridge_transfer PiOSVoiceCapture *)handle;
            @synchronized (capture) {
                capture.closed = YES;
                capture.text = nil;
            }
            [capture.task cancel];
            capture.task = nil;
            capture.request = nil;
            capture.recognizer = nil;
        }
    }
}
