import * as handPoseDetection from '@tensorflow-models/hand-pose-detection';
import '@tensorflow/tfjs-core';
import '@tensorflow/tfjs-backend-webgl';

export class HandTracker {
  constructor() {
    this.detector = null;
    this.video = document.getElementById('video');
    this.isReady = false;
  }

  async initialize() {
    const model = handPoseDetection.SupportedModels.MediaPipeHands;
    const detectorConfig = {
      runtime: 'mediapipe',
      solutionPath: 'https://cdn.jsdelivr.net/npm/@mediapipe/hands',
      modelType: 'full'
    };
    
    this.detector = await handPoseDetection.createDetector(model, detectorConfig);
    await this.setupCamera();
    this.isReady = true;
  }

  async setupCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Browser API navigator.mediaDevices.getUserMedia not available');
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: 640, height: 480 },
      audio: false,
    });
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

  // Helper to determine if hand is "closed" (grabbing)
  isGrabbing(hand) {
    if (!hand || !hand.keypoints) return false;
    
    // Simple heuristic: distance between fingertips and palm base
    const wrist = hand.keypoints[0];
    const fingertips = [8, 12, 16, 20]; // Index, Middle, Ring, Pinky
    
    let totalDist = 0;
    fingertips.forEach(idx => {
      const tip = hand.keypoints[idx];
      const dist = Math.sqrt(Math.pow(tip.x - wrist.x, 2) + Math.pow(tip.y - wrist.y, 2));
      totalDist += dist;
    });

    // If fingers are close to the wrist, it's a grab
    return totalDist < 400; // Threshold might need tuning
  }
}
