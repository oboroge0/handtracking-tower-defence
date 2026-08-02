// 敵タイプ定義・スポーン/難易度カーブ
// speed は px/秒（1080p 基準。game 側でそのまま使用）

export const ENEMY_TYPES = {
    normal:  { hp: 1, speed: 70,  radius: 15, color: '#ff3e3e', score: 10, stunResist: false },
    speeder: { hp: 1, speed: 150, radius: 10, color: '#ff9500', score: 20, stunResist: false },
    tank:    { hp: 3, speed: 40,  radius: 26, color: '#c0392b', score: 50, stunResist: false },
    ghost:   { hp: 1, speed: 60,  radius: 14, color: '#b26bff', score: 30, stunResist: true },
};

// 難易度カーブ定数（endless 基準）
const START_INTERVAL = 1.2;   // 開始スポーン間隔（秒）
const MIN_INTERVAL = 0.35;    // 最短スポーン間隔（秒）
const RAMP_DURATION = 120;    // 間隔が最短に到達するまでの時間（秒）
const TIMEATTACK_SPEEDUP = 3; // timeattack はカーブ約 3 倍速

export class EnemySpawner {
    constructor() {
        this.mode = 'endless';
        this.spawnTimer = 0;
    }

    reset(mode) {
        // mode: 'endless' | 'timeattack'
        this.mode = mode;
        this.spawnTimer = 0;
    }

    // このフレームで湧かせる敵 descriptor の配列を返す（0個以上）
    update(dt, elapsed) {
        // timeattack は難易度時間を約 3 倍速で進める
        const t = this.mode === 'timeattack' ? elapsed * TIMEATTACK_SPEEDUP : elapsed;
        const interval = this.getSpawnInterval(t);

        const spawned = [];
        this.spawnTimer += dt;
        while (this.spawnTimer >= interval) {
            this.spawnTimer -= interval;
            spawned.push(this.makeDescriptor(t));
        }
        return spawned;
    }

    // 経過時間（難易度時間）→ スポーン間隔（秒）
    getSpawnInterval(t) {
        const progress = Math.min(1, t / RAMP_DURATION);
        return START_INTERVAL + (MIN_INTERVAL - START_INTERVAL) * progress;
    }

    // 経過時間で変化する出現テーブルから重み付き抽選
    // 0-20s: normal のみ / 20-45s: +speeder / 45-90s: +tank / 90s+: +ghost
    getSpawnTable(t) {
        const table = [{ type: 'normal', weight: 1 }];
        if (t >= 20) {
            // speeder の比率は時間とともに増加（最大 0.45）
            const w = Math.min(0.45, 0.15 + (t - 20) * 0.005);
            table.push({ type: 'speeder', weight: w });
        }
        if (t >= 45) {
            const w = Math.min(0.35, 0.1 + (t - 45) * 0.004);
            table.push({ type: 'tank', weight: w });
        }
        if (t >= 90) {
            const w = Math.min(0.3, 0.1 + (t - 90) * 0.003);
            table.push({ type: 'ghost', weight: w });
        }
        return table;
    }

    makeDescriptor(t) {
        const table = this.getSpawnTable(t);
        let total = 0;
        for (let i = 0; i < table.length; i++) total += table[i].weight;

        let roll = Math.random() * total;
        let type = table[0].type;
        for (let i = 0; i < table.length; i++) {
            roll -= table[i].weight;
            if (roll <= 0) {
                type = table[i].type;
                break;
            }
        }

        const base = ENEMY_TYPES[type];
        return {
            type,
            hp: base.hp,
            speed: base.speed * (0.8 + Math.random() * 0.4), // ±20% 揺らぎ
            radius: base.radius,
            color: base.color,
            score: base.score,
            stunResist: base.stunResist,
        };
    }
}

// descriptor から敵インスタンスを生成。位置はランダム角度 × spawnDist の円周上
export function createEnemy(descriptor, cx, cy, spawnDist) {
    const angle = Math.random() * Math.PI * 2;
    return {
        x: cx + Math.cos(angle) * spawnDist,
        y: cy + Math.sin(angle) * spawnDist,
        type: descriptor.type,
        hp: descriptor.hp,
        maxHp: descriptor.hp,
        speed: descriptor.speed,
        radius: descriptor.radius,
        color: descriptor.color,
        score: descriptor.score,
        stunResist: descriptor.stunResist,
        stunTimer: 0,
        hitFlash: 0,
    };
}
