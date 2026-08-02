// FxSystem: パーティクル・リングウェーブ・フローティングテキスト・画面シェイク・ヒットストップ
// shadowBlur は使わない。グローは半透明の重ね円で表現する。

const MAX_PARTICLES = 600;
const MAX_RINGS = 40;
const MAX_TEXTS = 60;

export class FxSystem {
    constructor() {
        this.particles = [];
        this.rings = [];
        this.texts = [];

        // シェイク状態
        this.shakeIntensity = 0;
        this.shakeDuration = 0;
        this.shakeTimer = 0;

        // ヒットストップ状態
        this.hitStopTimer = 0;
    }

    // dt: 秒。すべての寿命/移動は dt ベース
    update(dt) {
        // パーティクル更新（逆順ループで削除）
        for (let i = this.particles.length - 1; i >= 0; i--) {
            const p = this.particles[i];
            p.life -= dt;
            if (p.life <= 0) {
                this.particles.splice(i, 1);
                continue;
            }
            p.x += p.vx * dt;
            p.y += p.vy * dt;
            // 減速（フレームレート非依存の指数減衰近似）
            const drag = Math.max(0, 1 - p.drag * dt);
            p.vx *= drag;
            p.vy *= drag;
        }

        // リング更新
        for (let i = this.rings.length - 1; i >= 0; i--) {
            const r = this.rings[i];
            r.life -= dt;
            if (r.life <= 0) {
                this.rings.splice(i, 1);
                continue;
            }
            r.radius += r.speed * dt;
        }

        // フローティングテキスト更新
        for (let i = this.texts.length - 1; i >= 0; i--) {
            const t = this.texts[i];
            t.life -= dt;
            if (t.life <= 0) {
                this.texts.splice(i, 1);
                continue;
            }
            t.y += t.vy * dt;
            t.vy *= Math.max(0, 1 - 2.0 * dt);
        }

        // シェイク減衰
        if (this.shakeTimer > 0) {
            this.shakeTimer = Math.max(0, this.shakeTimer - dt);
            if (this.shakeTimer === 0) {
                this.shakeIntensity = 0;
                this.shakeDuration = 0;
            }
        }
    }

    // パーティクル + リング + フローティングテキストを描画（シェイクは適用しない）
    draw(ctx) {
        ctx.save();

        // パーティクル: グローは半透明の重ね円で表現（shadowBlur 禁止）
        for (let i = 0; i < this.particles.length; i++) {
            const p = this.particles[i];
            const lifeRatio = p.life / p.maxLife;
            const size = p.size * (0.3 + 0.7 * lifeRatio);

            // 外側グロー（薄い大きめの円）
            ctx.globalAlpha = 0.25 * lifeRatio;
            ctx.fillStyle = p.color;
            ctx.beginPath();
            ctx.arc(p.x, p.y, size * 2.2, 0, Math.PI * 2);
            ctx.fill();

            // コア
            ctx.globalAlpha = lifeRatio;
            ctx.beginPath();
            ctx.arc(p.x, p.y, size, 0, Math.PI * 2);
            ctx.fill();
        }

        // リングウェーブ
        for (let i = 0; i < this.rings.length; i++) {
            const r = this.rings[i];
            const lifeRatio = r.life / r.maxLife;

            // 外側の薄いリング（グロー代わり）
            ctx.globalAlpha = 0.3 * lifeRatio;
            ctx.strokeStyle = r.color;
            ctx.lineWidth = r.width * 2.5;
            ctx.beginPath();
            ctx.arc(r.x, r.y, r.radius, 0, Math.PI * 2);
            ctx.stroke();

            // メインリング
            ctx.globalAlpha = lifeRatio;
            ctx.lineWidth = r.width;
            ctx.beginPath();
            ctx.arc(r.x, r.y, r.radius, 0, Math.PI * 2);
            ctx.stroke();
        }

        // フローティングテキスト
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (let i = 0; i < this.texts.length; i++) {
            const t = this.texts[i];
            const lifeRatio = t.life / t.maxLife;
            // 出現直後にわずかにポップ（拡大→通常）
            const appear = Math.min(1, (t.maxLife - t.life) / 0.12);
            const scale = 1 + 0.4 * (1 - appear);

            ctx.globalAlpha = Math.min(1, lifeRatio * 2);
            ctx.font = `bold ${Math.round(t.size * scale)}px 'Arial Black', sans-serif`;
            // 縁取りで視認性を確保
            ctx.lineWidth = Math.max(2, t.size * 0.12);
            ctx.strokeStyle = 'rgba(0, 0, 0, 0.6)';
            ctx.strokeText(t.text, t.x, t.y);
            ctx.fillStyle = t.color;
            ctx.fillText(t.text, t.x, t.y);
        }

        ctx.restore();
    }

    // 撃破爆発など
    burst(x, y, color, count = 12) {
        for (let i = 0; i < count; i++) {
            if (this.particles.length >= MAX_PARTICLES) {
                this.particles.shift(); // 古いものから捨てる
            }
            const angle = Math.random() * Math.PI * 2;
            const speed = 120 + Math.random() * 380;
            const life = 0.35 + Math.random() * 0.45;
            this.particles.push({
                x, y,
                vx: Math.cos(angle) * speed,
                vy: Math.sin(angle) * speed,
                size: 2 + Math.random() * 4,
                color,
                life,
                maxLife: life,
                drag: 3.5,
            });
        }
    }

    // 広がるリング1本
    ringWave(x, y, color) {
        if (this.rings.length >= MAX_RINGS) {
            this.rings.shift();
        }
        const life = 0.5;
        this.rings.push({
            x, y,
            radius: 8,
            speed: 700,
            width: 4,
            color,
            life,
            maxLife: life,
        });
    }

    // opts: {color, size, life}
    addText(x, y, text, opts = {}) {
        if (this.texts.length >= MAX_TEXTS) {
            this.texts.shift();
        }
        const life = opts.life ?? 0.9;
        this.texts.push({
            x, y,
            text,
            color: opts.color ?? '#ffffff',
            size: opts.size ?? 22,
            vy: -60,
            life,
            maxLife: life,
        });
    }

    // 画面シェイク開始（強い方を優先）
    shake(intensity, duration) {
        if (intensity >= this.shakeIntensity) {
            this.shakeIntensity = intensity;
            this.shakeDuration = duration;
            this.shakeTimer = duration;
        }
    }

    // 毎フレームのオフセット。game 側が ctx.translate に使う
    getShakeOffset() {
        if (this.shakeTimer <= 0 || this.shakeDuration <= 0) {
            return { x: 0, y: 0 };
        }
        // 残り時間に応じて減衰
        const falloff = this.shakeTimer / this.shakeDuration;
        const amp = this.shakeIntensity * falloff;
        return {
            x: (Math.random() * 2 - 1) * amp,
            y: (Math.random() * 2 - 1) * amp,
        };
    }

    // ヒットストップ（時間停止）要求。長い方を優先
    hitStop(duration) {
        this.hitStopTimer = Math.max(this.hitStopTimer, duration);
    }

    // ヒットストップ中は 0 を返す。update より先に毎フレーム呼ぶ
    applyHitStop(dt) {
        if (this.hitStopTimer > 0) {
            this.hitStopTimer = Math.max(0, this.hitStopTimer - dt);
            return 0;
        }
        return dt;
    }

    clear() {
        this.particles.length = 0;
        this.rings.length = 0;
        this.texts.length = 0;
        this.shakeIntensity = 0;
        this.shakeDuration = 0;
        this.shakeTimer = 0;
        this.hitStopTimer = 0;
    }
}
