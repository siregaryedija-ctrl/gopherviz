# Changelog

## 1.2.0

    Multi-file reliability upgrades and language-logic fixes across all 8
    languages.

    - **Multi-file & cross-file accuracy:** fixed byte-offset leaks in
    cross-file focus checks, per-file language detection
      (so `.h` opened with `main.cpp` and `.js` ↔ `.ts` imports work
      cleanly), per-module class isolation in Python/JS/TS,
      accurate file attribution on uncaught cross-file errors, and
      `await` source restoration across modules.
    - **Better module resolution:** Python `import pkg.mod`, `from pkg
    import submod`, relative imports (`.`/`..`) and
      circular imports; deterministic topological Java `extends` across
      sibling files; C/C++ `include/` ↔ `src/` pairing
      and `.cpp` priority; JS/TS anonymous `export default`, barrel
      re-exports (`export ... from`), and TS `.js` → `.ts`
      fallback; 1-level parent folder importer discovery.
    - **Live multi-tab sync in VS Code:** dirty open tabs sync on
    startup/restart, editing a helper file in a split editor
      refreshes the active trace automatically, and stage explanations
      match the active stage.
    - **Language simulator fixes:**
      - **C / C++:** `for (auto& x : v)` by-reference, per-variable
      pointer/ref multi-declarations, unnamed `catch (int)`
        and `catch (const std::exception&)`, float
        `cin`/`std::cin`/`scanf` input, map iterator `it->second = v`,
        `std::array<T, N>` sizing, 64-bit `std::stoll`, and type-aware
        `std::numeric_limits<T>`.
      - **JavaScript / TypeScript & Java:** per-iteration `for (let ...)`
      bindings, `Promise.prototype.finally` preserving
        rejections, `$`-prefixed identifiers, Java
        `Scanner.nextDouble()`/`nextFloat()`/`nextBoolean()`, and
        `"hi" instanceof String` / `Object`.
      - **Go, Python & PHP:** accurate `slices.Contains`/`Index` for
      `bool`/structs, Go 1.22 per-iteration `for` variables,
        eager `defer` builtin/`sync` args + closure `recover()`,
        rollback-safe Python `match`/`case`, true set subset/superset
        comparisons, strict list vs `range` equality, and PHP
        `str_split($s, 0)` `ValueError` guard.

## 1.1.0

A complete UI refresh and visual polish pass across every stage.

- **Code stays as you wrote it.** Function names, arguments and keywords on the stage keep their original case
  (`fib(n = 4)`, `setTimeout`, `return`) instead of being shouted in capitals. Stage words like ROUND and CALL STACK
  stay in capitals.
- **if / switch signs show their condition:** `if score >= 90 ✗`, `elif score >= 70 ✓`, `case 2, 3, 4 ?`.
- **Binary search** shows each cube's index and where `lo`, `mid` and `hi` point.
- **Loops** label each body block with the statement it stands for (`print`, `sum+=`, `switch`).
- **Stacks and queues** collect popped / dequeued values on a shelf, so the LIFO / FIFO order is visible.
- **Readable objects:** Python and Java objects without `__repr__` / `toString` show as `Node(8)` on the stage instead
  of `<__main__.Node object at 0x…>`. Program output is unchanged.
- **Event loop** tickets are wider (no more `resume loa..`), each queue marks its NEXT ticket, and the lane titles stay
  readable on every theme.
- Fainter labels (indexes, inactive floors, queue captions) are darker and easier to read; the BFS / DFS queue bar has
  its own light background.
- The Gopher casts a small shadow that shrinks as it jumps, recursion floors span the whole stage, and error cards
  slide up after the stage dims instead of cross-fading.
- **Redesigned panel & toolbar:** VS Code-native styling with monochrome SVG icons throughout, icon + short-label action
  buttons (**Guess**, **Race**, **Rec**, **Follow/Fit**, **Details**), a one-click **Details** toggle for step notes,
  variables and block details, an **Output** box that stays hidden until the program prints output, playback keyboard
  shortcuts (`Space`, `←`, `→`, `R`, `Esc`), and improved responsive layouts for narrow sidebars and wide bottom panels.
- **Follow / Fit camera (`gopherviz.camera`):** defaults to `follow` so wide stages stay zoomed in and pan smoothly
  with the Gopher, with a one-click toggle to `fit` the entire stage.
- **Theme-aware stage bars & sharper typography:** HUD bars, bottom code bars, canvas backdrop and the **Algorithm race**
  header now adapt to Day, Night, Cave and Beach themes, with cleaner label rendering and extra vertical room on
  array/search stages so stacked pointers never collide.
- **Terraced multi-file islands:** multi-file programs with more than 4 functions in a file now arrange huts in
  terraced rows connected by ladders instead of shrinking into a thin strip.
- **Balanced branches & cleaner race view:** `if`/`switch` stages fill the full stage width with detailed doors;
  **Algorithm race** places `WINS!`/`TIE`/`FINISH #N` badges in the lane header so they never cover cubes, and refines
  the Big-O growth chart with gridlines and end-of-line labels.

## 1.0.0

The first public release.

- **8 languages, all simulated:** Go, JavaScript, TypeScript, Python, PHP, C++, C and Java. Your code is never executed.
- **Live pixel-art stages** for loops, if/else, switch, functions and recursion, classes and objects, multi-file
  programs, arrays and sorting, searching, maps, pointers, stacks and queues, grids and mazes, graphs, trees,
  goroutines and channels, and the JavaScript event loop.
- **Real values** for every variable, condition and line of output, with the running line highlighted in the editor.
- **Error scenes** that explain crashes in plain words, with a tip on how to fix them.
- **Guess mode:** the panel pauses at key moments and asks what happens next.
- **Algorithm race:** two functions sort the same random list side by side, with a growth chart and a Big-O estimate.
- **Recording** to GIF, MP4 or WebM, as the stage alone or as a 9:16 reel with code and output.
- **Themes** (Day, Night, Cave, Beach) with moving backgrounds and their own chiptunes, a smooth-background option and
  custom music files.
- **Input box** for programs that read user input, with random numbers for values left empty.
- The panel can live in an editor tab, the sidebar or the bottom panel.
- All text in the panel, settings and messages is in English. Settings saved with the old Indonesian theme names
  (`siang`, `malam`, `gua`, `pantai`) keep working.
