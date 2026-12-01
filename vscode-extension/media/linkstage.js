// Panggung Linked List (Poin 3): memvisualisasikan struktur berantai next / prev (singly, doubly, circular)
// di semua 8 bahasa, baik dari Trace Step.Mem maupun Step.Objs (mis. class Node Python/JS/Java/C++).
(function (G) {
  'use strict';
  const P = G.pixel;

  const NEXT_RE = /^(next|nxt|berikut|berikutnya|after|succ|next_node|nextnode)$/i;
  const PREV_RE = /^(prev|previous|prv|sebelum|sebelumnya|before|pred|prev_node|prevnode)$/i;
  const LEFT_RE = /^(left|kiri)$/i;
  const RIGHT_RE = /^(right|kanan)$/i;
  const KIDS_RE = /^(children|kids|anak)$/i;
  const DATA_RE = /^(val|value|data|info|key|item|name|angka|isi)$/i;
  const TRAV_PTR_RE = /^(curr|cur|current|n|p|q|it|iter|slow|fast|node|ptr|temp|tmp)$/i;
  const HEAD_PTR_RE = /^(head|first|awal|front|root|start)$/i;

  const NULL_WORD = { go: 'nil', python: 'None', php: 'null', cpp: 'nullptr', c: 'NULL', java: 'null', javascript: 'null', typescript: 'null' };

  function cleanPts(p) { return p && p !== 'nil' ? p : ''; }

  function inspectObjects(list, nextIds, state) {
    for (const o of list || []) {
      const fields = o.fields || [];
      let hasL = false, hasR = false, hasNext = false, hasNextLink = false;
      for (const f of fields) {
        if (KIDS_RE.test(f.name)) return false;
        if (LEFT_RE.test(f.name)) hasL = true;
        if (RIGHT_RE.test(f.name)) hasR = true;
        if (NEXT_RE.test(f.name)) {
          hasNext = true;
          if (cleanPts(f.points)) hasNextLink = true;
        }
        if (PREV_RE.test(f.name)) state.doubly = true;
      }
      if (hasL && hasR) return false;
      if (hasNext) nextIds.add(o.id);
      if (hasNextLink) state.hasLink = true;
    }
    return true;
  }

  /** Mendeteksi apakah trace menjalankan struktur data linked list (mem atau objs dengan field next). */
  function detect(trace) {
    if (!trace || !trace.steps || !trace.steps.length || trace.tree || trace.graph || trace.grid) return null;
    const steps = trace.steps;
    const hasMem = steps.some(s => s.mem && s.mem.heap && s.mem.heap.length);
    const nextIds = new Set();
    const st = { hasLink: false, doubly: false };
    for (const s of steps) {
      const list = hasMem ? (s.mem && s.mem.heap) : s.objs;
      if (!inspectObjects(list, nextIds, st)) return null;
    }
    if (!nextIds.size || (!st.hasLink && nextIds.size < 2)) return null;
    return { source: hasMem ? 'mem' : 'objs', doubly: st.doubly, lang: trace.language || 'go' };
  }

  function dataLabel(id, fields) {
    const pick = fields.find(f => DATA_RE.test(f.name)) ||
      fields.find(f => !NEXT_RE.test(f.name) && !PREV_RE.test(f.name) && f.value !== '');
    if (pick) return String(pick.value != null && pick.value !== '' ? pick.value : pick.points || id);
    return id;
  }

  /** Menggambar garis orthogonal / panah pixel art tajam. */
  function hArrow(w, x0, x1, y, dir, col) {
    const xa = Math.min(x0, x1), xb = Math.max(x0, x1);
    if (xb <= xa) return;
    P.rect(w, xa, y, xb - xa + 1, 1, col);
    const tip = dir >= 0 ? xb : xa;
    const d = dir >= 0 ? -1 : 1;
    P.rect(w, tip + d, y - 1, 1, 3, col);
    P.rect(w, tip + d * 2, y - 2, 1, 5, col);
  }

  /** Panah melingkar di jalur atas/bawah: (x0, yBase) -> laneY -> (x1, yBase). */
  function routeArrow(w, x0, yBase, x1, yEnd, laneY, col) {
    const rx0 = Math.round(x0), rx1 = Math.round(x1), ry = Math.round(laneY);
    const rb = Math.round(yBase), re = Math.round(yEnd);
    P.rect(w, rx0, Math.min(rb, ry), 1, Math.abs(ry - rb) + 1, col);
    P.rect(w, Math.min(rx0, rx1), ry, Math.abs(rx1 - rx0) + 1, 1, col);
    P.rect(w, rx1, Math.min(re, ry), 1, Math.abs(ry - re) + 1, col);
    // kepala panah mengarah ke yEnd (masuk dari atas bila laneY < yEnd, dari bawah bila laneY > yEnd)
    const d = ry < re ? -1 : 1;
    P.rect(w, rx1 - 1, re + d, 3, 1, col);
    P.rect(w, rx1 - 2, re + d * 2, 5, 1, col);
  }

  class LinkStage {
    constructor(canvas, hooks) {
      this.cv = canvas;
      this.ctx = canvas.getContext('2d');
      this.world = document.createElement('canvas');
      this.wx = this.world.getContext('2d');
      this.bg = document.createElement('canvas');
      this.hooks = hooks || {};
      this.clock = 0;
      this.parts = [];
      this.snaps = [];
      this.order = [];
    }

    prepare(trace, info) {
      this.info = info || detect(trace) || { source: 'mem', doubly: false, lang: trace.language || 'go' };
      this.doubly = !!this.info.doubly;
      this.lang = this.info.lang || trace.language || 'go';
      this.nullWord = NULL_WORD[this.lang] || 'null';
      this.nodeW = this.doubly ? 46 : 38;
      this.nodeH = 18;
      this.gap = 20;
      this.nullW = Math.max(24, P.textW(this.nullWord) + 8);
      this.ny = 56;
      this.gy = this.ny + this.nodeH;

      const useMem = this.info.source === 'mem';
      const steps = trace.steps || [];
      const seenLinkIds = new Set();
      const knownPtrNames = new Set();

      // pass 1: kumpulkan snapshot mentah per langkah + ID semua node linked list
      const raw = steps.map(s => {
        const nodes = new Map();
        const ptrs = [];
        if (useMem && s.mem) {
          for (const o of s.mem.heap || []) {
            const fields = o.fields || [];
            if (!fields.some(f => NEXT_RE.test(f.name)) && !seenLinkIds.has(o.id)) continue;
            seenLinkIds.add(o.id);
            const nf = fields.find(f => NEXT_RE.test(f.name));
            const pf = fields.find(f => PREV_RE.test(f.name));
            nodes.set(o.id, {
              id: o.id,
              type: o.type || 'Node',
              fields,
              label: dataLabel(o.id, fields),
              nextTo: nf ? cleanPts(nf.points) : '',
              prevTo: pf ? cleanPts(pf.points) : '',
            });
          }
          for (const v of s.mem.vars || []) {
            if (v.kind !== 'pointer') continue;
            const to = v.points && v.points !== 'nil' ? (nodes.has(v.points) ? v.points : '') : '';
            if (to || knownPtrNames.has(v.name) || HEAD_PTR_RE.test(v.name) || TRAV_PTR_RE.test(v.name)) {
              knownPtrNames.add(v.name);
              ptrs.push({ name: v.name, to });
            }
          }
        } else {
          for (const o of s.objs || []) {
            const fields = o.fields || [];
            if (!fields.some(f => NEXT_RE.test(f.name)) && !seenLinkIds.has(o.id)) continue;
            seenLinkIds.add(o.id);
            const nf = fields.find(f => NEXT_RE.test(f.name));
            const pf = fields.find(f => PREV_RE.test(f.name));
            nodes.set(o.id, {
              id: o.id,
              type: o.class || 'Node',
              fields,
              label: dataLabel(o.id, fields),
              nextTo: nf ? cleanPts(nf.points) : '',
              prevTo: pf ? cleanPts(pf.points) : '',
            });
            if (o.name && !o.name.includes('.')) {
              knownPtrNames.add(o.name);
              ptrs.push({ name: o.name, to: o.id });
            }
          }
          if (s.self && nodes.has(s.self) && !ptrs.some(p => p.to === s.self)) {
            ptrs.push({ name: 'self', to: s.self });
          }
          for (const name of knownPtrNames) {
            if (ptrs.some(p => p.name === name)) continue;
            const v = s.vars && s.vars[name];
            if (v != null && /^(None|null|nil|nullptr|NULL)$/i.test(String(v).trim())) ptrs.push({ name, to: '' });
          }
        }
        return { step: s, nodes, ptrs };
      });

      // pass 2: tentukan urutan stabil node dari rantai .next terpanjang (menjaga posisi awal saat reverse/delete)
      const allIds = [];
      for (const r of raw) for (const id of r.nodes.keys()) if (!allIds.includes(id)) allIds.push(id);

      let bestChain = [];
      for (const r of raw) {
        if (!r.nodes.size) continue;
        const inDeg = new Map();
        for (const id of r.nodes.keys()) inDeg.set(id, 0);
        for (const n of r.nodes.values()) if (n.nextTo && r.nodes.has(n.nextTo)) inDeg.set(n.nextTo, (inDeg.get(n.nextTo) || 0) + 1);
        const starts = [];
        for (const p of r.ptrs) if (p.to && r.nodes.has(p.to) && HEAD_PTR_RE.test(p.name)) starts.push(p.to);
        for (const [id, deg] of inDeg) if (deg === 0 && !starts.includes(id)) starts.push(id);
        for (const p of r.ptrs) if (p.to && r.nodes.has(p.to) && !starts.includes(p.to)) starts.push(p.to);
        for (const id of r.nodes.keys()) if (!starts.includes(id)) starts.push(id);
        for (const st of starts) {
          const chain = [];
          const vis = new Set();
          for (let cur = st; cur && !vis.has(cur) && r.nodes.has(cur); cur = r.nodes.get(cur).nextTo) {
            vis.add(cur);
            chain.push(cur);
          }
          if (chain.length > bestChain.length) bestChain = chain;
        }
      }
      this.order = bestChain.slice();
      for (const id of allIds) if (!this.order.includes(id)) this.order.push(id);
      this.idxOf = new Map(this.order.map((id, k) => [id, k]));

      // hitung lebar & tinggi dinamis (ruang lencana pointer bertumpuk di bawah lantai)
      const maxPtrStack = raw.reduce((best, r) => {
        const counts = new Map();
        for (const p of r.ptrs) {
          const k = p.to || '__null__';
          counts.set(k, (counts.get(k) || 0) + 1);
        }
        for (const c of counts.values()) if (c > best) best = c;
        return best;
      }, 1);

      const contentW = 14 + this.order.length * (this.nodeW + this.gap) + this.nullW + 14;
      this.W = Math.max(204, contentW);
      this.H = Math.max(124, this.gy + 28 + maxPtrStack * 10 + 14);
      this.offset = Math.max(14, Math.round((this.W - (this.order.length * (this.nodeW + this.gap) + this.nullW)) / 2));
      this.nullX = this.offset + this.order.length * (this.nodeW + this.gap);
      this.nullCX = this.nullX + this.nullW / 2;

      this.world.width = this.bg.width = this.W;
      this.world.height = this.bg.height = this.H;
      P.paintSky(this.bg.getContext('2d'), this.W, this.H);

      // pass 3: diff antar-langkah (node baru, rewire panah, unlinked, siklus, gerak Gopher)
      const ever = new Map();
      const snaps = [];
      let prevSnap = null;
      let prevGx = this.order.length ? this.nodeCX(0) : this.nullCX;

      for (let i = 0; i < raw.length; i++) {
        const r = raw[i];
        const born = [];
        for (const [id, nd] of r.nodes) {
          if (!ever.has(id)) born.push(id);
          ever.set(id, nd);
        }
        const seen = [...ever.keys()];

        const rewired = [];
        const changedData = new Set();
        if (prevSnap) {
          for (const [id, nd] of r.nodes) {
            const pnd = prevSnap.nodes.get(id);
            if (!pnd) continue;
            if (pnd.label !== nd.label) changedData.add(id);
            if (pnd.nextTo !== nd.nextTo) rewired.push({ from: id, field: 'next', oldTo: pnd.nextTo, newTo: nd.nextTo });
            if (this.doubly && pnd.prevTo !== nd.prevTo) rewired.push({ from: id, field: 'prev', oldTo: pnd.prevTo, newTo: nd.prevTo });
          }
        }

        // jangkau semua node dari pointer untuk mendeteksi node terputus (unlinked/deleted)
        const reachable = new Set();
        const bfs = [];
        for (const p of r.ptrs) if (p.to && r.nodes.has(p.to) && !reachable.has(p.to)) { reachable.add(p.to); bfs.push(p.to); }
        while (bfs.length) {
          const cur = bfs.shift();
          const nd = r.nodes.get(cur);
          if (!nd) continue;
          for (const to of [nd.nextTo, nd.prevTo]) {
            if (to && r.nodes.has(to) && !reachable.has(to)) { reachable.add(to); bfs.push(to); }
          }
        }
        const unlinked = new Set();
        for (const id of seen) {
          if (!r.nodes.has(id) || (r.ptrs.length && !reachable.has(id))) unlinked.add(id);
        }

        // deteksi hanya satu edge penutup per siklus (dimulai dari pointer utama dulu)
        const cycleEdges = new Set();
        const globalVis = new Set();
        const starts = [];
        for (const p of r.ptrs) if (p.to && r.nodes.has(p.to) && HEAD_PTR_RE.test(p.name)) starts.push(p.to);
        for (const p of r.ptrs) if (p.to && r.nodes.has(p.to) && !starts.includes(p.to)) starts.push(p.to);
        for (const id of r.nodes.keys()) if (!starts.includes(id)) starts.push(id);
        for (const st of starts) {
          if (globalVis.has(st)) continue;
          const onPath = new Set();
          let cur = st;
          while (cur && r.nodes.has(cur)) {
            globalVis.add(cur);
            onPath.add(cur);
            const nxt = r.nodes.get(cur).nextTo;
            if (nxt && onPath.has(nxt)) { cycleEdges.add(cur + '->' + nxt); break; }
            if (!nxt || globalVis.has(nxt)) break;
            cur = nxt;
          }
        }

        const ptrMoved = new Set();
        if (prevSnap) {
          const oldMap = new Map(prevSnap.ptrs.map(p => [p.name, p.to]));
          for (const p of r.ptrs) {
            if (oldMap.has(p.name) && oldMap.get(p.name) !== p.to) ptrMoved.add(p.name);
          }
        }

        // tentukan posisi Gopher pada langkah ini
        let focusId = '', targetX = prevGx;
        if (born.length) {
          focusId = born[0];
          targetX = this.nodeCX(this.idxOf.get(focusId));
        } else if (rewired.length) {
          focusId = rewired[0].from;
          targetX = this.nodeCX(this.idxOf.get(focusId));
        } else {
          const movedList = r.ptrs.filter(p => ptrMoved.has(p.name));
          const movedNode = movedList.find(p => p.to && this.idxOf.has(p.to));
          if (movedNode) {
            focusId = movedNode.to;
            targetX = this.nodeCX(this.idxOf.get(focusId));
          } else if (movedList.length) {
            targetX = this.nullCX;
          } else {
            const active = r.ptrs.find(p => p.to && TRAV_PTR_RE.test(p.name)) ||
              r.ptrs.find(p => p.to && HEAD_PTR_RE.test(p.name)) ||
              r.ptrs.find(p => p.to);
            if (active && this.idxOf.has(active.to)) {
              focusId = active.to;
              targetX = this.nodeCX(this.idxOf.get(focusId));
            }
          }
        }

        const snap = {
          step: r.step,
          i,
          nodes: r.nodes,
          ever: new Map(ever),
          seen,
          ptrs: r.ptrs,
          born,
          rewired,
          changedData,
          unlinked,
          cycleEdges,
          ptrMoved,
          focusId,
          fromX: prevGx,
          toX: targetX,
        };
        snaps.push(snap);
        prevSnap = snap;
        prevGx = targetX;
      }

      this.snaps = snaps;
      return snaps;
    }

    nodeX(idx) { return this.offset + idx * (this.nodeW + this.gap); }
    nodeCX(idx) { return this.nodeX(idx) + this.nodeW / 2; }

    duration(i) {
      const v = this.snaps[i], last = i === this.snaps.length - 1;
      if (!v) return 600;
      if (v.step.reason === 'panic') return 2000;
      if (last) return 2000;
      if (v.born.length) return 900;
      if (v.rewired.length) return 950;
      if (v.ptrMoved.size) return 750;
      return 600;
    }

    cues(i) {
      const v = this.snaps[i], out = [];
      if (!v) return out;
      const last = i === this.snaps.length - 1;
      const moved = Math.abs(v.toX - v.fromX) > 2;
      if (moved) out.push({ t: 0.05, sound: 'jump' });
      if (v.born.length) {
        out.push({ t: 0.1, sound: 'sparkle', fx: () => { if (G.pixel.pop) P.pop('+NODE', { col: '#237a4b' }); } });
      }
      if (v.rewired.length) {
        const unlinkOnly = v.rewired.every(r => !r.newTo);
        out.push({
          t: 0.25,
          sound: unlinkOnly ? 'pipe' : 'door',
          fx: () => { if (G.pixel.pop) P.pop(unlinkOnly ? 'UNLINK!' : 'LINK!', { col: '#c2457a' }); },
        });
      }
      if (v.step.output) out.push({ t: 0.6, sound: 'coin' });
      if (v.step.reason === 'panic') out.push({ t: 0, sound: 'panic' });
      if (last && v.step.reason !== 'panic') out.push({ t: 0.35, sound: 'jingle', fx: () => this.confetti() });
      return out;
    }

    confetti() {
      const cols = ['#f5a3bf', '#f7b779', '#f1d064', '#9fd88f', '#8ec4f0', '#b8a2ee', '#ffffff'];
      for (let k = 0; k < 55; k++) {
        this.parts.push({ x: Math.random() * this.W, y: -2 - Math.random() * 20, vx: (Math.random() - 0.5) * 20, vy: 18 + Math.random() * 25, g: 8, life: 3000, col: cols[k % cols.length] });
      }
    }

    update(dt) {
      this.clock += dt;
      const f = dt / 1000;
      this.parts = this.parts.filter(p => { p.vy += p.g * f; p.x += p.vx * f; p.y += p.vy * f; p.life -= dt; return p.life > 0; });
    }

    drawNullCap(w, x, y, col) {
      P.rect(w, x, y, 1, 5, col);
      P.rect(w, x - 3, y + 5, 7, 1, col);
      P.rect(w, x - 2, y + 7, 5, 1, col);
    }

    render(i, t) {
      const v = this.snaps[i];
      if (!v) return;
      const w = this.wx, now = this.clock, s = v.step;
      const last = i === this.snaps.length - 1;
      P.drawBg(w, this.bg);

      // alas rel linked list di bawah node
      P.rect(w, 6, this.gy, this.W - 12, 2, '#e8a9bf');
      P.rect(w, 6, this.gy + 2, this.W - 12, 1, '#f7d3dd');

      // slot NULL / nil / None di ujung kanan
      const nullPtrs = v.ptrs.filter(p => !p.to);
      P.dashedBox(w, this.nullX, this.ny + 1, this.nullW, this.nodeH - 2, nullPtrs.length ? '#c2457a' : '#b07a92');
      P.textCenter(w, this.nullWord, this.nullCX, this.ny + 6, nullPtrs.length ? '#c2457a' : '#9a5f7c');
      P.hit(w, this.nullX, this.ny, this.nullW, this.nodeH, {
        title: this.nullWord,
        sub: nullPtrs.length ? `pointers: ${nullPtrs.map(p => p.name).join(', ')}` : 'End of list',
        line: s.line || 0,
        file: s.file || '',
      });

      // tentukan node aktif terakhir yang menunjuk ke null (untuk panah lurus ke box NULL)
      let lastLiveIdx = -1;
      for (const id of v.seen) {
        if (v.unlinked.has(id)) continue;
        const idx = this.idxOf.get(id);
        if (idx > lastLiveIdx) lastLiveIdx = idx;
      }

      // gambar seluruh node yang sudah muncul (termasuk yang baru terputus secara redup)
      const ptrByNode = new Map();
      for (const p of v.ptrs) {
        const key = p.to || '__null__';
        if (!ptrByNode.has(key)) ptrByNode.set(key, []);
        ptrByNode.get(key).push(p);
      }

      for (const id of v.seen) {
        const idx = this.idxOf.get(id);
        const nd = v.nodes.get(id) || v.ever.get(id);
        if (!nd || idx == null) continue;
        const born = v.born.includes(id);
        const drop = born ? P.bounce(P.clamp(t / 0.55, 0, 1)) : 1;
        const x = this.nodeX(idx);
        const y = this.ny - (born ? Math.round((1 - drop) * 20) : 0);
        const unlinked = v.unlinked.has(id);
        const focused = v.focusId === id || v.changedData.has(id);

        w.globalAlpha = unlinked ? 0.38 : (born ? P.clamp(t * 4, 0, 1) : 1);
        const fill = P.VCOL[(idx % 7) + 1] || '#f5a3bf';
        const line = focused ? '#c2457a' : P.INK;

        if (unlinked) {
          P.rect(w, x, y, this.nodeW, this.nodeH, '#f6eef2');
          P.dashedBox(w, x, y, this.nodeW, this.nodeH, '#9a5f7c');
        } else {
          P.box(w, x, y, this.nodeW, this.nodeH, '#fff8fb', line);
        }

        const prevW = this.doubly ? 10 : 0;
        const nextW = 10;
        const dataX = x + prevW;
        const dataW = this.nodeW - prevW - nextW;

        if (this.doubly) {
          P.rect(w, x + 1, y + 1, prevW - 1, this.nodeH - 2, '#f0e6f6');
          P.rect(w, x + prevW, y + 1, 1, this.nodeH - 2, line);
          P.rect(w, x + Math.floor(prevW / 2) - 1, y + Math.floor(this.nodeH / 2) - 1, 3, 3, nd.prevTo ? '#5a43a0' : '#c9b3d8');
        }
        P.rect(w, dataX + 1, y + 1, dataW - 1, this.nodeH - 2, fill);
        P.rect(w, dataX + 1, y + 1, dataW - 1, 1, P.mix(fill, '#ffffff', 0.45));
        P.rect(w, x + this.nodeW - nextW, y + 1, 1, this.nodeH - 2, line);
        P.rect(w, x + this.nodeW - nextW + 1, y + 1, nextW - 2, this.nodeH - 2, '#fdf2f6');
        P.rect(w, x + this.nodeW - Math.ceil(nextW / 2) - 1, y + Math.floor(this.nodeH / 2) - 1, 3, 3, nd.nextTo ? '#c2457a' : '#c9b3d8');

        const maxCh = Math.max(1, Math.floor((dataW - 4) / 4));
        P.textCenter(w, P.fit(nd.label, maxCh), dataX + dataW / 2, y + 6, P.INK);
        if (unlinked) P.textCenter(w, 'UNLINKED', x + this.nodeW / 2, y - 7, '#9a5f7c');
        w.globalAlpha = 1;

        const ptrNames = (ptrByNode.get(id) || []).map(p => p.name);
        const fieldSummary = (nd.fields || []).map(f => `${f.name}=${f.points || f.value || this.nullWord}`).join(', ');
        P.hit(w, x, y, this.nodeW, this.nodeH, {
          title: `${nd.type || 'Node'} · ${nd.label}`,
          sub: fieldSummary || `id: ${id}`,
          extra: ptrNames.length ? `pointers: ${ptrNames.join(', ')}` : (unlinked ? 'Unlinked / unreachable' : ''),
          line: s.line || 0,
          file: s.file || '',
        });
      }

      // gambar panah next & prev
      let upperTier = 0, lowerTier = 0;
      const rwProg = P.clamp(t / 0.72, 0, 1);
      for (const id of v.seen) {
        if (v.unlinked.has(id)) continue;
        const nd = v.nodes.get(id);
        const idxA = this.idxOf.get(id);
        if (!nd || idxA == null) continue;
        const isRewNext = v.rewired.some(r => r.from === id && r.field === 'next');
        const nextCol = isRewNext ? '#d9467c' : '#c2457a';
        const sx = this.nodeX(idxA) + this.nodeW - 2;
        const sy = this.ny + 9;

        if (!nd.nextTo) {
          if (idxA === this.order.length - 1 || idxA === lastLiveIdx) {
            hArrow(w, sx, this.nullX - 2, sy, 1, isRewNext ? '#d9467c' : '#9a5f7c');
          } else {
            this.drawNullCap(w, this.nodeX(idxA) + this.nodeW - 5, this.ny + this.nodeH, '#9a5f7c');
          }
        } else if (this.idxOf.has(nd.nextTo)) {
          const idxB = this.idxOf.get(nd.nextTo);
          const txLeft = this.nodeX(idxB) - 1;
          const txTop = this.nodeCX(idxB);
          const isCycle = v.cycleEdges.has(id + '->' + nd.nextTo);

          if (idxB === idxA + 1 && !isCycle) {
            if (isRewNext && rwProg < 1) {
              hArrow(w, sx, Math.round(P.lerp(sx + 2, txLeft, rwProg)), sy, 1, nextCol);
            } else {
              hArrow(w, sx, txLeft, sy, 1, nextCol);
            }
          } else if (idxB > idxA && !isCycle) {
            const laneY = Math.max(22, this.ny - 7 - (upperTier++ % 3) * 5);
            if (isRewNext && rwProg < 1) {
              P.arcLine(w, sx, sy, txTop, this.ny - 2, 14, nextCol, rwProg);
            } else {
              routeArrow(w, sx, this.ny, txTop, this.ny - 1, laneY, nextCol);
            }
          } else {
            // panah balik (reverse / circular): jalur di bawah node supaya tidak menimpa Gopher
            const laneY = this.gy + 5 + (lowerTier++ % 3) * 4;
            const bx = this.nodeCX(idxA) + 4;
            const ex = this.nodeCX(idxB) - 2;
            const col = isCycle ? '#2f8a5c' : nextCol;
            if (isRewNext && rwProg < 1) {
              P.arcLine(w, sx, sy, ex, this.gy + 2, -12, col, rwProg);
            } else {
              routeArrow(w, bx, this.gy, ex, this.gy + 1, laneY, col);
              if (isCycle) P.tag(w, 'CYCLE', Math.round((bx + ex) / 2 - 12), laneY + 3, '#2f8a5c', '#dcf3e6');
            }
          }
        }

        // doubly linked list: panah prev
        if (this.doubly && nd.prevTo && this.idxOf.has(nd.prevTo)) {
          const idxB = this.idxOf.get(nd.prevTo);
          const isRewPrev = v.rewired.some(r => r.from === id && r.field === 'prev');
          const pCol = isRewPrev ? '#d9467c' : '#5a43a0';
          const py = this.ny + 14;
          if (idxB === idxA - 1) {
            hArrow(w, this.nodeX(idxB) + this.nodeW + 1, this.nodeX(idxA) - 1, py, -1, pCol);
          } else {
            const laneY = this.gy + 5 + (lowerTier++ % 3) * 4;
            routeArrow(w, this.nodeX(idxA) + 4, this.gy, this.nodeCX(idxB) + 4, this.gy + 1, laneY, pCol);
          }
        }
      }

      // gambar lencana variabel pointer di bawah node / NULL (posisi turun bila ada jalur panah bawah)
      const ptrStartY = this.gy + (lowerTier > 0 ? 9 + Math.min(3, lowerTier) * 4 + (v.cycleEdges.size ? 8 : 0) : 6);
      for (const [targetKey, list] of ptrByNode) {
        const cx = targetKey === '__null__'
          ? this.nullCX
          : (this.idxOf.has(targetKey) ? this.nodeCX(this.idxOf.get(targetKey)) : null);
        if (cx == null) continue;
        list.forEach((p, k) => {
          const py = ptrStartY + k * 10;
          const moved = v.ptrMoved.has(p.name);
          const text = P.fit(p.name, 8);
          const tw = P.textW(text) + 6;
          const bx = Math.round(P.clamp(cx - tw / 2, 2, this.W - tw - 2));
          if (k === 0) P.rect(w, Math.round(cx), this.gy + 2, 1, py - (this.gy + 2), moved ? '#c2457a' : P.INK);
          P.box(w, bx, py, tw, 9, moved ? '#fff3a8' : '#ffffff', moved ? '#c2457a' : P.INK);
          P.textCenter(w, text, bx + tw / 2, py + 2, moved ? '#c2457a' : P.INK);
        });
      }

      // Gopher melompat sepanjang node
      const dist = Math.abs(v.toX - v.fromX);
      const hopU = dist > 2 ? P.clamp(t / 0.45, 0, 1) : 1;
      const gx = P.lerp(v.fromX, v.toX, P.ease(hopU));
      const gy = this.ny - (hopU < 1 ? Math.round(Math.sin(Math.PI * hopU) * 12) : 0);
      if (hopU < 1 && dist > 2) P.arcLine(w, v.fromX, this.ny - 2, v.toX, this.ny - 2, 12, '#c2457a', P.ease(hopU));
      let face = now % 3400 < 130 ? 'blink' : 'idle';
      if (v.born.length || v.rewired.length || (last && s.reason !== 'panic')) face = 'happy';
      if (s.reason === 'panic') face = 'shock';
      P.drawGopher(w, gx, gy, face, hopU < 1 ? Math.floor(now / 120) % 2 : 0, 1, this.ny);
      this.world.__focusX = P.clamp(gx / this.W, 0, 1);

      for (const pt of this.parts) P.rect(w, Math.round(pt.x), Math.round(pt.y), 1, 1, pt.col);

      // HUD + baris kode bawah
      const u = P.hudBar(w, this.W, 17);
      const maxHud = Math.floor((this.W - 8) / 4);
      P.text(w, P.fit(`${this.doubly ? 'DOUBLY LINKED LIST' : 'LINKED LIST'}  ${v.nodes.size} NODES`, maxHud), 4, 3, u.fg);
      const ptrSummary = v.ptrs.slice(0, 4).map(p => {
        const nd = p.to ? v.nodes.get(p.to) : null;
        return `${p.name}→${nd ? P.fit(nd.label, 5) : this.nullWord}`;
      }).join('  ');
      P.text(w, P.fit(ptrSummary || 'LIST', maxHud), 4, 10, u.accent);

      const code = (s.note || '').replace(/ → .*$/, '');
      if (code) P.codeBar(w, this.W, this.H, `> ${s.file ? s.file + ':' + (s.line || '?') + ' ' : ''}${code}`, 0, u.fg);
      if (last && s.reason !== 'panic') {
        const img = P.stamp('DONE!', '#2f8a5c');
        w.drawImage(img, Math.round(this.W - img.width * 2 - 4), 2, img.width * 2, img.height * 2);
      }
      P.present(this.ctx, this.cv, this.world, this.W, this.H);
      if (s.reason === 'panic' && t > 0.2) {
        const img = P.stamp('PANIC!', '#d9467c'), K = this.cv.__k || 4;
        this.ctx.drawImage(img, Math.round(this.cv.width / 2 - img.width * K), Math.round(24 * K), img.width * 2 * K, img.height * 2 * K);
      }
    }
  }

  G.LinkStage = LinkStage;
  G.link = { detect };
})(window.GV = window.GV || {});
