import * as THREE from 'three';
import { OrbitControls } from '/static/vendor/three/OrbitControls.js';

const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export class VaultStage3D {
  constructor(canvas, callbacks = {}) {
    this.canvas = canvas;
    this.onSelect = callbacks.onSelect || (() => {});
    this.onHover = callbacks.onHover || (() => {});
    this.layoutMode = 'ring';
    this.items = [];
    this.cards = [];
    this.activeIndex = -1;
    this.hoveredCard = null;
    this.cameraGoal = null;
    this.targetGoal = null;
    this.clock = new THREE.Clock();
    this.pointer = new THREE.Vector2(-99, -99);
    this.pointerDownPos = null;
    this.raycaster = new THREE.Raycaster();
    this.disposed = false;

    this._initScene();
    this._bindEvents();
    this._animate();
  }

  _initScene() {
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#07080a');
    this.scene.fog = new THREE.FogExp2('#07080a', 0.026);

    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.camera = new THREE.PerspectiveCamera(48, w / h, 0.1, 160);
    this.camera.position.set(0, 3.8, 12.5);

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.065;
    this.controls.minDistance = 3.0;
    this.controls.maxDistance = 34;
    this.controls.maxPolarAngle = Math.PI * 0.49;
    this.controls.minPolarAngle = 0.25;
    this.controls.target.set(0, 0.6, 0);

    // Architectural exhibition lighting
    const ambient = new THREE.AmbientLight('#dce4f7', 1.35);
    this.scene.add(ambient);

    const keyLight = new THREE.DirectionalLight('#fff4eb', 1.5);
    keyLight.position.set(8, 14, 10);
    this.scene.add(keyLight);

    const rimLight = new THREE.PointLight('#ff642e', 3.2, 42, 1.4);
    rimLight.position.set(0, 4.5, 0);
    this.scene.add(rimLight);

    this._buildShaderFloor();
    this._buildAmbientDust();
    this._buildCenterBeacon();

    this.cardsGroup = new THREE.Group();
    this.scene.add(this.cardsGroup);
  }

  _buildShaderFloor() {
    this.floorUniforms = {
      uTime: { value: 0 },
      uAccent: { value: new THREE.Color('#ff642e') },
      uGrid: { value: new THREE.Color('#232938') },
      uBg: { value: new THREE.Color('#07080a') },
    };

    const floorGeo = new THREE.PlaneGeometry(110, 110, 1, 1);
    const floorMat = new THREE.ShaderMaterial({
      uniforms: this.floorUniforms,
      transparent: false,
      vertexShader: `
        varying vec2 vWorldXZ;
        void main() {
          vec4 worldPos = modelMatrix * vec4(position, 1.0);
          vWorldXZ = worldPos.xz;
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform vec3 uAccent;
        uniform vec3 uGrid;
        uniform vec3 uBg;
        varying vec2 vWorldXZ;

        void main() {
          float dist = length(vWorldXZ);
          vec2 cell = abs(fract(vWorldXZ * 0.5 - 0.5) - 0.5) / fwidth(vWorldXZ * 0.5);
          float gridLine = 1.0 - min(min(cell.x, cell.y), 1.0);

          float ring1 = smoothstep(0.06, 0.0, abs(dist - 6.2));
          float ring2 = smoothstep(0.08, 0.0, abs(dist - 10.5));
          float pulse = 0.5 + 0.5 * sin(uTime * 1.4 - dist * 0.45);

          float fade = exp(-dist * 0.055);
          vec3 col = mix(uBg, uGrid * 0.85, gridLine * 0.45 * fade);
          col = mix(col, uAccent, (ring1 * 0.42 + ring2 * 0.18 * pulse) * fade);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });

    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -2.1;
    this.scene.add(floor);
  }

  _buildAmbientDust() {
    const count = 140;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const r = 4 + Math.random() * 19;
      const a = Math.random() * Math.PI * 2;
      positions[i * 3] = Math.cos(a) * r;
      positions[i * 3 + 1] = -1.6 + Math.random() * 8.5;
      positions[i * 3 + 2] = Math.sin(a) * r;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({
      color: '#9aa3b4',
      size: 0.055,
      transparent: true,
      opacity: 0.45,
      sizeAttenuation: true,
    });
    this.dustPoints = new THREE.Points(geo, mat);
    this.scene.add(this.dustPoints);
  }

  _buildCenterBeacon() {
    const ringGeo = new THREE.RingGeometry(1.1, 1.15, 64);
    const ringMat = new THREE.MeshBasicMaterial({
      color: '#ff642e',
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.35,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = -2.07;
    this.scene.add(ring);
  }

  setLayout(mode) {
    if (mode === 'grid') return;
    this.layoutMode = mode;
    this._computeTargets();
    this.resetCamera();
  }

  setItems(items) {
    this.items = Array.isArray(items) ? items : [];
    this._rebuildCards();
    this._computeTargets();
  }

  resetCamera() {
    const n = Math.max(this.cards.length, 1);
    const radius = this.layoutMode === 'wall' ? 11.5 : Math.max(7.2, Math.min(16, 4.6 + n * 0.42));
    this.cameraGoal = new THREE.Vector3(0, this.layoutMode === 'helix' ? 4.4 : 3.4, radius + 4.8);
    this.targetGoal = new THREE.Vector3(0, this.layoutMode === 'helix' ? 1.4 : 0.6, 0);
  }

  focusStep(delta) {
    if (!this.cards.length) return null;
    if (this.activeIndex < 0) {
      this.activeIndex = 0;
    } else {
      this.activeIndex = (this.activeIndex + delta + this.cards.length) % this.cards.length;
    }
    this.focusCardAt(this.activeIndex);
    return this.cards[this.activeIndex]?.userData.item || null;
  }

  focusCardAt(index) {
    const card = this.cards[index];
    if (!card) return;
    this.activeIndex = index;
    const goalPos = card.userData.goalPos.clone();
    const goalQuat = card.userData.goalQuat.clone();
    const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(goalQuat);

    this.targetGoal = goalPos.clone();
    this.cameraGoal = goalPos.clone().addScaledVector(forward, 4.35).add(new THREE.Vector3(0, 0.35, 0));
    this._refreshAccentBars();
  }

  _rebuildCards() {
    for (const card of this.cards) {
      this.cardsGroup.remove(card);
      this._disposeGroup(card);
    }
    this.cards = [];
    this.hoveredCard = null;
    this.activeIndex = -1;

    this.items.forEach((item, index) => {
      const group = this._createCardMesh(item, index);
      this.cards.push(group);
      this.cardsGroup.add(group);
    });
  }

  _createCardMesh(item, index) {
    const group = new THREE.Group();
    const baseW = 2.4;
    const aspect =
      item.width && item.height && item.height > 0
        ? THREE.MathUtils.clamp(item.width / item.height, 0.65, 1.85)
        : 16 / 10;
    const baseH = baseW / aspect;

    // Backing obsidian slab
    const slabGeo = new THREE.BoxGeometry(baseW + 0.14, baseH + 0.24, 0.08);
    const slabMat = new THREE.MeshStandardMaterial({
      color: '#13161f',
      roughness: 0.42,
      metalness: 0.35,
    });
    const slab = new THREE.Mesh(slabGeo, slabMat);
    group.add(slab);

    // Top film-bench registration accent bar
    const isVideo = item.media_type === 'video';
    const barGeo = new THREE.BoxGeometry(baseW + 0.14, 0.055, 0.095);
    const barMat = new THREE.MeshBasicMaterial({
      color: isVideo ? '#ff642e' : '#3d465a',
    });
    const bar = new THREE.Mesh(barGeo, barMat);
    bar.position.y = (baseH + 0.24) / 2 - 0.028;
    group.add(bar);

    // Initial procedural canvas poster texture (updates smoothly when thumb image loads)
    const posterCanvas = this._drawPlaceholderPoster(item);
    const initTex = new THREE.CanvasTexture(posterCanvas);
    initTex.colorSpace = THREE.SRGBColorSpace;

    const screenGeo = new THREE.PlaneGeometry(baseW, baseH);
    const screenMat = new THREE.MeshBasicMaterial({ map: initTex });
    const screen = new THREE.Mesh(screenGeo, screenMat);
    screen.position.set(0, -0.02, 0.044);
    screen.userData.cardRoot = group;
    group.add(screen);

    group.userData = {
      index,
      item,
      slab,
      bar,
      screen,
      screenMat,
      baseW,
      baseH,
      goalPos: new THREE.Vector3(),
      goalQuat: new THREE.Quaternion(),
      hoverLift: 0,
      phase: index * 0.72,
    };

    // Start gently below stage for subtle entrance
    group.position.set(0, -1.8, 0);
    this._loadMediaThumbnail(group, item);
    return group;
  }

  _drawPlaceholderPoster(item) {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 320;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#0d1017';
    ctx.fillRect(0, 0, c.width, c.height);

    ctx.strokeStyle = '#242a38';
    ctx.lineWidth = 2;
    ctx.strokeRect(14, 14, c.width - 28, c.height - 28);

    ctx.fillStyle = item.media_type === 'video' ? '#ff642e' : '#f4f5f8';
    ctx.font = '600 24px monospace';
    ctx.fillText(item.media_type === 'video' ? 'VIDEO' : 'IMAGE', 30, 56);

    ctx.fillStyle = '#d4dae6';
    ctx.font = '600 22px sans-serif';
    const label = (item.title || item.original_name || '').slice(0, 28);
    ctx.fillText(label, 30, 172);
    return c;
  }

  _loadMediaThumbnail(group, item) {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (this.disposed) return;
      const texCanvas = document.createElement('canvas');
      const targetW = 640;
      const ratio = img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : 16 / 10;
      const clampedRatio = THREE.MathUtils.clamp(ratio, 0.65, 1.85);
      const targetH = Math.round(targetW / clampedRatio);
      texCanvas.width = targetW;
      texCanvas.height = targetH;

      const ctx = texCanvas.getContext('2d');
      ctx.fillStyle = '#0a0c10';
      ctx.fillRect(0, 0, targetW, targetH);

      // Cover crop
      const scale = Math.max(targetW / img.naturalWidth, targetH / img.naturalHeight);
      const dw = img.naturalWidth * scale;
      const dh = img.naturalHeight * scale;
      ctx.drawImage(img, (targetW - dw) / 2, (targetH - dh) / 2, dw, dh);

      if (item.media_type === 'video') {
        ctx.fillStyle = 'rgba(7, 8, 10, 0.72)';
        ctx.beginPath();
        ctx.arc(targetW / 2, targetH / 2, 34, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#ff642e';
        ctx.beginPath();
        ctx.moveTo(targetW / 2 - 9, targetH / 2 - 14);
        ctx.lineTo(targetW / 2 + 16, targetH / 2);
        ctx.lineTo(targetW / 2 - 9, targetH / 2 + 14);
        ctx.closePath();
        ctx.fill();
      }

      const nextTex = new THREE.CanvasTexture(texCanvas);
      nextTex.colorSpace = THREE.SRGBColorSpace;
      nextTex.anisotropy = 4;

      const mat = group.userData.screenMat;
      if (mat.map) mat.map.dispose();
      mat.map = nextTex;
      mat.needsUpdate = true;

      // Adapt card geometry proportions cleanly to real asset aspect ratio
      const newW = 2.4;
      const newH = newW / clampedRatio;
      this._resizeCardFrame(group, newW, newH);
    };
    img.src = `/api/thumbs/${item.id}`;
  }

  _resizeCardFrame(group, newW, newH) {
    const { slab, bar, screen } = group.userData;
    slab.geometry.dispose();
    slab.geometry = new THREE.BoxGeometry(newW + 0.14, newH + 0.24, 0.08);
    bar.geometry.dispose();
    bar.geometry = new THREE.BoxGeometry(newW + 0.14, 0.055, 0.095);
    bar.position.y = (newH + 0.24) / 2 - 0.028;
    screen.geometry.dispose();
    screen.geometry = new THREE.PlaneGeometry(newW, newH);
  }

  _computeTargets() {
    const n = this.cards.length;
    if (n === 0) return;

    const dummy = new THREE.Object3D();

    if (this.layoutMode === 'ring') {
      const radius = Math.max(5.8, Math.min(15, n * 0.56));
      this.cards.forEach((card, i) => {
        const angle = (i / n) * Math.PI * 2;
        const x = Math.sin(angle) * radius;
        const z = Math.cos(angle) * radius;
        const y = 0.55 + Math.sin(angle * 2) * 0.35;

        card.userData.goalPos.set(x, y, z);
        dummy.position.set(x, y, z);
        dummy.lookAt(x * 2, y, z * 2);
        card.userData.goalQuat.copy(dummy.quaternion);
      });
    } else if (this.layoutMode === 'helix') {
      const radius = 5.4;
      this.cards.forEach((card, i) => {
        const angle = i * 0.78;
        const y = -0.6 + (i - (n - 1) / 2) * 0.85;
        const x = Math.sin(angle) * radius;
        const z = Math.cos(angle) * radius;

        card.userData.goalPos.set(x, y, z);
        dummy.position.set(x, y, z);
        dummy.lookAt(x * 2, y, z * 2);
        card.userData.goalQuat.copy(dummy.quaternion);
      });
    } else {
      // Concave exhibition wall
      const cols = Math.min(Math.max(Math.ceil(Math.sqrt(n * 1.4)), 3), 6);
      const colSpacing = 3.1;
      const rowSpacing = 2.65;
      const totalRows = Math.ceil(n / cols);

      this.cards.forEach((card, i) => {
        const col = i % cols;
        const row = Math.floor(i / cols);
        const colNorm = cols > 1 ? col - (cols - 1) / 2 : 0;
        const x = colNorm * colSpacing;
        const y = ((totalRows - 1) / 2 - row) * rowSpacing + 0.8;
        const curveZ = -Math.pow(Math.abs(colNorm), 1.6) * 0.55 - 1.2;

        card.userData.goalPos.set(x, y, curveZ);
        dummy.position.set(x, y, curveZ);
        dummy.lookAt(0, y * 0.6, 12);
        card.userData.goalQuat.copy(dummy.quaternion);
      });
    }
  }

  _refreshAccentBars() {
    this.cards.forEach((card, idx) => {
      const isSelected = idx === this.activeIndex || card === this.hoveredCard;
      const isVideo = card.userData.item.media_type === 'video';
      const color = isSelected ? '#ff642e' : isVideo ? '#9c4c34' : '#343c4e';
      card.userData.bar.material.color.set(color);
    });
  }

  _bindEvents() {
    this._onResize = () => {
      const w = this.canvas.clientWidth || window.innerWidth;
      const h = this.canvas.clientHeight || window.innerHeight;
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h, false);
    };
    window.addEventListener('resize', this._onResize);

    this._onPointerMove = (e) => {
      const rect = this.canvas.getBoundingClientRect();
      this.pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      this._updateRaycast();
    };
    this.canvas.addEventListener('pointermove', this._onPointerMove);

    this._onPointerDown = (e) => {
      this.pointerDownPos = { x: e.clientX, y: e.clientY };
      this.cameraGoal = null;
      this.targetGoal = null;
    };
    this.canvas.addEventListener('pointerdown', this._onPointerDown);

    this._onPointerUp = (e) => {
      if (!this.pointerDownPos) return;
      const dx = e.clientX - this.pointerDownPos.x;
      const dy = e.clientY - this.pointerDownPos.y;
      this.pointerDownPos = null;
      if (Math.hypot(dx, dy) > 6) return;

      const rect = this.canvas.getBoundingClientRect();
      this.pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      this._updateRaycast();

      if (this.hoveredCard) {
        const idx = this.hoveredCard.userData.index;
        this.focusCardAt(idx);
        this.onSelect(this.hoveredCard.userData.item, idx);
      }
    };
    this.canvas.addEventListener('pointerup', this._onPointerUp);
  }

  _updateRaycast() {
    if (!this.cards.length) {
      this.hoveredCard = null;
      this.canvas.style.cursor = 'grab';
      this.onHover(null);
      return;
    }
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const screens = this.cards.map((c) => c.userData.screen);
    const hits = this.raycaster.intersectObjects(screens, false);
    const nextHover = hits.length ? hits[0].object.userData.cardRoot : null;

    if (nextHover !== this.hoveredCard) {
      this.hoveredCard = nextHover;
      this.canvas.style.cursor = nextHover ? 'pointer' : 'grab';
      this._refreshAccentBars();
      this.onHover(nextHover ? nextHover.userData.item : null);
    }
  }

  _animate() {
    if (this.disposed) return;
    requestAnimationFrame(() => this._animate());

    const elapsed = this.clock.getElapsedTime();
    if (this.floorUniforms) {
      this.floorUniforms.uTime.value = REDUCED_MOTION ? 0 : elapsed;
    }
    if (this.dustPoints && !REDUCED_MOTION) {
      this.dustPoints.rotation.y = elapsed * 0.015;
    }

    const lerpRate = REDUCED_MOTION ? 1 : 0.1;
    for (const card of this.cards) {
      const floatY = REDUCED_MOTION ? 0 : Math.sin(elapsed * 1.1 + card.userData.phase) * 0.06;
      const targetHover = card === this.hoveredCard ? 0.35 : 0;
      card.userData.hoverLift = THREE.MathUtils.lerp(card.userData.hoverLift, targetHover, 0.18);

      const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(card.userData.goalQuat);
      const desiredPos = card.userData.goalPos
        .clone()
        .add(new THREE.Vector3(0, floatY, 0))
        .addScaledVector(forward, card.userData.hoverLift);

      card.position.lerp(desiredPos, lerpRate);
      card.quaternion.slerp(card.userData.goalQuat, lerpRate);
    }

    if (this.cameraGoal && this.targetGoal) {
      this.camera.position.lerp(this.cameraGoal, REDUCED_MOTION ? 1 : 0.08);
      this.controls.target.lerp(this.targetGoal, REDUCED_MOTION ? 1 : 0.09);
      if (this.camera.position.distanceTo(this.cameraGoal) < 0.05) {
        this.cameraGoal = null;
        this.targetGoal = null;
      }
    }

    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  _disposeGroup(group) {
    group.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) {
        if (obj.material.map) obj.material.map.dispose();
        obj.material.dispose();
      }
    });
  }

  dispose() {
    this.disposed = true;
    window.removeEventListener('resize', this._onResize);
    this.canvas.removeEventListener('pointermove', this._onPointerMove);
    this.canvas.removeEventListener('pointerdown', this._onPointerDown);
    this.canvas.removeEventListener('pointerup', this._onPointerUp);
    this.renderer.dispose();
  }
}

