// ShareSystem: ハイスコア管理（localStorage）・スコアカード画像生成・X シェア
// スコアカードは 1200x630（OGP サイズ）のダークネオン調。画像アセット不使用、全て Canvas 描画。

const STORAGE_PREFIX = 'httd_highscore_';   // + mode ('endless' | 'timeattack')
const CARD_W = 1200;
const CARD_H = 630;

const COLOR_BG = '#050505';
const COLOR_CYAN = '#00f2ff';
const COLOR_GOLD = '#ffd700';

const MODE_LABELS = {
    endless: 'ENDLESS MODE',
    timeattack: 'TIME ATTACK 60s',
};

export class ShareSystem {
    constructor() {
        // localStorage が使えない環境（プライベートモード等）でも落ちないようメモリにフォールバック
        this._memory = {};
    }

    // ---- ハイスコア（localStorage） ----

    getHighScore(mode) {
        try {
            const raw = localStorage.getItem(STORAGE_PREFIX + mode);
            const n = parseInt(raw, 10);
            return Number.isFinite(n) && n > 0 ? n : (this._memory[mode] || 0);
        } catch (e) {
            return this._memory[mode] || 0;
        }
    }

    // スコアを提出し、更新後のハイスコアと新記録かどうかを返す
    submitScore(mode, score) {
        const prev = this.getHighScore(mode);
        const isNewRecord = score > prev;
        const highScore = isNewRecord ? score : prev;
        if (isNewRecord) {
            this._memory[mode] = highScore;
            try {
                localStorage.setItem(STORAGE_PREFIX + mode, String(highScore));
            } catch (e) {
                // 保存不可でもゲームは止めない（メモリ側に保持済み）
            }
        }
        return { highScore, isNewRecord };
    }

    // ---- スコアカード生成 ----

    // 1200x630 の PNG を生成して { blob, dataUrl } を返す。
    // snapshot: 合成済み canvas（省略可）。あれば右側に角丸で埋め込む。
    async makeScoreCard({ mode, score, kills, maxCombo, isNewRecord, snapshot }) {
        const canvas = document.createElement('canvas');
        canvas.width = CARD_W;
        canvas.height = CARD_H;
        const ctx = canvas.getContext('2d');

        this._drawBackground(ctx);

        const hasSnapshot = !!(snapshot && snapshot.width > 0 && snapshot.height > 0);
        if (hasSnapshot) {
            this._drawSnapshot(ctx, snapshot);
        }

        // テキスト領域（snapshot がある場合は左 62%、無ければ全幅中央寄せ）
        const textCenterX = hasSnapshot ? 380 : CARD_W / 2;

        this._drawTitle(ctx, textCenterX);
        this._drawModeLabel(ctx, textCenterX, mode);
        this._drawScore(ctx, textCenterX, score);
        this._drawStats(ctx, textCenterX, kills, maxCombo);
        if (isNewRecord) {
            this._drawNewRecordBadge(ctx, textCenterX);
        }
        this._drawHashtag(ctx);
        this._drawFrame(ctx);

        const dataUrl = canvas.toDataURL('image/png');
        const blob = await new Promise((resolve) => {
            canvas.toBlob((b) => resolve(b), 'image/png');
        });
        return { blob, dataUrl };
    }

    // ---- ダウンロード / シェア ----

    download(blob, filename) {
        if (!blob) return;
        try {
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename || 'scorecard.png';
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 10000);
        } catch (e) {
            console.warn('ShareSystem: download failed', e);
        }
    }

    // X (Twitter) の投稿画面を開く
    shareToX({ mode, score }) {
        const url = location.origin + location.pathname;
        const modeName = mode === 'timeattack' ? 'タイムアタック' : 'エンドレス';
        const text = `ハンドトラッキングTD（${modeName}）で ${this._formatScore(score)} 点獲得！ 手をかざして遊ぶタワーディフェンス🖐️ #ハンドトラッキングTD`;
        const intent = 'https://twitter.com/intent/tweet'
            + '?text=' + encodeURIComponent(text)
            + '&url=' + encodeURIComponent(url);
        window.open(intent, '_blank', 'noopener,noreferrer,width=600,height=500');
    }

    // ---- 内部描画ヘルパー ----

    _formatScore(score) {
        return Math.max(0, Math.floor(score || 0)).toLocaleString('en-US');
    }

    _drawBackground(ctx) {
        // ベース + 上下のネオングラデーション
        ctx.fillStyle = COLOR_BG;
        ctx.fillRect(0, 0, CARD_W, CARD_H);

        const gradTop = ctx.createLinearGradient(0, 0, 0, 260);
        gradTop.addColorStop(0, 'rgba(0, 242, 255, 0.14)');
        gradTop.addColorStop(1, 'rgba(0, 242, 255, 0)');
        ctx.fillStyle = gradTop;
        ctx.fillRect(0, 0, CARD_W, 260);

        const gradBottom = ctx.createLinearGradient(0, CARD_H - 220, 0, CARD_H);
        gradBottom.addColorStop(0, 'rgba(178, 107, 255, 0)');
        gradBottom.addColorStop(1, 'rgba(178, 107, 255, 0.12)');
        ctx.fillStyle = gradBottom;
        ctx.fillRect(0, CARD_H - 220, CARD_W, 220);

        // 遠近グリッド風の横線・縦線（下半分）
        ctx.strokeStyle = 'rgba(0, 242, 255, 0.08)';
        ctx.lineWidth = 1;
        for (let y = 340; y < CARD_H; y += 36) {
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(CARD_W, y);
            ctx.stroke();
        }
        for (let x = 0; x <= CARD_W; x += 60) {
            ctx.beginPath();
            ctx.moveTo(x, 340);
            ctx.lineTo(x, CARD_H);
            ctx.stroke();
        }

        // グロー粒（半透明の重ね円。shadowBlur は使わない）
        const dots = [
            [120, 90, COLOR_CYAN], [1080, 140, COLOR_GOLD], [980, 60, COLOR_CYAN],
            [200, 540, '#b26bff'], [1120, 500, COLOR_CYAN], [80, 400, COLOR_GOLD],
        ];
        for (const [x, y, color] of dots) {
            for (let r = 14; r >= 4; r -= 5) {
                ctx.globalAlpha = 0.05;
                ctx.fillStyle = color;
                ctx.beginPath();
                ctx.arc(x, y, r, 0, Math.PI * 2);
                ctx.fill();
            }
            ctx.globalAlpha = 0.6;
            ctx.beginPath();
            ctx.arc(x, y, 2, 0, Math.PI * 2);
            ctx.fill();
            ctx.globalAlpha = 1;
        }
    }

    _drawFrame(ctx) {
        // 外周のネオン枠（二重線）
        ctx.strokeStyle = 'rgba(0, 242, 255, 0.55)';
        ctx.lineWidth = 3;
        this._roundRectPath(ctx, 14, 14, CARD_W - 28, CARD_H - 28, 18);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(0, 242, 255, 0.18)';
        ctx.lineWidth = 8;
        this._roundRectPath(ctx, 14, 14, CARD_W - 28, CARD_H - 28, 18);
        ctx.stroke();

        // 四隅のアクセント
        ctx.strokeStyle = COLOR_GOLD;
        ctx.lineWidth = 3;
        const s = 26, m = 30;
        const corners = [
            [m, m, 1, 1], [CARD_W - m, m, -1, 1],
            [m, CARD_H - m, 1, -1], [CARD_W - m, CARD_H - m, -1, -1],
        ];
        for (const [cx, cy, dx, dy] of corners) {
            ctx.beginPath();
            ctx.moveTo(cx + dx * s, cy);
            ctx.lineTo(cx, cy);
            ctx.lineTo(cx, cy + dy * s);
            ctx.stroke();
        }
    }

    _drawTitle(ctx, centerX) {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'alphabetic';
        // グロー（半透明の重ね描き）
        ctx.font = 'bold 44px "Segoe UI", "Hiragino Sans", "Noto Sans JP", sans-serif';
        ctx.globalAlpha = 0.25;
        ctx.fillStyle = COLOR_CYAN;
        for (let i = 0; i < 3; i++) ctx.fillText('ハンドトラッキングTD', centerX, 96);
        ctx.globalAlpha = 1;
        ctx.fillStyle = '#eafcff';
        ctx.fillText('ハンドトラッキングTD', centerX, 96);

        ctx.font = '600 18px "Segoe UI", sans-serif';
        ctx.fillStyle = 'rgba(0, 242, 255, 0.7)';
        ctx.fillText('HAND TRACKING TOWER DEFENCE', centerX, 126);
    }

    _drawModeLabel(ctx, centerX, mode) {
        const label = MODE_LABELS[mode] || String(mode || '').toUpperCase();
        ctx.font = 'bold 26px "Segoe UI", sans-serif';
        const w = ctx.measureText(label).width + 48;
        const x = centerX - w / 2, y = 156, h = 42;
        ctx.fillStyle = 'rgba(0, 242, 255, 0.10)';
        this._roundRectPath(ctx, x, y, w, h, 21);
        ctx.fill();
        ctx.strokeStyle = 'rgba(0, 242, 255, 0.5)';
        ctx.lineWidth = 2;
        this._roundRectPath(ctx, x, y, w, h, 21);
        ctx.stroke();
        ctx.fillStyle = COLOR_CYAN;
        ctx.textAlign = 'center';
        ctx.fillText(label, centerX, y + 30);
    }

    _drawScore(ctx, centerX, score) {
        const text = this._formatScore(score);
        // 文字数に応じて縮小（枠からはみ出さないように）
        const size = text.length > 7 ? 118 : 148;
        ctx.textAlign = 'center';

        ctx.font = '600 24px "Segoe UI", sans-serif';
        ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
        ctx.fillText('SCORE', centerX, 258);

        ctx.font = `900 ${size}px "Segoe UI", "Arial Black", sans-serif`;
        // グロー
        ctx.globalAlpha = 0.22;
        ctx.fillStyle = COLOR_GOLD;
        for (let i = 0; i < 4; i++) ctx.fillText(text, centerX, 392);
        ctx.globalAlpha = 1;
        // 本体（金→白のグラデーション）
        const grad = ctx.createLinearGradient(0, 392 - size, 0, 392);
        grad.addColorStop(0, '#fff6c8');
        grad.addColorStop(0.5, COLOR_GOLD);
        grad.addColorStop(1, '#ff9500');
        ctx.fillStyle = grad;
        ctx.fillText(text, centerX, 392);
        // 下線
        ctx.strokeStyle = 'rgba(255, 215, 0, 0.4)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(centerX - 260, 416);
        ctx.lineTo(centerX + 260, 416);
        ctx.stroke();
    }

    _drawStats(ctx, centerX, kills, maxCombo) {
        const stats = [
            { label: 'KILLS', value: this._formatScore(kills) },
            { label: 'MAX COMBO', value: this._formatScore(maxCombo) + 'x' },
        ];
        const boxW = 240, boxH = 96, gap = 32, y = 452;
        const totalW = boxW * stats.length + gap;
        let x = centerX - totalW / 2;
        for (const stat of stats) {
            ctx.fillStyle = 'rgba(255, 255, 255, 0.04)';
            this._roundRectPath(ctx, x, y, boxW, boxH, 12);
            ctx.fill();
            ctx.strokeStyle = 'rgba(0, 242, 255, 0.3)';
            ctx.lineWidth = 1.5;
            this._roundRectPath(ctx, x, y, boxW, boxH, 12);
            ctx.stroke();

            ctx.textAlign = 'center';
            ctx.font = '600 17px "Segoe UI", sans-serif';
            ctx.fillStyle = 'rgba(0, 242, 255, 0.75)';
            ctx.fillText(stat.label, x + boxW / 2, y + 32);
            ctx.font = '800 42px "Segoe UI", sans-serif';
            ctx.fillStyle = '#ffffff';
            ctx.fillText(stat.value, x + boxW / 2, y + 78);

            x += boxW + gap;
        }
    }

    _drawNewRecordBadge(ctx, centerX) {
        ctx.save();
        const bx = centerX + 236, by = 208;
        ctx.translate(bx, by);
        ctx.rotate(-0.12);
        ctx.font = 'bold 24px "Segoe UI", sans-serif';
        const text = '★ NEW RECORD ★';
        const w = ctx.measureText(text).width + 40, h = 44;
        // グロー
        ctx.globalAlpha = 0.25;
        ctx.fillStyle = COLOR_GOLD;
        this._roundRectPath(ctx, -w / 2 - 4, -h / 2 - 4, w + 8, h + 8, 12);
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.fillStyle = COLOR_GOLD;
        this._roundRectPath(ctx, -w / 2, -h / 2, w, h, 10);
        ctx.fill();
        ctx.fillStyle = '#1a1200';
        ctx.textAlign = 'center';
        ctx.fillText(text, 0, 8);
        ctx.restore();
    }

    _drawHashtag(ctx) {
        ctx.textAlign = 'center';
        ctx.font = '600 22px "Segoe UI", "Hiragino Sans", "Noto Sans JP", sans-serif';
        ctx.fillStyle = 'rgba(0, 242, 255, 0.85)';
        ctx.fillText('#ハンドトラッキングTD', CARD_W / 2, CARD_H - 36);
    }

    // snapshot canvas を右側に角丸クリップで埋め込む（cover フィット）
    _drawSnapshot(ctx, snapshot) {
        const dw = 400, dh = 460;
        const dx = CARD_W - dw - 60, dy = (CARD_H - dh) / 2;
        ctx.save();
        this._roundRectPath(ctx, dx, dy, dw, dh, 18);
        ctx.clip();
        ctx.fillStyle = '#000';
        ctx.fillRect(dx, dy, dw, dh);
        try {
            const scale = Math.max(dw / snapshot.width, dh / snapshot.height);
            const sw = snapshot.width * scale, sh = snapshot.height * scale;
            ctx.drawImage(snapshot, dx + (dw - sw) / 2, dy + (dh - sh) / 2, sw, sh);
        } catch (e) {
            // 描画不可（汚染 canvas 等）でも枠だけは残す
        }
        // 上から薄暗いビネット
        const grad = ctx.createLinearGradient(dx, dy, dx, dy + dh);
        grad.addColorStop(0, 'rgba(5, 5, 5, 0.35)');
        grad.addColorStop(0.3, 'rgba(5, 5, 5, 0)');
        grad.addColorStop(0.75, 'rgba(5, 5, 5, 0)');
        grad.addColorStop(1, 'rgba(5, 5, 5, 0.45)');
        ctx.fillStyle = grad;
        ctx.fillRect(dx, dy, dw, dh);
        ctx.restore();
        // ネオン枠
        ctx.strokeStyle = 'rgba(0, 242, 255, 0.6)';
        ctx.lineWidth = 2.5;
        this._roundRectPath(ctx, dx, dy, dw, dh, 18);
        ctx.stroke();
    }

    // roundRect 互換ヘルパー（古い環境向けフォールバック付き）
    _roundRectPath(ctx, x, y, w, h, r) {
        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') {
            ctx.roundRect(x, y, w, h, r);
            return;
        }
        const rr = Math.min(r, w / 2, h / 2);
        ctx.moveTo(x + rr, y);
        ctx.arcTo(x + w, y, x + w, y + h, rr);
        ctx.arcTo(x + w, y + h, x, y + h, rr);
        ctx.arcTo(x, y + h, x, y, rr);
        ctx.arcTo(x, y, x + w, y, rr);
        ctx.closePath();
    }
}
