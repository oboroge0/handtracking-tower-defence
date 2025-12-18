import { HandTracker } from './handTracker';
import { Game } from './game';

const canvas = document.getElementById('game-canvas');
const statusMsg = document.getElementById('status-message');

async function init() {
    try {
        const handTracker = new HandTracker();
        const game = new Game(canvas);

        statusMsg.innerText = 'Initializing camera and hand tracking...';
        await handTracker.initialize();
        statusMsg.innerText = 'Tracking active! Defend your core.';

        function loop() {
            handTracker.getHands().then(hands => {
                game.update(hands);
                game.draw();
                requestAnimationFrame(loop);
            }).catch(err => {
                console.error('Hand tracking error:', err);
                requestAnimationFrame(loop);
            });
        }

        loop();
    } catch (error) {
        console.error('Initialization failed:', error);
        statusMsg.innerText = 'Error: ' + error.message;
    }
}

init();

// Resize handler
window.addEventListener('resize', () => {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
});
