import * as vscode from 'vscode';
import * as crypto from 'node:crypto';
import type { RaceResult, Trace, UpdateResult } from './server';

/** Pesan dari ekstensi ke webview. */
export type ToPanel =
  | {
      type: 'state';
      file?: string;
      result?: UpdateResult;
      focusBlock?: string;
      server: { ok: boolean; message?: string };
      /** Isi kotak Input untuk file ini (nilai dipisah koma). */
      input?: string;
    }
  | { type: 'trace'; blockId: string; trace: Trace; /** Isi file (untuk potongan kode di rekaman reel). */ code?: { lines: string[] } }
  | {
      type: 'config'; speed: number; sound: boolean; music: boolean; details: boolean; size: number;
      /** Fase 13: tema latar (auto = ikut VS Code), latar pixel, tema yang punya file musik sendiri. */
      theme: string; pixelBg: boolean; camera: 'follow' | 'fit'; syncCursor: boolean; musicFiles: Record<string, boolean>;
    }
  /** Baris kursor editor saat ini (untuk Jump to cursor / Auto-sync). */
  | { type: 'cursor'; line: number; file: string; fromReveal?: boolean }
  /** Isi file musik sendiri untuk satu tema (diminta panel lewat musicFile). */
  | { type: 'musicFile'; theme: string; data?: Uint8Array; mime?: string; error?: string }
  /** Hasil lomba algoritma (Fase 12c), atau pesan error. */
  | { type: 'race'; result?: RaceResult; error?: string };

/** Pesan dari webview ke ekstensi. */
export type FromPanel =
  | { type: 'ready' }
  | { type: 'reveal'; line: number; file?: string }
  | { type: 'openDemo'; id: string }
  | { type: 'setConfig'; key: 'speed' | 'sound' | 'music' | 'size' | 'theme' | 'pixelBg' | 'details' | 'camera' | 'syncCursor'; value: number | boolean | string }
  /** Panel meminta isi file musik sendiri untuk tema ini. */
  | { type: 'musicFile'; theme: string }
  | { type: 'restart' }
  | { type: 'input'; text: string }
  | { type: 'reroll' }
  /** Lomba algoritma: fungsi-fungsi (ID blok) dengan list acak sepanjang n; reroll = input acak baru. */
  | { type: 'race'; blocks: string[]; n: number; reroll?: boolean }
  /** Hasil rekaman animasi (MP4 dikirim sebagai WebM lalu diubah ffmpeg). */
  | { type: 'export'; format: 'gif' | 'mp4' | 'webm'; name: string; data: Uint8Array | number[] | Record<string, number> }
  /** Baris (1-based) langkah trace yang sedang tampil; 0 = tidak ada (sorotan di editor dihapus). */
  | { type: 'step'; line: number; /** File langkah ini bila bukan file fokus (relatif). */ file?: string };

const icon = (d: string, id = '') => `<svg${id ? ` id="${id}"` : ''} viewBox="0 0 16 16" aria-hidden="true"><path d="${d}"/></svg>`;

const ICONS = {
  prev: 'M3 3h2v10H3zM13 3v10L6 8z',
  play: 'M3 1v14l11-7z',
  pause: 'M3 2h4v12H3zM9 2h4v12H9z',
  next: 'M11 3h2v10h-2zM3 3v10l7-5z',
  restart: 'M8 2a6 6 0 1 1-5.6 8.1l1.9-.7A4 4 0 1 0 8 4v2.5L4.5 3.2 8 0z',
  rec: 'M8 3.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9z',
  quiz: 'M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1zm0 2a5 5 0 1 1 0 10A5 5 0 0 1 8 3zm0 2a3 3 0 1 0 0 6 3 3 0 0 0 0-6zm0 2a1 1 0 1 1 0 2 1 1 0 0 1 0-2z',
  race: 'M3 1.5h1.5v13H3zM5.5 2h8l-2 3 2 3h-8z',
  camFollow: 'M2 5V2h3v1.5H3.5V5H2zm9-3h3v3h-1.5V3.5H11V2zM2 11v3h3v-1.5H3.5V11H2zm10.5 0v1.5H11V14h3v-3h-1.5zM8 5.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z',
  cursor: 'M7.25 1v2.1a4.9 4.9 0 0 0-4.15 4.15H1v1.5h2.1a4.9 4.9 0 0 0 4.15 4.15V15h1.5v-2.1a4.9 4.9 0 0 0 4.15-4.15H15v-1.5h-2.1A4.9 4.9 0 0 0 8.75 3.1V1h-1.5zM8 4.5A3.5 3.5 0 1 1 8 11.5 3.5 3.5 0 0 1 8 4.5zm0 2a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z',
  sync: 'M6.4 9.6a3 3 0 0 1 0-4.2l2-2a3 3 0 0 1 4.2 4.2l-.9.9-1.1-1.1.9-.9a1.5 1.5 0 0 0-2.1-2.1l-2 2a1.5 1.5 0 0 0 0 2.1l.4.4-1.1 1.1-.3-.4zm3.2-3.2a3 3 0 0 1 0 4.2l-2 2a3 3 0 1 1-4.2-4.2l.9-.9 1.1 1.1-.9.9a1.5 1.5 0 1 0 2.1 2.1l2-2a1.5 1.5 0 0 0 0-2.1l-.4-.4 1.1-1.1.3.4z',
  details: 'M2 3h12v1.5H2zm0 4h8v1.5H2zm0 4h12v1.5H2zm10-4h2v1.5h-2z',
  dice: 'M2 2h12v12H2zM5 4a1 1 0 1 0 0 2 1 1 0 0 0 0-2zm6 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2zM8 7a1 1 0 1 0 0 2 1 1 0 0 0 0-2zm-3 3a1 1 0 1 0 0 2 1 1 0 0 0 0-2zm6 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2z',
  fxOn: 'M2 6h3l4-3v10L5 10H2V6zm9.2-1.2 1.1-1.1a6 6 0 0 1 0 8.6l-1.1-1.1a4.5 4.5 0 0 0 0-6.4zm-1.8 1.8 1-1a3 3 0 0 1 0 4.8l-1-1a1.5 1.5 0 0 0 0-2.8z',
  musOn: 'M6 12.5a2 2 0 1 1-1.5-1.9V4l8-1.5V11a2 2 0 1 1-1.5-1.9V4.8L6 5.8v6.7z',
  palette: 'M8 1.5a6.5 6.5 0 1 0 0 13c1.1 0 1.8-.7 1.8-1.6 0-.5-.2-.8-.4-1.1-.2-.3-.4-.6-.4-1 0-.7.6-1.3 1.4-1.3h1.6A2.5 2.5 0 0 0 14.5 7c0-3.1-2.9-5.5-6.5-5.5zM4.5 7.5a1 1 0 1 1 0-2 1 1 0 0 1 0 2zm2-2.5a1 1 0 1 1 0-2 1 1 0 0 1 0 2zm3 0a1 1 0 1 1 0-2 1 1 0 0 1 0 2zm2 2.5a1 1 0 1 1 0-2 1 1 0 0 1 0 2z',
  pixel: 'M2 2h3v3H2zm4.5 0h3v3h-3zM11 2h3v3h-3zM2 6.5h3v3H2zm4.5 0h3v3h-3zm4.5 0h3v3h-3zM2 11h3v3H2zm4.5 0h3v3h-3zm4.5 0h3v3h-3z',
};

/** Pemutar langkah trace: mundur, putar/jeda, maju, ulang, slider, serta bilah mode. Salinannya ada di dev/harness.html. */
export const TRACE_MARKUP = `<div id="tracebar" class="tracebar" hidden>
    <div class="transport" role="group" aria-label="Playback">
      <button id="tPrev" class="icon-btn" title="Previous step (←)" aria-label="Previous step">${icon(ICONS.prev)}</button>
      <button id="tPlay" class="icon-btn primary" title="Play / pause (Space)" aria-label="Play or pause">${icon(ICONS.pause)}</button>
      <button id="tNext" class="icon-btn" title="Next step (→)" aria-label="Next step">${icon(ICONS.next)}</button>
      <button id="tRestart" class="icon-btn" title="Restart from the beginning (R)" aria-label="Restart from the beginning">${icon(ICONS.restart)}</button>
    </div>
    <div class="scrub-wrap"><div id="scrubMarks" class="scrub-marks" aria-hidden="true"></div><input type="range" id="tScrub" min="0" max="0" value="0" aria-label="Step position"></div>
    <span id="tLabel" class="tlabel"></span>
  </div>
  <div id="actionbar" class="actionbar">
    <div class="pill-group" role="group" aria-label="Modes and export">
      <button id="tQuiz" class="pill-btn" aria-pressed="false" title="Guess mode: pause at key moments and guess what happens" hidden>${icon(ICONS.quiz)}<span>Guess</span></button>
      <button id="tRace" class="pill-btn" title="Algorithm race: two functions with the same input" hidden>${icon(ICONS.race)}<span>Race</span></button>
      <button id="tRec" class="pill-btn rec-btn" title="Record the animation (GIF / MP4 / WebM)" hidden>${icon(ICONS.rec)}<span>Rec</span></button>
    </div>
    <div class="pill-group view-group" role="group" aria-label="View options">
      <button id="tJumpCursor" class="pill-btn" title="Jump animation to editor cursor line (G)" hidden>${icon(ICONS.cursor)}<span>Cursor</span></button>
      <button id="tSync" class="pill-btn" aria-pressed="false" title="Auto-sync animation with editor cursor" hidden>${icon(ICONS.sync)}<span>Sync</span></button>
      <button id="tCam" class="pill-btn" aria-pressed="true" title="Camera mode: Follow keeps wide stages zoomed on the Gopher; Fit shows the whole stage">${icon(ICONS.camFollow, 'camIco')}<span id="tCamLabel">Follow</span></button>
      <button id="tDetails" class="pill-btn" aria-pressed="false" title="Show or hide variables, code details, and block list">${icon(ICONS.details)}<span>Details</span></button>
    </div>
  </div>
  <div id="quizCard" class="qcard" hidden></div>
  <div id="errCard" class="errcard" hidden></div>
  <div id="raceCard" class="racecard" hidden>
    <div class="race-head"><b id="raceTitle">RACE</b>
      <span class="race-btns"><button id="racePlay" class="btn">Pause</button><button id="raceAgain" class="btn">Again</button><button id="raceReroll" class="btn">New input</button><button id="raceExit" class="btn">Exit</button></span></div>
    <p id="raceInput" class="race-input"></p>
    <div id="raceResult" class="race-result"></div>
    <canvas id="raceChart" width="560" height="200" aria-label="Chart of operation count against input size"></canvas>
    <p class="race-note">Chart: simulator operation count when each function gets a random list of size n. A steeply rising line = slower for large inputs.</p>
  </div>
  <div id="inputbar" class="inputbar" hidden>
    <label for="inputBox">Input</label>
    <input id="inputBox" type="text" placeholder="input values, separated by commas (e.g. 25, Alice)" spellcheck="false" autocomplete="off">
    <button id="inReroll" class="icon-btn" title="New random numbers for empty inputs" aria-label="New random numbers">${icon(ICONS.dice)}</button>
  </div>
  <p id="stepNote" class="step-note" hidden></p>
  <div id="runSummary" class="run-summary" hidden></div>`;

/**
 * Tempat panel (setting gopherviz.location, keputusan user 2026-10-08: bisa dipindah sesuka user):
 * tab editor (bisa diseret ke samping/bawah editor), bagian bawah Explorer, atau panel bawah sebelah
 * Terminal. Dua yang terakhir adalah webview view; view itu juga bisa diseret user ke tempat lain.
 */
export type PanelLocation = 'editor' | 'sidebar' | 'panel';
export const VIEW_IDS = { sidebar: 'gopherviz.sideView', panel: 'gopherviz.bottomView' } as const;

/** Panel webview GopherViz. Pesan terakhir disimpan dan dikirim ulang saat webview siap. */
export class LoopPanel implements vscode.Disposable, vscode.WebviewViewProvider {
  private panel?: vscode.WebviewPanel;
  private view?: vscode.WebviewView;
  /** Webview yang sedang dipakai (tab editor atau view); pesan dari webview lain diabaikan. */
  private host?: vscode.Webview;
  /** Tab editor ditutup oleh kode (pindah tempat), bukan oleh user. */
  private moving = false;
  /** Panel pernah dibuka di sesi ini (dipakai saat pindah tempat: view lama bisa sudah ditutup VS Code). */
  private shown = false;
  private ready = false;
  private lastState?: ToPanel;
  private lastTrace?: ToPanel;
  private lastConfig?: ToPanel;
  private closedByUser = false;
  private readonly extensionUri: vscode.Uri;
  private readonly onMessage: (m: FromPanel) => void;
  private readonly onView: (visible: boolean) => void;
  private readonly location: () => PanelLocation;

  constructor(
    extensionUri: vscode.Uri,
    onMessage: (m: FromPanel) => void,
    onView: (visible: boolean) => void = () => {},
    location: () => PanelLocation = () => 'editor',
  ) {
    this.extensionUri = extensionUri;
    this.onMessage = onMessage;
    this.onView = onView;
    this.location = location;
  }

  /** true bila panel terbuka dan terlihat (animasi berjalan). */
  get isVisible(): boolean {
    return (this.panel?.visible ?? false) || (this.view?.visible ?? false);
  }

  /** Untuk test: tempat panel yang terbuka dan webview-nya sudah siap menerima pesan. */
  get place(): 'editor' | 'view' | undefined {
    if (!this.ready) {
      return undefined;
    }
    return this.panel && this.host === this.panel.webview ? 'editor' : this.view ? 'view' : undefined;
  }

  get isOpen(): boolean {
    return this.panel !== undefined || this.view !== undefined;
  }

  /** true bila user pernah menutup panel di sesi ini (jangan buka otomatis lagi). */
  get wasClosedByUser(): boolean {
    return this.closedByUser;
  }

  show(preserveFocus: boolean, tries = 0): void {
    this.shown = true;
    const loc = this.location();
    if (loc === 'editor') {
      this.showEditor(preserveFocus);
      return;
    }
    if (this.view && this.view.viewType === VIEW_IDS[loc]) {
      this.view.show(preserveFocus);
      return;
    }
    // view belum dibuka: perintah bawaan <id>.focus membuka tempatnya lalu memanggil resolveWebviewView.
    // Sesudah setting berubah, view baru bisa belum terdaftar (klausa when): coba lagi sebentar kemudian.
    void vscode.commands.executeCommand(`${VIEW_IDS[loc]}.focus`).then(() => {
      if (preserveFocus) {
        void vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
      }
      setTimeout(() => {
        if (!this.view && this.location() === loc && tries < 8) {
          this.show(preserveFocus, tries + 1);
        }
      }, 250);
    });
  }

  /** Setting gopherviz.location berubah: tutup tempat lama, buka tempat baru bila panel sedang terbuka. */
  relocate(): void {
    const wasOpen = this.isOpen || (this.shown && !this.closedByUser);
    const loc = this.location();
    if (loc !== 'editor' && this.panel) {
      this.moving = true;
      this.panel.dispose();
      this.moving = false;
    }
    if (this.view && (loc === 'editor' || this.view.viewType !== VIEW_IDS[loc])) {
      this.detach(this.view.webview); // view lama disembunyikan VS Code (klausa when)
      this.view = undefined;
    }
    if (wasOpen) {
      // klausa when view baru diperbarui VS Code sesudah event setting; beri jeda sebelum membukanya
      setTimeout(() => this.show(false), loc === 'editor' ? 0 : 150);
    }
  }

  /** Tab editor; bila sudah ada, dimunculkan di kolomnya sekarang (tidak ditarik balik ke samping). */
  private showEditor(preserveFocus: boolean): void {
    if (this.panel) {
      this.panel.reveal(undefined, preserveFocus);
      return;
    }
    const media = vscode.Uri.joinPath(this.extensionUri, 'media');
    const panel = vscode.window.createWebviewPanel(
      'gopherviz.panel',
      'GopherViz',
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus },
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [media] },
    );
    panel.iconPath = vscode.Uri.joinPath(media, 'icon.svg');
    const webview = panel.webview; // sesudah dispose, panel.webview melempar error
    this.attach(webview, media);
    panel.onDidChangeViewState(e => this.onView(e.webviewPanel.visible));
    panel.onDidDispose(() => {
      if (this.panel === panel) {
        this.panel = undefined;
      }
      this.detach(webview);
      if (!this.moving) {
        this.closedByUser = true;
      }
      this.onView(false);
    });
    this.panel = panel;
  }

  /** Dipanggil VS Code saat view di Explorer / panel bawah pertama kali tampil. */
  resolveWebviewView(view: vscode.WebviewView): void {
    const media = vscode.Uri.joinPath(this.extensionUri, 'media');
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    this.view = view;
    const webview = view.webview; // sesudah dispose, view.webview melempar error
    this.attach(webview, media);
    view.onDidChangeVisibility(() => this.onView(view.visible));
    view.onDidDispose(() => {
      if (this.view === view) {
        this.view = undefined;
      }
      this.detach(webview);
      this.onView(false);
    });
    this.onView(view.visible);
  }

  /** Jadikan webview ini tujuan pesan; pesan terakhir dikirim ulang begitu webview siap. */
  private attach(webview: vscode.Webview, media: vscode.Uri): void {
    this.host = webview;
    this.ready = false;
    webview.html = this.html(webview, media);
    webview.onDidReceiveMessage((m: FromPanel) => {
      if (webview !== this.host) {
        return;
      }
      if (m.type === 'ready') {
        this.ready = true;
        for (const msg of [this.lastConfig, this.lastState, this.lastTrace]) {
          if (msg) {
            void webview.postMessage(msg);
          }
        }
      }
      this.onMessage(m);
    });
  }

  private detach(webview: vscode.Webview): void {
    if (this.host === webview) {
      this.host = undefined;
      this.ready = false;
    }
  }

  post(msg: ToPanel): void {
    if (msg.type === 'state') {
      this.lastState = msg;
    } else if (msg.type === 'trace') {
      this.lastTrace = msg;
    } else if (msg.type === 'config') {
      this.lastConfig = msg;
    } // race / musicFile: sekali kirim, tidak dikirim ulang saat panel dimuat ulang
    if (this.host && this.ready) {
      void this.host.postMessage(msg);
    }
  }

  dispose(): void {
    this.panel?.dispose();
  }

  private html(webview: vscode.Webview, media: vscode.Uri): string {
    const nonce = crypto.randomBytes(16).toString('base64');
    const src = (f: string) => webview.asWebviewUri(vscode.Uri.joinPath(media, f)).toString();
    const csp = [
      "default-src 'none'",
      `img-src ${webview.cspSource} data:`,
      `style-src ${webview.cspSource}`,
      'media-src blob:',
      `script-src 'nonce-${nonce}'`,
    ].join('; ');
    const scripts = ['pixel.js', 'theme.js', 'sound.js', 'level.js', 'datastage.js', 'branchstage.js', 'funcstage.js', 'lanestage.js', 'graphstage.js', 'classstage.js', 'islandstage.js', 'gridstage.js', 'treestage.js', 'linkstage.js', 'dpstage.js', 'sorts.js', 'mergestage.js', 'sqstage.js', 'evstage.js', 'race.js', 'recorder.js', 'errorfx.js', 'quiz.js', 'memory.js', 'main.js']
      .map(f => `<script nonce="${nonce}" src="${src(f)}"></script>`)
      .join('\n');
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${src('panel.css')}">
<title>GopherViz</title>
</head>
<body class="pic">
<main class="app">
  <div class="stage-col">
    <header class="top">
      <div class="title">
        <span id="loopId" class="loop-id"></span>
        <span id="kind" class="kind"></span>
        <span id="stateChip" class="chip" hidden></span>
      </div>
      <code id="head" class="head"></code>
      <p id="explain" class="explain"></p>
    </header>

    <div class="stage">
      <div id="stageFrame" class="stage-frame">
        <div id="stageViewport" class="stage-viewport">
          <canvas id="stage" width="768" height="384" aria-label="Pixel stage: the Gopher walks through every part of the code"></canvas>
        </div>
        <div id="varToast" class="var-toast" aria-live="polite" hidden></div>
        <div id="stageTip" class="stage-tip" hidden></div>
        <div id="camMini" class="cam-mini" title="Click or drag to pan camera" hidden><div id="camView" class="cam-view"></div><div id="camDot" class="cam-dot"></div></div>
        <div id="grip" class="grip" title="Drag to resize the picture (double-click: full size)" hidden></div>
        <div id="overlay" class="overlay" hidden>
          <div class="overlay-card">
            <p id="overlayText"></p>
            <button id="btnRestart" class="btn primary" hidden>Restart server</button>
            <div id="demoGallery" class="demo-gallery" hidden>
              <p class="demo-label">Try a 1-click example:</p>
              <div class="demo-grid">
                <button class="demo-btn" data-demo="bubble">Bubble Sort <small>Python</small></button>
                <button class="demo-btn" data-demo="linked">Linked List <small>Python</small></button>
                <button class="demo-btn" data-demo="tree">Binary Tree <small>Python</small></button>
                <button class="demo-btn" data-demo="dp">DP Table <small>Python</small></button>
                <button class="demo-btn" data-demo="window">Sliding Window <small>JS</small></button>
                <button class="demo-btn" data-demo="evloop">Event Loop <small>JS</small></button>
                <button class="demo-btn" data-demo="deadlock">Deadlock <small>Go</small></button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>

  <div class="dock">
    ${TRACE_MARKUP}
    <p id="note" class="note"></p>

    <section id="partsSection">
      <h2 id="partsTitle">Loop body</h2>
      <ol id="parts" class="parts"></ol>
    </section>
    <section id="varsSection" hidden>
      <h2>Variables</h2>
      <div id="vars" class="vars"></div>
    </section>
    <section id="memSection" hidden>
      <h2>Memory</h2>
      <div id="mem" class="mem"></div>
      <p class="mem-legend">Brown chest = variable, purple chest = data on the heap, rope = pointer (points to other data).</p>
    </section>
    <section id="outSection" hidden>
      <h2>Output</h2>
      <pre id="out" class="out"></pre>
    </section>

    <section id="navSection">
      <h2 id="navTitle">Blocks in this file</h2>
      <div id="nav" class="nav"></div>
    </section>

    <footer class="controls">
      <div class="speed" role="group" aria-label="Speed">
        <button data-speed="0.5">0.5×</button><button data-speed="1">1×</button><button data-speed="2">2×</button><button data-speed="4">4×</button>
      </div>
      <div class="ctrl-group" role="group" aria-label="Audio">
        <button id="btnFx" class="pill-btn tog" aria-pressed="true" title="Sound effects">${icon(ICONS.fxOn, 'fxIco')}<span>Sound</span></button>
        <button id="btnMus" class="pill-btn tog" aria-pressed="true" title="Background music">${icon(ICONS.musOn, 'musIco')}<span>Music</span></button>
      </div>
      <div class="ctrl-group ctrl-theme" role="group" aria-label="Appearance">
        <label class="theme-pick" title="Background theme (the music changes with it)">
          ${icon(ICONS.palette)}
          <select id="themeSel" aria-label="Background theme">
            <option value="auto">Auto</option><option value="day">Day</option><option value="night">Night</option><option value="cave">Cave</option><option value="beach">Beach</option>
          </select>
        </label>
        <button id="btnPixel" class="pill-btn tog" aria-pressed="true" title="Pixel-art background (turn off for a smooth background)">${icon(ICONS.pixel)}<span>Pixel</span></button>
      </div>
      <span id="sndHint" class="hint" hidden>Click the panel to turn on sound.</span>
    </footer>
  </div>

  <div id="recDialog" class="rec-dialog" hidden>
    <div class="rec-box" role="dialog" aria-label="Record the animation">
      <h2>Record the animation</h2>
      <div class="rec-row"><span>Frame</span>
        <div class="seg-choice">
          <label><input type="radio" name="recFrame" value="stage" checked><span>Stage only</span></label>
          <label><input type="radio" name="recFrame" value="reel"><span>Vertical (9:16 reel)</span></label>
        </div>
      </div>
      <div class="rec-row"><span>Format</span>
        <div class="seg-choice">
          <label><input type="radio" name="recFormat" value="gif" checked><span>GIF</span></label>
          <label><input type="radio" name="recFormat" value="mp4"><span>MP4</span></label>
          <label><input type="radio" name="recFormat" value="webm"><span>WebM</span></label>
        </div>
      </div>
      <div class="rec-row" id="recTitleRow"><span>Title</span><input id="recTitle" type="text" maxlength="40" spellcheck="false"></div>
      <p id="recNote" class="rec-note"></p>
      <div id="recProgress" class="rec-progress" hidden><div id="recBar"></div></div>
      <div class="rec-actions">
        <button id="recCancel" class="btn">Cancel</button>
        <button id="recGo" class="btn primary">Record</button>
      </div>
    </div>
  </div>

  <div id="raceDialog" class="rec-dialog" hidden>
    <div class="rec-box" role="dialog" aria-label="Algorithm race">
      <h2>Algorithm race</h2>
      <p class="rec-note">Pick 2 functions. Both get the same random list and run side by side.</p>
      <div id="raceList" class="race-list"></div>
      <div class="rec-row"><span>List length</span>
        <div class="seg-choice">
          <label><input type="radio" name="raceN" value="6"><span>6</span></label>
          <label><input type="radio" name="raceN" value="8" checked><span>8</span></label>
          <label><input type="radio" name="raceN" value="10"><span>10</span></label>
        </div>
      </div>
      <p id="raceNote" class="rec-note"></p>
      <div class="rec-actions">
        <button id="raceCancel" class="btn">Cancel</button>
        <button id="raceGo" class="btn primary">Start race</button>
      </div>
    </div>
  </div>
</main>
${scripts}
</body>
</html>`;
  }
}
