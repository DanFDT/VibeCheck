/*
 * resize.js
 *
 * Shrinks a photo in the browser before it is uploaded.
 *
 * A phone photo is 3 to 5 MB. Supabase's free tier allows 1 GB of storage
 * and 5 GB of downloads a month, so full size photos would run out after a
 * few hundred posts and about a hundred feed loads. Drawn onto a canvas at
 * 1440px on the long edge and saved as JPEG at 0.82 quality, the same
 * photo is about 250 KB and looks the same on any phone screen.
 *
 * createImageBitmap with imageOrientation 'from-image' applies the EXIF
 * rotation, so a portrait phone photo does not come out sideways.
 */

const DEFAULTS = { maxEdge: 1440, quality: 0.82 };

async function decode(file) {
    if ('createImageBitmap' in window) {
        try {
            return await createImageBitmap(file, { imageOrientation: 'from-image' });
        } catch (err) {
            // Fall through to <img>, which some formats need.
        }
    }
    const url = URL.createObjectURL(file);
    try {
        const img = new Image();
        img.decoding = 'async';
        img.src = url;
        await img.decode();
        return img;
    } finally {
        URL.revokeObjectURL(url);
    }
}

function canvasToBlob(canvas, quality) {
    return new Promise((resolve, reject) => {
        canvas.toBlob(
            (blob) => (blob ? resolve(blob) : reject(new Error('Could not encode the photo.'))),
            'image/jpeg',
            quality
        );
    });
}

/*
 * Returns { file, w, h }: the file to upload and its size in pixels.
 *
 * `square: true` centre-crops to a square first, for profile pictures.
 * If the browser cannot decode the photo (some HEIC files), the original
 * goes up unchanged rather than failing the post.
 */
export async function resizeImage(file, options = {}) {
    const { maxEdge, quality, square } = { ...DEFAULTS, ...options };

    let source;
    try {
        source = await decode(file);
    } catch (err) {
        console.warn('[vibecheck] could not decode for resizing, uploading as is:', err);
        return { file, w: 0, h: 0 };
    }

    const fullW = source.width || source.naturalWidth;
    const fullH = source.height || source.naturalHeight;

    // The part of the photo to keep: all of it, or the centre square.
    const side = Math.min(fullW, fullH);
    const crop = square
        ? { x: (fullW - side) / 2, y: (fullH - side) / 2, w: side, h: side }
        : { x: 0, y: 0, w: fullW, h: fullH };

    const scale = Math.min(1, maxEdge / Math.max(crop.w, crop.h));
    const w = Math.round(crop.w * scale);
    const h = Math.round(crop.h * scale);

    // Already small and already a JPEG: re-encoding would only lose quality.
    if (!square && scale === 1 && file.type === 'image/jpeg' && file.size < 500 * 1024) {
        if (source.close) source.close();
        return { file, w, h };
    }

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    // JPEG has no transparency; a PNG with a clear background would
    // otherwise turn black.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, crop.x, crop.y, crop.w, crop.h, 0, 0, w, h);
    if (source.close) source.close();

    const blob = await canvasToBlob(canvas, quality);

    // If the "smaller" version is somehow bigger, keep the original.
    if (!square && blob.size >= file.size && scale === 1) return { file, w, h };

    const name = (file.name || 'photo').replace(/\.[^.]+$/, '') + '.jpg';
    return { file: new File([blob], name, { type: 'image/jpeg' }), w, h };
}
