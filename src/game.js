// ゲームステートマシン・統合
// loading → title → tutorial → countdown → playing → gameover
// 全ロジックは deltaTime（秒）ベース。配列削除は逆順 for ループ（forEach+splice 禁止）。
// 各サブシステムは try/catch で握り、どれが失敗してもゲーム本体は止めない。

import { AudioSystem } from './audio.js';
import { FxSystem } from './fx.js';
import { GestureDetector } from './gestures.js';
import { HighlightRecorder } from './recorder.js';
import { ShareSystem } from './share.js';
import { EnemySpawner, createEnemy } from './enemies.js';

const TUTORIAL_DONE_KEY = 'httd_tutorial_done';

// ゲームルール定数
const CHARGE_RATE = 30;          // energy/秒（拳 1 つ）
const DUAL_CHARGE_RATE = 60;     // 合掌チャージ（両手拳）で 2 倍
const RELEASE_MIN_ENERGY = 10;   // これ以下では衝撃波不発
const STUN_DRAIN = 8;            // energy/秒
const STUN_RADIUS = 110;
const STUN_WEAK_SCALE = 0.6;     // energy 0 時の半径縮小
const STUN_DURATION = 1.2;
const STUN_RESIST_DURATION = 0.3;
const BEAM_WIDTH = 30;
const BEAM_DURATION = 0.4;
const BEAM_COOLDOWN = 1.5;
const COMBO_WINDOW = 2.5;
const COLLIDE_DAMAGE = 10;
const INVINCIBLE_TIME = 0.5;
const HAND_LOST_DELAY = 1.0;
const TIMEATTACK_DURATION = 60;
const PLAYER_RADIUS = 40;

function safe(fn, label) {
    try {
        return fn();
    } catch (e) {
        console.warn('Game: ' + label + ' failed', e);
        return null;
    }
}

export class Game {
    constructor(canvas, video) {
        this.canvas = canvas;
        this.ctx = canvas.getContext('2d');
        this.video = video;

        this.width = window.innerWidth;
        this.height = window.innerHeight;
        this.canvas.width = this.width;
        this.canvas.height = this.height;
        this.cx = this.width / 2;
        this.cy = this.height / 2;

        // サブシステム（失敗しても null で継続）
        this.audio = safe(() => new AudioSystem(), 'AudioSystem');
        this.fx = safe(() => new FxSystem(), 'FxSystem');
        this.gestures = safe(() => new GestureDetector(), 'GestureDetector');
        this.recorder = safe(() => new HighlightRecorder({ video, gameCanvas: canvas }), 'HighlightRecorder');
        this.share = safe(() => new ShareSystem(), 'ShareSystem');
        this.spawner = safe(() => new EnemySpawner(), 'EnemySpawner');

        // ステート
        this.state = 'loading';
        this.mode = 'endless';
        this.pendingMode = null;

        // プレイヤー
        this.player = { hp: 100, energy: 0, radius: PLAYER_RADIUS };

        // エンティティ
        this.enemies = [];
        this.shockwaves = [];
        this.beams = [];
        this.stunFields = [];   // 描画/判定用（毎フレーム再構築）

        // スコア類
        this.score = 0;
        this.kills = 0;
        this.combo = 0;
        this.comboTimer = 0;
        this.maxCombo = 0;
        this.elapsed = 0;
        this.timeLeft = TIMEATTACK_DURATION;

        // 手の状態
        this.handsInfo = [];
        this.handRuntime = new Map();  // id → { prevFist, beamCooldown }
        this.handLostTimer = 0;
        this.prevChargingCount = 0;

        // 演出
        this.flash = null;             // { r, g, b, alpha, t, dur }
        this.focusLineTimer = 0;       // 集中線
        this.invincibleTimer = 0;
        this.wasMax = false;
        this.peaceCutinShown = false;
        this.stunSfxCooldown = 0;
        this.cutinTimeout = 0;

        // カウントダウン
        this.countdownValue = 3;
        this.countdownTimer = 0;

        // チュートリアル
        this.tutorial = null;

        // リザルト
        this.lastCardBlob = null;
        this.clipBusy = false;
        this.started = false; // handleFirstInteraction 済みか

        this._bindUI();
    }

    // ------------------------------------------------------------------
    // 外部 API（main.js から呼ばれる）
    // ------------------------------------------------------------------

    resize(w, h) {
        this.width = w;
        this.height = h;
        this.canvas.width = w;
        this.canvas.height = h;
        this.cx = w / 2;
        this.cy = h / 2;
    }

    // 最初のユーザー操作（title ボタン等）で呼ぶ
    handleFirstInteraction() {
        if (this.started) return;
        this.started = true;
        if (this.audio) safe(() => this.audio.resume(), 'audio.resume');
        if (this.recorder && this.recorder.isSupported()) {
            safe(() => this.recorder.start(), 'recorder.start');
        }
    }

    setLoading(message) {
        this.state = 'loading';
        const el = this.el.loadingMsg;
        if (el && message) el.textContent = message;
        this._showScreen('loading');
    }

    setLoaded() {
        this._gotoTitle();
    }

    setLoadError(err) {
        this.state = 'loading';
        let msg = err && err.message ? err.message : '';
        // 'Failed to fetch' 等、日本語を含まない技術的メッセージは汎用の日本語メッセージへ
        // フォールバック（詳細は main.js 側で console.error 済み）
        if (!/[぀-ヿ㐀-䶿一-鿿]/.test(msg)) {
            msg = 'ハンドトラッキングの初期化に失敗しました。ネットワーク接続とカメラを確認して、再試行してください。';
        }
        if (this.el.errorMsg) this.el.errorMsg.textContent = msg;
        this._showScreen('error');
    }

    // dt: 秒（main.js でクランプ済み）、rawHands: estimateHands の最新キャッシュ
    update(dt, rawHands) {
        // ジェスチャー解析（失敗しても空配列で継続）
        let infos = [];
        if (this.gestures) {
            try {
                infos = this.gestures.analyze(rawHands || [], this.width, this.height) || [];
            } catch (e) {
                infos = [];
            }
        }
        this.handsInfo = infos;

        // ヒットストップ適用後の dt（演出・ワールド更新に使用）
        const fxDt = this.fx ? this.fx.applyHitStop(dt) : dt;

        switch (this.state) {
            case 'tutorial':
                this._updateTutorial(fxDt);
                break;
            case 'countdown':
                this._updateCountdown(dt);
                break;
            case 'playing':
                this._updatePlaying(fxDt);
                break;
            default:
                break;
        }

        if (this.fx) this.fx.update(fxDt);

        // フラッシュ（実時間で減衰）
        if (this.flash) {
            this.flash.t -= dt;
            if (this.flash.t <= 0) this.flash = null;
        }
        if (this.focusLineTimer > 0) this.focusLineTimer -= dt;
        if (this.stunSfxCooldown > 0) this.stunSfxCooldown -= dt;

        // 手ロスト表示（プレイ中/チュートリアル中のみ）
        if (this.state === 'playing' || this.state === 'tutorial') {
            if (infos.length > 0) this.handLostTimer = 0;
            else this.handLostTimer += dt;
            this._setHidden(this.el.handLost, this.handLostTimer < HAND_LOST_DELAY);
        } else {
            this._setHidden(this.el.handLost, true);
        }
    }

    // ------------------------------------------------------------------
    // ステート遷移
    // ------------------------------------------------------------------

    _gotoTitle() {
        this.state = 'title';
        this._stopCharge();
        this._resetWorld();
        this._updateHighScoreLabels();
        this._showScreen('title');
    }

    _selectMode(mode) {
        this.pendingMode = mode;
        if (this._isTutorialDone()) {
            this._startCountdown(mode);
        } else {
            this._enterTutorial(mode);
        }
    }

    _enterTutorial(pendingMode) {
        this.pendingMode = pendingMode;
        this.state = 'tutorial';
        this._resetWorld();
        this.player.energy = 0;
        this.tutorial = {
            step: 1,
            wavesFired: 0,
            dummies: [],
            dummiesKilled: 0,
            completeTimer: 0,
            done: false,
        };
        // 再入時に前回のチェックマークが残らないよう全ステップの done を除去
        for (let i = 1; i <= 3; i++) {
            const li = document.getElementById('tut-step-' + i);
            if (li) li.classList.remove('done');
        }
        this._showScreen('tutorial');
        this._setHidden(this.el.hudTime, true);
        this._updateTutorialUI();
    }

    _finishTutorial(skipped) {
        try {
            localStorage.setItem(TUTORIAL_DONE_KEY, '1');
        } catch (e) { /* 保存不可でも続行 */ }
        if (!skipped) this._sfx('chargeMax');
        if (this.pendingMode) {
            this._startCountdown(this.pendingMode);
        } else {
            this._gotoTitle();
        }
    }

    _startCountdown(mode) {
        this.mode = mode || this.pendingMode || 'endless';
        this._resetWorld();
        this.state = 'countdown';
        this.countdownValue = 3;
        this.countdownTimer = 1;
        this._showScreen('countdown');
        this._setHidden(this.el.hud, false);
        this._setHidden(this.el.hudTime, this.mode !== 'timeattack');
        this._setCountdownNum('3');
        this._sfx('countdown');
    }

    _startPlaying() {
        this.state = 'playing';
        this._showScreen(null);
        this._setHidden(this.el.hud, false);
    }

    _gameOver() {
        if (this.state === 'gameover') return;
        this.state = 'gameover';
        this._stopCharge();
        // gameover 中は _updateHands が走らないため、最終フレームのスタンフィールドが
        // リザルト背後に凍結表示され続けないようクリアする
        this.stunFields.length = 0;
        this._sfx('gameover');

        let isNewRecord = false;
        let highScore = this.score;
        if (this.share) {
            const res = safe(() => this.share.submitScore(this.mode, this.score), 'submitScore');
            if (res) {
                isNewRecord = res.isNewRecord;
                highScore = res.highScore;
            }
        }
        if (isNewRecord) {
            setTimeout(() => this._sfx('newRecord'), 900);
        }

        // リザルト画面の値を反映
        const el = this.el;
        if (el.goMode) el.goMode.textContent = this.mode === 'timeattack' ? 'TIME ATTACK 60s' : 'ENDLESS MODE';
        if (el.goScore) el.goScore.textContent = this._fmt(this.score);
        if (el.goHighScore) el.goHighScore.textContent = this._fmt(highScore);
        if (el.goKills) el.goKills.textContent = this._fmt(this.kills);
        if (el.goMaxCombo) el.goMaxCombo.textContent = this._fmt(this.maxCombo) + 'x';
        this._setHidden(el.goNewRecord, !isNewRecord);
        this._setHidden(el.btnSaveClip, !(this.recorder && this.recorder.isSupported()));

        // スコアカード生成（非同期・失敗しても画面は出す）
        this.lastCardBlob = null;
        if (el.cardPreview) el.cardPreview.removeAttribute('src');
        this._buildScoreCard(isNewRecord);

        this._showScreen('gameover');
        this._setHidden(el.hud, true);
    }

    async _buildScoreCard(isNewRecord) {
        if (!this.share) return;
        try {
            const snapshot = this._makeSnapshot();
            const card = await this.share.makeScoreCard({
                mode: this.mode,
                score: this.score,
                kills: this.kills,
                maxCombo: this.maxCombo,
                isNewRecord,
                snapshot,
            });
            if (card) {
                this.lastCardBlob = card.blob || null;
                if (this.el.cardPreview && card.dataUrl) this.el.cardPreview.src = card.dataUrl;
            }
        } catch (e) {
            console.warn('Game: scorecard failed', e);
        }
    }

    // カメラ + ゲーム canvas を合成したスナップショット
    _makeSnapshot() {
        try {
            const c = document.createElement('canvas');
            c.width = this.width;
            c.height = this.height;
            const ctx = c.getContext('2d');
            ctx.fillStyle = '#050505';
            ctx.fillRect(0, 0, c.width, c.height);
            const v = this.video;
            if (v && v.videoWidth > 0) {
                const s = Math.max(c.width / v.videoWidth, c.height / v.videoHeight);
                const dw = v.videoWidth * s;
                const dh = v.videoHeight * s;
                ctx.save();
                ctx.translate(c.width, 0);
                ctx.scale(-1, 1);
                ctx.drawImage(v, (c.width - dw) / 2, (c.height - dh) / 2, dw, dh);
                ctx.restore();
            }
            ctx.drawImage(this.canvas, 0, 0);
            return c;
        } catch (e) {
            return null;
        }
    }

    _resetWorld() {
        this.player.hp = 100;
        this.player.energy = 0;
        this.enemies.length = 0;
        this.shockwaves.length = 0;
        this.beams.length = 0;
        this.stunFields.length = 0;
        this.score = 0;
        this.kills = 0;
        this.combo = 0;
        this.comboTimer = 0;
        this.maxCombo = 0;
        this.elapsed = 0;
        this.timeLeft = TIMEATTACK_DURATION;
        this.invincibleTimer = 0;
        this.wasMax = false;
        this.flash = null;
        this.focusLineTimer = 0;
        this.handLostTimer = 0;
        this.handRuntime.clear();
        this.prevChargingCount = 0;
        this.tutorial = null;
        if (this.fx) safe(() => this.fx.clear(), 'fx.clear');
        if (this.spawner) safe(() => this.spawner.reset(this.mode), 'spawner.reset');
        this._stopCharge();
    }

    // ------------------------------------------------------------------
    // 更新: カウントダウン
    // ------------------------------------------------------------------

    _updateCountdown(dt) {
        this.countdownTimer -= dt;
        if (this.countdownTimer <= 0) {
            if (this.countdownValue <= 0) {
                // 「GO!」を一定時間見せてからプレイ開始
                this._startPlaying();
            } else {
                this.countdownValue--;
                if (this.countdownValue <= 0) {
                    this._setCountdownNum('GO!');
                    this._sfx('shockwave');
                    this.countdownTimer = 0.6;
                } else {
                    this.countdownTimer = 1;
                    this._setCountdownNum(String(this.countdownValue));
                    this._sfx('countdown');
                }
            }
        }
        this._updateHud();
    }

    _setCountdownNum(text) {
        const el = this.el.countdownNum;
        if (!el) return;
        el.textContent = text;
        // CSS アニメーションを再トリガー
        el.classList.remove('pop');
        void el.offsetWidth;
        el.classList.add('pop');
    }

    // ------------------------------------------------------------------
    // 更新: プレイ中
    // ------------------------------------------------------------------

    _updatePlaying(dt) {
        this.elapsed += dt;

        if (this.mode === 'timeattack') {
            this.timeLeft -= dt;
            if (this.timeLeft <= 0) {
                this.timeLeft = 0;
                this._updateHud();
                this._gameOver();
                return;
            }
        }

        // スポーン
        if (this.spawner) {
            const descriptors = safe(() => this.spawner.update(dt, this.elapsed), 'spawner.update') || [];
            const spawnDist = Math.hypot(this.width, this.height) / 2 + 60;
            for (let i = 0; i < descriptors.length; i++) {
                this.enemies.push(createEnemy(descriptors[i], this.cx, this.cy, spawnDist));
            }
        }

        this._updateHands(dt, { drainStun: true, allowBeam: true });
        this._updateShockwaves(dt);
        this._updateBeams(dt);
        this._updateEnemies(dt, { damagePlayer: true });

        // コンボタイマー
        if (this.comboTimer > 0) {
            this.comboTimer -= dt;
            if (this.comboTimer <= 0) this.combo = 0;
        }
        if (this.invincibleTimer > 0) this.invincibleTimer -= dt;

        this._updateHud();

        if (this.player.hp <= 0) {
            this.player.hp = 0;
            this._gameOver();
        }
    }

    // ------------------------------------------------------------------
    // 更新: チュートリアル（実践式 3 ステップ）
    // ------------------------------------------------------------------

    _updateTutorial(dt) {
        const tut = this.tutorial;
        if (!tut) return;

        // ステップ 3 以外はスタン消費なし（練習しやすく）
        this._updateHands(dt, { drainStun: false, allowBeam: false });
        this._updateShockwaves(dt);

        if (tut.done) {
            tut.completeTimer -= dt;
            if (tut.completeTimer <= 0) this._finishTutorial(false);
            return;
        }

        if (tut.step === 1) {
            // 拳を握って energy 30 まで溜める
            if (this.player.energy >= 30) this._tutorialStepClear(2);
        } else if (tut.step === 2) {
            // 開いて衝撃波を撃つ
            if (tut.wavesFired > 0) {
                this._tutorialStepClear(3);
                this._spawnTutorialDummies();
                this.player.energy = Math.max(this.player.energy, 60);
            }
        } else if (tut.step === 3) {
            // 開いた手のスタンフィールドでダミー敵 3 体を消す
            for (let i = tut.dummies.length - 1; i >= 0; i--) {
                const d = tut.dummies[i];
                d.phase += dt * 2;
                let hit = false;
                for (let f = 0; f < this.stunFields.length; f++) {
                    const field = this.stunFields[f];
                    if (Math.hypot(d.x - field.x, d.y - field.y) < field.radius + d.radius) {
                        hit = true;
                        break;
                    }
                }
                if (hit) {
                    tut.dummies.splice(i, 1);
                    tut.dummiesKilled++;
                    if (this.fx) {
                        this.fx.burst(d.x, d.y, '#ff3e3e', 16);
                        this.fx.addText(d.x, d.y - 30, 'HIT!', { color: '#00f2ff', size: 26 });
                    }
                    this._sfx('explosion');
                }
            }
            if (tut.dummiesKilled >= 3) {
                tut.done = true;
                tut.completeTimer = 1.4;
                this._markTutorialStepDone(3);
                this._showCutin('TUTORIAL CLEAR!!');
                if (this.fx) this.fx.shake(10, 0.3);
            }
        }
    }

    _tutorialStepClear(nextStep) {
        const tut = this.tutorial;
        this._markTutorialStepDone(tut.step);
        tut.step = nextStep;
        this._sfx('combo', tut.step * 10);
        if (this.fx) this.fx.addText(this.cx, this.cy - 120, 'STEP CLEAR!', { color: '#ffd700', size: 34, life: 1.1 });
        this._updateTutorialUI();
    }

    _spawnTutorialDummies() {
        const r = Math.min(this.width, this.height) * 0.3;
        const angles = [-Math.PI / 2, Math.PI / 6, (Math.PI * 5) / 6];
        for (let i = 0; i < angles.length; i++) {
            this.tutorial.dummies.push({
                x: this.cx + Math.cos(angles[i]) * r,
                y: this.cy + Math.sin(angles[i]) * r,
                radius: 20,
                phase: Math.random() * Math.PI * 2,
            });
        }
    }

    _markTutorialStepDone(step) {
        const li = document.getElementById('tut-step-' + step);
        if (li) li.classList.add('done');
    }

    _updateTutorialUI() {
        const tut = this.tutorial;
        if (!tut) return;
        for (let i = 1; i <= 3; i++) {
            const li = document.getElementById('tut-step-' + i);
            if (li) li.classList.toggle('active', i === tut.step && !tut.done);
        }
    }

    // ------------------------------------------------------------------
    // 手の入力 → チャージ / 衝撃波 / スタン / ビーム
    // ------------------------------------------------------------------

    _updateHands(dt, opts) {
        const hands = this.handsInfo;
        const player = this.player;

        // 手ごとのランタイム状態
        const seen = new Set();
        let fistCount = 0;
        for (let i = 0; i < hands.length; i++) {
            const h = hands[i];
            seen.add(h.id);
            if (!this.handRuntime.has(h.id)) {
                this.handRuntime.set(h.id, { prevFist: false, beamCooldown: 0 });
            }
            if (h.isFist) fistCount++;
        }

        // --- チャージ（拳）: 30/秒、両手拳（合掌チャージ）で 2 倍 ---
        this.dualCharge = fistCount >= 2;
        if (fistCount > 0) {
            const rate = this.dualCharge ? DUAL_CHARGE_RATE : CHARGE_RATE;
            const before = player.energy;
            player.energy = Math.min(100, player.energy + rate * dt);
            if (this.prevChargingCount === 0 && this.audio) {
                safe(() => this.audio.startChargeLoop(), 'startChargeLoop');
            }
            if (this.audio) safe(() => this.audio.setChargeLevel(player.energy / 100), 'setChargeLevel');
            // MAX 到達演出: フラッシュ + 集中線 + SFX
            if (before < 100 && player.energy >= 100) {
                this._sfx('chargeMax');
                this.flash = { r: 255, g: 245, b: 200, alpha: 0.45, t: 0.3, dur: 0.3 };
                this.focusLineTimer = 0.7;
                if (this.fx) this.fx.shake(6, 0.2);
            }
        } else if (this.prevChargingCount > 0) {
            this._stopCharge();
        }
        this.prevChargingCount = fistCount;

        // --- 各手の処理 ---
        this.stunFields.length = 0;
        let stunDraining = false; // このフレームで energy を消費する非 weak フィールドがあるか
        for (let i = 0; i < hands.length; i++) {
            const h = hands[i];
            const rt = this.handRuntime.get(h.id);
            if (rt.beamCooldown > 0) rt.beamCooldown -= dt;

            // 衝撃波: 拳 → 開き の遷移で解放（energy > 10）
            if (rt.prevFist && !h.isFist) {
                if (player.energy > RELEASE_MIN_ENERGY) {
                    this._fireShockwave(h.pos.x, h.pos.y, player.energy);
                    player.energy = 0;
                    this.wasMax = false;
                }
            }
            rt.prevFist = h.isFist;

            // スタンフィールド: 開いた手の位置に展開
            // （energy はプレイヤー共有のため、消費はループ後にフレームあたり 1 回）
            if (h.isOpen) {
                const weak = player.energy <= 0;
                const radius = STUN_RADIUS * (weak ? STUN_WEAK_SCALE : 1);
                this.stunFields.push({ x: h.pos.x, y: h.pos.y, radius, weak });
                if (!weak) stunDraining = true;
            }

            // ピースビーム（隠し技）
            if (opts.allowBeam && h.isPeace && rt.beamCooldown <= 0) {
                rt.beamCooldown = BEAM_COOLDOWN;
                this._fireBeam(h.pos.x, h.pos.y, h.pointDir);
            }
        }

        // スタンフィールドの energy 消費は手数によらず 8/秒（energy はプレイヤー共有）
        if (opts.drainStun && stunDraining) {
            player.energy = Math.max(0, player.energy - STUN_DRAIN * dt);
        }

        // 見えなくなった手のランタイムを掃除
        for (const id of this.handRuntime.keys()) {
            if (!seen.has(id)) this.handRuntime.delete(id);
        }

        // スタンフィールドを敵に適用
        if (this.stunFields.length > 0) {
            for (let e = this.enemies.length - 1; e >= 0; e--) {
                const enemy = this.enemies[e];
                for (let f = 0; f < this.stunFields.length; f++) {
                    const field = this.stunFields[f];
                    const d = Math.hypot(enemy.x - field.x, enemy.y - field.y);
                    if (d < field.radius + enemy.radius) {
                        const dur = enemy.stunResist ? STUN_RESIST_DURATION : STUN_DURATION;
                        if (enemy.stunTimer <= 0 && this.stunSfxCooldown <= 0) {
                            this._sfx('stun');
                            this.stunSfxCooldown = 0.25;
                        }
                        enemy.stunTimer = Math.max(enemy.stunTimer, dur);
                        break;
                    }
                }
            }
        }
    }

    _stopCharge() {
        if (this.audio) safe(() => this.audio.stopChargeLoop(), 'stopChargeLoop');
    }

    _fireShockwave(x, y, power) {
        const overdrive = power >= 100;
        const diag = Math.hypot(this.width, this.height);
        this.shockwaves.push({
            x, y,
            radius: 0,
            maxRadius: overdrive ? diag : 150 + power * 7,
            speed: overdrive ? 1400 : 700 + power * 6,
            overdrive,
            hit: new Set(),
        });
        this._sfx('shockwave');
        if (this.fx) {
            this.fx.ringWave(x, y, overdrive ? '#ffd700' : '#00f2ff');
            this.fx.shake(overdrive ? 25 : 6 + power * 0.08, overdrive ? 0.5 : 0.25);
            if (overdrive) {
                this.fx.hitStop(0.12);
                this.fx.burst(x, y, '#ffd700', 40);
            }
        }
        if (overdrive) {
            this._showCutin('OVERDRIVE BURST!!');
            this.flash = { r: 255, g: 215, b: 0, alpha: 0.4, t: 0.35, dur: 0.35 };
        }
        // step 2（開いて衝撃波を撃つ）の間だけカウント。step 1 中の発射で step 2 が
        // 即時自動クリアされるのを防ぐ
        if (this.tutorial && this.tutorial.step === 2) this.tutorial.wavesFired++;
    }

    _fireBeam(x, y, dir) {
        this.beams.push({
            x, y,
            dir: { x: dir.x, y: dir.y },
            life: BEAM_DURATION,
            maxLife: BEAM_DURATION,
            length: Math.hypot(this.width, this.height),
            hit: new Set(),
        });
        this._sfx('beam');
        if (this.fx) this.fx.shake(5, 0.15);
        if (!this.peaceCutinShown) {
            this.peaceCutinShown = true;
            this._showCutin('PEACE BEAM!!');
        }
    }

    // ------------------------------------------------------------------
    // エンティティ更新
    // ------------------------------------------------------------------

    _updateShockwaves(dt) {
        for (let i = this.shockwaves.length - 1; i >= 0; i--) {
            const sw = this.shockwaves[i];
            sw.radius += sw.speed * dt;
            // リング帯に触れた敵へ 1 ダメージ（1 波につき 1 回）
            for (let e = this.enemies.length - 1; e >= 0; e--) {
                const enemy = this.enemies[e];
                if (sw.hit.has(enemy)) continue;
                const d = Math.hypot(enemy.x - sw.x, enemy.y - sw.y);
                if (Math.abs(d - sw.radius) < 25 + enemy.radius) {
                    sw.hit.add(enemy);
                    this._damageEnemy(enemy, e);
                }
            }
            if (sw.radius > sw.maxRadius) {
                this.shockwaves.splice(i, 1);
            }
        }
    }

    _updateBeams(dt) {
        for (let i = this.beams.length - 1; i >= 0; i--) {
            const b = this.beams[i];
            b.life -= dt;
            // 線分上の敵に 1 ダメージ（1 ビームにつき 1 回）
            for (let e = this.enemies.length - 1; e >= 0; e--) {
                const enemy = this.enemies[e];
                if (b.hit.has(enemy)) continue;
                if (this._distToRay(enemy.x, enemy.y, b) < BEAM_WIDTH / 2 + enemy.radius) {
                    b.hit.add(enemy);
                    this._damageEnemy(enemy, e);
                }
            }
            if (b.life <= 0) {
                this.beams.splice(i, 1);
            }
        }
    }

    // 点 (px,py) からビーム線分への距離
    _distToRay(px, py, beam) {
        const dx = px - beam.x;
        const dy = py - beam.y;
        const t = dx * beam.dir.x + dy * beam.dir.y;
        if (t < 0) return Math.hypot(dx, dy);
        const tt = Math.min(t, beam.length);
        const cx = beam.x + beam.dir.x * tt;
        const cy = beam.y + beam.dir.y * tt;
        return Math.hypot(px - cx, py - cy);
    }

    _updateEnemies(dt, opts) {
        const player = this.player;
        for (let i = this.enemies.length - 1; i >= 0; i--) {
            const enemy = this.enemies[i];
            if (enemy.hp <= 0) {
                this.enemies.splice(i, 1);
                continue;
            }
            if (enemy.hitFlash > 0) enemy.hitFlash -= dt;

            if (enemy.stunTimer > 0) {
                enemy.stunTimer -= dt;
            } else {
                const angle = Math.atan2(this.cy - enemy.y, this.cx - enemy.x);
                enemy.x += Math.cos(angle) * enemy.speed * dt;
                enemy.y += Math.sin(angle) * enemy.speed * dt;
            }

            // プレイヤー（コア）との衝突
            const d = Math.hypot(enemy.x - this.cx, enemy.y - this.cy);
            if (d < player.radius + enemy.radius) {
                this.enemies.splice(i, 1);
                if (opts.damagePlayer && this.invincibleTimer <= 0) {
                    player.hp -= COLLIDE_DAMAGE;
                    this.invincibleTimer = INVINCIBLE_TIME;
                    this._sfx('damage');
                    this.flash = { r: 255, g: 40, b: 40, alpha: 0.35, t: 0.3, dur: 0.3 };
                    if (this.fx) {
                        this.fx.shake(14, 0.35);
                        this.fx.burst(this.cx, this.cy, '#ff3e3e', 18);
                    }
                }
            }
        }
    }

    // 衝撃波/ビームからの 1 ダメージ。HP 0 で撃破処理
    _damageEnemy(enemy, index) {
        enemy.hp -= 1;
        enemy.hitFlash = 0.15;
        if (enemy.hp > 0) return;

        // 撃破
        this.kills++;
        this.combo++;
        this.comboTimer = COMBO_WINDOW;
        if (this.combo > this.maxCombo) this.maxCombo = this.combo;
        const gained = Math.round(enemy.score * (1 + this.combo * 0.1));
        this.score += gained;

        if (this.fx) {
            this.fx.burst(enemy.x, enemy.y, enemy.color, 14);
            this.fx.addText(enemy.x, enemy.y - enemy.radius - 8, '+' + gained, { color: '#ffffff', size: 20 });
            if (this.combo > 0 && this.combo % 5 === 0) {
                this.fx.addText(enemy.x, enemy.y - enemy.radius - 40, this.combo + ' COMBO!!', {
                    color: '#ffd700', size: 30, life: 1.1,
                });
            }
        }
        // combo SFX は fx の生死に依存させない（graceful degradation）
        if (this.combo > 0 && this.combo % 5 === 0) {
            this._sfx('combo', this.combo);
        }
        this._sfx('explosion');
        this.enemies.splice(index, 1);
    }

    // ------------------------------------------------------------------
    // 描画
    // ------------------------------------------------------------------

    draw() {
        const ctx = this.ctx;
        const w = this.width;
        const h = this.height;

        ctx.clearRect(0, 0, w, h);
        this._drawCameraBackground(ctx);

        const inWorld =
            this.state === 'tutorial' || this.state === 'countdown' ||
            this.state === 'playing' || this.state === 'gameover';

        if (inWorld) {
            const offset = this.fx ? this.fx.getShakeOffset() : { x: 0, y: 0 };
            ctx.save();
            ctx.translate(offset.x, offset.y);

            this._drawStunFields(ctx);
            this._drawPlayer(ctx);
            this._drawTutorialDummies(ctx);
            this._drawEnemies(ctx);
            this._drawShockwaves(ctx);
            this._drawBeams(ctx);
            if (this.fx) this.fx.draw(ctx);
            if (this.state !== 'gameover') this._drawHandCursors(ctx);

            ctx.restore();

            this._drawFocusLines(ctx);
        }

        // フラッシュ（シェイク非適用・最前面）
        if (this.flash) {
            const f = this.flash;
            const a = f.alpha * Math.max(0, f.t / f.dur);
            ctx.fillStyle = `rgba(${f.r}, ${f.g}, ${f.b}, ${a})`;
            ctx.fillRect(0, 0, w, h);
        }
    }

    // カメラ映像を鏡像・cover で薄く敷く（プレイ体験の核）
    _drawCameraBackground(ctx) {
        const v = this.video;
        const w = this.width;
        const h = this.height;
        if (v && v.readyState >= 2 && v.videoWidth > 0) {
            const s = Math.max(w / v.videoWidth, h / v.videoHeight);
            const dw = v.videoWidth * s;
            const dh = v.videoHeight * s;
            ctx.save();
            ctx.globalAlpha = 0.28;
            ctx.translate(w, 0);
            ctx.scale(-1, 1);
            try {
                ctx.drawImage(v, (w - dw) / 2, (h - dh) / 2, dw, dh);
            } catch (e) { /* 一時的な描画失敗は無視 */ }
            ctx.restore();
        }
        ctx.fillStyle = 'rgba(5, 5, 5, 0.55)';
        ctx.fillRect(0, 0, w, h);
    }

    _drawPlayer(ctx) {
        const p = this.player;
        const blink = this.invincibleTimer > 0 && Math.floor(this.invincibleTimer * 20) % 2 === 0;
        if (blink) return;

        // コア（グローは重ね円で表現）
        const charging = this.prevChargingCount > 0;
        const color = charging ? '#ffd700' : '#00f2ff';
        for (let r = 3; r >= 1; r--) {
            ctx.globalAlpha = 0.08;
            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.arc(this.cx, this.cy, p.radius + r * 10, 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.globalAlpha = 1;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(this.cx, this.cy, p.radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
        ctx.beginPath();
        ctx.arc(this.cx, this.cy, p.radius * 0.45, 0, Math.PI * 2);
        ctx.fill();

        // energy リング（既存踏襲）。合掌チャージで色変化、MAX で脈動
        if (p.energy > 0) {
            const isMax = p.energy >= 100;
            const pulse = isMax ? 1 + Math.sin(performance.now() / 90) * 0.12 : 1;
            const ringColor = this.dualCharge && charging ? '#ff5ef7' : (isMax ? '#ffffff' : '#ffd700');
            ctx.strokeStyle = ringColor;
            ctx.lineWidth = 5 * pulse;
            ctx.beginPath();
            ctx.arc(
                this.cx, this.cy, p.radius + 10,
                -Math.PI / 2,
                -Math.PI / 2 + Math.PI * 2 * (p.energy / 100)
            );
            ctx.stroke();
        }
    }

    _drawEnemies(ctx) {
        for (let i = 0; i < this.enemies.length; i++) {
            const e = this.enemies[i];
            const stunned = e.stunTimer > 0;
            const ghost = e.type === 'ghost';

            ctx.globalAlpha = ghost ? 0.6 : 1;

            // グロー
            ctx.globalAlpha *= 0.18;
            ctx.fillStyle = e.color;
            ctx.beginPath();
            ctx.arc(e.x, e.y, e.radius * 1.8, 0, Math.PI * 2);
            ctx.fill();
            ctx.globalAlpha = ghost ? 0.6 : 1;

            // 本体（hitFlash 中は白）
            ctx.fillStyle = e.hitFlash > 0 ? '#ffffff' : (stunned ? '#dfe9ff' : e.color);
            ctx.beginPath();
            ctx.arc(e.x, e.y, e.radius, 0, Math.PI * 2);
            ctx.fill();

            // スタン表現: 白いリング
            if (stunned) {
                ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
                ctx.lineWidth = 2;
                ctx.beginPath();
                ctx.arc(e.x, e.y, e.radius + 5, 0, Math.PI * 2);
                ctx.stroke();
            }

            // HP > 1 の敵は残 HP ピップを表示
            if (e.maxHp > 1) {
                ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
                const pipW = 6, gap = 3;
                const total = e.maxHp * pipW + (e.maxHp - 1) * gap;
                let px = e.x - total / 2;
                for (let hp = 0; hp < e.hp; hp++) {
                    ctx.fillRect(px, e.y - e.radius - 10, pipW, 3);
                    px += pipW + gap;
                }
            }
            ctx.globalAlpha = 1;
        }
    }

    _drawShockwaves(ctx) {
        for (let i = 0; i < this.shockwaves.length; i++) {
            const sw = this.shockwaves[i];
            const ratio = 1 - sw.radius / sw.maxRadius;
            const color = sw.overdrive ? '255, 215, 0' : '0, 242, 255';
            ctx.strokeStyle = `rgba(${color}, ${Math.max(0, ratio)})`;
            ctx.lineWidth = sw.overdrive ? 10 : 5;
            ctx.beginPath();
            ctx.arc(sw.x, sw.y, sw.radius, 0, Math.PI * 2);
            ctx.stroke();
            // 外側の薄いリング（グロー）
            ctx.strokeStyle = `rgba(${color}, ${Math.max(0, ratio * 0.3)})`;
            ctx.lineWidth = sw.overdrive ? 24 : 14;
            ctx.beginPath();
            ctx.arc(sw.x, sw.y, sw.radius, 0, Math.PI * 2);
            ctx.stroke();
        }
    }

    _drawBeams(ctx) {
        for (let i = 0; i < this.beams.length; i++) {
            const b = this.beams[i];
            const ratio = b.life / b.maxLife;
            const ex = b.x + b.dir.x * b.length;
            const ey = b.y + b.dir.y * b.length;
            ctx.save();
            ctx.lineCap = 'round';
            // 外側グロー
            ctx.globalAlpha = 0.25 * ratio;
            ctx.strokeStyle = '#00f2ff';
            ctx.lineWidth = BEAM_WIDTH * 1.8;
            ctx.beginPath();
            ctx.moveTo(b.x, b.y);
            ctx.lineTo(ex, ey);
            ctx.stroke();
            // 本体
            ctx.globalAlpha = 0.8 * ratio;
            ctx.lineWidth = BEAM_WIDTH;
            ctx.beginPath();
            ctx.moveTo(b.x, b.y);
            ctx.lineTo(ex, ey);
            ctx.stroke();
            // コア（白）
            ctx.globalAlpha = ratio;
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = BEAM_WIDTH * 0.35;
            ctx.beginPath();
            ctx.moveTo(b.x, b.y);
            ctx.lineTo(ex, ey);
            ctx.stroke();
            ctx.restore();
        }
    }

    _drawStunFields(ctx) {
        for (let i = 0; i < this.stunFields.length; i++) {
            const f = this.stunFields[i];
            const alpha = f.weak ? 0.08 : 0.18;
            ctx.fillStyle = `rgba(112, 0, 255, ${alpha})`;
            ctx.beginPath();
            ctx.arc(f.x, f.y, f.radius, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = f.weak ? 'rgba(112, 0, 255, 0.35)' : '#7000ff';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(f.x, f.y, f.radius, 0, Math.PI * 2);
            ctx.stroke();
        }
    }

    _drawTutorialDummies(ctx) {
        if (!this.tutorial) return;
        const dummies = this.tutorial.dummies;
        for (let i = 0; i < dummies.length; i++) {
            const d = dummies[i];
            const bob = Math.sin(d.phase) * 4;
            ctx.globalAlpha = 0.25;
            ctx.fillStyle = '#ff3e3e';
            ctx.beginPath();
            ctx.arc(d.x, d.y + bob, d.radius * 1.7, 0, Math.PI * 2);
            ctx.fill();
            ctx.globalAlpha = 1;
            ctx.beginPath();
            ctx.arc(d.x, d.y + bob, d.radius, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.7)';
            ctx.lineWidth = 2;
            ctx.setLineDash([6, 5]);
            ctx.beginPath();
            ctx.arc(d.x, d.y + bob, d.radius + 8, 0, Math.PI * 2);
            ctx.stroke();
            ctx.setLineDash([]);
        }
    }

    // 手の位置に常時光るカーソル（開き: シアン輪 / 拳: 金の凝縮玉 / ピース: 二重リング）
    _drawHandCursors(ctx) {
        for (let i = 0; i < this.handsInfo.length; i++) {
            const h = this.handsInfo[i];
            const x = h.pos.x;
            const y = h.pos.y;
            if (h.isFist) {
                const e = this.player.energy / 100;
                const r = 14 + e * 10;
                const color = this.dualCharge ? '#ff5ef7' : '#ffd700';
                for (let g = 3; g >= 1; g--) {
                    ctx.globalAlpha = 0.12;
                    ctx.fillStyle = color;
                    ctx.beginPath();
                    ctx.arc(x, y, r + g * 8, 0, Math.PI * 2);
                    ctx.fill();
                }
                ctx.globalAlpha = 1;
                ctx.fillStyle = color;
                ctx.beginPath();
                ctx.arc(x, y, r, 0, Math.PI * 2);
                ctx.fill();
                ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
                ctx.beginPath();
                ctx.arc(x, y, r * 0.4, 0, Math.PI * 2);
                ctx.fill();
            } else if (h.isPeace) {
                ctx.strokeStyle = '#00f2ff';
                ctx.lineWidth = 3;
                ctx.beginPath();
                ctx.arc(x, y, 20, 0, Math.PI * 2);
                ctx.stroke();
                ctx.beginPath();
                ctx.arc(x, y, 30, 0, Math.PI * 2);
                ctx.stroke();
            } else {
                ctx.globalAlpha = 0.3;
                ctx.strokeStyle = '#00f2ff';
                ctx.lineWidth = 8;
                ctx.beginPath();
                ctx.arc(x, y, 26, 0, Math.PI * 2);
                ctx.stroke();
                ctx.globalAlpha = 1;
                ctx.lineWidth = 3;
                ctx.beginPath();
                ctx.arc(x, y, 26, 0, Math.PI * 2);
                ctx.stroke();
            }
            ctx.globalAlpha = 1;
        }
    }

    // 集中線（MAX 到達演出 / MAX 維持中の薄い表示）
    _drawFocusLines(ctx) {
        const strong = this.focusLineTimer > 0;
        const idle = this.player.energy >= 100 && (this.state === 'playing' || this.state === 'tutorial');
        if (!strong && !idle) return;
        const w = this.width;
        const h = this.height;
        const count = strong ? 28 : 14;
        const alpha = strong ? 0.35 * Math.min(1, this.focusLineTimer / 0.7) : 0.1;
        ctx.save();
        ctx.strokeStyle = `rgba(255, 245, 200, ${alpha})`;
        ctx.lineWidth = 2;
        const outer = Math.hypot(w, h) / 2;
        for (let i = 0; i < count; i++) {
            const angle = Math.random() * Math.PI * 2;
            const inner = outer * (0.4 + Math.random() * 0.25);
            ctx.beginPath();
            ctx.moveTo(this.cx + Math.cos(angle) * inner, this.cy + Math.sin(angle) * inner);
            ctx.lineTo(this.cx + Math.cos(angle) * outer, this.cy + Math.sin(angle) * outer);
            ctx.stroke();
        }
        ctx.restore();
    }

    // ------------------------------------------------------------------
    // HUD / UI
    // ------------------------------------------------------------------

    _updateHud() {
        const el = this.el;
        if (el.hpFill) el.hpFill.style.width = Math.max(0, this.player.hp) + '%';
        if (el.hudScore) el.hudScore.textContent = this._fmt(this.score);
        if (el.hudCombo) {
            if (this.combo >= 2) {
                el.hudCombo.textContent = this.combo + ' COMBO';
                el.hudCombo.classList.remove('hidden');
            } else {
                el.hudCombo.classList.add('hidden');
            }
        }
        if (el.hudTime && this.mode === 'timeattack') {
            el.hudTime.textContent = Math.ceil(this.timeLeft);
            el.hudTime.classList.toggle('urgent', this.timeLeft <= 10);
        }
    }

    _updateHighScoreLabels() {
        if (!this.share) return;
        const endless = safe(() => this.share.getHighScore('endless'), 'getHighScore') || 0;
        const ta = safe(() => this.share.getHighScore('timeattack'), 'getHighScore') || 0;
        if (this.el.hsEndless) this.el.hsEndless.textContent = this._fmt(endless);
        if (this.el.hsTimeattack) this.el.hsTimeattack.textContent = this._fmt(ta);
    }

    _showCutin(text) {
        const wrap = this.el.cutin;
        const label = this.el.cutinText;
        if (!wrap || !label) return;
        label.textContent = text;
        wrap.classList.remove('hidden', 'show');
        void wrap.offsetWidth;
        wrap.classList.add('show');
        clearTimeout(this.cutinTimeout);
        this.cutinTimeout = setTimeout(() => {
            wrap.classList.add('hidden');
            wrap.classList.remove('show');
        }, 1400);
    }

    // name: 'loading'|'error'|'title'|'tutorial'|'countdown'|'gameover'|null
    _showScreen(name) {
        const screens = {
            loading: this.el.screenLoading,
            error: this.el.screenError,
            title: this.el.screenTitle,
            tutorial: this.el.screenTutorial,
            countdown: this.el.screenCountdown,
            gameover: this.el.screenGameover,
        };
        for (const key of Object.keys(screens)) {
            this._setHidden(screens[key], key !== name);
        }
        // HUD はゲーム系画面でのみ表示（countdown/playing は個別制御）
        if (name === 'title' || name === 'loading' || name === 'error' || name === 'gameover') {
            this._setHidden(this.el.hud, true);
        }
        if (name === 'tutorial') this._setHidden(this.el.hud, false);
    }

    _setHidden(el, hidden) {
        if (!el) return;
        el.classList.toggle('hidden', !!hidden);
    }

    _sfx(name, arg) {
        if (!this.audio) return;
        safe(() => this.audio.play(name, arg), 'audio.play ' + name);
    }

    _fmt(n) {
        return Math.max(0, Math.floor(n || 0)).toLocaleString('en-US');
    }

    // ------------------------------------------------------------------
    // DOM バインド
    // ------------------------------------------------------------------

    _bindUI() {
        const $ = (id) => document.getElementById(id);
        this.el = {
            screenLoading: $('screen-loading'),
            screenError: $('screen-error'),
            screenTitle: $('screen-title'),
            screenTutorial: $('screen-tutorial'),
            screenCountdown: $('screen-countdown'),
            screenGameover: $('screen-gameover'),
            hud: $('hud'),
            handLost: $('hand-lost'),
            cutin: $('cutin'),
            cutinText: $('cutin-text'),
            loadingMsg: $('loading-msg'),
            errorMsg: $('error-msg'),
            countdownNum: $('countdown-num'),
            hpFill: $('hp-bar-fill'),
            hudScore: $('hud-score'),
            hudCombo: $('hud-combo'),
            hudTime: $('hud-time'),
            hsEndless: $('hs-endless'),
            hsTimeattack: $('hs-timeattack'),
            goMode: $('go-mode'),
            goScore: $('go-score'),
            goHighScore: $('go-highscore'),
            goKills: $('go-kills'),
            goMaxCombo: $('go-maxcombo'),
            goNewRecord: $('go-newrecord'),
            cardPreview: $('scorecard-preview'),
            btnSaveClip: $('btn-save-clip'),
        };

        const click = (id, fn) => {
            const el = $(id);
            if (!el) return;
            el.addEventListener('click', () => {
                this.handleFirstInteraction();
                this._sfx('uiClick');
                fn();
            });
        };

        click('btn-mode-endless', () => this._selectMode('endless'));
        click('btn-mode-timeattack', () => this._selectMode('timeattack'));
        click('btn-tutorial', () => this._enterTutorial(null));
        click('btn-skip-tutorial', () => this._finishTutorial(true));
        click('btn-retry', () => this._startCountdown(this.mode));
        click('btn-go-title', () => this._gotoTitle());
        click('btn-share-x', () => {
            if (this.share) safe(() => this.share.shareToX({ mode: this.mode, score: this.score }), 'shareToX');
        });
        click('btn-save-card', async () => {
            if (!this.share) return;
            try {
                if (!this.lastCardBlob) await this._buildScoreCard(false);
                if (this.lastCardBlob) this.share.download(this.lastCardBlob, 'handtracking-td-scorecard.png');
            } catch (e) {
                console.warn('Game: save card failed', e);
            }
        });
        click('btn-save-clip', async () => {
            if (!this.recorder || this.clipBusy) return;
            this.clipBusy = true;
            const btn = this.el.btnSaveClip;
            const original = btn ? btn.textContent : '';
            if (btn) btn.textContent = '保存中…';
            try {
                const blob = await this.recorder.getClip();
                if (blob) {
                    // navigator.share が使える環境ではまず共有を試す
                    const shared = await this.recorder.shareClip(blob);
                    if (!shared) this.recorder.downloadClip(blob, 'handtracking-td-clip.webm');
                } else if (btn) {
                    btn.textContent = 'クリップなし';
                    setTimeout(() => { btn.textContent = original; }, 1500);
                    this.clipBusy = false;
                    return;
                }
            } catch (e) {
                console.warn('Game: save clip failed', e);
            }
            if (btn) btn.textContent = original;
            this.clipBusy = false;
        });

        // ミュートボタン（複数箇所）
        const muteButtons = document.querySelectorAll('.btn-mute');
        muteButtons.forEach((btn) => {
            btn.addEventListener('click', () => {
                this.handleFirstInteraction();
                if (!this.audio) return;
                this.audio.setMuted(!this.audio.muted);
                const icon = this.audio.muted ? '🔇' : '🔊';
                muteButtons.forEach((b) => { b.textContent = icon; });
                this._sfx('uiClick');
            });
        });
    }

    _isTutorialDone() {
        try {
            return localStorage.getItem(TUTORIAL_DONE_KEY) === '1';
        } catch (e) {
            return false;
        }
    }
}
