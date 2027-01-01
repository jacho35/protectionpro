// Presentation controls local to one building viewer. Coordinates are metres, Z up.
const BuildingTour = (() => {
  const rad = Math.PI / 180;
  function camera(eye) {
    const { x, y, z, yaw, pitch } = eye;
    const sy = Math.sin(yaw * rad), cy = Math.cos(yaw * rad);
    const sp = Math.sin(pitch * rad), cp = Math.cos(pitch * rad);
    const depth = ([a,b,c]) => ((a-x)*sy + (b-y)*cy)*cp + (c-z)*sp;
    function project(a, b, c, k = this._c || this._cam()) {
      const d = Math.max(0.05, depth([a,b,c]));
      const f = 0.86 * Math.min(k.W, k.H * 1.6) / d;
      const up = (c-z)*cp - ((a-x)*sy + (b-y)*cy)*sp;
      return [k.W/2 + ((a-x)*cy - (b-y)*sy)*f, k.H/2 - up*f, 1/d];
    }
    return { project, depth, viewDir: () => [-sy*cp, -cy*cp, -sp], sy, cy };
  }

  // Clip in world space before perspective division. Reciprocal depth is linear
  // across projected triangles, so View3D's normal GL depth buffer still works.
  function clip(frame, eye, cam) {
    const visible = p => cam.depth(p) >= 0.05;
    function crossing(a,b) {
      const d = cam.depth(a), t = (0.05-d)/(cam.depth(b)-d);
      return a.map((v,i) => v + (b[i]-v)*t);
    }
    frame._labels = frame._labels.filter(l => visible(l.at));
    const out = [];
    for (const it of frame._items) {
      if (it.t === 'g') { if (visible(it.at)) out.push(it); continue; }
      const points = it.pts;
      if (!points.some(visible)) continue;
      if (it.cull) {
        const [x,y,z] = points[0], [a,b,c] = it.cull;
        if ((eye.x-x)*a + (eye.y-y)*b + (eye.z-z)*c <= 0) continue;
        it.cull = null;
      }
      if (points.every(visible)) { out.push(it); continue; }
      if (it.t === 'l') {
        for (let i = 1; i < points.length; i++) {
          const a = points[i-1], b = points[i];
          if (visible(a) || visible(b)) out.push({ ...it, pts: [visible(a) ? a : crossing(a,b), visible(b) ? b : crossing(a,b)] });
        }
      } else {
        const pts = [];
        let a = points[points.length-1];
        for (const b of points) {
          if (visible(a) !== visible(b)) pts.push(crossing(a,b));
          if (visible(b)) pts.push(b);
          a = b;
        }
        if (pts.length >= 3) out.push({ ...it, pts, tex: null, vcols: null });
      }
    }
    frame._items = out;
  }

  function picture(view) {
    const { clientWidth: w, clientHeight: h } = view.canvas;
    if (!w || !h) throw new Error('No viewport');
    const scale = 3840 / (Math.max(w,h) * (window.devicePixelRatio || 1));
    // View3D measures in CSS pixels and applies DPR itself. Use a detached
    // overlay with a virtual layout size, sharing only the live GL backend.
    const canvas = document.createElement('canvas');
    Object.defineProperties(canvas, { clientWidth: { value: w*scale }, clientHeight: { value: h*scale } });
    const frame = Object.assign(Object.create(view), {
      canvas, ctx: canvas.getContext('2d'), pan: view.pan.map(x => x*scale),
      opts: { ...view.opts, cube: false }, hoverId: null,
      onDraw(v) {
        view.onDraw(v);
        v._labels = v._labels.map(l => ({ ...l, size: (l.size || 12)*scale, dy: (l.dy || 0)*scale }));
        for (const it of v._items) if (it.stroke) it.lw = (it.lw || 1)*scale;
      }
    });
    try { return frame.toCanvas(); }
    finally { if (view.glCanvas) view.draw(); }
  }

  let close;
  function destroy() { close?.(); close = null; }

  function mount(host, view, owner) {
    destroy();
    const originalClass = host.className;
    host.className = ((originalClass || '') + ' building-tour').trim();
    const { onDraw, sun, light, shadows } = view;
    const { canvas, opts, project, viewDir } = view;
    const listeners = [];
    function listen(node, type, fn) {
      node.addEventListener(type, fn, true);
      listeners.push(() => node.removeEventListener(type, fn, { capture: true }));
    }
    function button(text, click) {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = text;
      listen(b, 'click', click);
      host.append(b);
      return b;
    }
    let eye, cam, drag;
    const steps = [];
    function update() {
      if (!eye) drag = null;
      steps.forEach(b => { b.hidden = !eye; });
      cam = eye && camera(eye);
      view.project = cam ? cam.project : project;
      view.viewDir = cam ? cam.viewDir : viewDir;
      view.opts = eye ? { ...opts, cube: false } : opts;
      walk.textContent = eye ? 'Exit walk' : 'Walk';
      view.redraw();
    }
    // A whole-building centre often lands on a partition. Start halfway along
    // the widest interior interval of the first room's middle scanline.
    function startEye() {
      const room = owner?.model?.items.find(i => i.layer === 'floors' && (!owner.floor || i.floor === owner.floor));
      const poly = room?.faces[0];
      const pose = { x:view.target[0], y:view.target[1], z:(view._fitBox?.[0][2] ?? 0)+1.65, yaw:view.yaw, pitch:0 };
      if (!poly?.length) return pose;
      const ys = poly.map(p => p[1]), y = (Math.min(...ys)+Math.max(...ys))/2, xs = [];
      poly.forEach((a,i) => {
        const b = poly[(i+1)%poly.length];
        if ((a[1]>y) !== (b[1]>y)) xs.push(a[0]+(y-a[1])*(b[0]-a[0])/(b[1]-a[1]));
      });
      xs.sort((a,b) => a-b);
      let span = 0;
      for (let i=1; i<xs.length; i+=2) {
        if (xs[i]-xs[i-1] <= span) continue;
        span = xs[i]-xs[i-1];
        Object.assign(pose, { x:(xs[i]+xs[i-1])/2, y, z:poly[0][2]+1.65 });
      }
      return pose;
    }
    // Restore orbit before the viewer's own toolbar handlers run.
    for (const id of ['fit','iso','plan','measure']) {
      const action = owner?.root?.querySelector('#b3-'+id);
      if (action) listen(action, 'click', () => move('escape'));
    }
    function setEye(next) {
      if (next && owner?.measuring) owner.root.querySelector('#b3-measure').click();
      eye = next;
      update();
      if (eye) canvas.focus();
    }
    const walk = button('Walk', () => setEye(eye ? null : startEye()));
    function move(key, step) {
      if (!eye) return false;
      switch (key) {
        case 'w': case 'arrowup': eye.x += step*cam.sy; eye.y += step*cam.cy; break;
        case 's': case 'arrowdown': eye.x -= step*cam.sy; eye.y -= step*cam.cy; break;
        case 'd': eye.x += step*cam.cy; eye.y -= step*cam.sy; break;
        case 'a': eye.x -= step*cam.cy; eye.y += step*cam.sy; break;
        case 'arrowleft': eye.yaw -= 5; break;
        case 'arrowright': eye.yaw += 5; break;
        case 'q': eye.z -= step; break;
        case 'e': eye.z += step; break;
        case 'escape': eye = null; break;
        default: return;
      }
      update(); return true;
    }
    for (const [key, text, label] of [['a','←','Left'], ['w','↑','Forward'], ['s','↓','Back'],
      ['d','→','Right'], ['q','−','Lower eye'], ['e','+','Raise eye']]) {
      const b = button(text, () => { move(key, 0.5); canvas.focus(); });
      b.hidden = true; b.title = label; b.setAttribute('aria-label', label);
      steps.push(b);
    }
    const hint = document.createElement('span');
    hint.textContent = 'Drag to look · WASD move · Q/E height · Esc exit';
    hint.hidden = true; host.append(hint); steps.push(hint);
    listen(canvas, 'keydown', e => {
      if (!e.ctrlKey && !e.metaKey && !e.altKey && move(e.key.toLowerCase(), e.shiftKey ? 1 : 0.25)) {
        e.preventDefault(); e.stopImmediatePropagation();
      }
    });
    for (const type of ['pointerdown','pointermove','pointerup','pointercancel','wheel','dblclick']) listen(canvas, type, e => {
      if (!eye) return;
      e.stopImmediatePropagation(); e.preventDefault();
      if (type === 'wheel') move(e.deltaY > 0 ? 's' : 'w', 0.25);
      if (type === 'pointerdown') {
        canvas.focus(); canvas.setPointerCapture?.(e.pointerId);
        drag = e;
      } else if (drag && e.pointerId === drag.pointerId) {
        if (type === 'pointermove') {
          eye.yaw += (e.clientX - drag.clientX)*0.25;
          eye.pitch = Math.max(-85, Math.min(85, eye.pitch - (e.clientY - drag.clientY)*0.25));
          drag = e; update();
        } else drag = null;
      }
    });
    // Bind storage once, never share an "untitled" bucket between drafts.
    const id = typeof AppState !== 'undefined' && AppState.projectId;
    const key = id ? `pp-building-views:v1:${id}` : null;
    const views = new Map();
    if (key) {
      try {
        for (const [name, data] of JSON.parse(localStorage.getItem(key) || '[]')) {
          const { yaw, pitch, zoom, pan, target, radius, eye } = data;
          if (typeof name === 'string' && pan.length === 2 && target.length === 3 &&
              [yaw, pitch, zoom, ...pan, ...target, radius].every(Number.isFinite) && radius > 0 && zoom > 0 &&
              (!eye || [eye.x, eye.y, eye.z, eye.yaw, eye.pitch].every(Number.isFinite))) views.set(name, data);
        }
      } catch (_) { /* unavailable or invalid local storage */ }
    }
    const select = document.createElement('select');
    select.setAttribute('aria-label', 'Saved views');
    host.append(select);
    const save = button('Save view', () => {
      const name = window.prompt('View name (reuse a name to replace it)')?.trim();
      if (!name) return;
      const { yaw, pitch, zoom, pan, target, radius } = view;
      views.set(name, { yaw, pitch, zoom, pan: [...pan], target: [...target], radius, eye: eye && { ...eye } });
      persist(name);
    });
    save.title = key ? 'Save in this browser for this project' : 'Unsaved project: views last until viewer closes';
    const remove = button('Delete view', () => { views.delete(select.value); persist(''); });
    function refresh(name) {
      select.replaceChildren();
      for (const value of ['', ...views.keys()]) {
        const option = document.createElement('option');
        option.value = value; option.textContent = value || 'Saved views';
        select.append(option);
      }
      select.value = name; remove.disabled = !name;
    }
    function persist(name) {
      refresh(name);
      if (key) {
        try { localStorage.setItem(key, JSON.stringify([...views])); }
        catch (_) { window.alert('Storage unavailable. View changes last until this viewer closes.'); }
      }
    }
    refresh('');
    listen(select, 'change', () => {
      const data = views.get(select.value);
      remove.disabled = !data;
      if (!data) return;
      view._stopAnim();
      const { yaw, pitch, zoom, pan, target, radius } = data;
      Object.assign(view, { yaw, pitch, zoom, pan: [...pan], target: [...target], radius });
      setEye(data.eye && { ...data.eye });
    });
    button('PNG', () => {
      const fail = () => window.alert('Could not export this view as a PNG.');
      try {
        picture(view).toBlob(blob => {
          if (!blob) return fail();
          const link = document.createElement('a');
          link.href = URL.createObjectURL(blob);
          link.download = 'building-view.png'; link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 30000);
        }, 'image/png');
      } catch (_) { fail(); }
    }).title = 'Export PNG · 3840 px long edge';
    const dir = [-0.48, -0.36, 0.8];
    let daylight = true;
    const lighting = button('Daylight', () => { daylight = !daylight; illuminate(); view.redraw(); });
    lighting.title = 'Directional shading and material gradients (cast shadows with WebGL)';
    function illuminate() {
      lighting.setAttribute('aria-pressed', String(daylight));
      Object.assign(view, daylight ? {
        sun: { dir }, light: { dir, ambient: 0.56, sun: 0.5, sky: 0.08 }, shadows: true
      } : { sun, light, shadows });
    }
    illuminate();
    view.onDraw = function(frame) {
      onDraw?.call(this, frame);
      if (eye) clip(frame, eye, cam);
      if (!daylight) return;
      for (const item of frame._items) {
        if (item.t !== 'f' || !item.fill || item.lit === false || item.tex || item.vcols ||
            item.layer >= 3 || (item.alpha ?? 1) < 0.95) continue;
        item.lit = true;
        // Subtle bounce-light gradient on walls, not glass or small fittings.
        const heights = item.pts.map(p => p[2]);
        const base = Math.min(...heights), height = Math.max(...heights) - base;
        if (height > 0.8) item.vcols = heights.map(z => Geom3D.shadeColor(item.fill, 0.87 + 0.16*(z-base)/height));
      }
    };
    close = () => {
      listeners.forEach(remove => remove());
      Object.assign(view, { project, viewDir, opts });
      Object.assign(view, { onDraw, sun, light, shadows });
      host.className = originalClass;
      host.replaceChildren();
    };
    view.redraw();
    return { destroy };
  }
  return { mount, destroy };
})();
