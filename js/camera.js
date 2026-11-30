/*
 * camera.js
 *
 * A live camera viewfinder for the New post page on a phone, so a photo
 * can be taken right there instead of going out to another app.
 *
 * getUserMedia streams the camera into a <video>. The shutter copies the
 * frame on screen into a canvas, cropped to the same 3:4 the viewfinder
 * shows, so the photo is exactly what you saw, and hands it back as a
 * JPEG File, the same thing a file picker gives.
 *
 * The camera is switched off whenever it is not on screen: after a photo
 * is taken, when the tab is hidden, and when the page is left. A camera
 * light that stays on with nothing showing would be alarming.
 *
 * Browsers only allow this on https or localhost, and the person has to
 * say yes once. If either fails, start() returns false and compose.js
 * keeps the plain Camera and Gallery buttons instead.
 */

const RATIO = 3 / 4;   // width / height of the viewfinder and the photo

export function createCamera({ box, video, shutter, flip, onPhoto }) {
    let stream = null;
    let facing = 'environment';   // the back camera first
    let starting = null;

    function supported() {
        return Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
    }

    async function start() {
        if (!supported()) return false;
        if (stream) return true;
        if (starting) return starting;

        starting = (async () => {
            try {
                stream = await navigator.mediaDevices.getUserMedia({
                    audio: false,
                    video: {
                        facingMode: { ideal: facing },
                        width: { ideal: 1440 },
                        height: { ideal: 1920 },
                    },
                });
            } catch (err) {
                // Refused, no camera, or already in use: fall back quietly.
                console.info('[vibecheck] camera not available:', err.name);
                stream = null;
                return false;
            } finally {
                starting = null;
            }
            video.srcObject = stream;
            // The front camera is shown mirrored, the way people expect to
            // see themselves; the photo itself is not.
            video.classList.toggle('is-mirrored', facing === 'user');
            try { await video.play(); } catch (err) { /* autoplay of a muted video is allowed */ }
            box.hidden = false;
            return true;
        })();
        return starting;
    }

    function stop() {
        if (stream) {
            for (const track of stream.getTracks()) track.stop();
        }
        stream = null;
        video.srcObject = null;
    }

    /* The frame on screen, cropped to 3:4 from the middle, as a JPEG. */
    function capture() {
        const w = video.videoWidth;
        const h = video.videoHeight;
        if (!w || !h) return;

        let cropW = w;
        let cropH = h;
        if (w / h > RATIO) cropW = Math.round(h * RATIO);
        else cropH = Math.round(w / RATIO);

        const canvas = document.createElement('canvas');
        canvas.width = cropW;
        canvas.height = cropH;
        canvas.getContext('2d').drawImage(
            video,
            (w - cropW) / 2, (h - cropH) / 2, cropW, cropH,
            0, 0, cropW, cropH
        );

        canvas.toBlob((blob) => {
            if (!blob) return;
            stop();
            onPhoto(new File([blob], `camera-${Date.now()}.jpg`, { type: 'image/jpeg' }));
        }, 'image/jpeg', 0.9);
    }

    async function switchCamera() {
        facing = facing === 'environment' ? 'user' : 'environment';
        stop();
        const ok = await start();
        // A phone with only one camera: go back to the one that worked.
        if (!ok) {
            facing = facing === 'environment' ? 'user' : 'environment';
            await start();
        }
    }

    shutter.addEventListener('click', capture);
    flip.addEventListener('click', switchCamera);

    // Off while the tab is hidden; back on when it returns, if the
    // viewfinder is still what the page is showing.
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) stop();
        else if (!box.hidden && box.offsetParent !== null) start();
    });
    window.addEventListener('pagehide', stop);

    return { start, stop, supported };
}
