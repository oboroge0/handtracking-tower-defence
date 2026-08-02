# Handtracking Tower Defence — v1.0 リリースアーキテクチャ仕様

このドキュメントは v1.0（公開版）実装の唯一の仕様書。各モジュール担当エージェントはこの契約に**厳密に**従うこと。

## 全体方針

- Vanilla JS (ES Modules) + Canvas 2D。フレームワーク・外部ライブラリ追加禁止（既存の tfjs/mediapipe のみ）。
- 全ゲームロジックは **deltaTime（秒単位, `dt`）ベース**。フレームカウント禁止。
- 音声アセット禁止 — 効果音はすべて WebAudio で合成。
- 画像アセット禁止 — すべて Canvas 描画。
- 各モジュールは `src/` 直下の単一ファイル。他モジュールを import しない（統合は game.js/main.js が行う）。
- コードコメントは日本語または英語で簡潔に。console.log をプロダクションコードに残さない（console.warn/error は可）。

## 座標系

- ハンドキーポイントは 640x480 空間（`flipHorizontal: true` 済み、つまり鏡像でユーザーの直感と一致）。
- 画面座標への変換は `x * (viewW / 640), y * (viewH / 480)`。変換は gestures.js が担当し、以降は全て画面座標。

## ファイルと担当

| ファイル | 内容 |
|---|---|
| src/audio.js | 効果音合成 (AudioSystem) |
| src/fx.js | パーティクル・画面シェイク・フローティングテキスト (FxSystem) |
| src/gestures.js | ジェスチャー判定 (GestureDetector) |
| src/recorder.js | ハイライトクリップ録画 (HighlightRecorder) |
| src/share.js | ハイスコア・スコアカード画像・Xシェア (ShareSystem) |
| src/enemies.js | 敵タイプ定義・スポーン/難易度 (EnemySpawner) |
| src/game.js | ゲームステートマシン・統合（統合エージェント担当） |
| src/main.js | エントリポイント・ループ（統合エージェント担当） |
| index.html / src/style.css | 画面・UI（統合エージェント担当） |

## モジュール API 契約

### src/audio.js

```js
export class AudioSystem {
  constructor()                  // AudioContext は作らない（遅延生成）
  resume()                       // ユーザー操作時に呼ぶ。AudioContext 生成/resume
  play(name)                     // 単発SFX。未知の name は無視（throw しない）
  // name: 'shockwave' | 'explosion' | 'damage' | 'stun' | 'beam' |
  //       'chargeMax' | 'combo' | 'uiClick' | 'gameover' | 'newRecord' | 'countdown'
  startChargeLoop()              // チャージ中の上昇音ループ開始（多重開始は無視）
  setChargeLevel(level01)        // 0..1 でループ音のピッチ/強度を上げる
  stopChargeLoop()
  setMuted(bool)
  get muted()
}
```
- 'combo' は play('combo', comboCount) のように第2引数 optional でピッチを上げると良い（任意）。
- master GainNode を一つ持ち、mute はそこで制御。

### src/fx.js

```js
export class FxSystem {
  constructor()
  update(dt)                     // dt: 秒
  draw(ctx)                      // パーティクル+フローティングテキスト描画（シェイクは適用しない）
  burst(x, y, color, count = 12) // 撃破爆発など
  ringWave(x, y, color)          // 広がるリング1本
  addText(x, y, text, opts = {}) // opts: {color, size, life}
  shake(intensity, duration)     // 画面シェイク開始（強い方を優先）
  getShakeOffset() -> {x, y}     // 毎フレームのオフセット。game 側が ctx.translate に使う
  hitStop(duration)              // ヒットストップ（時間停止）要求
  applyHitStop(dt) -> dt         // ヒットストップ中は 0（または縮小 dt）を返す。update より先に毎フレーム呼ぶ
  clear()
}
```
- パーティクル上限 ~600（超えたら古いものから捨てる）。shadowBlur は使わない（重い）。グローは半透明の重ね円で表現。

### src/gestures.js

```js
export class GestureDetector {
  constructor()
  // hands: hand-pose-detection の estimateHands() の戻り値
  // 戻り値: 検出した手ごとの配列（最大2）
  analyze(hands, viewW, viewH) -> [{
    id,                 // 'Left' | 'Right'（handedness）
    pos: {x, y},        // 手のひら中心の画面座標（keypoint 0 と 9 の中点を推奨）
    isFist,             // 握り拳
    isOpen,             // パー（全指伸展）
    isPeace,            // ピースサイン（人差し指+中指のみ伸展）
    pointDir: {x, y},   // 手首→中指MCP の単位ベクトル（ビーム方向に使う）
  }, ...]
}
```
- 判定は手スケール正規化（wrist↔middleMcp 距離で正規化）。既存 game.js の checkGrabbing のロジックを流用改良してよい。
- **ヒステリシス必須**: isFist は「閾値を N フレーム連続で満たしたら遷移」等で、境界でのチラつきを防ぐ。pos は EMA（係数 ~0.5）で平滑化。
- isPeace: index(5-8), middle(9-12) が伸展 かつ ring(13-16), pinky(17-20) が屈曲。伸展判定は tip-wrist 距離 / handScale > 閾値。

### src/recorder.js

```js
export class HighlightRecorder {
  constructor({ video, gameCanvas })  // video: <video>(カメラ), gameCanvas: ゲームcanvas
  isSupported() -> bool               // MediaRecorder + captureStream 対応か
  start()                             // ローリング録画開始（常に直近 ~12 秒を保持）
  stop()
  async getClip() -> Blob | null      // 直近クリップの webm Blob
  downloadClip(blob, filename)
  async shareClip(blob) -> bool       // navigator.share (files) 可能なら共有、不可なら false
}
```
- 実装: オフスクリーン canvas（1280x720）に自前 rAF で毎フレーム合成描画：
  1. カメラ映像を鏡像で全面に（cover, `scaleX(-1)` 相当）
  2. その上に gameCanvas を全面合成
- `offscreen.captureStream(30)` → MediaRecorder（`video/webm;codecs=vp9` 不可なら vp8/デフォルトにフォールバック）、`start(1000)` の timeslice でチャンク蓄積、直近 12 個だけ保持…とすると WebM ヘッダの問題があるため、**最初のチャンクは常に保持し、以降はローリング**でよい（多少長くなるのは許容）。または 15 秒ごとに recorder を再起動する 2 本立て方式でも可。シンプルさ優先。
- 例外はすべて内部で握りつぶして isSupported/false 返却で表現（ゲームを止めない）。

### src/share.js

```js
export class ShareSystem {
  constructor()
  getHighScore(mode) -> number            // localStorage. mode: 'endless' | 'timeattack'
  submitScore(mode, score) -> { highScore, isNewRecord }
  async makeScoreCard({ mode, score, kills, maxCombo, isNewRecord, snapshot })
      -> { blob, dataUrl }                // 1200x630 PNG。snapshot: 合成済み canvas（省略可）
  download(blob, filename)
  shareToX({ mode, score })               // https://twitter.com/intent/tweet を window.open
}
```
- スコアカード: ダークネオン調（#050505 背景、#00f2ff / #ffd700 アクセント）。タイトル、モード、スコア（超大）、KILLS/MAX COMBO、NEW RECORD バッジ、ハッシュタグ `#ハンドトラッキングTD`。snapshot があれば右側に角丸で埋め込む。
- shareToX の文面例: `ハンドトラッキングTDで {score} 点獲得！ 手をかざして遊ぶタワーディフェンス🖐️ #ハンドトラッキングTD {url}`（url は location.origin + location.pathname）。

### src/enemies.js

```js
export const ENEMY_TYPES = {
  normal:  { hp: 1, speed: 70,  radius: 15, color: '#ff3e3e', score: 10, stunResist: false },
  speeder: { hp: 1, speed: 150, radius: 10, color: '#ff9500', score: 20, stunResist: false },
  tank:    { hp: 3, speed: 40,  radius: 26, color: '#c0392b', score: 50, stunResist: false },
  ghost:   { hp: 1, speed: 60,  radius: 14, color: '#b26bff', score: 30, stunResist: true },
};
// speed は px/秒（1080p 基準。game 側でそのまま使用）

export class EnemySpawner {
  constructor()
  reset(mode)                    // 'endless' | 'timeattack'
  update(dt, elapsed) -> [descriptor, ...]  // このフレームで湧かせる敵（0個以上）
  // descriptor: { type, hp, speed, radius, color, score, stunResist }（速度に ±20% 揺らぎ）
}
export function createEnemy(descriptor, cx, cy, spawnDist) -> enemy
// enemy: { x, y, type, hp, maxHp, speed, radius, color, score, stunResist, stunTimer: 0, hitFlash: 0 }
// 位置はランダム角度 × spawnDist の円周上
```
- 難易度カーブ（endless）: 開始スポーン間隔 1.2s → 経過時間とともに 0.35s まで短縮。type 出現テーブルも時間で変化（0-20s: normal のみ / 20-45s: +speeder / 45-90s: +tank / 90s+: +ghost、比率も徐々にシフト）。
- timeattack（60秒）: カーブを約 3 倍速で進行（60 秒で終盤相当の密度に到達）。

## game.js / main.js（統合エージェント向け）

### ステートマシン
`loading → title → tutorial → countdown → playing → gameover`（title からモード選択で countdown へ。tutorial は初回のみ自動、以降はボタンで）

### ゲームルール
- モード: **endless**（HP 100、死んだら終了）/ **timeattack**（60 秒スコアアタック、HP 100、時間切れ or 死亡で終了）
- 衝撃波: 拳で溜め（30/秒）、開いて解放（energy > 10）。energy 100 到達で「MAX」演出（画面フラッシュ+集中線+チャージ音変化）。MAX 解放時は技名カットイン「OVERDRIVE BURST!!」表示+強シェイク+ヒットストップ。
- スタンフィールド: 開いた手の位置に展開。**energy を 8/秒 消費**（energy 0 では半径が 60% に縮小・色が薄くなる）。敵 stunTimer = 1.2s（stunResist は 0.3s）。
- ピースビーム（隠し技）: ピースサインで手の位置から pointDir 方向に太いビーム（幅 30px）を 0.4 秒照射、線分上の敵に 1 ダメージ。クールダウン 1.5 秒。初回発動時に「PEACE BEAM!!」カットイン。
- 両手対応: 最大 2 手。各手が独立に拳チャージ/スタン/ピース可能（energy はプレイヤー共有）。**両手同時に拳**でチャージ速度 2 倍(「合掌チャージ」、リング色変化)。
- コンボ: 敵撃破で combo+1、2.5 秒撃破なしでリセット。コンボ倍率 score × (1 + combo*0.1)。5 コンボごとにフローティングテキスト + combo SFX。
- 被弾: HP -10、赤フラッシュ + シェイク + damage SFX、無敵 0.5 秒。
- 敵の HP > 1: 衝撃波/ビームで 1 ダメージ、hitFlash 演出、0 で撃破（burst + explosion SFX + スコア）。
- **配列削除は逆順 for ループか filter で行う（forEach + splice 禁止）**。

### 演出
- 背景: カメラ映像を canvas 全面に鏡像・cover で薄く描画（globalAlpha 0.28 程度 + 上から #050505 の半透明を重ねる）。プレイヤーが「自分の姿の上でエフェクトが出る」体験の核。
- 手の位置に常時光るカーソル（開き: シアンの輪、拳: 金色の凝縮玉）。
- 撃破: fx.burst + フローティングスコア。衝撃波発射: ringWave + shake。
- 手ロスト: 1 秒以上未検出で「🖐 手が見つかりません」オーバーレイ表示。

### UI / 画面（HTML オーバーレイ）
- **title**: ロゴ、モード選択 2 ボタン、チュートリアルボタン、ミュートボタン、ハイスコア表示、プライバシー注記「カメラ映像は端末内でのみ処理され、送信されません」。
- **tutorial**: 実践式 3 ステップ（1. 拳を握って energy 30 まで溜める → 2. 開いて衝撃波を撃つ → 3. 開いた手を動かしてスタンフィールドを当てる練習用ダミー敵 3 体消す）。各ステップ達成でチェック演出。スキップボタン。
- **countdown**: 3,2,1 表示（countdown SFX）。
- **playing HUD**: HP バー、スコア、コンボ、energy リング（プレイヤー円の周囲、既存踏襲）、timeattack は残り時間を大きく表示。ミュートボタン。
- **gameover（リザルト）**: スコア、ハイスコア、NEW RECORD、KILLS、MAX COMBO。ボタン: リトライ / モード選択へ / 「📹 クリップ保存」（recorder 対応時のみ）/ 「🖼 スコアカード保存」/ 「𝕏 でシェア」。スコアカードのプレビュー画像も表示。
- ロード画面: モデル読み込み中のスピナー+進行メッセージ。カメラ拒否/未対応時は分かりやすい日本語エラーと再試行ボタン。
- index.html: OGP/Twitter カードの meta タグ（title, description, og:image はプレースホルダパス `/og-image.png`）。lang=ja。

### main.js
- rAF ループで `performance.now()` から dt 算出（上限 0.05s にクランプ）。
- ハンドトラッキングは非同期のまま最新結果をキャッシュし、描画ループは毎フレーム回す（await でループを止めない）。
- resize で game.resize(w, h) を呼ぶ（中心座標・canvas を更新）。
- 最初のユーザー操作（title のボタン）で audio.resume() と recorder.start()。

## 品質基準
- `npm run build` が通ること。
- ESM import が循環しないこと。
- どの機能（recorder 等）が失敗してもゲーム本体は動き続けること（graceful degradation）。
