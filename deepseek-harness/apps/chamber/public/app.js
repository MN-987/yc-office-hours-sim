(() => {
  const PHI = (1 + Math.sqrt(5)) / 2;
  const stage = document.getElementById("stage");
  const solid = document.getElementById("solid");
  const button = document.getElementById("initiate");
  const readout = document.getElementById("readout");
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

  // ---------- vector / quaternion helpers ----------
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = (a) => scale(a, 1 / Math.hypot(...a));

  const qAxis = (axis, angle) => {
    const s = Math.sin(angle / 2);
    return [Math.cos(angle / 2), axis[0] * s, axis[1] * s, axis[2] * s];
  };
  const qMul = (a, b) => [
    a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
    a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
    a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
    a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0],
  ];
  const qNorm = (q) => { const l = Math.hypot(...q); return q.map((v) => v / l); };
  const qSlerp = (a, b, t) => {
    let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
    if (d < 0) { b = b.map((v) => -v); d = -d; }
    if (d > 0.9995) return qNorm(a.map((v, i) => v + (b[i] - v) * t));
    const th = Math.acos(d), s = Math.sin(th);
    const wa = Math.sin((1 - t) * th) / s, wb = Math.sin(t * th) / s;
    return a.map((v, i) => v * wa + b[i] * wb);
  };
  // Rotation matrix (rows r0, r1, r2) -> quaternion.
  const qFromRows = ([r0, r1, r2]) => {
    const [m00, m01, m02] = r0, [m10, m11, m12] = r1, [m20, m21, m22] = r2;
    const tr = m00 + m11 + m22;
    let q;
    if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; q = [0.25 * s, (m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s]; }
    else if (m00 > m11 && m00 > m22) { const s = Math.sqrt(1 + m00 - m11 - m22) * 2; q = [(m21 - m12) / s, 0.25 * s, (m01 + m10) / s, (m02 + m20) / s]; }
    else if (m11 > m22) { const s = Math.sqrt(1 + m11 - m00 - m22) * 2; q = [(m02 - m20) / s, (m01 + m10) / s, 0.25 * s, (m12 + m21) / s]; }
    else { const s = Math.sqrt(1 + m22 - m00 - m11) * 2; q = [(m10 - m01) / s, (m02 + m20) / s, (m12 + m21) / s, 0.25 * s]; }
    return qNorm(q);
  };
  const qToCss = ([w, x, y, z]) => {
    const m00 = 1 - 2 * (y * y + z * z), m01 = 2 * (x * y - w * z), m02 = 2 * (x * z + w * y);
    const m10 = 2 * (x * y + w * z), m11 = 1 - 2 * (x * x + z * z), m12 = 2 * (y * z - w * x);
    const m20 = 2 * (x * z - w * y), m21 = 2 * (y * z + w * x), m22 = 1 - 2 * (x * x + y * y);
    return `matrix3d(${m00},${m10},${m20},0,${m01},${m11},${m21},0,${m02},${m12},${m22},0,0,0,0,1)`;
  };

  // ---------- dodecahedron geometry ----------
  const verts = [];
  for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) verts.push([x, y, z]);
  for (const a of [-1, 1]) for (const b of [-1, 1]) {
    verts.push([0, a / PHI, b * PHI], [a / PHI, b * PHI, 0], [a * PHI, 0, b / PHI]);
  }
  // Face normals are the icosahedron vertices.
  const normals = [];
  for (const a of [-1, 1]) for (const b of [-1, 1]) normals.push([0, a * PHI, b], [a, 0, b * PHI], [a * PHI, b, 0]);

  const pentagon = Array.from({ length: 5 }, (_, k) => {
    const t = ((-90 + 72 * k) * Math.PI) / 180;
    return `${50 + 50 * Math.cos(t)}% ${50 + 50 * Math.sin(t)}%`;
  });
  document.documentElement.style.setProperty("--pentagon", `polygon(${pentagon.join(",")})`);

  const faceDefs = normals.map((raw) => {
    const n = norm(raw);
    const ring = verts.map((v) => ({ v, d: dot(v, n) })).sort((a, b) => b.d - a.d).slice(0, 5).map((e) => e.v);
    const center = scale(ring.reduce((acc, v) => [acc[0] + v[0], acc[1] + v[1], acc[2] + v[2]], [0, 0, 0]), 1 / 5);
    const u = norm(sub(ring[0], center));
    const ey = scale(u, -1);
    const ex = cross(ey, n);
    return { n, ex, ey, center, R: Math.hypot(...sub(ring[0], center)) };
  });
  // Model units -> fraction of stage width; edge length is 2/PHI in model units.
  const MODEL_TO_CQW = 12.2;

  // ---------- portraits ----------
  const placeholder = (i) => {
    const hue = (i * 29 + 8) % 360;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">
      <defs>
        <radialGradient id="bg" cx="50%" cy="35%" r="75%"><stop offset="0" stop-color="hsl(${hue},25%,30%)"/><stop offset="1" stop-color="#0b0b0e"/></radialGradient>
        <linearGradient id="sk" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${20 + (i % 4) * 6},${38 + (i % 3) * 8}%,${58 - (i % 5) * 7}%)"/><stop offset="1" stop-color="hsl(${18 + (i % 4) * 6},35%,${38 - (i % 5) * 4}%)"/></linearGradient>
      </defs>
      <rect width="200" height="200" fill="url(#bg)"/>
      <g transform="translate(100 112) scale(1.45) translate(-100 -100)">
      <path d="M30 200 C40 150 70 138 100 138 C130 138 160 150 170 200Z" fill="hsl(${hue},15%,14%)"/>
      <path d="M84 120 h32 v24 a16 10 0 0 1 -32 0Z" fill="url(#sk)"/>
      <ellipse cx="100" cy="92" rx="30" ry="37" fill="url(#sk)"/>
      <path d="M70 86 C68 58 84 50 100 50 C118 50 133 58 130 86 C126 70 116 64 100 64 C86 64 74 70 70 86Z" fill="hsl(${(i * 13) % 40},20%,${10 + (i % 3) * 8}%)"/>
      </g>
    </svg>`;
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
  };

  // Roster: the mentor library from the server, falling back to faces.js placeholders.
  const fallback = (window.CHAMBER_FACES || []).map((f, i) => ({ id: i, name: f.name, image: f.src, persona: f.persona }));
  let roster = fallback.length ? fallback : Array.from({ length: 12 }, (_, i) => ({ id: i, name: `Mentor ${String(i + 1).padStart(2, "0")}` }));
  let slots = [];

  const layoutFace = (el, f) => {
    const unit = (stage.clientWidth / 100) * MODEL_TO_CQW;
    const size = 2 * f.R * unit;
    Object.assign(el.style, { width: `${size}px`, height: `${size}px`, left: `${-size / 2}px`, top: `${-size / 2}px` });
    const c = scale(f.center, unit);
    el.style.transform = `translate3d(${c[0]}px,${c[1]}px,${c[2]}px) matrix3d(${f.ex.join(",")},0,${f.ey.join(",")},0,${f.n.join(",")},0,0,0,0,1)`;
  };

  const faceEls = faceDefs.map((f, i) => {
    const el = document.createElement("div");
    el.className = "face";
    layoutFace(el, f);
    const inner = document.createElement("div");
    inner.className = "face-inner";
    const label = document.createElement("span");
    label.className = "face-name";
    el.append(inner, label);
    solid.appendChild(el);
    return el;
  });

  const paint = (i, mentor) => {
    const [inner, label] = faceEls[i].children;
    label.textContent = mentor.name;
    inner.style.backgroundImage = placeholder(roster.indexOf(mentor));
    if (!mentor.image) return;
    const img = new Image();
    img.onload = () => { if (slots[i] === mentor) inner.style.backgroundImage = `url("${mentor.image}")`; };
    img.src = mentor.image;
  };

  const shuffle = (list) => {
    const a = [...list];
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  };

  // Put `chosen` on face `at` and fill the other faces with different mentors (repeating only if there are fewer than 12).
  const fillSlots = (chosen, at) => {
    const pool = shuffle(roster.filter((m) => m !== chosen));
    slots = faceEls.map((_, i) => (chosen && i === at ? chosen : pool.shift() ?? roster[i % roster.length]));
    slots.forEach((m, i) => paint(i, m));
  };

  fillSlots();
  fetch("/api/mentors")
    .then((r) => (r.ok ? r.json() : []))
    .then((list) => { if (Array.isArray(list) && list.length) { roster = list; fillSlots(); } })
    .catch(() => {});

  new ResizeObserver(() => faceEls.forEach((el, i) => layoutFace(el, faceDefs[i]))).observe(stage);

  // Orientation that brings face i to the front, upright.
  const frontOf = (i) => qFromRows([faceDefs[i].ex, faceDefs[i].ey, faceDefs[i].n]);

  // ---------- animation ----------
  let q = qNorm(qMul(qAxis(norm([1, 0, 0]), -0.35), frontOf(0)));
  let phase = "idle";
  let phaseStart = 0;
  let spinSpeed = 0;
  let landFrom = null, landTo = null, target = -1, chosen = null, swapped = true;
  const IDLE_SPEED = reducedMotion ? 0 : 0.35;
  const SPIN_MS = 2600, LAND_MS = 1700;
  let axis = norm([0.35, 1, 0.12]);
  let last = performance.now();

  const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
  const unlockBtn = document.getElementById("unlock");
  const grab = document.getElementById("grab");
  const viewNormalZ = (i) => {
    const [w, x, y, z] = q, n = faceDefs[i].n;
    return 2 * (x * z - w * y) * n[0] + 2 * (y * z + w * x) * n[1] + (1 - 2 * (x * x + y * y)) * n[2];
  };
  const frontFace = () => faceEls.reduce((best, _, i) => (viewNormalZ(i) > viewNormalZ(best) ? i : best), 0);

  // ---------- manual spin state ----------
  const LOCK_HOLD_S = 1, STILL_SPEED = 0.25, SNAP_MS = 450, DRAG_RAD_PER_PX = 0.009;
  let dragging = false, pointerId = null, lastPt = null, lastMoveAt = 0;
  let omega = [0, 0, 0];
  let stillFor = 0;
  let landMs = LAND_MS;
  const backFaces = new Set();

  const setLockProgress = (k) => {
    stage.style.setProperty("--lock", String(k));
    stage.classList.toggle("locking", k > 0);
  };

  // Faces that turn fully away are re-dealt with partners not currently showing, so a manual spin reaches everyone.
  const redealBackFaces = () => {
    if (roster.length <= faceEls.length) return;
    faceEls.forEach((_, i) => {
      const back = viewNormalZ(i) < -0.7;
      if (back && !backFaces.has(i)) {
        const offDeck = roster.filter((m) => !slots.includes(m));
        slots[i] = offDeck[Math.floor(Math.random() * offDeck.length)];
        paint(i, slots[i]);
      }
      if (back) backFaces.add(i); else backFaces.delete(i);
    });
  };

  const frame = (now) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    const t = now - phaseStart;

    if (phase === "idle") {
      axis = norm([0.35 + 0.25 * Math.sin(now / 4000), 1, 0.12 + 0.2 * Math.cos(now / 5300)]);
      q = qNorm(qMul(qAxis(axis, IDLE_SPEED * dt), q));
    } else if (phase === "manual") {
      if (dragging) {
        if (now - lastMoveAt > 120) omega = [0, 0, 0];
      } else {
        const speed = Math.hypot(...omega);
        if (speed > 1e-4) q = qNorm(qMul(qAxis(scale(omega, 1 / speed), speed * dt), q));
        omega = scale(omega, Math.exp(-2.2 * dt));
      }
      redealBackFaces();
      stillFor = Math.hypot(...omega) < STILL_SPEED ? stillFor + dt : 0;
      const front = frontFace();
      faceEls.forEach((el, i) => el.classList.toggle("candidate", i === front && stillFor > 0.15));
      setLockProgress(Math.min(1, stillFor / LOCK_HOLD_S));
      if (stillFor >= LOCK_HOLD_S) {
        target = front;
        dragging = false;
        faceEls.forEach((el) => el.classList.remove("candidate"));
        setLockProgress(0);
        phase = "land"; phaseStart = now; landMs = SNAP_MS; landFrom = q; landTo = frontOf(target);
      }
    } else if (phase === "spin") {
      const k = t / SPIN_MS;
      spinSpeed = 14 * Math.sin(Math.PI * Math.min(1, k * 0.85)) + 3;
      q = qNorm(qMul(qAxis(axis, spinSpeed * dt), q));
      if (!swapped && t > 450) { fillSlots(chosen, target); swapped = true; }
      if (t >= SPIN_MS) { phase = "land"; phaseStart = now; landMs = LAND_MS; landFrom = q; landTo = frontOf(target); }
    } else if (phase === "land") {
      const k = Math.min(1, t / landMs);
      q = qSlerp(landFrom, landTo, easeOutCubic(k));
      if (k >= 1) { phase = "locked"; phaseStart = now; finish(); }
    }

    solid.style.transform = qToCss(q);
    requestAnimationFrame(frame);
  };

  const finish = () => {
    stage.classList.remove("active");
    stage.classList.add("locked");
    faceEls[target].classList.add("selected");
    const mentor = slots[target];
    readout.textContent = `${mentor.name} locked in`;
    readout.classList.add("visible");
    button.disabled = false;
    button.textContent = "Initiate";
    unlockBtn.hidden = false;
    stage.dispatchEvent(new CustomEvent("mentor-selected", { detail: { mentorId: mentor.id, name: mentor.name, persona: mentor.persona } }));
  };

  const unlock = () => {
    if (phase !== "locked") return;
    stage.classList.remove("locked");
    stage.dispatchEvent(new CustomEvent("mentor-cleared"));
    faceEls.forEach((el) => el.classList.remove("selected"));
    readout.classList.remove("visible");
    unlockBtn.hidden = true;
    phase = "idle";
    phaseStart = performance.now();
  };

  // ---------- drag to spin ----------
  grab.addEventListener("pointerdown", (e) => {
    if (phase === "spin" || phase === "land" || phase === "locked") return;
    e.preventDefault();
    grab.setPointerCapture(e.pointerId);
    pointerId = e.pointerId;
    dragging = true;
    lastPt = [e.clientX, e.clientY];
    lastMoveAt = performance.now();
    omega = [0, 0, 0];
    stillFor = 0;
    phase = "manual";
    readout.textContent = "Spin, then hold still to lock in";
    readout.classList.add("visible");
  });

  grab.addEventListener("pointermove", (e) => {
    if (!dragging || e.pointerId !== pointerId) return;
    const now = performance.now();
    const dx = e.clientX - lastPt[0], dy = e.clientY - lastPt[1];
    const dist = Math.hypot(dx, dy);
    if (dist < 0.5) return;
    const ax = [-dy / dist, dx / dist, 0];
    const angle = dist * DRAG_RAD_PER_PX;
    q = qNorm(qMul(qAxis(ax, angle), q));
    const rate = angle / Math.max(0.008, (now - lastMoveAt) / 1000);
    omega = scale(omega, 0.4).map((v, i) => v + ax[i] * rate * 0.6);
    lastPt = [e.clientX, e.clientY];
    lastMoveAt = now;
  });

  const release = (e) => {
    if (!dragging || e.pointerId !== pointerId) return;
    dragging = false;
    pointerId = null;
    if (performance.now() - lastMoveAt > 120) omega = [0, 0, 0];
  };
  grab.addEventListener("pointerup", release);
  grab.addEventListener("pointercancel", release);

  unlockBtn.addEventListener("click", unlock);
  stage.addEventListener("unlock-request", unlock);

  button.addEventListener("click", () => {
    if (phase === "spin" || phase === "land") return;
    unlock();
    dragging = false;
    setLockProgress(0);
    faceEls.forEach((el) => el.classList.remove("selected", "candidate"));
    stage.dispatchEvent(new CustomEvent("mentor-cleared"));
    readout.classList.remove("visible");
    let next;
    do next = Math.floor(Math.random() * 12); while (next === target);
    target = next;
    const others = roster.filter((m) => m !== chosen);
    chosen = (others.length ? others : roster)[Math.floor(Math.random() * (others.length || roster.length))];
    swapped = false;
    axis = norm([Math.random() - 0.5, 1, Math.random() - 0.5]);
    stage.classList.add("active");
    button.disabled = true;
    button.textContent = "Scanning…";
    phase = reducedMotion ? "land" : "spin";
    phaseStart = performance.now();
    if (reducedMotion) { fillSlots(chosen, target); swapped = true; landMs = LAND_MS; landFrom = q; landTo = frontOf(target); }
  });

  requestAnimationFrame(frame);
})();
