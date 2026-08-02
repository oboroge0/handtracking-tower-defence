// ハイライトクリップ録画 (HighlightRecorder)
// カメラ映像(鏡像 cover) + ゲーム canvas をオフスクリーン canvas に合成し、
// MediaRecorder でローリング録画する。失敗してもゲーム本体は止めない。

const CLIP_WIDTH = 1280;
const CLIP_HEIGHT = 720;
const CAPTURE_FPS = 30;
const TIMESLICE_MS = 1000;
const ROLLING_CHUNKS = 12; // 直近 ~12 秒分を保持（先頭チャンクは常に保持）

const MIME_CANDIDATES = [
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
];

export class HighlightRecorder {
    constructor({ video, gameCanvas }) {
        this.video = video;
        this.gameCanvas = gameCanvas;

        this.offscreen = null;
        this.offCtx = null;
        this.recorder = null;
        this.stream = null;
        this.mimeType = '';

        this.headChunk = null;      // WebM ヘッダを含む最初のチャンク（常に保持）
        this.chunks = [];           // 以降のローリングチャンク
        this.recording = false;
        this.rafId = 0;

        this._supported = this._detectSupport();
    }

    _detectSupport() {
        try {
            if (typeof MediaRecorder === 'undefined') return false;
            if (!this.video || !this.gameCanvas) return false;
            const test = document.createElement('canvas');
            if (typeof test.captureStream !== 'function') return false;
            this.mimeType = MIME_CANDIDATES.find((m) => {
                try {
                    return MediaRecorder.isTypeSupported(m);
                } catch (e) {
                    return false;
                }
            }) || '';
            return true;
        } catch (e) {
            return false;
        }
    }

    isSupported() {
        return this._supported;
    }

    start() {
        if (!this._supported || this.recording) return;
        try {
            this.offscreen = document.createElement('canvas');
            this.offscreen.width = CLIP_WIDTH;
            this.offscreen.height = CLIP_HEIGHT;
            this.offCtx = this.offscreen.getContext('2d');
            if (!this.offCtx) throw new Error('no 2d context');

            this.stream = this.offscreen.captureStream(CAPTURE_FPS);
            const options = this.mimeType ? { mimeType: this.mimeType } : undefined;
            this.recorder = new MediaRecorder(this.stream, options);

            this.headChunk = null;
            this.chunks = [];

            this.recorder.ondataavailable = (e) => {
                if (!e.data || e.data.size === 0) return;
                if (!this.headChunk) {
                    this.headChunk = e.data;
                    return;
                }
                this.chunks.push(e.data);
                if (this.chunks.length > ROLLING_CHUNKS) {
                    this.chunks.shift();
                }
            };
            this.recorder.onerror = () => {
                this._teardown();
            };

            this.recorder.start(TIMESLICE_MS);
            this.recording = true;
            this._composeLoop();
        } catch (e) {
            console.warn('HighlightRecorder: start failed', e);
            this._supported = false;
            this._teardown();
        }
    }

    stop() {
        this._teardown();
    }

    _teardown() {
        this.recording = false;
        if (this.rafId) {
            cancelAnimationFrame(this.rafId);
            this.rafId = 0;
        }
        try {
            if (this.recorder && this.recorder.state !== 'inactive') {
                this.recorder.stop();
            }
        } catch (e) { /* 無視 */ }
        try {
            if (this.stream) {
                this.stream.getTracks().forEach((t) => t.stop());
            }
        } catch (e) { /* 無視 */ }
        this.recorder = null;
        this.stream = null;
    }

    // 毎フレーム: カメラ映像を鏡像 cover で全面描画 → ゲーム canvas を全面合成
    _composeLoop() {
        if (!this.recording) return;
        const ctx = this.offCtx;
        try {
            ctx.fillStyle = '#050505';
            ctx.fillRect(0, 0, CLIP_WIDTH, CLIP_HEIGHT);

            const v = this.video;
            if (v && v.readyState >= 2 && v.videoWidth > 0) {
                const scale = Math.max(CLIP_WIDTH / v.videoWidth, CLIP_HEIGHT / v.videoHeight);
                const dw = v.videoWidth * scale;
                const dh = v.videoHeight * scale;
                const dx = (CLIP_WIDTH - dw) / 2;
                const dy = (CLIP_HEIGHT - dh) / 2;
                ctx.save();
                ctx.translate(CLIP_WIDTH, 0);
                ctx.scale(-1, 1);
                // 鏡像座標系では dx を右端基準に反転
                ctx.drawImage(v, CLIP_WIDTH - dx - dw, dy, dw, dh);
                ctx.restore();
            }

            const g = this.gameCanvas;
            if (g && g.width > 0 && g.height > 0) {
                ctx.drawImage(g, 0, 0, CLIP_WIDTH, CLIP_HEIGHT);
            }
        } catch (e) {
            // 描画失敗はスキップして次フレームへ（録画は継続）
        }
        this.rafId = requestAnimationFrame(() => this._composeLoop());
    }

    // 直近クリップを webm Blob で返す。取得できなければ null。
    async getClip() {
        try {
            if (!this.recording || !this.recorder) {
                return this._buildBlob();
            }
            // 録画中: バッファ中のデータをフラッシュしてから組み立てる
            await new Promise((resolve) => {
                let done = false;
                const finish = () => {
                    if (done) return;
                    done = true;
                    resolve();
                };
                const timer = setTimeout(finish, 500);
                try {
                    const rec = this.recorder;
                    const prev = rec.ondataavailable;
                    rec.ondataavailable = (e) => {
                        try {
                            if (prev) prev(e);
                        } finally {
                            rec.ondataavailable = prev;
                            clearTimeout(timer);
                            finish();
                        }
                    };
                    rec.requestData();
                } catch (e) {
                    clearTimeout(timer);
                    finish();
                }
            });
            return this._buildBlob();
        } catch (e) {
            console.warn('HighlightRecorder: getClip failed', e);
            return null;
        }
    }

    _buildBlob() {
        if (!this.headChunk) return null;
        const type = this.mimeType || 'video/webm';
        return new Blob([this.headChunk, ...this.chunks], { type });
    }

    downloadClip(blob, filename) {
        try {
            if (!blob) return;
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename || 'highlight.webm';
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 10000);
        } catch (e) {
            console.warn('HighlightRecorder: download failed', e);
        }
    }

    // navigator.share (files) が使えれば共有して true、不可/失敗なら false
    async shareClip(blob) {
        try {
            if (!blob || !navigator.share || !navigator.canShare) return false;
            const file = new File([blob], 'highlight.webm', { type: blob.type || 'video/webm' });
            if (!navigator.canShare({ files: [file] })) return false;
            await navigator.share({
                files: [file],
                title: 'ハンドトラッキングTD ハイライト',
            });
            return true;
        } catch (e) {
            // ユーザーキャンセル含め false
            return false;
        }
    }
}
