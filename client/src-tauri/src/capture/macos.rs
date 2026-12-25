//! ScreenCaptureKit(macOS 12.3 이상). OS가 크기를 줄이고 NV12로 바꿔 화면이 바뀔 때만 준다.

use super::{new_frame, nv12, publish, Settings, HEADER_LEN};
use block2::RcBlock;
use dispatch2::DispatchQueue;
use objc2::rc::{autoreleasepool, Allocated, Retained};
use objc2::runtime::{NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{define_class, msg_send, AnyThread, DefinedClass};
use objc2_core_foundation::CFString;
use objc2_core_media::{CMSampleBuffer, CMTime};
use objc2_core_video::*;
use objc2_foundation::{NSArray, NSError};
use objc2_screen_capture_kit::*;
use screenshots::display_info::DisplayInfo;
use std::ffi::{c_char, c_int, c_void};
use std::sync::mpsc::{self, Receiver};
use std::sync::Mutex;
use std::time::Duration;

const REPLY_LIMIT: Duration = Duration::from_secs(5);
const FRAMEWORK: &std::ffi::CStr = c"/System/Library/Frameworks/ScreenCaptureKit.framework/ScreenCaptureKit";

extern "C" {
    fn dlopen(path: *const c_char, mode: c_int) -> *mut c_void;
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    static kCGDisplayStreamYCbCrMatrix_ITU_R_709_2: &'static CFString;
}

pub fn run(display: &DisplayInfo, settings: impl Fn() -> Settings, running: impl Fn() -> bool) -> Result<(), String> {
    // 예전 macOS에는 이 프레임워크가 없다(build.rs에서 없어도 앱이 켜지도록 연결한다).
    if unsafe { dlopen(FRAMEWORK.as_ptr(), 1) }.is_null() {
        return Err("ScreenCaptureKit is not available".into());
    }
    autoreleasepool(|_| unsafe {
        let mut current = settings();
        let output = Output::new();
        let filter = whole_display(display.id)?;
        let stream = SCStream::initWithFilter_configuration_delegate(
            SCStream::alloc(),
            &filter,
            &configuration(display, current),
            Some(ProtocolObject::from_ref(&*output)),
        );
        let queue = DispatchQueue::new("com.synclink.capture", None);
        stream
            .addStreamOutput_type_sampleHandlerQueue_error(
                ProtocolObject::from_ref(&*output),
                SCStreamOutputType::Screen,
                Some(&queue),
            )
            .map_err(|e| describe(&e))?;

        let (done, reply) = completion();
        stream.startCaptureWithCompletionHandler(Some(&done));
        wait(reply)?;

        while running() {
            std::thread::sleep(Duration::from_millis(100));
            if let Some(error) = output.ivars().stopped.lock().unwrap().take() {
                return Err(error);
            }
            let wanted = settings();
            if wanted != current {
                current = wanted;
                stream.updateConfiguration_completionHandler(&configuration(display, current), None);
            }
        }
        let (done, reply) = completion();
        stream.stopCaptureWithCompletionHandler(Some(&done));
        wait(reply)
    })
}

unsafe fn whole_display(id: u32) -> Result<Retained<SCContentFilter>, String> {
    let (sender, reply) = mpsc::channel();
    let handler = RcBlock::new(move |content: *mut SCShareableContent, error: *mut NSError| {
        let _ = sender.send(match Retained::retain(content) {
            Some(content) => Ok(content),
            None => Err(error.as_ref().map_or_else(|| "no shareable content".into(), describe)),
        });
    });
    SCShareableContent::getShareableContentWithCompletionHandler(&handler);
    let content = reply.recv_timeout(REPLY_LIMIT).map_err(|e| e.to_string())??;
    let display = content
        .displays()
        .iter()
        .find(|display| display.displayID() == id)
        .ok_or("the display is no longer connected")?;
    Ok(SCContentFilter::initWithDisplay_excludingWindows(SCContentFilter::alloc(), &display, &NSArray::new()))
}

unsafe fn configuration(display: &DisplayInfo, settings: Settings) -> Retained<SCStreamConfiguration> {
    let pixels = |points: u32| (points as f32 * display.scale_factor) as usize;
    let (width, height) = nv12::fit(pixels(display.width), pixels(display.height), settings.max_width as usize);
    let configuration = SCStreamConfiguration::new();
    configuration.setWidth(width);
    configuration.setHeight(height);
    configuration.setPixelFormat(kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange);
    // 설정 객체는 이 문자열을 보관하지 않는다. 직접 만든 문자열은 먼저 해제되어 앱이 죽으므로 OS의 상수를 넘긴다.
    configuration.setColorMatrix(kCGDisplayStreamYCbCrMatrix_ITU_R_709_2);
    configuration.setMinimumFrameInterval(CMTime::new(1, nv12::paced(width, height, settings.fps) as i32));
    configuration.setShowsCursor(false);
    configuration
}

type Done = RcBlock<dyn Fn(*mut NSError)>;

fn completion() -> (Done, Receiver<Result<(), String>>) {
    let (sender, reply) = mpsc::channel();
    let done = RcBlock::new(move |error: *mut NSError| {
        let _ = sender.send(unsafe { error.as_ref() }.map_or(Ok(()), |error| Err(describe(error))));
    });
    (done, reply)
}

fn wait(reply: Receiver<Result<(), String>>) -> Result<(), String> {
    reply.recv_timeout(REPLY_LIMIT).map_err(|e| e.to_string())?
}

fn describe(error: &NSError) -> String {
    error.localizedDescription().to_string()
}

struct OutputState {
    stopped: Mutex<Option<String>>,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "SyncLinkCaptureOutput"]
    #[ivars = OutputState]
    struct Output;

    impl Output {
        #[unsafe(method_id(init))]
        fn init(this: Allocated<Self>) -> Retained<Self> {
            let this = this.set_ivars(OutputState { stopped: Mutex::new(None) });
            unsafe { msg_send![super(this), init] }
        }
    }

    unsafe impl NSObjectProtocol for Output {}

    unsafe impl SCStreamOutput for Output {
        #[unsafe(method(stream:didOutputSampleBuffer:ofType:))]
        fn output(&self, _stream: &SCStream, sample: &CMSampleBuffer, _kind: SCStreamOutputType) {
            // 화면이 그대로일 때 오는 알림에는 그림이 없다.
            if let Some(image) = unsafe { sample.image_buffer() } {
                publish_image(&image);
            }
        }
    }

    unsafe impl SCStreamDelegate for Output {
        #[unsafe(method(stream:didStopWithError:))]
        fn stopped(&self, _stream: &SCStream, error: &NSError) {
            *self.ivars().stopped.lock().unwrap() = Some(describe(error));
        }
    }
);

impl Output {
    fn new() -> Retained<Self> {
        unsafe { msg_send![Self::alloc(), init] }
    }
}

fn publish_image(image: &CVPixelBuffer) {
    let (width, height) = (CVPixelBufferGetWidthOfPlane(image, 0), CVPixelBufferGetHeightOfPlane(image, 0));
    let mut frame = new_frame(width, height);
    unsafe {
        if CVPixelBufferLockBaseAddress(image, CVPixelBufferLockFlags::ReadOnly) != 0 {
            return;
        }
        let mut out = &mut frame[HEADER_LEN..];
        for (plane, rows) in [(0, height), (1, height / 2)] {
            let base = CVPixelBufferGetBaseAddressOfPlane(image, plane) as *const u8;
            let stride = CVPixelBufferGetBytesPerRowOfPlane(image, plane);
            for row in 0..rows {
                let (line, rest) = out.split_at_mut(width);
                line.copy_from_slice(std::slice::from_raw_parts(base.add(row * stride), width));
                out = rest;
            }
        }
        CVPixelBufferUnlockBaseAddress(image, CVPixelBufferLockFlags::ReadOnly);
    }
    publish(frame);
}
