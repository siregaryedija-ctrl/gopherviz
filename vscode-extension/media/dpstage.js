// Mode Tabel Dynamic Programming (Poin 3/#9): mendeteksi matriks dp[r][c] 2D yang berubah
// sepanjang trace (Knapsack, LCS, Edit Distance, Coin Change, Unique Paths), menggambar panah
// ketergantungan dari sel asal ke sel target, heatmap nilai, dan Gopher pelompat sel.
(function (G) {
  'use strict';
  const P = G.pixel;

  const DP_NAME_RE = /^(dp|memo|tab|table|opt|knap|lcs|cost|ways|f|grid|mat)$/i;
  const DP_PREF_RE = /^(dp|memo|tab|table|opt|knap|lcs|cost|ways|f)$/i;
  const HDR1_RE = /^(s1|str1|a|text1|word1|w|wt|weights|coins)$/i;
  const HDR2_RE = /^(s2|str2|b|text2|word2)$/i;

  function parse1D(raw) {
    if (typeof raw !== 'string') return null;
    const s = raw.trim();
    if (!s.startsWith('[') || !s.endsWith(']') || s.startsWith('[[')) return null;
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    const parts = inner.includes(',') ? inner.split(',') : inner.split(/\s+/);
    return parts.map(x => x.trim().replace(/^["'](.*)["']$/, '$1'));
  }

  /** Parse string array 2D format Python/JS/Java/C++/PHP `[[a, b], [c, d]]` atau Go `[[a b] [c d]]`. */
  function parse2D(raw) {
    if (typeof raw !== 'string') return null;
    const s = raw.trim();
    if (!s.startsWith('[[') || !s.endsWith(']]')) return null;
    const inner = s.slice(1, -1).trim();
    const rows = [];
    let i = 0;
    while (i < inner.length) {
      while (i < inner.length && /[\s,]/.test(inner[i])) i++;
      if (i >= inner.length) break;
      if (inner[i] !== '[') return null;
      i++;
      let rowStr = '', inQ = '';
      for (; i < inner.length; i++) {
        const ch = inner[i];
        if (inQ) { rowStr += ch; if (ch === inQ && inner[i - 1] !== '\\') inQ = ''; continue; }
        if (ch === '"' || ch === "'") { inQ = ch; rowStr += ch; continue; }
        if (ch === '[') return null;
        if (ch === ']') break;
        rowStr += ch;
      }
      if (i >= inner.length || inner[i] !== ']') return null;
      i++;
      const hasComma = rowStr.includes(',');
      const cells = (hasComma ? rowStr.split(',') : rowStr.trim().split(/\s+/))
        .map(c => c.trim().replace(/^["'](.*)["']$/, '$1'))
        .filter((_, idx, arr) => !(arr.length === 1 && arr[0] === ''));
      if (cells.length < 2 || cells.length > 14) return null;
      if (cells.some(c => c.length > 7 || /[{[\]]/.test(c))) return null;
      rows.push(cells);
      if (rows.length > 14) return null;
    }
    if (rows.length < 2) return null;
    const cols = rows[0].length;
    if (!rows.every(r => r.length === cols)) return null;
    return rows;
  }

  function isWallOnly(grid) {
    let chars = 0, nums = 0;
    for (const row of grid) {
      for (const c of row) {
        if (/^-?\d+(\.\d+)?$/.test(c)) nums++;
        else if (/^[#.X*█W]$/.test(c)) chars++;
      }
    }
    return nums === 0 && chars > 0;
  }

  /** Mendeteksi variabel tabel DP 2D yang benar-benar ditulis selama trace. */
  function detect(trace) {
    if (!trace || !trace.steps || !trace.steps.length || trace.grid || trace.graph || trace.tree) return null;
    const steps = trace.steps;
    const candidates = new Map();
    for (const s of steps) {
      const vars = s.vars || {};
      for (const name of Object.keys(vars)) {
        const g = parse2D(vars[name]);
        if (!g || isWallOnly(g)) continue;
        if (!candidates.has(name)) candidates.set(name, []);
        candidates.get(name).push(g);
      }
    }
    let best = null, bestScore = -1;
    for (const [name, grids] of candidates) {
      if (grids.length < 2) continue;
      let muts = 0;
      const last = grids[grids.length - 1];
      for (let k = 1; k < grids.length; k++) {
        const a = grids[k - 1], b = grids[k];
        if (a.length !== b.length || a[0].length !== b[0].length) continue;
        for (let r = 0; r < a.length; r++) for (let c = 0; c < a[0].length; c++) if (a[r][c] !== b[r][c]) muts++;
      }
      if (muts < 2) continue;
      let score = muts;
      if (DP_PREF_RE.test(name)) score += 1000;
      else if (DP_NAME_RE.test(name)) score += 300;
      if (score > bestScore) {
        bestScore = score;
        best = { varName: name, rows: last.length, cols: last[0].length };
      }
    }
    return best;
  }

  /** Evaluator ekspresi indeks integer aman (tanpa eval) dengan dukungan variabel & array 1D. */
  function evalIdxExpr(expr, vars) {
    if (!expr) return null;
    const s = expr.replace(/\s+/g, '');
    let pos = 0;
    function parseExpr() {
      let left = parseTerm();
      if (left == null) return null;
      while (pos < s.length && (s[pos] === '+' || s[pos] === '-')) {
        const op = s[pos++];
        const right = parseTerm();
        if (right == null) return null;
        left = op === '+' ? left + right : left - right;
      }
      return left;
    }
    function parseTerm() {
      let left = parseFactor();
      if (left == null) return null;
      while (pos < s.length && (s[pos] === '*' || s[pos] === '/')) {
        const op = s[pos++];
        const right = parseFactor();
        if (right == null) return null;
        if (op === '*') left *= right;
        else { if (right === 0) return null; left = Math.trunc(left / right); }
      }
      return left;
    }
    function parseFactor() {
      if (pos >= s.length) return null;
      if (s[pos] === '-') { pos++; const v = parseFactor(); return v == null ? null : -v; }
      if (s[pos] === '+') { pos++; return parseFactor(); }
      if (s[pos] === '(') {
        pos++;
        const v = parseExpr();
        if (s[pos] !== ')') return null;
        pos++;
        return v;
      }
      const num = s.slice(pos).match(/^\d+/);
      if (num) { pos += num[0].length; return parseInt(num[0], 10); }
      const id = s.slice(pos).match(/^[A-Za-z_$]\w*/);
      if (!id) return null;
      const name = id[0];
      pos += name.length;
      if (s[pos] === '[') {
        pos++;
        const idx = parseExpr();
        if (s[pos] !== ']' || idx == null) return null;
        pos++;
        const arr = vars && parse1D(vars[name]);
        if (!arr || idx < 0 || idx >= arr.length) return null;
        return /^-?\d+$/.test(arr[idx]) ? parseInt(arr[idx], 10) : null;
      }
      const raw = vars && vars[name];
      return raw != null && /^-?\d+$/.test(String(raw).trim()) ? parseInt(raw, 10) : null;
    }
    const res = parseExpr();
    return pos === s.length ? res : null;
  }

  function readBracket(str, start) {
    if (str[start] !== '[') return null;
    let depth = 0;
    for (let i = start; i < str.length; i++) {
      if (str[i] === '[') depth++;
      else if (str[i] === ']') { depth--; if (depth === 0) return { inner: str.slice(start + 1, i), end: i + 1 }; }
    }
    return null;
  }

  /** Mengekstrak koordinat sel asal dp[sr][sc] dari ekspresi RHS statement. */
  function extractDeps(note, varName, vars, tr, tc, R, C) {
    const out = [], seen = new Set();
    const head = (note || '').split('→')[0];
    const eq = head.indexOf('=');
    const rhs = eq >= 0 ? head.slice(eq + 1) : head;
    const esc = varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`\\b${esc}\\s*\\[`, 'g');
    let m;
    while ((m = re.exec(rhs))) {
      const b1 = readBracket(rhs, m.index + m[0].length - 1);
      if (!b1) continue;
      let j = b1.end;
      while (j < rhs.length && /\s/.test(rhs[j])) j++;
      const b2 = readBracket(rhs, j);
      if (!b2) continue;
      const sr = evalIdxExpr(b1.inner, vars), sc = evalIdxExpr(b2.inner, vars);
      if (sr == null || sc == null || sr < 0 || sr >= R || sc < 0 || sc >= C) continue;
      if (sr === tr && sc === tc) continue;
      const k = `${sr},${sc}`;
      if (!seen.has(k)) { seen.add(k); out.push({ r: sr, c: sc }); }
    }
    return out;
  }

  class DPStage {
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
    }

    prepare(trace, info) {
      this.info = info || detect(trace) || { varName: 'dp', rows: 2, cols: 2 };
      const vn = this.info.varName;
      const steps = trace.steps || [];

      let lastGrid = null, maxCellLen = 2, maxNum = 1;
      for (const s of steps) {
        const g = parse2D((s.vars || {})[vn]);
        if (g) {
          lastGrid = g;
          for (const row of g) for (const v of row) {
            maxCellLen = Math.max(maxCellLen, String(v).length);
            const num = Number(v);
            if (!isNaN(num) && isFinite(num) && Math.abs(num) < 1e6) maxNum = Math.max(maxNum, Math.abs(num));
          }
        }
      }
      this.R = lastGrid ? lastGrid.length : this.info.rows;
      this.C = lastGrid ? lastGrid[0].length : this.info.cols;
      this.maxNum = maxNum;

      // label opsional dari variabel string / array pendek di vars (mis. LCS s1/s2 atau Knapsack w)
      this.rowHdrs = this.R <= 9 ? Array.from({ length: this.R }, (_, k) => String(k)) : Array.from({ length: this.R }, (_, k) => String(k));
      this.colHdrs = Array.from({ length: this.C }, (_, k) => String(k));
      const vars0 = (steps.find(s => s.vars) || {}).vars || {};
      for (const k of Object.keys(vars0)) {
        const raw = String(vars0[k] || '').trim().replace(/^["'](.*)["']$/, '$1');
        if (HDR1_RE.test(k) && raw.length === this.R - 1 && !raw.startsWith('[')) {
          this.rowHdrs = ['∅', ...raw.split('').map(ch => ch.toUpperCase())];
        } else if (HDR2_RE.test(k) && raw.length === this.C - 1 && !raw.startsWith('[')) {
          this.colHdrs = ['∅', ...raw.split('').map(ch => ch.toUpperCase())];
        }
      }

      this.cw = P.clamp(Math.max(16, maxCellLen * 4 + 6), 16, 30);
      this.ch = 15;
      const maxRLen = Math.max(1, ...this.rowHdrs.map(h => h.length));
      this.x0 = Math.max(18, maxRLen * 4 + 10);
      this.y0 = 40; // HUD (17) + jarak aman Gopher berdiri di baris 0 + header kolom
      this.W = Math.max(204, this.x0 + this.C * this.cw + 16);
      this.H = Math.max(122, this.y0 + this.R * this.ch + 18);

      this.world.width = this.bg.width = this.W;
      this.world.height = this.bg.height = this.H;
      P.paintSky(this.bg.getContext('2d'), this.W, this.H);

      const snaps = [];
      let prevGrid = null;
      const visited = new Set();
      let prevPos = { x: this.cellCX(0), y: this.y0 };

      for (let i = 0; i < steps.length; i++) {
        const s = steps[i];
        const cur = parse2D((s.vars || {})[vn]) || prevGrid;
        let changed = null, deps = [];
        if (cur && prevGrid && cur.length === prevGrid.length && cur[0].length === prevGrid[0].length) {
          outer: for (let r = 0; r < cur.length; r++) {
            for (let c = 0; c < cur[0].length; c++) {
              if (cur[r][c] !== prevGrid[r][c]) {
                changed = { r, c, oldVal: prevGrid[r][c], newVal: cur[r][c] };
                break outer;
              }
            }
          }
        }
        if (changed) {
          visited.add(`${changed.r},${changed.c}`);
          deps = extractDeps(s.note, vn, s.vars, changed.r, changed.c, cur.length, cur[0].length);
        }
        let targetPos = prevPos;
        if (changed) {
          targetPos = { x: this.cellCX(changed.c), y: this.cellY(changed.r) + 2 };
        } else {
          const ri = s.vars && /^-?\d+$/.test(s.vars.i) ? +s.vars.i : null;
          const ci = s.vars && /^-?\d+$/.test(s.vars.j) ? +s.vars.j : null;
          if (ri != null && ci != null && ri >= 0 && ri < this.R && ci >= 0 && ci < this.C) {
            targetPos = { x: this.cellCX(ci), y: this.cellY(ri) + 2 };
          }
        }
        snaps.push({
          step: s, i, grid: cur, prevGrid, changed, deps,
          visited: new Set(visited),
          fromPos: prevPos, toPos: targetPos,
        });
        if (cur) prevGrid = cur;
        prevPos = targetPos;
      }
      this.snaps = snaps;
      return snaps;
    }

    cellX(c) { return this.x0 + c * this.cw; }
    cellY(r) { return this.y0 + r * this.ch; }
    cellCX(c) { return this.cellX(c) + this.cw / 2; }
    cellCY(r) { return this.cellY(r) + this.ch / 2; }

    duration(i) {
      const v = this.snaps[i], last = i === this.snaps.length - 1;
      if (!v) return 550;
      if (v.step.reason === 'panic') return 2000;
      if (last) return 2000;
      if (v.changed) return v.deps.length ? 820 : 680;
      return 480;
    }

    cues(i) {
      const v = this.snaps[i], out = [];
      if (!v) return out;
      const last = i === this.snaps.length - 1;
      if (v.changed) {
        out.push({ t: 0.35, sound: v.deps.length ? 'coin' : 'blip', fx: () => {
          if (G.pixel.pop && last) P.pop(`${this.info.varName}=${v.changed.newVal}`, { col: '#237a4b' });
        } });
      }
      if (v.step.output) out.push({ t: 0.55, sound: 'coin' });
      if (v.step.reason === 'panic') out.push({ t: 0, sound: 'panic' });
      if (last && v.step.reason !== 'panic') out.push({ t: 0.3, sound: 'jingle', fx: () => this.confetti() });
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

    cellFill(val, isTarget, isDep, isVis) {
      if (isTarget) return '#fde2ec';
      if (isDep) return '#fff3a8';
      const n = Number(val);
      if (!isNaN(n) && n > 0 && isVis) {
        const f = P.clamp(n / this.maxNum, 0.12, 1);
        return P.mix('#ffffff', '#86d6cb', f * 0.72);
      }
      return isVis ? '#ffffff' : '#f6eef2';
    }

    render(i, t) {
      const v = this.snaps[i];
      if (!v) return;
      const w = this.wx, now = this.clock, s = v.step;
      const last = i === this.snaps.length - 1;
      P.drawBg(w, this.bg);

      // header kolom & baris
      for (let c = 0; c < this.C; c++) {
        const hot = v.changed && v.changed.c === c;
        P.textCenter(w, this.colHdrs[c], this.cellCX(c), this.y0 - 8, hot ? '#c2457a' : '#8a6a98');
      }
      for (let r = 0; r < this.R; r++) {
        const hot = v.changed && v.changed.r === r;
        P.text(w, this.rowHdrs[r], Math.max(2, this.x0 - P.textW(this.rowHdrs[r]) - 4), this.cellY(r) + 5, hot ? '#c2457a' : '#8a6a98');
      }

      // sel tabel DP
      const depSet = new Set(v.deps.map(d => `${d.r},${d.c}`));
      const g = v.grid;
      if (g) {
        for (let r = 0; r < g.length; r++) {
          for (let c = 0; c < g[r].length; c++) {
            const x = this.cellX(c), y = this.cellY(r);
            const isTgt = v.changed && v.changed.r === r && v.changed.c === c;
            const isDep = depSet.has(`${r},${c}`);
            const isVis = v.visited.has(`${r},${c}`);
            const val = isTgt && t < 0.35 ? v.changed.oldVal : g[r][c];
            const fill = this.cellFill(val, isTgt && t >= 0.35, isDep, isVis);
            const line = isTgt ? '#c2457a' : isDep ? '#e0a22a' : P.INK;
            P.rect(w, x, y, this.cw - 1, this.ch - 1, fill);
            w.strokeStyle = line;
            w.lineWidth = 1;
            w.strokeRect(x + 0.5, y + 0.5, this.cw - 2, this.ch - 2);
            const txt = String(val).slice(0, Math.max(1, Math.floor((this.cw - 3) / 4)));
            P.textCenter(w, txt, x + (this.cw - 1) / 2, y + 5, isTgt ? '#c2457a' : P.INK);
            P.hit(w, x, y, this.cw - 1, this.ch - 1, {
              title: `${this.info.varName}[${r}][${c}] = ${g[r][c]}`,
              sub: isDep ? 'Source dependency' : isTgt ? `Updated (${v.changed.oldVal} → ${v.changed.newVal})` : `row ${this.rowHdrs[r]} · col ${this.colHdrs[c]}`,
              line: s.line || 0,
              file: s.file || '',
            });
          }
        }
      }

      // busur ketergantungan dari sel sumber ke sel target
      if (v.changed && v.deps.length) {
        const tx = this.cellCX(v.changed.c), ty = this.cellCY(v.changed.r);
        const prog = P.ease(P.clamp(t / 0.6, 0, 1));
        for (const d of v.deps) {
          const dx = this.cellCX(d.c), dy = this.cellCY(d.r);
          P.arcLine(w, dx, dy, tx, ty, 10, '#e0a22a', prog);
          if (prog > 0.05) P.disc(w, Math.round(dx), Math.round(dy), 2, '#e0a22a');
        }
      }

      // Gopher melompat antar sel aktif
      const dist = Math.hypot(v.toPos.x - v.fromPos.x, v.toPos.y - v.fromPos.y);
      const u = dist > 2 ? P.clamp(t / 0.35, 0, 1) : 1;
      const gx = P.lerp(v.fromPos.x, v.toPos.x, P.ease(u));
      const gy = P.lerp(v.fromPos.y, v.toPos.y, P.ease(u)) - (u < 1 ? Math.round(Math.sin(Math.PI * u) * 8) : 0);
      let face = now % 3400 < 130 ? 'blink' : 'idle';
      if (v.changed && t > 0.35) face = 'happy';
      if (s.reason === 'panic') face = 'shock';
      if (last && s.reason !== 'panic') face = 'happy';
      P.drawGopher(w, gx, gy, face, u < 1 ? Math.floor(now / 120) % 2 : 0, 1, v.toPos.y);
      this.world.__focusX = P.clamp(gx / this.W, 0, 1);

      for (const pt of this.parts) P.rect(w, Math.round(pt.x), Math.round(pt.y), 1, 1, pt.col);

      const ui = P.hudBar(w, this.W, 17);
      const maxHud = Math.floor((this.W - 8) / 4);
      P.text(w, P.fit(`DP TABLE  ${this.info.varName}  ${this.R}x${this.C}`, maxHud), 4, 3, ui.fg);
      const ans = g ? g[g.length - 1][g[0].length - 1] : '';
      const sub = v.changed ? `${this.info.varName}[${v.changed.r}][${v.changed.c}] = ${v.changed.newVal}` : `ANS ${ans}`;
      P.text(w, P.fit(sub, maxHud), 4, 10, ui.accent);
      const code = (s.note || '').replace(/ → .*$/, '');
      if (code) P.codeBar(w, this.W, this.H, `> ${code}`, 0, ui.fg);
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

  G.DPStage = DPStage;
  G.dp = { detect, parse2D };
})(window.GV = window.GV || {});
