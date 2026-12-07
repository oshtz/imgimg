//! Thumbnails for stored image assets.
//!
//! A thumbnail lives next to its original under a deterministic name
//! (`<stem>.thumb.jpg`), so no database column is needed: the frontend derives
//! the thumbnail URL from the asset URL and falls back to the original when the
//! thumbnail is absent. Because thumbnails share the generation's filename
//! prefix, deleting a generation's assets removes them too.

use std::path::{Path, PathBuf};

use image::{DynamicImage, GenericImageView};

/// Longest edge of a thumbnail, in pixels.
pub const THUMB_MAX_EDGE: u32 = 512;
/// Originals at or below this size are served as-is; a thumbnail would not be
/// meaningfully smaller.
const MIN_SOURCE_EDGE: u32 = 640;
/// Do not read originals larger than this into memory to thumbnail them.
const MAX_SOURCE_BYTES: u64 = 96 * 1024 * 1024;
const THUMB_SUFFIX: &str = ".thumb.jpg";
const JPEG_QUALITY: u8 = 82;

/// File name of the thumbnail for an original file name, or `None` when the
/// file is not a thumbnailable image (or already is a thumbnail).
pub fn thumb_filename(original: &str) -> Option<String> {
    if original.ends_with(THUMB_SUFFIX) {
        return None;
    }
    let (stem, extension) = original.rsplit_once('.')?;
    if stem.is_empty() {
        return None;
    }
    match extension.to_ascii_lowercase().as_str() {
        "png" | "jpg" | "jpeg" | "webp" => Some(format!("{stem}{THUMB_SUFFIX}")),
        _ => None,
    }
}

/// Path of the thumbnail for an original asset path.
pub fn thumb_path(original: &Path) -> Option<PathBuf> {
    let name = original.file_name()?.to_str()?;
    Some(original.with_file_name(thumb_filename(name)?))
}

fn has_transparency(image: &DynamicImage) -> bool {
    if !image.color().has_alpha() {
        return false;
    }
    image.to_rgba8().pixels().any(|pixel| pixel.0[3] < 255)
}

/// Encode a JPEG thumbnail for image bytes.
///
/// Returns `None` when a thumbnail should not be made: the bytes are not a
/// decodable image, the image is already small, or it has transparency (a JPEG
/// would flatten the cut-out, so the original is used instead).
pub fn encode_thumbnail(bytes: &[u8]) -> Option<Vec<u8>> {
    let image = image::load_from_memory(bytes).ok()?;
    let (width, height) = image.dimensions();
    if width.max(height) <= MIN_SOURCE_EDGE || has_transparency(&image) {
        return None;
    }
    let scaled = image.thumbnail(THUMB_MAX_EDGE, THUMB_MAX_EDGE).to_rgb8();
    let mut out = Vec::new();
    let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, JPEG_QUALITY);
    encoder.encode_image(&scaled).ok()?;
    // Guard against pathological inputs where the "thumbnail" is no smaller.
    if out.len() >= bytes.len() {
        return None;
    }
    Some(out)
}

/// Create the thumbnail for a stored original if it does not exist yet.
/// Returns `true` when a thumbnail was written. Never fails the caller:
/// thumbnails are an optimisation, not part of the asset.
pub async fn ensure_for_path(original: &Path) -> bool {
    let Some(target) = thumb_path(original) else {
        return false;
    };
    if tokio::fs::try_exists(&target).await.unwrap_or(false) {
        return false;
    }
    match tokio::fs::metadata(original).await {
        Ok(metadata) if metadata.is_file() && metadata.len() <= MAX_SOURCE_BYTES => {}
        _ => return false,
    }
    let Ok(bytes) = tokio::fs::read(original).await else {
        return false;
    };
    let encoded = match tokio::task::spawn_blocking(move || encode_thumbnail(&bytes)).await {
        Ok(Some(encoded)) => encoded,
        _ => return false,
    };

    // Same atomic publish as assets: write a sibling temp file, then rename.
    let part = target.with_extension("jpg.part");
    if tokio::fs::write(&part, &encoded).await.is_err() {
        return false;
    }
    if tokio::fs::rename(&part, &target).await.is_err() {
        let _ = tokio::fs::remove_file(&part).await;
        return false;
    }
    true
}

/// Create missing thumbnails for everything already in the storage directory.
/// Returns how many were written. Runs one file at a time so it stays in the
/// background of a running app.
pub async fn backfill(storage_dir: &Path) -> usize {
    let Ok(mut entries) = tokio::fs::read_dir(storage_dir).await else {
        return 0;
    };
    let mut originals = Vec::new();
    while let Ok(Some(entry)) = entries.next_entry().await {
        let path = entry.path();
        if thumb_path(&path).is_some() {
            originals.push(path);
        }
    }
    let mut written = 0;
    for original in originals {
        if ensure_for_path(&original).await {
            written += 1;
        }
        tokio::task::yield_now().await;
    }
    written
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageFormat, Rgb, RgbImage, Rgba, RgbaImage};

    fn png_bytes(image: DynamicImage) -> Vec<u8> {
        let mut bytes = Vec::new();
        image
            .write_to(&mut std::io::Cursor::new(&mut bytes), ImageFormat::Png)
            .unwrap();
        bytes
    }

    fn noisy_rgb(width: u32, height: u32) -> DynamicImage {
        // Deterministic pseudo-noise so the PNG is not trivially compressible.
        DynamicImage::ImageRgb8(RgbImage::from_fn(width, height, |x, y| {
            let value = x
                .wrapping_mul(2_654_435_761)
                .wrapping_add(y.wrapping_mul(40_503))
                >> 13;
            Rgb([value as u8, (value >> 3) as u8, (value >> 6) as u8])
        }))
    }

    #[test]
    fn thumbnail_names_are_derived_only_for_image_originals() {
        assert_eq!(
            thumb_filename("gen_1_asset_a.png").as_deref(),
            Some("gen_1_asset_a.thumb.jpg")
        );
        assert_eq!(
            thumb_filename("gen_1_asset_a.JPEG").as_deref(),
            Some("gen_1_asset_a.thumb.jpg")
        );
        assert_eq!(thumb_filename("gen_1_asset_a.mp4"), None);
        assert_eq!(thumb_filename("gen_1_asset_a.thumb.jpg"), None);
        assert_eq!(thumb_filename("noextension"), None);
        assert_eq!(thumb_filename(".png"), None);
        assert_eq!(
            thumb_path(Path::new("/data/storage/gen_1_asset_a.webp")),
            Some(PathBuf::from("/data/storage/gen_1_asset_a.thumb.jpg"))
        );
    }

    #[test]
    fn large_opaque_images_get_a_bounded_jpeg_thumbnail() {
        let original = png_bytes(noisy_rgb(1600, 800));
        let thumb = encode_thumbnail(&original).expect("thumbnail");
        assert!(thumb.len() < original.len());
        let decoded = image::load_from_memory(&thumb).unwrap();
        assert_eq!(decoded.dimensions(), (512, 256));
        assert_eq!(image::guess_format(&thumb).unwrap(), ImageFormat::Jpeg);
    }

    #[test]
    fn small_transparent_and_invalid_inputs_are_skipped() {
        assert!(encode_thumbnail(&png_bytes(noisy_rgb(320, 320))).is_none());
        assert!(encode_thumbnail(b"not an image").is_none());

        let mut cutout = RgbaImage::from_pixel(1200, 1200, Rgba([10, 200, 30, 255]));
        cutout.put_pixel(5, 5, Rgba([0, 0, 0, 0]));
        assert!(encode_thumbnail(&png_bytes(DynamicImage::ImageRgba8(cutout))).is_none());

        // An alpha channel that is fully opaque is still thumbnailed.
        let opaque = DynamicImage::ImageRgba8(RgbaImage::from_fn(1200, 1200, |x, y| {
            Rgba([(x % 251) as u8, (y % 241) as u8, ((x ^ y) % 239) as u8, 255])
        }));
        assert!(encode_thumbnail(&png_bytes(opaque)).is_some());
    }

    #[tokio::test]
    async fn ensure_and_backfill_write_thumbnails_once() {
        let dir = std::env::temp_dir().join(format!("imgimg-thumbs-{}", uuid::Uuid::new_v4()));
        tokio::fs::create_dir_all(&dir).await.unwrap();
        let original = dir.join("gen_1_asset_a.png");
        tokio::fs::write(&original, png_bytes(noisy_rgb(1400, 1400)))
            .await
            .unwrap();
        tokio::fs::write(dir.join("gen_1_asset_b.mp4"), b"video")
            .await
            .unwrap();

        assert_eq!(backfill(&dir).await, 1);
        assert!(dir.join("gen_1_asset_a.thumb.jpg").exists());
        // Idempotent: nothing left to do, and thumbnails are not re-thumbnailed.
        assert_eq!(backfill(&dir).await, 0);
        assert!(!ensure_for_path(&original).await);
        assert!(!dir.join("gen_1_asset_a.thumb.thumb.jpg").exists());

        tokio::fs::remove_dir_all(&dir).await.unwrap();
    }
}
