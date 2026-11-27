package sim

import (
	"testing"

	"gopherviz/internal/analyzer"
	"gopherviz/internal/scene"
	"gopherviz/internal/trace"
)

func runGoSource(t *testing.T, src, funcName string) trace.Trace {
	t.Helper()
	p := analyzer.Load("logic_test.go", []byte(src))
	if len(p.Result.Diagnostics) > 0 {
		t.Fatalf("diagnostics: %v", p.Result.Diagnostics)
	}
	bid := ""
	for _, b := range p.Result.Scene.Blocks {
		if b.Kind == scene.BlockFunc && b.Name == funcName {
			bid = b.ID
			break
		}
	}
	if bid == "" {
		t.Fatalf("function %s not found in blocks: %+v", funcName, p.Result.Scene.Blocks)
	}
	tr := Trace(p, bid, Options{})
	if tr.Mode != trace.ModeSimulated {
		t.Fatalf("mode=%s warnings=%v", tr.Mode, tr.Warnings)
	}
	return tr
}

func TestLogicFixesGo(t *testing.T) {
	t.Run("slices_contains_bool_and_struct", func(t *testing.T) {
		src := `package main

import (
	"fmt"
	"slices"
)

type Point struct{ X, Y int }

func check() {
	b1 := slices.Contains([]bool{false}, true)
	b2 := slices.Contains([]bool{false, true}, true)
	s1 := slices.Contains([]Point{{1, 2}}, Point{1, 3})
	s2 := slices.Index([]Point{{1, 2}, {3, 4}}, Point{3, 4})
	fmt.Println(b1, b2, s1, s2)
}

func main() { check() }
`
		got := output(runGoSource(t, src, "check"))
		if got != "false true false 1\n" {
			t.Fatalf("got %q, want %q", got, "false true false 1\n")
		}
	})

	t.Run("for_loop_go122_per_iter_closure", func(t *testing.T) {
		src := `package main

import "fmt"

func run() {
	var fns []func() int
	for i := 0; i < 3; i++ {
		fns = append(fns, func() int { return i })
	}
	fmt.Println(fns[0](), fns[1](), fns[2]())
}

func main() { run() }
`
		got := output(runGoSource(t, src, "run"))
		if got != "0 1 2\n" {
			t.Fatalf("got %q, want %q", got, "0 1 2\n")
		}
	})

	t.Run("defer_eager_builtin_and_closure_recover", func(t *testing.T) {
		src := `package main

import "fmt"

func run() {
	x := 1
	defer println(x)
	x = 2
	rec := func() {
		if r := recover(); r != nil {
			fmt.Println("rec", r)
		}
	}
	defer rec()
	panic("boom")
}

func main() { run() }
`
		got := output(runGoSource(t, src, "run"))
		if got != "rec boom\n1\n" {
			t.Fatalf("got %q, want %q", got, "rec boom\n1\n")
		}
	})
}
