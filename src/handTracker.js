import * as handPoseDetection from '@tensorflow-models/hand-pose-detection';
import '@tensorflow/tfjs-core';
import '@tensorflow/tfjs-backend-webgl';

// カメラ + MediaPipe Hands のラッパー。
// 検出結果は 640x480 空間・flipHorizontal 済み（鏡像）で返す。
export class HandTracker {
  constructor() {
    this.detector = null;
    this.video = document.getElementById('video');
    this.stream = null;
    this.isReady = false;
  }

  async initialize() {
    const model = handPoseDetection.SupportedModels.MediaPipeHands;
    const detectorConfig = {
      runtime: 'mediapipe',
      // MediaPipe アセットはローカル配信（public/mediapipe/hands）。CDN 不達環境でも動作する
      solutionPath: import.meta.env.BASE_URL + 'mediapipe/hands',
      modelType: 'full',
      maxHands: 2, // 両手対応
    };

    try {
      this.detector = await handPoseDetection.createDetector(model, detectorConfig);
    } catch (e) {
      console.error('HandTracker: createDetector failed', e);
      throw new Error('ハンドトラッキングモデルの読み込みに失敗しました。ネットワーク接続を確認して再試行してください。');
    }
    await this.setupCamera();
    this.isReady = true;
  }

  // 再試行時のリーク防止: detector と カメラストリームを解放する
  dispose() {
    this.isReady = false;
    if (this.detector) {
      try {
        this.detector.dispose();
      } catch (e) { /* 解放失敗は無視 */ }
      this.detector = null;
    }
    if (this.stream) {
      try {
        this.stream.getTracks().forEach((t) => t.stop());
      } catch (e) { /* 解放失敗は無視 */ }
      this.stream = null;
    }
    if (this.video && this.video.srcObject) {
      this.video.srcObject = null;
    }
  }

  async setupCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('このブラウザはカメラ（getUserMedia）に対応していません。最新の Chrome / Edge / Safari でお試しください。');
    }

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { width: 640, height: 480 },
        audio: false,
      });
    } catch (e) {
      if (e && (e.name === 'NotAllowedError' || e.name === 'PermissionDeniedError')) {
        throw new Error('カメラへのアクセスが拒否されました。ブラウザのアドレスバーからカメラの使用を許可して、再試行してください。');
      }
      if (e && (e.name === 'NotFoundError' || e.name === 'OverconstrainedError')) {
        throw new Error('利用できるカメラが見つかりませんでした。カメラを接続して再試行してください。');
      }
      throw new Error('カメラの起動に失敗しました: ' + (e && e.message ? e.message : String(e)));
    }

    this.stream = stream;
    this.video.srcObject = stream;

    return new Promise((resolve) => {
      this.video.onloadedmetadata = () => {
        this.video.play();
        resolve(this.video);
      };
    });
  }

  async getHands() {
    if (!this.isReady) return [];
    return await this.detector.estimateHands(this.video, { flipHorizontal: true });
  }
}
