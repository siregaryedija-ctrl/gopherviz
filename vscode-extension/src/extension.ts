import * as vscode from 'vscode';
import * as path from 'node:path';
import * as os from 'node:os';
import { GophervizClient, type BlockKind, type FocusResult, type LoopKind, type RaceResult, type Trace, type TraceResult, type UpdateResult } from './server';
import { resolveBinary } from './binary';
import { LoopPanel, VIEW_IDS, type FromPanel, type PanelLocation } from './panel';
import { LoopCodeLens } from './codelens';
import { saveExport } from './exporter';

const UPDATE_DELAY_MS = 75; // jeda setelah ketikan terakhir sebelum scene dihitung ulang
const FOCUS_DELAY_MS = 40;
const TRACE_DELAY_MS = 300; // trace (nilai asli) menyusul setelah user berhenti mengetik
const CRASH_LIMIT = 3; // berhenti mencoba bila server mati sebanyak ini dalam satu menit

const KIND_NAMES: Record<LoopKind, string> = {
  'for3': 'classic for',
  'cond': 'condition for',
  'do-while': 'do-while',
  'infinite': 'endless for',
  'range-int': 'range number',
  'range-slice': 'range slice',
  'range-array': 'range array',
  'range-string': 'range string',
  'range-map': 'range map',
  'range-keys': 'range key',
  'range-chan': 'range channel',
  'range-func': 'range iterator',
  'range-unknown': 'range',
};

const BLOCK_NAMES: Record<BlockKind, string> = { func: 'function', if: 'if', switch: 'switch', loop: 'loop', class: 'class' };

/** languageId editor yang didukung GopherViz (Go disimulasikan; bahasa lain mode struktur dulu). */
export const LANGUAGES = ['go', 'javascript', 'javascriptreact', 'typescript', 'typescriptreact', 'python', 'php', 'cpp', 'c', 'java'];
const isSupported = (doc: vscode.TextDocument) => LANGUAGES.includes(doc.languageId) && doc.uri.scheme !== 'output';
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const config = () => vscode.workspace.getConfiguration('gopherviz');

/** Nama tema sebelum 1.0 (bahasa Indonesia) → nama sekarang, supaya setting lama tetap terbaca. */
const OLD_THEMES: Record<string, string> = { siang: 'day', malam: 'night', gua: 'cave', pantai: 'beach' };
const themeId = (name: string) => OLD_THEMES[name] ?? name;

/** gopherviz.musicFiles dengan key tema yang sudah dinormalkan. */
const musicFiles = (): Record<string, string> =>
  Object.fromEntries(Object.entries(config().get<Record<string, string>>('musicFiles', {})).map(([k, v]) => [themeId(k), v]));
const INPUTS_KEY = 'gopherviz.inputs';

const DEMOS: Record<string, { language: string; line: number; content: string }> = {
  bubble: {
    language: 'python',
    line: 3,
    content: [
      'arr = [5, 1, 4, 2, 8]',
      'n = len(arr)',
      'for i in range(n - 1):',
      '    for j in range(n - i - 1):',
      '        if arr[j] > arr[j + 1]:',
      '            arr[j], arr[j + 1] = arr[j + 1], arr[j]',
      'print(arr)',
    ].join('\n'),
  },
  linked: {
    language: 'python',
    line: 9,
    content: [
      'class Node:',
      '    def __init__(self, val, next=None):',
      '        self.val = val',
      '        self.next = next',
      '',
      'head = Node(1, Node(2, Node(3)))',
      'prev = None',
      'curr = head',
      'while curr is not None:',
      '    nxt = curr.next',
      '    curr.next = prev',
      '    prev = curr',
      '    curr = nxt',
    ].join('\n'),
  },
  tree: {
    language: 'python',
    line: 9,
    content: [
      'class Node:',
      '    def __init__(self, val, left=None, right=None):',
      '        self.val = val',
      '        self.left = left',
      '        self.right = right',
      '',
      'root = Node(8, Node(3, Node(1), Node(6)), Node(10, None, Node(14)))',
      '',
      'def preorder(node):',
      '    if node is None:',
      '        return',
      '    print(node.val, end=" ")',
      '    preorder(node.left)',
      '    preorder(node.right)',
      '',
      'preorder(root)',
    ].join('\n'),
  },
  dp: {
    language: 'python',
    line: 3,
    content: [
      'R, C = 3, 4',
      'dp = [[1] * C for _ in range(R)]',
      'for i in range(1, R):',
      '    for j in range(1, C):',
      '        dp[i][j] = dp[i - 1][j] + dp[i][j - 1]',
      'print(dp[R - 1][C - 1])',
    ].join('\n'),
  },
  window: {
    language: 'javascript',
    line: 4,
    content: [
      'const arr = [2, 1, 5, 1, 3, 2];',
      'const k = 3;',
      'let left = 0, sum = 0, best = 0;',
      'for (let right = 0; right < arr.length; right++) {',
      '  sum += arr[right];',
      '  if (right - left + 1 === k) {',
      '    if (sum > best) best = sum;',
      '    sum -= arr[left];',
      '    left++;',
      '  }',
      '}',
      'console.log(best);',
    ].join('\n'),
  },
  evloop: {
    language: 'javascript',
    line: 1,
    content: [
      'async function run() {',
      '  console.log("start");',
      '  setTimeout(() => console.log("timeout"), 0);',
      '  await Promise.resolve();',
      '  console.log("microtask done");',
      '}',
      'run();',
    ].join('\n'),
  },
  deadlock: {
    language: 'go',
    line: 3,
    content: [
      'package main',
      '',
      'func main() {',
      '\tch := make(chan int)',
      '\tch <- 42',
      '}',
    ].join('\n'),
  },
};

class Controller implements vscode.Disposable {
  private client?: GophervizClient;
  private starting?: Promise<GophervizClient | undefined>;
  private serverError?: string;
  private crashes: number[] = [];

  private readonly results = new Map<string, UpdateResult>();
  private readonly focus = new Map<string, string | undefined>();
  private readonly seq = new Map<string, number>();
  private globalSeq = 0; // naik tiap ada file/tab lain berubah agar trace lintas file ikut segar
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private focusTimer?: NodeJS.Timeout;
  private traceTimer?: NodeJS.Timeout;
  private traceKey = ''; // dokumen|versi|blok|seed|input dari trace terakhir yang dikirim ke panel
  private lastTrace?: Trace;
  private lastCursorKey = '';
  private revealUntil = 0;
  private editor?: vscode.TextEditor; // editor Go terakhir yang aktif
  /** Kotak Input per file: nilai dari user + seed angka acak (disimpan di workspaceState). */
  private inputs: Record<string, { text: string; seed: number }> = {};
  /** Baris langkah trace yang sedang tampil di panel (0 = tidak ada); disorot di editor. */
  private stepLine = 0;
  /** File langkah itu bila bukan file yang divisualkan (relatif, mis. "utils.py"); "" = file itu sendiri. */
  private stepFile = '';
  private readonly stepDeco: vscode.TextEditorDecorationType;

  private readonly panel: LoopPanel;
  private readonly lens: LoopCodeLens;
  private readonly status: vscode.StatusBarItem;
  private readonly output: vscode.OutputChannel;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly ctx: vscode.ExtensionContext;

  constructor(ctx: vscode.ExtensionContext) {
    this.ctx = ctx;
    this.inputs = ctx.workspaceState.get(INPUTS_KEY, {});
    this.output = vscode.window.createOutputChannel('GopherViz');
    this.panel = new LoopPanel(
      ctx.extensionUri,
      m => this.onPanelMessage(m),
      () => this.paintStep(),
      () => config().get<PanelLocation>('location', 'editor'),
    );
    // Sorotan baris yang sedang dijalankan Gopher (seperti penanda baris di debugger), ikon gopher di gutter.
    this.stepDeco = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: new vscode.ThemeColor('gopherviz.stepLineBackground'),
      borderColor: new vscode.ThemeColor('gopherviz.stepLineBorder'),
      borderStyle: 'solid',
      borderWidth: '0 0 0 3px',
      gutterIconPath: vscode.Uri.joinPath(ctx.extensionUri, 'media', 'icon.svg'),
      gutterIconSize: '80%',
      overviewRulerColor: new vscode.ThemeColor('gopherviz.stepLineBorder'),
      overviewRulerLane: vscode.OverviewRulerLane.Left,
    });
    this.lens = new LoopCodeLens(uri => this.results.get(uri)?.scene);
    this.status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    this.status.command = 'gopherviz.showPanel';

    this.disposables.push(
      this.output,
      this.panel,
      this.stepDeco,
      this.lens,
      this.status,
      vscode.languages.registerCodeLensProvider(LANGUAGES.map(language => ({ language })), this.lens),
      vscode.commands.registerCommand('gopherviz.showPanel', () => this.panel.show(true)),
      vscode.commands.registerCommand('gopherviz.moveTo', () => this.pickLocation()),
      ...Object.values(VIEW_IDS).map(id =>
        vscode.window.registerWebviewViewProvider(id, this.panel, { webviewOptions: { retainContextWhenHidden: true } }),
      ),
      vscode.commands.registerCommand('gopherviz.visualizeAtCursor', (uri?: vscode.Uri, line?: number) =>
        this.visualize(uri, line),
      ),
      vscode.commands.registerCommand('gopherviz.restartServer', () => this.restart()),
      vscode.window.onDidChangeActiveTextEditor(e => {
        if (e && isSupported(e.document)) {
          this.editor = e;
          this.schedule(e.document, 0);
        }
        this.updateStatus();
      }),
      vscode.window.onDidChangeVisibleTextEditors(() => this.paintStep()),
      vscode.workspace.onDidChangeTextDocument(e => {
        if (isSupported(e.document) && e.contentChanges.length > 0 && config().get('realtime', true)) {
          this.schedule(e.document, UPDATE_DELAY_MS);
        }
      }),
      vscode.workspace.onDidSaveTextDocument(doc => {
        if (isSupported(doc) && !config().get('realtime', true)) {
          this.schedule(doc, 0);
        }
      }),
      vscode.window.onDidChangeTextEditorSelection(e => {
        if (isSupported(e.textEditor.document)) {
          this.editor = e.textEditor;
          clearTimeout(this.focusTimer);
          this.focusTimer = setTimeout(() => {
            this.postCursor(e.textEditor);
            void this.sendFocus(e.textEditor);
          }, FOCUS_DELAY_MS);
        }
      }),
      vscode.workspace.onDidCloseTextDocument(doc => this.forget(doc)),
      vscode.workspace.onDidChangeConfiguration(e => {
        if (!e.affectsConfiguration('gopherviz')) {
          return;
        }
        if (e.affectsConfiguration('gopherviz.binaryPath')) {
          void this.restart();
        }
        if (e.affectsConfiguration('gopherviz.location')) {
          this.panel.relocate();
        }
        this.postConfig();
        this.lens.refresh();
        this.paintStep();
      }),
    );

    this.postConfig();
    const active = vscode.window.activeTextEditor;
    if (active && isSupported(active.document)) {
      this.editor = active;
      this.schedule(active.document, 0);
    }
    this.syncOpenDocs();
    this.updateStatus();
  }

  // ---------- server ----------

  private ensureClient(): Promise<GophervizClient | undefined> {
    if (this.client?.running) {
      return Promise.resolve(this.client);
    }
    if (this.serverError) {
      return Promise.resolve(undefined); // tunggu user menekan "Mulai ulang"
    }
    this.starting ??= (async () => {
      const bin = resolveBinary(this.ctx.extensionPath, config().get('binaryPath', ''));
      const client = new GophervizClient(bin.path, reason => this.onServerExit(reason));
      try {
        const hello = await client.start();
        this.client = client;
        this.output.appendLine(`gopherviz ${hello.version} ready (${bin.source}: ${bin.path})`);
        return client;
      } catch (e) {
        client.dispose();
        this.setServerError(`the gopherviz server cannot start: ${errMsg(e)}`);
        return undefined;
      } finally {
        this.starting = undefined;
      }
    })();
    return this.starting;
  }

  private onServerExit(reason: string): void {
    this.client = undefined;
    this.output.appendLine(reason);
    const now = Date.now();
    this.crashes = [...this.crashes.filter(t => now - t < 60_000), now];
    if (this.crashes.length >= CRASH_LIMIT) {
      this.setServerError(`${reason} (stopped ${CRASH_LIMIT} times within a minute)`);
    } else if (this.editor) {
      this.schedule(this.editor.document, 200);
      this.syncOpenDocs();
    }
  }

  private setServerError(message: string): void {
    this.serverError = message;
    this.output.appendLine(message);
    this.pushState();
    void vscode.window.showErrorMessage(`GopherViz: ${message}`, 'Restart', 'Show log').then(choice => {
      if (choice === 'Restart') {
        void this.restart();
      } else if (choice === 'Show log') {
        this.output.show();
      }
    });
  }

  private async restart(): Promise<void> {
    this.client?.dispose();
    this.client = undefined;
    this.serverError = undefined;
    this.crashes = [];
    this.traceKey = '';
    this.results.clear();
    this.pushState();
    if (this.editor) {
      this.schedule(this.editor.document, 0);
      this.syncOpenDocs();
    } else {
      await this.ensureClient();
      this.syncOpenDocs();
    }
  }

  // ---------- sinkronisasi dokumen ----------

  private syncOpenDocs(): void {
    const activeDoc = this.editor?.document;
    for (const doc of vscode.workspace.textDocuments) {
      if (isSupported(doc) && doc.isDirty && doc !== activeDoc) {
        this.schedule(doc, 0);
      }
    }
  }

  private schedule(doc: vscode.TextDocument, delay: number): void {
    const uri = doc.uri.toString();
    clearTimeout(this.timers.get(uri));
    this.timers.set(
      uri,
      setTimeout(() => {
        this.timers.delete(uri);
        void this.sendUpdate(doc);
      }, delay),
    );
  }

  private cursorFor(doc: vscode.TextDocument) {
    const ed = this.editor?.document === doc ? this.editor : vscode.window.visibleTextEditors.find(e => e.document === doc);
    const pos = ed?.selection.active;
    return pos ? { line: pos.line + 1, col: pos.character + 1 } : { line: 0, col: 0 };
  }

  private async sendUpdate(doc: vscode.TextDocument): Promise<void> {
    const uri = doc.uri.toString();
    const n = (this.seq.get(uri) ?? 0) + 1;
    this.seq.set(uri, n);
    const client = await this.ensureClient();
    if (!client || doc.isClosed) {
      return;
    }
    try {
      const res = await client.request<UpdateResult>('update', {
        file: doc.fileName,
        text: doc.getText(),
        cursor: this.cursorFor(doc),
        language: doc.languageId,
      });
      if (this.seq.get(uri) !== n) {
        return; // sudah ada update yang lebih baru
      }
      this.globalSeq++;
      this.results.set(uri, res);
      this.lens.sceneChanged(uri, res.scene);
      if (!this.editor || this.editor.document.uri.toString() === uri) {
        this.setFocus(uri, res.focusBlock);
      } else {
        // Tab lain (mis. file helper di split-editor) diperbarui: segarkan trace editor aktif.
        const activeUri = this.editor.document.uri.toString();
        if (this.focus.get(activeUri)) {
          clearTimeout(this.traceTimer);
          this.traceTimer = setTimeout(() => void this.sendTrace(activeUri), TRACE_DELAY_MS);
        }
      }
    } catch (e) {
      this.output.appendLine(`update failed: ${errMsg(e)}`);
    }
  }

  private async sendFocus(editor: vscode.TextEditor): Promise<void> {
    const uri = editor.document.uri.toString();
    if (this.timers.has(uri)) {
      return; // update yang tertunda akan menghitung fokus sekaligus
    }
    if (!this.client?.running || !this.results.has(uri)) {
      this.schedule(editor.document, 0);
      return;
    }
    const pos = editor.selection.active;
    try {
      const res = await this.client.request<FocusResult>('focus', {
        file: editor.document.fileName,
        cursor: { line: pos.line + 1, col: pos.character + 1 },
      });
      this.setFocus(uri, res.focusBlock);
    } catch (e) {
      this.output.appendLine(`focus failed: ${errMsg(e)}`);
    }
  }

  private setFocus(uri: string, blockId: string | undefined): void {
    this.focus.set(uri, blockId);
    // Buka otomatis hanya saat kursor masuk loop/if/switch; berada di dalam fungsi saja terlalu sering.
    const kind = this.results.get(uri)?.scene.blocks.find(b => b.id === blockId)?.kind;
    if (kind && kind !== 'func' && config().get('autoOpen', true) && !this.panel.isOpen && !this.panel.wasClosedByUser) {
      this.panel.show(true);
    }
    this.pushState();
    clearTimeout(this.traceTimer);
    this.traceTimer = setTimeout(() => void this.sendTrace(uri), TRACE_DELAY_MS);
  }

  private async sendTrace(uri: string): Promise<void> {
    const doc = this.editor?.document;
    const blockId = this.focus.get(uri);
    if (!doc || doc.uri.toString() !== uri || !blockId || !this.client?.running) {
      return;
    }
    const input = this.inputs[uri] ?? { text: '', seed: 0 };
    const keyOf = () => {
      const inp = this.inputs[uri] ?? { text: '', seed: 0 };
      return `${uri}|${this.seq.get(uri)}|${this.globalSeq}|${blockId}|${inp.seed}|${inp.text}`;
    };
    const key = keyOf();
    if (key === this.traceKey) {
      return; // kode, blok fokus, dan input tidak berubah sejak trace terakhir
    }
    try {
      const res = await this.client.request<TraceResult>('trace', { file: doc.fileName, blockId, input: input.text, seed: input.seed });
      if (this.focus.get(uri) !== blockId || key !== keyOf()) {
        return; // user sudah mengetik, pindah blok, atau mengganti input lagi
      }
      this.traceKey = key;
      this.lastTrace = res.trace;
      this.panel.post({ type: 'trace', blockId, trace: res.trace, code: { lines: doc.getText().split(/\r?\n/) } });
      this.postCursor(this.editor, true);
    } catch (e) {
      this.output.appendLine(`trace failed: ${errMsg(e)}`);
    }
  }

  /** Lomba algoritma (Fase 12c): seed sama untuk semua peserta; "Acak input" memilih seed baru. */
  private raceSeed = 0;
  private lastRace?: RaceResult;
  private async runRace(blocks: string[], n: number, reroll: boolean): Promise<void> {
    const doc = this.editor?.document;
    if (!doc || !this.client?.running) {
      this.panel.post({ type: 'race', error: 'the gopherviz server is not ready yet' });
      return;
    }
    if (reroll || !this.raceSeed) {
      this.raceSeed = reroll ? 1 + Math.floor(Math.random() * 2_000_000_000) : this.inputs[doc.uri.toString()]?.seed || 1;
    }
    try {
      const result = await this.client.request<RaceResult>('race', { file: doc.fileName, blocks, n, seed: this.raceSeed });
      this.lastRace = result;
      this.panel.post({ type: 'race', result });
    } catch (e) {
      this.panel.post({ type: 'race', error: errMsg(e) });
    }
  }

  private forget(doc: vscode.TextDocument): void {
    const uri = doc.uri.toString();
    if (!this.results.delete(uri)) {
      return;
    }
    this.globalSeq++;
    this.focus.delete(uri);
    this.lens.forget(uri);
    clearTimeout(this.timers.get(uri));
    this.timers.delete(uri);
    void this.client?.request('close', { file: doc.fileName }).catch(() => undefined);
  }

  // ---------- panel & status ----------

  private pushState(): void {
    const doc = this.editor?.document;
    const uri = doc?.uri.toString();
    this.panel.post({
      type: 'state',
      file: doc ? path.basename(doc.fileName) : undefined,
      result: uri ? this.results.get(uri) : undefined,
      focusBlock: uri ? this.focus.get(uri) : undefined,
      server: { ok: !this.serverError, message: this.serverError },
      input: uri ? this.inputs[uri]?.text ?? '' : '',
    });
    this.updateStatus();
  }

  private postConfig(): void {
    const c = config();
    this.panel.post({
      type: 'config',
      speed: c.get('speed', 1),
      sound: c.get('sound', true),
      music: c.get('music', true),
      details: c.get('details', false),
      size: c.get('size', 100),
      theme: themeId(c.get('theme', 'auto')),
      pixelBg: c.get('pixelBg', true),
      camera: c.get<'follow' | 'fit'>('camera', 'follow'),
      syncCursor: c.get('syncCursor', false),
      musicFiles: Object.fromEntries(Object.entries(musicFiles()).map(([k, v]) => [k, !!v && !!v.trim()])),
    });
  }

  /** Fase 13: kirim isi file musik sendiri untuk satu tema (panel memutarnya sebagai blob). */
  private async sendMusicFile(theme: string): Promise<void> {
    const raw = (musicFiles()[theme] ?? '').trim();
    if (!raw) {
      return;
    }
    const file = raw.startsWith('~') ? path.join(os.homedir(), raw.slice(1)) : raw;
    const ext = path.extname(file).toLowerCase();
    const mime = { '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.webm': 'audio/webm' }[ext] ?? 'audio/mpeg';
    try {
      const data = await vscode.workspace.fs.readFile(vscode.Uri.file(file));
      this.panel.post({ type: 'musicFile', theme, data, mime });
    } catch (e) {
      this.panel.post({ type: 'musicFile', theme, error: errMsg(e) });
      void vscode.window.showWarningMessage(`GopherViz: the music file for the ${theme} theme cannot be read (${file}). Using the built-in chiptune.`);
    }
  }

  /** Pilih tempat panel: tab editor, bawah Explorer, atau panel bawah sebelah Terminal. */
  private async pickLocation(): Promise<void> {
    const cur = config().get<PanelLocation>('location', 'editor');
    const items: (vscode.QuickPickItem & { loc: PanelLocation })[] = [
      { loc: 'editor', label: '$(window) Tab editor', description: 'as before; the tab can be dragged beside or below the editor' },
      { loc: 'sidebar', label: '$(layout-sidebar-left) Left sidebar', description: 'below the Explorer' },
      { loc: 'panel', label: '$(layout-panel) Bottom panel', description: 'next to the Terminal; buttons and output beside the picture' },
    ];
    for (const it of items) {
      if (it.loc === cur) {
        it.detail = 'current place';
      }
    }
    const pick = await vscode.window.showQuickPick(items, { placeHolder: 'Show GopherViz in…' });
    if (!pick) {
      return;
    }
    if (pick.loc === cur) {
      this.panel.show(false);
      return;
    }
    await config().update('location', pick.loc, vscode.ConfigurationTarget.Global);
    this.panel.show(false); // pilihan user sendiri: buka juga walau panel sempat ditutup
  }

  private updateStatus(): void {
    const ed = vscode.window.activeTextEditor;
    if (!ed || !isSupported(ed.document)) {
      this.status.hide();
      return;
    }
    const uri = ed.document.uri.toString();
    const scene = this.results.get(uri)?.scene;
    const block = scene?.blocks.find(b => b.id === this.focus.get(uri));
    if (this.serverError) {
      this.status.text = '$(warning) GopherViz';
      this.status.tooltip = this.serverError;
    } else if (block) {
      const loop = block.kind === 'loop' ? scene?.loops.find(l => l.id === block.id) : undefined;
      const name = loop ? KIND_NAMES[loop.kind] : `${BLOCK_NAMES[block.kind]}${block.name && (block.kind === 'func' || block.kind === 'class') ? ' ' + block.name : ''}`;
      this.status.text = `$(sync) ${block.id} · ${name}`;
      this.status.tooltip = 'Open the GopherViz panel';
    } else {
      this.status.text = '$(sync) GopherViz';
      this.status.tooltip = 'Put the cursor inside a function, if, switch or loop, then click to open the panel';
    }
    this.status.show();
  }

  private onPanelMessage(m: FromPanel): void {
    switch (m.type) {
      case 'ready':
        this.postConfig();
        this.pushState();
        break;
      case 'reveal':
        void this.reveal(m.line, m.file);
        break;
      case 'openDemo':
        void this.openDemo(m.id);
        break;
      case 'step':
        this.stepLine = m.line;
        this.stepFile = m.file ?? '';
        this.paintStep();
        break;
      case 'setConfig':
        void config().update(m.key, m.value, vscode.ConfigurationTarget.Global);
        break;
      case 'export':
        void saveExport(m, this.editor ? path.dirname(this.editor.document.fileName) : undefined).catch(e =>
          vscode.window.showErrorMessage(`GopherViz: the recording could not be saved: ${errMsg(e)}`),
        );
        break;
      case 'restart':
        void this.restart();
        break;
      case 'musicFile':
        void this.sendMusicFile(m.theme);
        break;
      case 'race':
        void this.runRace(m.blocks, m.n, !!m.reroll);
        break;
      case 'input':
      case 'reroll': {
        const uri = this.editor?.document.uri.toString();
        if (!uri) {
          break;
        }
        const cur = this.inputs[uri] ?? { text: '', seed: 0 };
        this.inputs[uri] = m.type === 'input'
          ? { ...cur, text: m.text }
          : { ...cur, seed: 1 + Math.floor(Math.random() * 2_000_000_000) };
        if (!this.inputs[uri].text && !this.inputs[uri].seed) {
          delete this.inputs[uri];
        }
        void this.ctx.workspaceState.update(INPUTS_KEY, this.inputs);
        void this.sendTrace(uri);
        break;
      }
    }
  }

  /**
   * Sorot baris langkah trace di editor file yang divisualisasikan, selama panel terlihat.
   * Editor lain (file lain) dibersihkan supaya sorotan lama tidak tertinggal.
   */
  private paintStep(): void {
    const doc = this.editor?.document;
    const on = this.stepLine > 0 && this.panel.isVisible && config().get('highlightLine', true);
    // langkah di file lain (modul yang di-import): sorot di editor file itu bila sedang terlihat
    const target = doc && this.stepFile ? path.resolve(path.dirname(doc.fileName), this.stepFile).toLowerCase() : '';
    const isTarget = (d: vscode.TextDocument) => (target ? d.fileName.toLowerCase() === target : d === doc);
    for (const ed of vscode.window.visibleTextEditors) {
      if (on && doc && isTarget(ed.document) && this.stepLine <= ed.document.lineCount) {
        ed.setDecorations(this.stepDeco, [new vscode.Range(this.stepLine - 1, 0, this.stepLine - 1, 0)]);
      } else {
        ed.setDecorations(this.stepDeco, []);
      }
    }
  }

  private async reveal(line: number, file?: string): Promise<void> {
    const ed = this.editor;
    if (!ed) {
      return;
    }
    this.revealUntil = Date.now() + 450;
    let doc = ed.document;
    if (file) {
      const target = path.isAbsolute(file) ? file : path.resolve(path.dirname(ed.document.fileName), file);
      if (target.toLowerCase() !== ed.document.fileName.toLowerCase()) {
        try {
          doc = await vscode.workspace.openTextDocument(vscode.Uri.file(target));
        } catch {
          doc = ed.document;
        }
      }
    }
    const shown = await vscode.window.showTextDocument(doc, { viewColumn: ed.viewColumn, preserveFocus: false });
    const idx = Math.max(0, Math.min(line - 1, shown.document.lineCount - 1));
    const col = shown.document.lineAt(idx).firstNonWhitespaceCharacterIndex;
    const pos = new vscode.Position(idx, col);
    shown.selection = new vscode.Selection(pos, pos);
    shown.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  }

  private postCursor(editor?: vscode.TextEditor, force = false): void {
    const ed = editor ?? this.editor;
    if (!ed) {
      return;
    }
    const line = ed.selection.active.line + 1;
    let file = '';
    if (this.editor && ed.document.fileName.toLowerCase() !== this.editor.document.fileName.toLowerCase()) {
      file = path.relative(path.dirname(this.editor.document.fileName), ed.document.fileName).replace(/\\/g, '/');
    }
    const key = `${file}|${line}`;
    if (!force && key === this.lastCursorKey) {
      return;
    }
    this.lastCursorKey = key;
    this.panel.post({ type: 'cursor', line, file, fromReveal: Date.now() < this.revealUntil });
  }

  private async openDemo(id: string): Promise<void> {
    const demo = DEMOS[id];
    if (!demo) {
      return;
    }
    const doc = await vscode.workspace.openTextDocument({ language: demo.language, content: demo.content });
    const ed = await vscode.window.showTextDocument(doc, {
      viewColumn: this.editor?.viewColumn ?? vscode.ViewColumn.One,
      preserveFocus: false,
    });
    const idx = Math.max(0, Math.min(demo.line - 1, doc.lineCount - 1));
    const col = doc.lineAt(idx).firstNonWhitespaceCharacterIndex;
    const pos = new vscode.Position(idx, col);
    ed.selection = new vscode.Selection(pos, pos);
    this.editor = ed;
    this.schedule(doc, 0);
    this.panel.show(true);
  }

  private async visualize(uri?: vscode.Uri, line?: number): Promise<void> {
    if (uri && line) {
      const doc = await vscode.workspace.openTextDocument(uri);
      const ed = await vscode.window.showTextDocument(doc, { preserveFocus: false });
      this.editor = ed;
      const pos = new vscode.Position(line - 1, doc.lineAt(line - 1).firstNonWhitespaceCharacterIndex);
      ed.selection = new vscode.Selection(pos, pos);
    }
    this.panel.show(true);
  }

  /** Dipakai test integrasi (test/vscode) untuk memeriksa keadaan ekstensi. */
  get testApi() {
    return {
      result: (uri: string) => this.results.get(uri),
      focus: (uri: string) => this.focus.get(uri),
      traceKey: () => this.traceKey,
      lastTrace: () => this.lastTrace,
      panelOpen: () => this.panel.isOpen,
      panelPlace: () => this.panel.place,
      panelClosedByUser: () => this.panel.wasClosedByUser,
      panelMessage: (m: FromPanel) => this.onPanelMessage(m),
      stepLine: () => this.stepLine,
      lastRace: () => this.lastRace,
    };
  }

  dispose(): void {
    for (const t of this.timers.values()) {
      clearTimeout(t);
    }
    clearTimeout(this.focusTimer);
    clearTimeout(this.traceTimer);
    this.client?.dispose();
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}

export function activate(ctx: vscode.ExtensionContext) {
  const controller = new Controller(ctx);
  ctx.subscriptions.push(controller);
  return controller.testApi;
}

export type TestApi = ReturnType<typeof activate>;

export function deactivate(): void {}
