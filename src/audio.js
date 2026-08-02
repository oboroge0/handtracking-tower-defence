// 効果音合成システム — 全 SFX を WebAudio で生成（音声アセット不使用）
// AudioContext はユーザー操作後の resume() まで生成しない（自動再生ポリシー対応）

export class AudioSystem {
    constructor() {
        this.ctx = null;          // AudioContext（遅延生成）
        this.master = null;       // マスターゲイン（mute 制御）
        this._muted = false;
        this._noiseBuffer = null; // 再利用するホワイトノイズバッファ
        this._charge = null;      // チャージループ用ノード群
    }

    // ユーザー操作時に呼ぶ。AudioContext を生成/再開する
    resume() {
        try {
            if (!this.ctx) {
                const AC = window.AudioContext || window.webkitAudioContext;
                if (!AC) return;
                this.ctx = new AC();
                this.master = this.ctx.createGain();
                this.master.gain.value = this._muted ? 0 : 1;
                this.master.connect(this.ctx.destination);
            }
            if (this.ctx.state === 'suspended') {
                this.ctx.resume();
            }
        } catch (e) {
            console.warn('AudioSystem: resume failed', e);
        }
    }

    setMuted(bool) {
        this._muted = !!bool;
        if (this.master && this.ctx) {
            const t = this.ctx.currentTime;
            this.master.gain.cancelScheduledValues(t);
            this.master.gain.setTargetAtTime(this._muted ? 0 : 1, t, 0.01);
        }
    }

    get muted() {
        return this._muted;
    }

    // 単発 SFX。未知の name は無視（throw しない）
    play(name, arg) {
        if (!this.ctx || this.ctx.state !== 'running') return;
        try {
            switch (name) {
                case 'shockwave': this._shockwave(); break;
                case 'explosion': this._explosion(); break;
                case 'damage': this._damage(); break;
                case 'stun': this._stun(); break;
                case 'beam': this._beam(); break;
                case 'chargeMax': this._chargeMax(); break;
                case 'combo': this._combo(arg); break;
                case 'uiClick': this._uiClick(); break;
                case 'gameover': this._gameover(); break;
                case 'newRecord': this._newRecord(); break;
                case 'countdown': this._countdown(); break;
                default: break; // 未知の name は無視
            }
        } catch (e) {
            console.warn('AudioSystem: play failed', name, e);
        }
    }

    // ---- チャージループ（拳で溜めている間の上昇音） ----

    startChargeLoop() {
        if (!this.ctx || this.ctx.state !== 'running') return;
        if (this._charge) return; // 多重開始は無視
        try {
            const t = this.ctx.currentTime;
            const osc = this.ctx.createOscillator();
            osc.type = 'sawtooth';
            osc.frequency.value = 80;

            // ゆらぎ用 LFO（トレモロ）でエネルギー感を出す
            const lfo = this.ctx.createOscillator();
            lfo.type = 'sine';
            lfo.frequency.value = 8;
            const lfoGain = this.ctx.createGain();
            lfoGain.gain.value = 0.04;

            const filter = this.ctx.createBiquadFilter();
            filter.type = 'lowpass';
            filter.frequency.value = 400;
            filter.Q.value = 6;

            const gain = this.ctx.createGain();
            gain.gain.setValueAtTime(0, t);
            gain.gain.linearRampToValueAtTime(0.08, t + 0.15);

            lfo.connect(lfoGain);
            lfoGain.connect(gain.gain);
            osc.connect(filter);
            filter.connect(gain);
            gain.connect(this.master);
            osc.start(t);
            lfo.start(t);

            this._charge = { osc, lfo, lfoGain, filter, gain };
        } catch (e) {
            console.warn('AudioSystem: startChargeLoop failed', e);
            this._charge = null;
        }
    }

    // level01: 0..1 でループ音のピッチ/強度を上げる
    setChargeLevel(level01) {
        if (!this._charge || !this.ctx) return;
        const lv = Math.min(1, Math.max(0, level01));
        const t = this.ctx.currentTime;
        // 80Hz → 320Hz、フィルタ 400 → 3000Hz、トレモロも加速
        this._charge.osc.frequency.setTargetAtTime(80 + lv * 240, t, 0.05);
        this._charge.filter.frequency.setTargetAtTime(400 + lv * 2600, t, 0.05);
        this._charge.lfo.frequency.setTargetAtTime(8 + lv * 16, t, 0.05);
        this._charge.gain.gain.setTargetAtTime(0.08 + lv * 0.10, t, 0.05);
    }

    stopChargeLoop() {
        if (!this._charge || !this.ctx) {
            this._charge = null;
            return;
        }
        try {
            const { osc, lfo, gain } = this._charge;
            const t = this.ctx.currentTime;
            gain.gain.cancelScheduledValues(t);
            gain.gain.setTargetAtTime(0, t, 0.03);
            osc.stop(t + 0.2);
            lfo.stop(t + 0.2);
        } catch (e) {
            // 停止失敗は無害
        }
        this._charge = null;
    }

    // ---- 内部ヘルパー ----

    // ホワイトノイズバッファ（1 秒、再利用）
    _noise() {
        if (!this._noiseBuffer) {
            const len = this.ctx.sampleRate;
            const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
            const data = buf.getChannelData(0);
            for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
            this._noiseBuffer = buf;
        }
        const src = this.ctx.createBufferSource();
        src.buffer = this._noiseBuffer;
        return src;
    }

    // オシレータ 1 発（周波数エンベロープ + 音量エンベロープ）
    _tone({ type = 'sine', freq = 440, freqEnd = null, vol = 0.2, attack = 0.005, decay = 0.2, when = 0 }) {
        const t = this.ctx.currentTime + when;
        const osc = this.ctx.createOscillator();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, t);
        if (freqEnd !== null) {
            osc.frequency.exponentialRampToValueAtTime(Math.max(1, freqEnd), t + decay);
        }
        const gain = this.ctx.createGain();
        gain.gain.setValueAtTime(0, t);
        gain.gain.linearRampToValueAtTime(vol, t + attack);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
        osc.connect(gain);
        gain.connect(this.master);
        osc.start(t);
        osc.stop(t + attack + decay + 0.05);
        return { osc, gain };
    }

    // ノイズ 1 発（フィルタ + 音量エンベロープ）
    _noiseHit({ vol = 0.2, decay = 0.3, filterType = 'lowpass', freq = 1000, freqEnd = null, Q = 1, when = 0 }) {
        const t = this.ctx.currentTime + when;
        const src = this._noise();
        const filter = this.ctx.createBiquadFilter();
        filter.type = filterType;
        filter.frequency.setValueAtTime(freq, t);
        if (freqEnd !== null) {
            filter.frequency.exponentialRampToValueAtTime(Math.max(1, freqEnd), t + decay);
        }
        filter.Q.value = Q;
        const gain = this.ctx.createGain();
        gain.gain.setValueAtTime(vol, t);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + decay);
        src.connect(filter);
        filter.connect(gain);
        gain.connect(this.master);
        src.start(t);
        src.stop(t + decay + 0.05);
    }

    // ---- 各 SFX ----

    // 衝撃波: 低音の急降下スイープ + 破裂ノイズ
    _shockwave() {
        this._tone({ type: 'sawtooth', freq: 400, freqEnd: 40, vol: 0.35, decay: 0.35 });
        this._noiseHit({ vol: 0.3, decay: 0.3, filterType: 'lowpass', freq: 3000, freqEnd: 200 });
    }

    // 撃破爆発: 重低音サブ + 荒いノイズバースト
    _explosion() {
        this._tone({ type: 'sine', freq: 150, freqEnd: 30, vol: 0.4, decay: 0.4 });
        this._noiseHit({ vol: 0.25, decay: 0.45, filterType: 'bandpass', freq: 800, freqEnd: 120, Q: 0.7 });
    }

    // 被弾: 不協和な下降ブザー 2 声
    _damage() {
        this._tone({ type: 'square', freq: 220, freqEnd: 90, vol: 0.25, decay: 0.25 });
        this._tone({ type: 'square', freq: 233, freqEnd: 95, vol: 0.25, decay: 0.25 });
    }

    // スタン: 電撃風の高音ジッター（短音の連打）
    _stun() {
        for (let i = 0; i < 4; i++) {
            this._tone({
                type: 'square',
                freq: 1400 + Math.random() * 800,
                freqEnd: 600,
                vol: 0.07,
                decay: 0.05,
                when: i * 0.035
            });
        }
        this._noiseHit({ vol: 0.06, decay: 0.15, filterType: 'highpass', freq: 3000 });
    }

    // ピースビーム: 上昇レーザースイープ + キラっとした高音
    _beam() {
        this._tone({ type: 'sawtooth', freq: 300, freqEnd: 1800, vol: 0.2, decay: 0.35 });
        this._tone({ type: 'sine', freq: 2400, freqEnd: 3200, vol: 0.08, decay: 0.25, when: 0.05 });
    }

    // energy MAX 到達: パワーアップ和音（上昇アルペジオ）
    _chargeMax() {
        const notes = [523.25, 659.25, 783.99, 1046.5]; // C5 E5 G5 C6
        notes.forEach((f, i) => {
            this._tone({ type: 'triangle', freq: f, vol: 0.18, decay: 0.35, when: i * 0.06 });
        });
        this._noiseHit({ vol: 0.08, decay: 0.4, filterType: 'highpass', freq: 5000 });
    }

    // コンボ: 短いベル。comboCount が大きいほどピッチ上昇
    _combo(comboCount) {
        const step = Math.min(12, (comboCount || 0) / 5);
        const freq = 880 * Math.pow(2, step / 12);
        this._tone({ type: 'triangle', freq, vol: 0.15, decay: 0.15 });
        this._tone({ type: 'sine', freq: freq * 2, vol: 0.06, decay: 0.2, when: 0.02 });
    }

    // UI クリック: 短いポップ音
    _uiClick() {
        this._tone({ type: 'sine', freq: 900, freqEnd: 600, vol: 0.12, decay: 0.07 });
    }

    // ゲームオーバー: 下降 3 音のジングル
    _gameover() {
        const notes = [392, 311.13, 233.08]; // G4 Eb4 Bb3
        notes.forEach((f, i) => {
            this._tone({ type: 'triangle', freq: f, vol: 0.2, decay: 0.5, when: i * 0.28 });
        });
    }

    // ニューレコード: 華やかな上昇ファンファーレ
    _newRecord() {
        const notes = [523.25, 659.25, 783.99, 1046.5, 1318.5]; // C5 E5 G5 C6 E6
        notes.forEach((f, i) => {
            this._tone({ type: 'square', freq: f, vol: 0.1, decay: 0.3, when: i * 0.1 });
            this._tone({ type: 'sine', freq: f * 2, vol: 0.04, decay: 0.3, when: i * 0.1 });
        });
    }

    // カウントダウン: 短いビープ 1 発（3,2,1 の各表示で呼ぶ）
    _countdown() {
        this._tone({ type: 'square', freq: 660, vol: 0.15, decay: 0.12 });
    }
}
