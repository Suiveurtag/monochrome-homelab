// Pointer-driven 3D tilt with a moving glare, on the TIDAL spring the album cover inspector uses.
// The tilt eases off near the edges so the card never snaps when the pointer leaves it.

const reduceMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

const FLAT = Object.freeze({ rotateX: 0, rotateY: 0, glareX: 50, glareY: 50, opacity: 0 });
const STIFFNESS = 200;
const DAMPING = 30;
const EDGE_FALLOFF = 0.15;

const GLARE_STOPS =
    'rgba(255, 255, 255, 0.15) 0%, rgba(255, 255, 255, 0.12) 10%, ' +
    'rgba(255, 255, 255, 0.08) 20%, rgba(255, 255, 255, 0.04) 35%, ' +
    'rgba(255, 255, 255, 0.02) 50%, rgba(255, 255, 255, 0.005) 65%, transparent 80%';

export class SpringTilt {
    /**
     * @param {object} options
     * @param {HTMLElement} options.surface Element whose box maps the pointer.
     * @param {HTMLElement} options.card Element that rotates.
     * @param {HTMLElement} [options.glare] Element that carries the moving light.
     * @param {number | (() => number)} [options.maxAngle] Peak rotation in degrees.
     * @param {number} [options.perspective] Perspective distance in px.
     */
    constructor({ surface, card, glare = null, maxAngle = 12, perspective = 1000 }) {
        this.surface = surface;
        this.card = card;
        this.glare = glare;
        this.maxAngle = maxAngle;
        this.perspective = perspective;
        this.frame = null;
        this.lastTime = 0;
        this.resetTimer = null;
        this.state = { ...FLAT };
        this.velocity = { rotateX: 0, rotateY: 0, glareX: 0, glareY: 0, opacity: 0 };
        this.target = { ...FLAT };
    }

    get angle() {
        return typeof this.maxAngle === 'function' ? this.maxAngle() : this.maxAngle;
    }

    update(event) {
        if (reduceMotion() || !this.surface) return;
        window.clearTimeout(this.resetTimer);
        const rect = this.surface.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const x = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
        const y = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
        const edgeDistance = Math.min(x, 1 - x, y, 1 - y);
        const edgeFactor = Math.min(1, Math.max(0, edgeDistance / EDGE_FALLOFF));
        const angle = this.angle;

        this.target.rotateX = (0.5 - y) * angle * 2 * edgeFactor;
        this.target.rotateY = (x - 0.5) * angle * 2 * edgeFactor;
        this.target.glareX = (1 - x) * 100;
        this.target.glareY = (1 - y) * 100;
        this.target.opacity = edgeFactor;
        this.start();
    }

    start() {
        if (this.frame !== null) return;
        const step = (timestamp = performance.now()) => {
            const { state, target, velocity } = this;
            const dt = this.lastTime ? Math.min(0.032, Math.max(0.001, (timestamp - this.lastTime) / 1000)) : 1 / 60;
            this.lastTime = timestamp;
            for (const key of Object.keys(state)) {
                velocity[key] += STIFFNESS * (target[key] - state[key]) * dt;
                velocity[key] *= Math.exp(-DAMPING * dt);
                state[key] += velocity[key] * dt;
            }
            this.apply(state);

            const settled = Object.keys(state).every(
                (key) => Math.abs(target[key] - state[key]) < 0.01 && Math.abs(velocity[key]) < 0.01
            );
            if (settled) {
                Object.assign(state, target);
                for (const key of Object.keys(velocity)) velocity[key] = 0;
                this.apply(state);
                this.frame = null;
                this.lastTime = 0;
                return;
            }
            this.frame = -1;
            const frame = requestAnimationFrame(step);
            if (this.frame === -1) this.frame = frame;
        };
        this.frame = -1;
        const frame = requestAnimationFrame(step);
        if (this.frame === -1) this.frame = frame;
    }

    apply(state) {
        if (!this.card) return;
        this.card.style.transform = `perspective(${this.perspective}px) rotateX(${state.rotateX.toFixed(3)}deg) rotateY(${state.rotateY.toFixed(3)}deg)`;
        if (this.glare) {
            this.glare.style.background = `radial-gradient(circle at ${state.glareX.toFixed(2)}% ${state.glareY.toFixed(2)}%, ${GLARE_STOPS})`;
            this.glare.style.opacity = state.opacity.toFixed(4);
        }
    }

    reset(animate = true) {
        window.clearTimeout(this.resetTimer);
        if (!animate || reduceMotion()) {
            if (this.frame !== null && this.frame !== -1) cancelAnimationFrame(this.frame);
            this.frame = null;
            this.lastTime = 0;
            this.state = { ...FLAT };
            this.velocity = { rotateX: 0, rotateY: 0, glareX: 0, glareY: 0, opacity: 0 };
            this.target = { ...FLAT };
            this.apply(this.state);
            return;
        }
        // Keep the current pose and let the same spring bring it back flat.
        Object.assign(this.target, FLAT);
        this.start();
    }

    /** Stops the spring and removes every inline style it wrote. */
    destroy() {
        if (this.frame !== null && this.frame !== -1) cancelAnimationFrame(this.frame);
        this.frame = null;
        window.clearTimeout(this.resetTimer);
        this.card?.style.removeProperty('transform');
        this.glare?.style.removeProperty('background');
        this.glare?.style.removeProperty('opacity');
    }
}
