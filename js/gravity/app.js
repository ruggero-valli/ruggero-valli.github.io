/*********************************************************************
 * Camera
 *********************************************************************/
class Camera {

    constructor() {
        this.x = 0;
        this.y = 0;
        this.zoom = 22; // CSS pixels per world unit
    }

    // "Screen" coordinates are CSS pixels relative to the canvas content box.
    worldToScreen(x, y, canvas) {
        return {
            x: canvas.clientWidth / 2 + (x - this.x) * this.zoom,
            y: canvas.clientHeight / 2 - (y - this.y) * this.zoom
        };
    }

    screenToWorld(x, y, canvas) {
        return {
            x: (x - canvas.clientWidth / 2) / this.zoom + this.x,
            y: -(y - canvas.clientHeight / 2) / this.zoom + this.y
        };
    }

    // Change zoom while keeping the world point under (x, y) fixed.
    zoomAt(x, y, zoom, canvas) {
        const before = this.screenToWorld(x, y, canvas);
        this.zoom = Math.max(3, Math.min(300, zoom));
        const after = this.screenToWorld(x, y, canvas);
        this.x += before.x - after.x;
        this.y += before.y - after.y;
    }

    // Drawn radius of a body, in CSS pixels.
    bodyRadius(mass) {
        return 2 + 2 * Math.sqrt(mass) * (this.zoom / 40);
    }
}

/*********************************************************************
 * Renderer
 *********************************************************************/
class Renderer {

    constructor(canvas, sim) {

        this.canvas = canvas;
        this.ctx = canvas.getContext("2d");

        this.sim = sim;
        this.camera = new Camera();

        this.followCOM = false;
        this.resize();
        new ResizeObserver(() => this.resize()).observe(canvas);
    }

    resize() {
        // Match the bitmap to the displayed size (sharp on high-DPI screens),
        // then scale so that all drawing code works in CSS pixels.
        const dpr = window.devicePixelRatio || 1;
        this.width = this.canvas.clientWidth;
        this.height = this.canvas.clientHeight;
        this.canvas.width = Math.round(this.width * dpr);
        this.canvas.height = Math.round(this.height * dpr);
        this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    drawGrid() {

        const ctx = this.ctx;

        ctx.strokeStyle = "#0c1a2f";
        ctx.lineWidth = 1;

        const step = 1;

        const left = this.camera.screenToWorld(0, 0, this.canvas).x;
        const right = this.camera.screenToWorld(this.width, 0, this.canvas).x;

        const bottom = this.camera.screenToWorld(0, this.height, this.canvas).y;
        const top = this.camera.screenToWorld(0, 0, this.canvas).y;

        ctx.beginPath();

        for (let x = Math.floor(left); x <= right; x += step) {
            const p = this.camera.worldToScreen(x, 0, this.canvas);
            ctx.moveTo(p.x, 0);
            ctx.lineTo(p.x, this.height);
        }

        for (let y = Math.floor(bottom); y <= top; y += step) {
            const p = this.camera.worldToScreen(0, y, this.canvas);
            ctx.moveTo(0, p.y);
            ctx.lineTo(this.width, p.y);
        }

        ctx.stroke();
    }

    drawBody(b) {

        const p = this.camera.worldToScreen(b.position[0], b.position[1], this.canvas);

        const r = this.camera.bodyRadius(b.mass);

        this.ctx.beginPath();
        this.ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        this.ctx.fillStyle = b.color;
        this.ctx.fill();
    }

    drawTrail(b) {

        const ctx = this.ctx;
        if (b.trail.length < 2) return;

        ctx.strokeStyle = b.color;

        for (let i = 1; i < b.trail.length; i++) {

            const a = b.trail[i - 1];
            const c = b.trail[i];

            const p1 = this.camera.worldToScreen(a[0], a[1], this.canvas);
            const p2 = this.camera.worldToScreen(c[0], c[1], this.canvas);

            ctx.globalAlpha = i / b.trail.length * 0.6;

            ctx.beginPath();
            ctx.moveTo(p1.x, p1.y);
            ctx.lineTo(p2.x, p2.y);
            ctx.stroke();
        }

        ctx.globalAlpha = 1;
    }

    drawGhostBody(interaction) {

        if (!interaction.dragging) return;

        const p = this.camera.worldToScreen(
            interaction.dragStart.x,
            interaction.dragStart.y,
            this.canvas
        );

        const r = this.camera.bodyRadius(interaction.nextMass);
        this.ctx.beginPath();
        this.ctx.arc(p.x, p.y, r, 0, Math.PI * 2);

        this.ctx.fillStyle = "rgba(255,255,255,0.2)";
        this.ctx.fill();

        this.ctx.strokeStyle = "rgba(255,255,255,0.8)";
        this.ctx.stroke();
    }

    render() {

        const ctx = this.ctx;

        ctx.fillStyle = "#060f1d";
        ctx.fillRect(0, 0, this.width, this.height);

        this.drawGrid();
        this.drawPreview(interaction.preview);
        this.drawGhostBody(interaction);

        for (const b of this.sim.bodies) this.drawTrail(b);
        for (const b of this.sim.bodies) this.drawBody(b);
    }

    drawPreview(points) {

        if (!points || points.length < 2) return;

        const ctx = this.ctx;

        ctx.beginPath();

        const p0 = this.camera.worldToScreen(points[0][0], points[0][1], this.canvas);
        ctx.moveTo(p0.x, p0.y);

        for (let i = 1; i < points.length; i++) {

            const p = this.camera.worldToScreen(points[i][0], points[i][1], this.canvas);
            ctx.lineTo(p.x, p.y);
        }

        ctx.strokeStyle = "rgba(255,255,255,0.7)";
        ctx.setLineDash([6, 6]);
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.setLineDash([]);
    }
}

/*********************************************************************
 * Interaction
 *********************************************************************/
class Interaction {

    constructor(canvas, sim, renderer) {

        this.canvas = canvas;
        this.sim = sim;
        this.r = renderer;

        this.simPaused = false;
        this.dragging = false;  // aiming a new body (the simulation waits)
        this.panning = false;   // shift + mouse drag

        this.pointers = new Map();  // active pointers: id -> {x, y}
        this.pinch = null;          // previous two-finger midpoint and distance
        this.longPressTimer = null;

        this.lastPreviewTime = 0;
        this.previewInterval = 100; // 10 Hz

        this.nextMass = 10;

        this.dragStart = null;
        this.dragNow = null;

        this.preview = [];

        this.install();
    }

    install() {

        const c = this.canvas;

        c.addEventListener("wheel", e => {
            e.preventDefault();
            const p = this.pointerPos(e);
            const factor = e.deltaY > 0 ? 0.9 : 1.1;
            this.r.camera.zoomAt(p.x, p.y, this.r.camera.zoom * factor, c);
        }, { passive: false });

        c.addEventListener("pointerdown", e => this.pointerDown(e));
        c.addEventListener("pointermove", e => this.pointerMove(e));
        c.addEventListener("pointerup", e => this.pointerEnd(e, true));
        c.addEventListener("pointercancel", e => this.pointerEnd(e, false));

        c.addEventListener("contextmenu", e => {
            e.preventDefault();
            // Touch screens may fire this on long press, which has its own timer
            if (this.isTouch) return;
            this.deleteBodyAt(this.pointerPos(e));
        });
    }

    // Event position in CSS pixels, relative to the canvas content box
    pointerPos(e) {
        const rect = this.canvas.getBoundingClientRect();
        return {
            x: e.clientX - rect.left - this.canvas.clientLeft,
            y: e.clientY - rect.top - this.canvas.clientTop
        };
    }

    pointerDown(e) {

        this.isTouch = e.pointerType !== "mouse";
        if (!this.isTouch && e.button !== 0) return;

        const p = this.pointerPos(e);
        this.pointers.set(e.pointerId, p);
        this.canvas.setPointerCapture(e.pointerId);

        // A second finger turns the gesture into pinch / pan
        if (this.pointers.size > 1) {
            this.cancelLaunch();
            this.pinch = this.pointers.size === 2 ? this.pinchState() : null;
            return;
        }

        if (e.shiftKey) {
            this.panning = true;
            return;
        }

        this.dragging = true;
        this.pressPos = p;
        this.dragStart = this.dragNow = this.r.camera.screenToWorld(p.x, p.y, this.canvas);

        if (this.isTouch) {
            this.longPressTimer = setTimeout(() => {
                if (this.deleteBodyAt(p, 14)) this.cancelLaunch();
            }, 500);
        }
    }

    pointerMove(e) {

        const last = this.pointers.get(e.pointerId);
        if (!last) return;

        const p = this.pointerPos(e);
        this.pointers.set(e.pointerId, p);

        const cam = this.r.camera;

        if (this.pinch) {
            const now = this.pinchState();
            cam.x -= (now.x - this.pinch.x) / cam.zoom;
            cam.y += (now.y - this.pinch.y) / cam.zoom;
            cam.zoomAt(now.x, now.y, cam.zoom * now.dist / this.pinch.dist, this.canvas);
            this.pinch = now;
            return;
        }

        if (this.panning) {
            cam.x -= (p.x - last.x) / cam.zoom;
            cam.y += (p.y - last.y) / cam.zoom;
            return;
        }

        if (!this.dragging) return;

        // Fingers jitter: only real movement counts as aiming
        if (Math.hypot(p.x - this.pressPos.x, p.y - this.pressPos.y) > 8) {
            clearTimeout(this.longPressTimer);
        }

        this.dragNow = cam.screenToWorld(p.x, p.y, this.canvas);

        const now = performance.now();
        if (now - this.lastPreviewTime > this.previewInterval) {
            this.computePreview();
            this.lastPreviewTime = now;
        }
    }

    pointerEnd(e, launch) {

        if (!this.pointers.delete(e.pointerId)) return;

        if (this.dragging && launch) this.launchBody();

        // A finger left over from a pinch does nothing until it is lifted
        this.cancelLaunch();
        this.pinch = this.pointers.size === 2 ? this.pinchState() : null;
        this.panning = false;
    }

    pinchState() {
        const [a, b] = [...this.pointers.values()];
        return {
            x: (a.x + b.x) / 2,
            y: (a.y + b.y) / 2,
            dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y))
        };
    }

    launchBody() {

        const b = new Body(
            this.nextMass,
            this.dragStart.x,
            this.dragStart.y,
            -2 * (this.dragNow.x - this.dragStart.x),
            -2 * (this.dragNow.y - this.dragStart.y)
        );

        b.color = `hsl(${Math.random() * 360},70%,60%)`;

        this.sim.addBody(b);
    }

    cancelLaunch() {
        clearTimeout(this.longPressTimer);
        this.dragging = false;
        this.preview = [];
    }

    // Remove the body closest to p, if any is within its radius + margin (px)
    deleteBodyAt(p, margin = 1) {

        let bestIndex = -1;
        let bestDist = Infinity;

        this.sim.bodies.forEach((b, i) => {
            const q = this.r.camera.worldToScreen(b.position[0], b.position[1], this.canvas);
            const dist = Math.hypot(q.x - p.x, q.y - p.y);

            if (dist < this.r.camera.bodyRadius(b.mass) + margin && dist < bestDist) {
                bestDist = dist;
                bestIndex = i;
            }
        });

        if (bestIndex < 0) return false;

        this.sim.removeBody(bestIndex);
        return true;
    }

    computePreview() {

        const temp = new GravitySystem();

        for (const b of this.sim.bodies) {
            temp.addBody(new Body(b.mass, b.position[0], b.position[1], b.velocity[0], b.velocity[1]));
        }

        const dx = this.dragNow.x - this.dragStart.x;
        const dy = this.dragNow.y - this.dragStart.y;

        const test = new Body(this.nextMass, this.dragStart.x, this.dragStart.y, -2 * dx, -2 * dy);

        temp.addBody(test);

        this.preview = [];

        for (let i = 0; i < 300; i++) {

            temp.step(1 / 120);

            if (i % 6 === 0) {
                this.preview.push([...test.position]);
            }
        }
    }
}


/*********************************************************************
 * Buttons and sliders
 *********************************************************************/
const pauseBtn = document.getElementById("pauseBtn");

pauseBtn.onclick = () => {

    interaction.simPaused =
        !interaction.simPaused;

    pauseBtn.innerText =
        interaction.simPaused ?
        "Resume" :
        "Pause";

};

document
.getElementById("resetBtn")
.onclick=()=>{

    sim.bodies=[];

};

document.getElementById("comBtn").onclick = () => {

    sim.setCOMFrame();

};

const slider =
document.getElementById("massSlider");

const value =
document.getElementById("massValue");

slider.oninput=()=>{

    interaction.nextMass =
        Number(slider.value);

    value.innerText =
        slider.value;

};

/*********************************************************************
 * Main loop
 *********************************************************************/
const canvas = document.getElementById("canvas");

const sim = new GravitySystem();
const renderer = new Renderer(canvas, sim);
const interaction = new Interaction(canvas, sim, renderer);

/* Intro message: disappears on first use. It covers the canvas, so on touch
   screens the page still scrolls normally until the visitor taps to start. */
const intro = document.getElementById("gravityIntro");
const hideIntro = () => intro.classList.add("is-hidden");

intro.addEventListener("click", hideIntro);
intro.addEventListener("pointerdown", e => {
    // With a mouse, the first drag already launches a body
    if (e.pointerType === "mouse" && e.button === 0) {
        hideIntro();
        interaction.pointerDown(e);
    }
});

function loop(t) {

    if (!interaction.simPaused && !interaction.dragging) {
        sim.step(1 / 120);
    }

    for (const b of sim.bodies) {
        b.trail.push([...b.position]);
        if (b.trail.length > 120) b.trail.shift();
    }

    renderer.render();

    requestAnimationFrame(loop);
}

requestAnimationFrame(loop);

