// ジェスチャー判定モジュール
// hand-pose-detection の keypoints (640x480, flipHorizontal 済み) を解析し、
// 画面座標に変換した手の状態を返す。
// - 手スケール正規化: wrist(0) ↔ middleMcp(9) 距離で正規化
// - ヒステリシス: 状態遷移は閾値を N フレーム連続で満たした時のみ
// - pos は EMA（係数 ~0.5）で平滑化

// 入力キーポイント空間（handTracker.js の getUserMedia 設定と一致）
const SRC_W = 640;
const SRC_H = 480;

// 状態遷移に必要な連続フレーム数（ヒステリシス）
const HYSTERESIS_FRAMES = 3;

// pos の EMA 係数（新値の重み）
const EMA_ALPHA = 0.5;

// 拳判定: 4 指先の wrist からの正規化距離の合計（既存 checkGrabbing の改良）に加え、
// 全指が屈曲していること（ピースサイン等の誤検出防止）。
// 入り/出で閾値を分けてチラつきを抑える。
const FIST_ENTER_SUM = 6.2;   // これ未満で拳候補
const FIST_EXIT_SUM = 6.9;    // これ超えで拳解除候補
const FIST_ENTER_FINGER = 1.45; // 全指がこれ未満で拳候補
const FIST_EXIT_FINGER = 1.6;   // いずれかがこれ超えで拳解除候補

// パー判定: 全指（index/middle/ring/pinky）の tip-wrist 正規化距離が閾値超
const OPEN_ENTER_DIST = 1.75; // 各指がこれ超で伸展
const OPEN_EXIT_DIST = 1.55;  // これ未満で屈曲扱い

// ピース判定: index/middle 伸展 かつ ring/pinky 屈曲
const PEACE_EXT_DIST = 1.7;   // 伸展閾値（tip-wrist / handScale）
const PEACE_CURL_DIST = 1.45; // 屈曲閾値（これ未満で屈曲）

// 何フレーム見失ったら手ごとの状態を破棄するか
const STALE_FRAMES = 30;

function dist(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
}

export class GestureDetector {
    constructor() {
        // handedness ('Left'|'Right') → 手ごとの永続状態
        this.handStates = new Map();
    }

    /**
     * hands: estimateHands() の戻り値
     * viewW/viewH: 画面サイズ（pos, pointDir はこの座標系で返す）
     * 戻り値: [{ id, pos, isFist, isOpen, isPeace, pointDir }, ...]（最大 2）
     */
    analyze(hands, viewW, viewH) {
        const results = [];
        const seen = new Set();

        if (Array.isArray(hands)) {
            for (const hand of hands) {
                if (results.length >= 2) break;
                const res = this._analyzeHand(hand, viewW, viewH, seen);
                if (res) {
                    results.push(res);
                    seen.add(res.id);
                }
            }
        }

        // 見失った手の状態を経過フレームでクリーンアップ
        for (const [id, state] of this.handStates) {
            if (!seen.has(id)) {
                state.staleFrames++;
                if (state.staleFrames > STALE_FRAMES) this.handStates.delete(id);
            }
        }

        return results;
    }

    _analyzeHand(hand, viewW, viewH, takenIds) {
        if (!hand || !hand.keypoints || hand.keypoints.length < 21) return null;

        const kp = hand.keypoints;
        const wrist = kp[0];
        const middleMcp = kp[9];

        const handScale = dist(wrist, middleMcp);
        if (handScale <= 1e-6) return null;

        // id はフレーム内で一意にする。MediaPipe が両手を同一 handedness で返した場合、
        // 2 本目には逆ラベルを割り当て、状態オブジェクトの共有（ジッター/誤発射）を防ぐ。
        let id = hand.handedness === 'Left' ? 'Left' : 'Right';
        if (takenIds && takenIds.has(id)) {
            id = id === 'Left' ? 'Right' : 'Left';
            if (takenIds.has(id)) return null; // 両ラベル使用済み（通常あり得ない）
        }
        const state = this._getState(id);
        state.staleFrames = 0;

        // --- 生の（フレーム単位の）ジェスチャー判定 ---

        // 各指の伸展距離（tip-wrist / handScale）
        const dIndex = dist(kp[8], wrist) / handScale;
        const dMiddle = dist(kp[12], wrist) / handScale;
        const dRing = dist(kp[16], wrist) / handScale;
        const dPinky = dist(kp[20], wrist) / handScale;
        const fingerDists = [dIndex, dMiddle, dRing, dPinky];
        const sumNorm = dIndex + dMiddle + dRing + dPinky;

        // 拳: 正規化距離合計（既存 checkGrabbing のロジックを改良）+ 全指屈曲
        const rawFist = state.isFist
            ? sumNorm < FIST_EXIT_SUM &&
              fingerDists.every(d => d < FIST_EXIT_FINGER)   // 拳中は緩い閾値で維持
            : sumNorm < FIST_ENTER_SUM &&
              fingerDists.every(d => d < FIST_ENTER_FINGER); // 非拳中は厳しい閾値で進入

        // パー: 全指伸展
        const openTh = state.isOpen ? OPEN_EXIT_DIST : OPEN_ENTER_DIST;
        const rawOpen =
            dIndex > openTh && dMiddle > openTh && dRing > openTh && dPinky > openTh;

        // ピース: index/middle 伸展 かつ ring/pinky 屈曲
        const rawPeace =
            dIndex > PEACE_EXT_DIST && dMiddle > PEACE_EXT_DIST &&
            dRing < PEACE_CURL_DIST && dPinky < PEACE_CURL_DIST;

        // --- ヒステリシス: N フレーム連続で raw が現状態と異なる時のみ遷移 ---
        this._applyHysteresis(state, 'isFist', rawFist);
        this._applyHysteresis(state, 'isOpen', rawOpen);
        this._applyHysteresis(state, 'isPeace', rawPeace);

        // 排他: 拳が確定していたら open/peace は取り下げ（拳優先）
        if (state.isFist) {
            state.isOpen = false;
            state.isPeace = false;
        }

        // --- pos: 手のひら中心 (keypoint 0 と 9 の中点) → 画面座標 → EMA 平滑化 ---
        const rawX = ((wrist.x + middleMcp.x) / 2) * (viewW / SRC_W);
        const rawY = ((wrist.y + middleMcp.y) / 2) * (viewH / SRC_H);
        if (state.pos === null) {
            state.pos = { x: rawX, y: rawY };
        } else {
            state.pos.x += (rawX - state.pos.x) * EMA_ALPHA;
            state.pos.y += (rawY - state.pos.y) * EMA_ALPHA;
        }

        // --- pointDir: 手首→中指MCP の単位ベクトル（画面座標系） ---
        const dirX = (middleMcp.x - wrist.x) * (viewW / SRC_W);
        const dirY = (middleMcp.y - wrist.y) * (viewH / SRC_H);
        const dirLen = Math.hypot(dirX, dirY);
        const pointDir = dirLen > 1e-6
            ? { x: dirX / dirLen, y: dirY / dirLen }
            : { x: 0, y: -1 };

        return {
            id,
            pos: { x: state.pos.x, y: state.pos.y },
            isFist: state.isFist,
            isOpen: state.isOpen,
            isPeace: state.isPeace,
            pointDir,
        };
    }

    // raw が現状態と異なるフレームをカウントし、N 連続で遷移
    _applyHysteresis(state, key, rawValue) {
        const counters = state.counters;
        if (rawValue !== state[key]) {
            counters[key]++;
            if (counters[key] >= HYSTERESIS_FRAMES) {
                state[key] = rawValue;
                counters[key] = 0;
            }
        } else {
            counters[key] = 0;
        }
    }

    _getState(id) {
        let state = this.handStates.get(id);
        if (!state) {
            state = {
                pos: null,
                isFist: false,
                isOpen: false,
                isPeace: false,
                counters: { isFist: 0, isOpen: 0, isPeace: 0 },
                staleFrames: 0,
            };
            this.handStates.set(id, state);
        }
        return state;
    }
}
