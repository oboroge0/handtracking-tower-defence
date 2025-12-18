export class Game {
    constructor(canvas) {
        this.canvas = canvas;
        this.ctx = canvas.getContext('2d');
        this.width = window.innerWidth;
        this.height = window.innerHeight;
        this.canvas.width = this.width;
        this.canvas.height = this.height;

        this.player = {
            x: this.width / 2,
            y: this.height / 2,
            hp: 100,
            energy: 0,
            radius: 40
        };

        this.enemies = [];
        this.shockwaves = [];
        this.stunFields = [];
        this.score = 0;
        this.isGrabbing = false;
        this.lastReleasedTime = 0;
        this.enemySpawnTimer = 0;
    }

    update(handData) {
        // Handle input
        if (handData.length > 0) {
            const hand = handData[0];
            const palm = hand.keypoints[0];
            const isCurrentlyGrabbing = this.checkGrabbing(hand);

            // Energy compression on grab
            if (isCurrentlyGrabbing) {
                this.isGrabbing = true;
                this.player.energy = Math.min(100, this.player.energy + 1.5);
            } else {
                // Shockwave on release
                if (this.isGrabbing && this.player.energy > 10) {
                    this.triggerShockwave(this.player.energy);
                    this.player.energy = 0;
                }
                this.isGrabbing = false;
            }

            // Stun field on open hand (if not grabbing)
            if (!isCurrentlyGrabbing) {
                const handPos = { x: palm.x * (this.width / 640), y: palm.y * (this.height / 480) };
                this.updateStunField(handPos);
            }
        } else {
            this.stunFields = [];
        }

        // Spawn enemies
        this.enemySpawnTimer++;
        if (this.enemySpawnTimer > 60) {
            this.spawnEnemy();
            this.enemySpawnTimer = 0;
        }

        // Update entities
        this.updateEnemies();
        this.updateShockwaves();
        this.updateStunFields();

        // Check game over
        if (this.player.hp <= 0) {
            // Game Over logic
        }
    }

    checkGrabbing(hand) {
        if (!hand || !hand.keypoints) return false;

        const wrist = hand.keypoints[0];
        const middleMcp = hand.keypoints[9];

        // Hand scale: distance between wrist and middle finger base (MCP)
        const handScale = Math.sqrt(
            Math.pow(middleMcp.x - wrist.x, 2) + Math.pow(middleMcp.y - wrist.y, 2)
        );

        if (handScale === 0) return false;

        const fingertips = [8, 12, 16, 20]; // Index, Middle, Ring, Pinky
        let totalNormalizedDist = 0;

        fingertips.forEach(idx => {
            const tip = hand.keypoints[idx];
            // Distance from wrist to each fingertip
            const dist = Math.sqrt(
                Math.pow(tip.x - wrist.x, 2) + Math.pow(tip.y - wrist.y, 2)
            );
            totalNormalizedDist += (dist / handScale);
        });

        // Heuristic: for an open hand, the sum of normalized distances is usually > 8.0.
        // For a closed fist (grab), it's significantly lower.
        // A threshold of 6.0 is usually balanced for most people.
        return totalNormalizedDist < 6.5;
    }

    spawnEnemy() {
        const angle = Math.random() * Math.PI * 2;
        const dist = Math.max(this.width, this.height);
        this.enemies.push({
            x: this.player.x + Math.cos(angle) * dist,
            y: this.player.y + Math.sin(angle) * dist,
            speed: 1 + Math.random() * 2,
            hp: 1,
            isStunned: 0,
            radius: 15
        });
    }

    updateEnemies() {
        this.enemies.forEach((enemy, index) => {
            if (enemy.isStunned > 0) {
                enemy.isStunned--;
            } else {
                const angle = Math.atan2(this.player.y - enemy.y, this.player.x - enemy.x);
                enemy.x += Math.cos(angle) * enemy.speed;
                enemy.y += Math.sin(angle) * enemy.speed;
            }

            // Collision with player
            const dist = Math.sqrt(Math.pow(enemy.x - this.player.x, 2) + Math.pow(enemy.y - this.player.y, 2));
            if (dist < this.player.radius) {
                this.player.hp -= 5;
                this.enemies.splice(index, 1);
            }
        });
    }

    triggerShockwave(energy) {
        this.shockwaves.push({
            x: this.player.x,
            y: this.player.y,
            radius: 0,
            maxRadius: energy * 8,
            speed: 15
        });
    }

    updateShockwaves() {
        this.shockwaves.forEach((sw, index) => {
            sw.radius += sw.speed;

            // Collision with enemies
            this.enemies.forEach((enemy, eIndex) => {
                const dist = Math.sqrt(Math.pow(enemy.x - sw.x, 2) + Math.pow(enemy.y - sw.y, 2));
                if (Math.abs(dist - sw.radius) < 20) {
                    this.enemies.splice(eIndex, 1);
                    this.score += 10;
                }
            });

            if (sw.radius > sw.maxRadius) {
                this.shockwaves.splice(index, 1);
            }
        });
    }

    updateStunField(pos) {
        this.stunFields = [{
            x: pos.x,
            y: pos.y,
            radius: 100
        }];
    }

    updateStunFields() {
        this.stunFields.forEach(field => {
            this.enemies.forEach(enemy => {
                const dist = Math.sqrt(Math.pow(enemy.x - field.x, 2) + Math.pow(enemy.y - field.y, 2));
                if (dist < field.radius) {
                    enemy.isStunned = 60; // 1 second
                }
            });
        });
    }

    draw() {
        this.ctx.clearRect(0, 0, this.width, this.height);

        // Draw Player
        this.ctx.beginPath();
        this.ctx.arc(this.player.x, this.player.y, this.player.radius, 0, Math.PI * 2);
        this.ctx.fillStyle = this.isGrabbing ? '#ffd700' : '#00f2ff';
        this.ctx.fill();
        this.ctx.shadowBlur = this.isGrabbing ? 20 + (this.player.energy / 2) : 20;
        this.ctx.shadowColor = this.isGrabbing ? '#ffd700' : '#00f2ff';

        // Draw Energy Ring
        if (this.player.energy > 0) {
            this.ctx.beginPath();
            this.ctx.arc(this.player.x, this.player.y, this.player.radius + 5, -Math.PI / 2, (-Math.PI / 2) + (Math.PI * 2 * (this.player.energy / 100)));
            this.ctx.strokeStyle = '#ffd700';
            this.ctx.lineWidth = 4;
            this.ctx.stroke();
        }

        // Draw Enemies
        this.enemies.forEach(enemy => {
            this.ctx.beginPath();
            this.ctx.arc(enemy.x, enemy.y, enemy.radius, 0, Math.PI * 2);
            this.ctx.fillStyle = enemy.isStunned > 0 ? '#ffffff' : '#ff3e3e';
            this.ctx.fill();
            this.ctx.shadowBlur = 10;
            this.ctx.shadowColor = enemy.isStunned > 0 ? '#ffffff' : '#ff3e3e';
        });

        // Draw Shockwaves
        this.shockwaves.forEach(sw => {
            this.ctx.beginPath();
            this.ctx.arc(sw.x, sw.y, sw.radius, 0, Math.PI * 2);
            this.ctx.strokeStyle = `rgba(0, 242, 255, ${1 - sw.radius / sw.maxRadius})`;
            this.ctx.lineWidth = 5;
            this.ctx.stroke();
        });

        // Draw Stun Fields
        this.stunFields.forEach(field => {
            this.ctx.beginPath();
            this.ctx.arc(field.x, field.y, field.radius, 0, Math.PI * 2);
            this.ctx.fillStyle = 'rgba(112, 0, 255, 0.2)';
            this.ctx.fill();
            this.ctx.strokeStyle = '#7000ff';
            this.ctx.lineWidth = 2;
            this.ctx.stroke();
        });

        // Update UI
        document.getElementById('hp').innerText = Math.max(0, Math.floor(this.player.hp));
        document.getElementById('score').innerText = this.score;
        document.getElementById('energy').innerText = Math.floor(this.player.energy);
    }
}
