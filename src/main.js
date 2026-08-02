// エントリポイント: rAF ループ・ハンドトラッキングの非同期キャッシュ・リサイズ・初期化
import { HandTracker } from './handTracker.js';
import { Game } from './game.js';

const canvas = document.getElementById('game-canvas');
const video = document.getElementById('video');

const game = new Game(canvas, video);

let tracker = null;
let latestHands = [];   // 最新の検出結果キャッシュ（描画ループは await しない）
let estimating = false; // estimateHands の多重実行防止

function resize() {
    game.resize(window.innerWidth, window.innerHeight);
}
window.addEventListener('resize', resize);
resize();

// 最初のユーザー操作で audio.resume() / recorder.start()（ボタン経由でも同じ処理が走る）
const onFirstInteraction = () => {
    game.handleFirstInteraction();
    document.removeEventListener('pointerdown', onFirstInteraction, true);
};
document.addEventListener('pointerdown', onFirstInteraction, true);

async function initTracking() {
    game.setLoading('カメラとハンドトラッキングモデルを準備中…');
    // 再試行時: 前回の detector / カメラストリームを解放してリークを防ぐ
    if (tracker) {
        try {
            tracker.dispose();
        } catch (e) { /* 解放失敗でも続行 */ }
        tracker = null;
    }
    try {
        tracker = new HandTracker();
        await tracker.initialize();
        latestHands = [];
        game.setLoaded();
    } catch (err) {
        console.error('Initialization failed:', err);
        // 途中まで生成された detector / ストリームも後始末する
        if (tracker) {
            try {
                tracker.dispose();
            } catch (e) { /* 解放失敗でも続行 */ }
        }
        tracker = null;
        game.setLoadError(err);
    }
}

// エラー画面の再試行ボタン
const retryBtn = document.getElementById('btn-error-retry');
if (retryBtn) {
    retryBtn.addEventListener('click', () => {
        initTracking();
    });
}

// rAF メインループ。dt は秒（上限 0.05s にクランプ）
let last = performance.now();
function loop(now) {
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
    last = now;

    // ハンドトラッキングは非同期のまま最新結果をキャッシュ（ループは止めない）
    if (tracker && tracker.isReady && !estimating) {
        estimating = true;
        tracker.getHands()
            .then((hands) => { latestHands = hands || []; })
            .catch(() => { latestHands = []; })
            .finally(() => { estimating = false; });
    }

    try {
        game.update(dt, latestHands);
        game.draw();
    } catch (err) {
        // 1 フレームの失敗でループを止めない
        console.error('Game loop error:', err);
    }

    requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

initTracking();
