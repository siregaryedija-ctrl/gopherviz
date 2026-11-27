package irsim

import (
	"path/filepath"
	"strings"
	"testing"

	"gopherviz/internal/lang"
	"gopherviz/internal/project"
	"gopherviz/internal/scene"
	"gopherviz/internal/trace"
)

// TestModules: program yang dipecah ke beberapa file. Dari file utama, langkah di file lain
// mencatat Step.File; dari file modul (tanpa program utama), program dijalankan dari file
// yang meng-import-nya (Trace.Entry) sehingga fungsi modul tampil dengan nilai asli.
func TestModules(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "proj")
	at := func(name string) string { return filepath.Join(dir, filepath.FromSlash(name)) }
	cases := []struct {
		lang        string
		files       map[string]string
		main, mod   string // file utama dan file modul
		modFunc     string // fungsi di modul yang di-trace dari file modul
		wantOut     string // output program (trace fungsi utama)
		mainFuncSrc string // nama fungsi/blok di file utama yang di-trace ("" = blok pertama)
	}{
		{"python", map[string]string{
			"utils.py": "def diskon(h, p):\n    potong = h * p // 100\n    return h - potong\n",
			"main.py":  "import utils\nfrom utils import diskon as d\n\ndef jalan():\n    print(d(200, 50), utils.diskon(100, 10))\n\njalan()\n",
		}, "main.py", "utils.py", "diskon", "100 90\n", "jalan"},
		{"javascript", map[string]string{
			"utils.js": "export function diskon(h, p) {\n  return h - h * p / 100;\n}\nexport default function sapa(n) { return 'Halo ' + n; }\n",
			"main.js":  "import sapa, { diskon } from './utils.js';\nfunction jalan() {\n  console.log(sapa('Ani'), diskon(200, 50));\n}\njalan();\n",
		}, "main.js", "utils.js", "diskon", "Halo Ani 100\n", "jalan"},
		{"javascript", map[string]string{
			"hitung.js": "function kali(a, b) {\n  return a * b;\n}\nmodule.exports = { kali };\n",
			"app.js":    "const { kali } = require('./hitung');\nfunction jalan() {\n  console.log(kali(3, 4));\n}\njalan();\n",
		}, "app.js", "hitung.js", "kali", "12\n", "jalan"},
		{"php", map[string]string{
			"fungsi.php": "<?php\nfunction luas($p, $l) {\n    return $p * $l;\n}\n",
			"index.php":  "<?php\nrequire_once 'fungsi.php';\nfunction jalan() {\n    echo luas(3, 4);\n}\njalan();\n",
		}, "index.php", "fungsi.php", "luas", "12", "jalan"},
		{"c", map[string]string{
			"mat.h":  "int tambah(int a, int b);\n",
			"mat.c":  "#include \"mat.h\"\nint tambah(int a, int b) {\n    return a + b;\n}\n",
			"main.c": "#include <stdio.h>\n#include \"mat.h\"\nint main() {\n    printf(\"%d\\n\", tambah(2, 3));\n    return 0;\n}\n",
		}, "main.c", "mat.c", "tambah", "5\n", "main"},
		{"cpp", map[string]string{
			"akun.h":   "class Akun {\npublic:\n    int saldo;\n    Akun(int s) : saldo(s) {}\n    void setor(int n);\n};\n",
			"akun.cpp": "#include \"akun.h\"\nvoid Akun::setor(int n) {\n    saldo += n;\n}\n",
			"main.cpp": "#include <iostream>\n#include \"akun.h\"\nint main() {\n    Akun a(100);\n    a.setor(50);\n    std::cout << a.saldo << std::endl;\n    return 0;\n}\n",
		}, "main.cpp", "akun.cpp", "Akun.setor", "150\n", "main"},
		{"java", map[string]string{
			"Kalkulator.java": "public class Kalkulator {\n    public static int kuadrat(int x) {\n        return x * x;\n    }\n}\n",
			"Main.java":       "public class Main {\n    public static void main(String[] args) {\n        System.out.println(Kalkulator.kuadrat(7));\n    }\n}\n",
		}, "Main.java", "Kalkulator.java", "Kalkulator.kuadrat", "49\n", "Main.main"},
	}
	for _, c := range cases {
		t.Run(c.lang+"/"+c.main, func(t *testing.T) {
			files := project.Mem{}
			for name, src := range c.files {
				files[at(name)] = src
			}
			find := func(res *lang.Result, name string) string {
				for _, b := range res.Scene.Blocks {
					if b.Kind == scene.BlockFunc && b.Name == name {
						return b.ID
					}
				}
				t.Fatalf("fungsi %s tidak ada di %s: %+v", name, res.Scene.File, res.Scene.Blocks)
				return ""
			}
			// dari file utama: output benar, langkah modul tercatat di file modul
			main := lang.Analyze(c.lang, at(c.main), c.files[c.main])
			tr := Trace(main, find(main, c.mainFuncSrc), Options{Files: files})
			if tr.Mode != trace.ModeSimulated {
				t.Fatalf("mode %s: %v", tr.Mode, tr.Warnings)
			}
			var out strings.Builder
			fromMod := false
			for _, s := range tr.Steps {
				out.WriteString(s.Output)
				fromMod = fromMod || s.File == c.mod
			}
			if out.String() != c.wantOut {
				t.Errorf("output = %q, mau %q (warnings %v)", out.String(), c.wantOut, tr.Warnings)
			}
			if !fromMod || len(tr.Files) < 2 || tr.Files[0] != c.main {
				t.Errorf("langkah di %s tidak tercatat: files %v", c.mod, tr.Files)
			}
			// dari file modul: program dimulai dari file yang meng-import-nya
			mod := lang.Analyze(c.lang, at(c.mod), c.files[c.mod])
			tr = Trace(mod, find(mod, c.modFunc), Options{Files: files})
			if tr.Mode != trace.ModeSimulated || tr.Entry != c.main {
				t.Fatalf("trace modul: mode %s, entry %q (mau %q), warnings %v", tr.Mode, tr.Entry, c.main, tr.Warnings)
			}
			if tr.Steps[0].Phase != trace.PhaseCall || tr.Steps[0].File != c.main {
				t.Errorf("langkah pertama = %s di %q, mau call dari %s", tr.Steps[0].Phase, tr.Steps[0].File, c.main)
			}
		})
	}
}

func findFuncBlock(t *testing.T, res *lang.Result, name string) string {
	t.Helper()
	for _, b := range res.Scene.Blocks {
		if b.Kind == scene.BlockFunc && b.Name == name {
			return b.ID
		}
	}
	t.Fatalf("fungsi %s tidak ditemukan di %s: %+v", name, res.Scene.File, res.Scene.Blocks)
	return ""
}

// TestModulesInsideFocusCrossFile: fungsi di file lain dengan offset byte yang kebetulan
// tumpang tindih dengan blok fokus tidak boleh ikut terekam langkah internalnya.
func TestModulesInsideFocusCrossFile(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "proj")
	at := func(name string) string { return filepath.Join(dir, filepath.FromSlash(name)) }
	mainSrc := strings.Repeat("# comment\n", 10) +
		"from utils import helper\n\ndef fokus():\n    x = helper(5)\n    return x + 1\n\nprint(fokus())\n"
	helperSrc := strings.Repeat("# pad\n", 16) +
		"def helper(n):\n    a = n * 2\n    b = a + 3\n    return b\n"
	files := project.Mem{at("main.py"): mainSrc, at("utils.py"): helperSrc}
	res := lang.Analyze("python", at("main.py"), mainSrc)
	tr := Trace(res, findFuncBlock(t, res, "fokus"), Options{Files: files})
	if tr.Mode != trace.ModeSimulated {
		t.Fatalf("mode %s: %v", tr.Mode, tr.Warnings)
	}
	for _, s := range tr.Steps {
		if s.File == "utils.py" && s.Phase != trace.PhaseReturn {
			t.Fatalf("langkah internal helper di utils.py ikut terekam (insideFocus bocor): %+v", s)
		}
	}
}

// TestModulesClassIsolation: class bernama sama di dua modul Python / JS tidak saling menimpa.
func TestModulesClassIsolation(t *testing.T) {
	t.Run("python", func(t *testing.T) {
		dir := filepath.Join(t.TempDir(), "pycls")
		at := func(name string) string { return filepath.Join(dir, name) }
		aSrc := "class Box:\n    def val(self):\n        return 11\n"
		bSrc := "class Box:\n    def val(self):\n        return 22\n"
		mainSrc := "from a import Box as BoxA\nfrom b import Box as BoxB\n\ndef run():\n    print(BoxA().val(), BoxB().val())\n\nrun()\n"
		files := project.Mem{at("a.py"): aSrc, at("b.py"): bSrc, at("main.py"): mainSrc}
		res := lang.Analyze("python", at("main.py"), mainSrc)
		tr := Trace(res, findFuncBlock(t, res, "run"), Options{Files: files})
		if tr.Mode != trace.ModeSimulated {
			t.Fatalf("mode %s: %v", tr.Mode, tr.Warnings)
		}
		var out strings.Builder
		for _, s := range tr.Steps {
			out.WriteString(s.Output)
		}
		if out.String() != "11 22\n" {
			t.Fatalf("output = %q, mau %q", out.String(), "11 22\n")
		}
	})

	t.Run("javascript", func(t *testing.T) {
		dir := filepath.Join(t.TempDir(), "jscls")
		at := func(name string) string { return filepath.Join(dir, name) }
		aSrc := "export class Box { val() { return 11; } }\n"
		bSrc := "export class Box { val() { return 22; } }\n"
		mainSrc := "import { Box as BoxA } from './a.js';\nimport { Box as BoxB } from './b.js';\nfunction run() {\n  console.log(new BoxA().val(), new BoxB().val());\n}\nrun();\n"
		files := project.Mem{at("a.js"): aSrc, at("b.js"): bSrc, at("main.js"): mainSrc}
		res := lang.Analyze("javascript", at("main.js"), mainSrc)
		tr := Trace(res, findFuncBlock(t, res, "run"), Options{Files: files})
		if tr.Mode != trace.ModeSimulated {
			t.Fatalf("mode %s: %v", tr.Mode, tr.Warnings)
		}
		var out strings.Builder
		for _, s := range tr.Steps {
			out.WriteString(s.Output)
		}
		if out.String() != "11 22\n" {
			t.Fatalf("output = %q, mau %q", out.String(), "11 22\n")
		}
	})
}

// TestModulesUncaughtErrorFile: exception tak tertangkap di modul lain harus mencatat Step.File modul itu.
func TestModulesUncaughtErrorFile(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "errproj")
	at := func(name string) string { return filepath.Join(dir, name) }
	utilsSrc := "def bagi(a, b):\n    return a // b\n"
	mainSrc := "from utils import bagi\n\ndef run():\n    return bagi(10, 0)\n\nrun()\n"
	files := project.Mem{at("utils.py"): utilsSrc, at("main.py"): mainSrc}
	res := lang.Analyze("python", at("main.py"), mainSrc)
	tr := Trace(res, findFuncBlock(t, res, "run"), Options{Files: files})
	if tr.Mode != trace.ModeSimulated || len(tr.Steps) == 0 {
		t.Fatalf("mode %s steps=%d: %v", tr.Mode, len(tr.Steps), tr.Warnings)
	}
	last := tr.Steps[len(tr.Steps)-1]
	if last.Reason != trace.ReasonPanic || last.File != "utils.py" {
		t.Fatalf("last step = %+v, mau panic di utils.py", last)
	}
}

// TestModulesJavaInheritanceOrder: extends lintas file Java selalu deterministik (induk sebelum anak).
func TestModulesJavaInheritanceOrder(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "javainh")
	at := func(name string) string { return filepath.Join(dir, name) }
	// Sengaja pilih nama file Child < Parent agar iterasi alfabet/map menguji urutan topologis,
	// plus Sub yang mewarisi kelas MainBase di Main.java.
	parentSrc := "public class Parent {\n    public int base() { return 40; }\n}\n"
	childSrc := "public class Child extends Parent {\n    public int total() { return base() + 2; }\n}\n"
	subSrc := "public class Sub extends MainBase {\n    public int val() { return root() + 5; }\n}\n"
	mainSrc := "public class MainBase {\n    public int root() { return 10; }\n}\n" +
		"public class Main {\n    public static void main(String[] args) {\n        Child c = new Child();\n        Sub s = new Sub();\n        System.out.println(c.total() + s.val());\n    }\n}\n"
	files := project.Mem{
		at("Parent.java"): parentSrc,
		at("Child.java"):  childSrc,
		at("Sub.java"):    subSrc,
		at("Main.java"):   mainSrc,
	}
	res := lang.Analyze("java", at("Main.java"), mainSrc)
	bid := findFuncBlock(t, res, "Main.main")
	for iter := 0; iter < 20; iter++ {
		tr := Trace(res, bid, Options{Files: files})
		if tr.Mode != trace.ModeSimulated {
			t.Fatalf("iter %d mode %s: %v", iter, tr.Mode, tr.Warnings)
		}
		var out strings.Builder
		for _, s := range tr.Steps {
			out.WriteString(s.Output)
		}
		if out.String() != "57\n" {
			t.Fatalf("iter %d output = %q, mau %q", iter, out.String(), "57\n")
		}
	}
}

// TestModulesPythonPackagesAndRelative: import pkg.mod, from pkg import submod, relative import,
// circular import awal, dan deteksi importer dari subfolder.
func TestModulesPythonPackagesAndRelative(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "pypkg")
	at := func(name string) string { return filepath.Join(dir, filepath.FromSlash(name)) }
	files := project.Mem{
		at("pkg/__init__.py"): "",
		at("pkg/helper.py"):   "def double(x):\n    return x * 2\n",
		at("pkg/calc.py"):     "from . import helper\nfrom .. import rootutil\n\ndef compute(n):\n    return helper.double(n) + rootutil.offset()\n",
		at("rootutil.py"):     "def offset():\n    return 5\n",
		at("circ_a.py"):       "def ready():\n    return 7\nfrom circ_b import get_b\n",
		at("circ_b.py"):       "from circ_a import ready\ndef get_b():\n    return ready() + 3\n",
		at("main.py"):         "import pkg.calc\nfrom pkg import helper\nfrom circ_a import get_b\n\ndef jalan():\n    print(pkg.calc.compute(4), helper.double(3), get_b())\n\njalan()\n",
	}
	mainRes := lang.Analyze("python", at("main.py"), files[at("main.py")])
	tr := Trace(mainRes, findFuncBlock(t, mainRes, "jalan"), Options{Files: files})
	if tr.Mode != trace.ModeSimulated {
		t.Fatalf("mode %s: %v", tr.Mode, tr.Warnings)
	}
	var out strings.Builder
	for _, s := range tr.Steps {
		out.WriteString(s.Output)
	}
	if out.String() != "13 6 10\n" {
		t.Fatalf("output = %q, mau %q", out.String(), "13 6 10\n")
	}
	// Membuka helper di subfolder (pkg/calc.py) harus menemukan main.py di folder induknya.
	subRes := lang.Analyze("python", at("pkg/calc.py"), files[at("pkg/calc.py")])
	trSub := Trace(subRes, findFuncBlock(t, subRes, "compute"), Options{Files: files})
	if trSub.Mode != trace.ModeSimulated || trSub.Entry == "" {
		t.Fatalf("trace subfolder: mode %s entry %q warnings %v", trSub.Mode, trSub.Entry, trSub.Warnings)
	}
}

// TestModulesJSModernAndTS: anonymous export default function/class, barrel re-export,
// TS ESM '.js' → '.ts' fallback, async lintas file, dan importers dari subfolder index.
func TestModulesJSModernAndTS(t *testing.T) {
	t.Run("esm_barrel_and_ts", func(t *testing.T) {
		dir := filepath.Join(t.TempDir(), "tsproj")
		at := func(name string) string { return filepath.Join(dir, filepath.FromSlash(name)) }
		files := project.Mem{
			at("lib/core.ts"):     "export function kali(a: number, b: number): number { return a * b; }\nexport default function(x: number): number { return x + 1; }\nexport class Tag { label() { return 'ok'; } }\n",
			at("lib/index.ts"):    "export { kali as mul, Tag } from './core.js';\nexport default class { ping() { return 9; } }\n",
			at("main.ts"):         "import DefCls, { mul, Tag } from './lib';\nimport inc from './lib/core.js';\nfunction jalan() {\n  console.log(mul(3, 4), inc(5), new DefCls().ping(), new Tag().label());\n}\njalan();\n",
		}
		res := lang.Analyze("typescript", at("main.ts"), files[at("main.ts")])
		tr := Trace(res, findFuncBlock(t, res, "jalan"), Options{Files: files})
		if tr.Mode != trace.ModeSimulated {
			t.Fatalf("mode %s: %v", tr.Mode, tr.Warnings)
		}
		var out strings.Builder
		for _, s := range tr.Steps {
			out.WriteString(s.Output)
		}
		if out.String() != "12 6 9 ok\n" {
			t.Fatalf("output = %q, mau %q (warnings=%v)", out.String(), "12 6 9 ok\n", tr.Warnings)
		}
		// Edit lib/index.ts harus menemukan importer main.ts di folder atasnya.
		idxRes := lang.Analyze("typescript", at("lib/index.ts"), files[at("lib/index.ts")])
		imps := importers(idxRes, files)
		if len(imps) == 0 {
			t.Fatalf("importers(lib/index.ts) kosong, mau main.ts")
		}
	})

	t.Run("async_cross_file", func(t *testing.T) {
		dir := filepath.Join(t.TempDir(), "jsasync")
		at := func(name string) string { return filepath.Join(dir, name) }
		files := project.Mem{
			at("api.js"):  "export async function fetchNum() {\n  const x = await Promise.resolve(21);\n  return x * 2;\n}\n",
			at("main.js"): "import { fetchNum } from './api.js';\nasync function run() {\n  const v = await fetchNum();\n  console.log(v + 1);\n}\nrun();\n",
		}
		res := lang.Analyze("javascript", at("main.js"), files[at("main.js")])
		tr := Trace(res, findFuncBlock(t, res, "run"), Options{Files: files})
		if tr.Mode != trace.ModeSimulated {
			t.Fatalf("mode %s: %v", tr.Mode, tr.Warnings)
		}
		var out strings.Builder
		for _, s := range tr.Steps {
			out.WriteString(s.Output)
		}
		if out.String() != "43\n" {
			t.Fatalf("output = %q, mau %q", out.String(), "43\n")
		}
	})
}

// TestModulesCppHeaderAndIncludeSrc: membuka file .h terdeteksi C tetap bisa di-trace lewat main.cpp,
// serta pairing include/foo.h dengan src/foo.cpp.
func TestModulesCppHeaderAndIncludeSrc(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "cppproj")
	at := func(name string) string { return filepath.Join(dir, filepath.FromSlash(name)) }
	files := project.Mem{
		at("include/math.h"): "int kuadrat(int x);\n",
		at("src/math.cpp"):   "#include \"../include/math.h\"\nint kuadrat(int x) {\n    return x * x;\n}\n",
		at("main.cpp"):       "#include <iostream>\n#include \"include/math.h\"\nint main() {\n    int v = kuadrat(6);\n    std::cout << v << std::endl;\n    return 0;\n}\n",
	}
	mainRes := lang.Analyze("cpp", at("main.cpp"), files[at("main.cpp")])
	tr := Trace(mainRes, findFuncBlock(t, mainRes, "main"), Options{Files: files})
	if tr.Mode != trace.ModeSimulated {
		t.Fatalf("mode %s: %v", tr.Mode, tr.Warnings)
	}
	var out strings.Builder
	for _, s := range tr.Steps {
		out.WriteString(s.Output)
	}
	if out.String() != "36\n" {
		t.Fatalf("output = %q, mau %q", out.String(), "36\n")
	}
	// Simulasikan membuka include/math.h yang secara default terdeteksi sebagai bahasa "c"
	hdrRes := lang.Analyze("c", at("include/math.h"), "inline int triple(int x) { return x * 3; }\n")
	files[at("include/math.h")] = hdrRes.Src
	files[at("main.cpp")] = "#include <iostream>\n#include \"include/math.h\"\nint main() {\n    std::cout << triple(4) << std::endl;\n    return 0;\n}\n"
	trHdr := Trace(hdrRes, findFuncBlock(t, hdrRes, "triple"), Options{Files: files})
	if trHdr.Mode != trace.ModeSimulated || trHdr.Entry == "" {
		t.Fatalf("trace header lewat main.cpp: mode %s entry %q warnings %v", trHdr.Mode, trHdr.Entry, trHdr.Warnings)
	}
}
