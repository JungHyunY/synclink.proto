//! DXGI Desktop Duplication. 화면이 바뀔 때만 새 프레임을 받는다.

use super::{nv12, publish_bgra, publish_screenshot, Settings};
use screenshots::{display_info::DisplayInfo, Screen};
use std::time::{Duration, Instant};
use windows::core::Interface;
use windows::Win32::Foundation::HMODULE;
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_UNKNOWN;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::DXGI_MODE_ROTATION_IDENTITY;
use windows::Win32::Graphics::Dxgi::*;

/// 화면 잠금이나 해상도 변경 뒤 캡처가 다시 될 때까지 기다리는 시간.
const RECOVERY_LIMIT: Duration = Duration::from_secs(10);

struct Duplicator {
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    duplication: IDXGIOutputDuplication,
    staging: Option<(ID3D11Texture2D, D3D11_TEXTURE2D_DESC)>,
}

pub fn run(display: &DisplayInfo, settings: impl Fn() -> Settings, running: impl Fn() -> bool) -> Result<(), String> {
    let monitor = display.raw_handle.0 as usize;
    let mut duplicator = Duplicator::new(monitor).map_err(|e| e.to_string())?;
    // 화면이 바뀌기 전까지는 프레임이 오지 않으므로 지금 화면을 먼저 보낸다.
    publish_screenshot(&Screen::new(display), settings().max_width as usize)?;
    while running() {
        let started = Instant::now();
        let Settings { max_width, fps } = settings();
        if let Err(error) = duplicator.publish_next(max_width as usize) {
            println!("⚠️ Screen capture interrupted: {error}");
            duplicator = reopen(monitor, &running)?;
        }
        let fps = duplicator.paced(max_width as usize, fps);
        std::thread::sleep(Duration::from_secs_f64(1.0 / fps as f64).saturating_sub(started.elapsed()));
    }
    Ok(())
}

fn reopen(monitor: usize, running: &impl Fn() -> bool) -> Result<Duplicator, String> {
    let started = Instant::now();
    loop {
        std::thread::sleep(Duration::from_millis(200));
        match Duplicator::new(monitor) {
            Ok(duplicator) => return Ok(duplicator),
            Err(error) if started.elapsed() > RECOVERY_LIMIT || !running() => return Err(error.to_string()),
            Err(_) => {}
        }
    }
}

impl Duplicator {
    fn new(monitor: usize) -> windows::core::Result<Self> {
        unsafe {
            let factory: IDXGIFactory1 = CreateDXGIFactory1()?;
            for adapter_index in 0.. {
                let adapter = factory.EnumAdapters1(adapter_index)?;
                for output_index in 0.. {
                    let Ok(output) = adapter.EnumOutputs(output_index) else { break };
                    if output.GetDesc()?.Monitor.0 as usize == monitor {
                        return Self::open(&adapter, &output.cast()?);
                    }
                }
            }
        }
        unreachable!("EnumAdapters1 returns an error after the last adapter")
    }

    unsafe fn open(adapter: &IDXGIAdapter1, output: &IDXGIOutput1) -> windows::core::Result<Self> {
        let (mut device, mut context) = (None, None);
        D3D11CreateDevice(
            adapter,
            D3D_DRIVER_TYPE_UNKNOWN,
            HMODULE::default(),
            D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            None,
            D3D11_SDK_VERSION,
            Some(&mut device),
            None,
            Some(&mut context),
        )?;
        let (device, context) = (device.unwrap(), context.unwrap());
        let duplication = output.DuplicateOutput(&device)?;
        if duplication.GetDesc().Rotation.0 > DXGI_MODE_ROTATION_IDENTITY.0 {
            return Err(DXGI_ERROR_UNSUPPORTED.into()); // 돌려놓은 화면은 돌리지 않은 그림으로 온다
        }
        Ok(Self { device, context, duplication, staging: None })
    }

    fn paced(&self, max_width: usize, fps: u32) -> u32 {
        let Some((_, desc)) = &self.staging else { return fps };
        let (width, height) = nv12::fit(desc.Width as usize, desc.Height as usize, max_width);
        nv12::paced(width, height, fps)
    }

    /// 화면이 바뀌었으면 프레임을 하나 내보낸다. 그대로면 아무것도 하지 않는다.
    fn publish_next(&mut self, max_width: usize) -> windows::core::Result<()> {
        unsafe {
            let mut info = DXGI_OUTDUPL_FRAME_INFO::default();
            let mut resource = None;
            match self.duplication.AcquireNextFrame(100, &mut info, &mut resource) {
                Err(e) if e.code() == DXGI_ERROR_WAIT_TIMEOUT => return Ok(()),
                other => other?,
            }
            // LastPresentTime이 0이면 마우스 포인터만 움직인 것이다.
            let copied = match resource {
                Some(resource) if info.LastPresentTime != 0 => self.copy_to_staging(&resource.cast()?).map(|()| true),
                _ => Ok(false),
            };
            self.duplication.ReleaseFrame()?;
            if copied? {
                self.publish_staging(max_width)?;
            }
        }
        Ok(())
    }

    unsafe fn copy_to_staging(&mut self, texture: &ID3D11Texture2D) -> windows::core::Result<()> {
        let mut desc = D3D11_TEXTURE2D_DESC::default();
        texture.GetDesc(&mut desc);
        if !matches!(&self.staging, Some((_, d)) if (d.Width, d.Height) == (desc.Width, desc.Height)) {
            desc.Usage = D3D11_USAGE_STAGING;
            desc.BindFlags = 0;
            desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
            desc.MiscFlags = 0;
            let mut staging = None;
            self.device.CreateTexture2D(&desc, None, Some(&mut staging))?;
            self.staging = staging.map(|texture| (texture, desc));
        }
        self.context.CopyResource(&self.staging.as_ref().unwrap().0, texture);
        Ok(())
    }

    unsafe fn publish_staging(&self, max_width: usize) -> windows::core::Result<()> {
        let (staging, desc) = self.staging.as_ref().unwrap();
        let (width, height) = (desc.Width as usize, desc.Height as usize);
        let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
        self.context.Map(staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))?;
        let stride = mapped.RowPitch as usize;
        let data = std::slice::from_raw_parts(mapped.pData as *const u8, stride * height);
        publish_bgra(&nv12::Bgra { data, stride, width, height }, max_width);
        self.context.Unmap(staging, 0);
        Ok(())
    }
}
