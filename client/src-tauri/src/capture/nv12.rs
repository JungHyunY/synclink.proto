//! BGRA 화면을 NV12(BT.709, 제한 범위)로 바꾼다. NV12는 밝기를 모두 싣고 색은 2×2 픽셀마다 하나씩 싣는다.

pub fn len(width: usize, height: usize) -> usize {
    width * height * 3 / 2
}

/// 비율을 지키며 `max_width` 안에 들어가는 크기. NV12에 맞게 짝수로 만든다.
pub fn fit(width: usize, height: usize, max_width: usize) -> (usize, usize) {
    let out_width = width.min(max_width);
    let out_height = height * out_width / width;
    ((out_width & !1).max(2), (out_height & !1).max(2))
}

/// 인코더가 밀리지 않고 처리하는 양. 더 큰 화면은 초당 장면 수를 줄인다.
const PIXELS_PER_SECOND: usize = 170_000_000;

pub fn paced(width: usize, height: usize, fps: u32) -> u32 {
    fps.min((PIXELS_PER_SECOND / (width * height)) as u32).max(10)
}

pub struct Bgra<'a> {
    pub data: &'a [u8],
    /// 한 줄의 바이트 수. 너비 × 4보다 클 수 있다.
    pub stride: usize,
    pub width: usize,
    pub height: usize,
}

/// `out`은 `len(width, height)` 바이트여야 한다. 크기가 다르면 줄이면서 변환한다.
pub fn convert(source: &Bgra, width: usize, height: usize, out: &mut [u8]) {
    let (luma, chroma) = out.split_at_mut(width * height);
    let threads = std::thread::available_parallelism().map_or(1, |n| n.get()).clamp(1, 4);
    let rows_per_part = (height / 2).div_ceil(threads) * 2;
    std::thread::scope(|scope| {
        let parts = luma
            .chunks_mut(rows_per_part * width)
            .zip(chroma.chunks_mut(rows_per_part / 2 * width))
            .enumerate();
        for (index, (luma, chroma)) in parts {
            scope.spawn(move || convert_rows(source, (width, height), index * rows_per_part, luma, chroma));
        }
    });
}

/// 결과의 `first_row`번째 줄부터 `luma`가 담는 만큼 변환한다.
fn convert_rows(source: &Bgra, (width, height): (usize, usize), first_row: usize, luma: &mut [u8], chroma: &mut [u8]) {
    let scaled = (source.width, source.height) != (width, height);
    let mut rows = [vec![0u8; width * 4], vec![0u8; width * 4]];
    let pairs = luma.chunks_exact_mut(width * 2).zip(chroma.chunks_exact_mut(width));
    for (pair, (luma_rows, chroma_row)) in pairs.enumerate() {
        let y = first_row + pair * 2;
        for (offset, row) in rows.iter_mut().enumerate() {
            if scaled {
                shrink_row(source, (width, height), y + offset, row);
            } else {
                let start = (y + offset) * source.stride;
                row.copy_from_slice(&source.data[start..start + width * 4]);
            }
        }
        let (top, bottom) = luma_rows.split_at_mut(width);
        for (row, luma_row) in rows.iter().zip([top, bottom]) {
            for (pixel, y) in row.chunks_exact(4).zip(luma_row) {
                let (b, g, r) = (pixel[0] as u32, pixel[1] as u32, pixel[2] as u32);
                *y = (((47 * r + 157 * g + 16 * b + 128) >> 8) + 16) as u8;
            }
        }
        let blocks = rows[0].chunks_exact(8).zip(rows[1].chunks_exact(8));
        for ((top, bottom), uv) in blocks.zip(chroma_row.chunks_exact_mut(2)) {
            let sum = |channel: usize| {
                (top[channel] as i32 + top[channel + 4] as i32 + bottom[channel] as i32 + bottom[channel + 4] as i32 + 2) >> 2
            };
            let (b, g, r) = (sum(0), sum(1), sum(2));
            uv[0] = (((-26 * r - 86 * g + 112 * b + 128) >> 8) + 128) as u8;
            uv[1] = (((112 * r - 102 * g - 10 * b + 128) >> 8) + 128) as u8;
        }
    }
}

/// 줄인 화면의 한 줄. 픽셀마다 원본에서 덮는 영역의 네 점을 평균해 글자가 끊기지 않게 한다.
fn shrink_row(source: &Bgra, (width, height): (usize, usize), y: usize, row: &mut [u8]) {
    let line = |quarter: usize| {
        let source_y = (y * 4 + quarter) * source.height / (height * 4);
        &source.data[source_y * source.stride..][..source.width * 4]
    };
    let (upper, lower) = (line(1), line(3));
    for (x, out) in row.chunks_exact_mut(4).enumerate() {
        let left = (x * 4 + 1) * source.width / (width * 4) * 4;
        let right = (x * 4 + 3) * source.width / (width * 4) * 4;
        for channel in 0..3 {
            let sum = upper[left + channel] as u32
                + upper[right + channel] as u32
                + lower[left + channel] as u32
                + lower[right + channel] as u32;
            out[channel] = ((sum + 2) >> 2) as u8;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn solid(width: usize, height: usize, bgr: [u8; 3], to: (usize, usize)) -> (u8, u8, u8) {
        let stride = width * 4 + 16;
        let mut data = vec![0; stride * height];
        for row in data.chunks_exact_mut(stride) {
            row[..width * 4].chunks_exact_mut(4).for_each(|p| p[..3].copy_from_slice(&bgr));
        }
        let mut out = vec![0; len(to.0, to.1)];
        convert(&Bgra { data: &data, stride, width, height }, to.0, to.1, &mut out);
        let (luma, chroma) = out.split_at(to.0 * to.1);
        assert!(luma.iter().all(|&y| y == luma[0]), "uneven brightness");
        assert!(chroma.chunks(2).all(|uv| uv == &chroma[..2]), "uneven color");
        (luma[0], chroma[0], chroma[1])
    }

    #[test]
    fn known_colors_get_their_bt709_values() {
        assert_eq!(solid(64, 32, [255, 255, 255], (64, 32)), (235, 128, 128));
        assert_eq!(solid(64, 32, [0, 0, 0], (64, 32)), (16, 128, 128));
        let (y, u, v) = solid(64, 32, [0, 0, 255], (64, 32));
        assert!(y.abs_diff(63) <= 1 && u.abs_diff(102) <= 1 && v.abs_diff(240) <= 1, "red became {y} {u} {v}");
    }

    #[test]
    fn shrinking_keeps_the_color_and_covers_every_row() {
        assert_eq!(solid(3024, 1964, [255, 255, 255], fit(3024, 1964, 1920)), (235, 128, 128));
    }

    #[test]
    fn picture_is_not_mirrored_or_shifted() {
        let (width, height) = (8, 4);
        let mut data = vec![0; width * height * 4];
        data[..4].copy_from_slice(&[255; 4]); // 왼쪽 위 한 점만 흰색
        let mut out = vec![0; len(width, height)];
        convert(&Bgra { data: &data, stride: width * 4, width, height }, width, height, &mut out);
        assert_eq!(out[0], 235);
        assert!(out[1..width * height].iter().all(|&y| y == 16));
    }

    #[test]
    fn size_keeps_the_ratio_and_is_even() {
        assert_eq!(fit(3024, 1964, 1920), (1920, 1246));
        assert_eq!(fit(1680, 1050, 1920), (1680, 1050));
        assert_eq!(fit(1367, 767, 1920), (1366, 766));
    }

    #[test]
    fn large_pictures_are_sent_less_often() {
        assert_eq!(paced(1920, 1246, 60), 60);
        assert_eq!(paced(2560, 1662, 60), 39);
        assert_eq!(paced(3840, 2160, 60), 20);
        assert_eq!(paced(3840, 2160, 15), 15);
    }
}
