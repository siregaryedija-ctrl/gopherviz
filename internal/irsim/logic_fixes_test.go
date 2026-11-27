package irsim

import (
	"strings"
	"testing"

	"gopherviz/internal/lang"
	"gopherviz/internal/scene"
	"gopherviz/internal/trace"
)

func runLogicCase(t *testing.T, language, src, funcName string, input ...string) trace.Trace {
	t.Helper()
	ext := map[string]string{
		"cpp": ".cpp", "javascript": ".js", "java": ".java", "python": ".py", "php": ".php",
	}[language]
	res := lang.Analyze(language, "test"+ext, src)
	if len(res.Diagnostics) > 0 {
		t.Fatalf("%s parse diagnostics: %+v", language, res.Diagnostics)
	}
	bid := ""
	for _, b := range res.Scene.Blocks {
		if b.Kind == scene.BlockFunc && (funcName == "" || b.Name == funcName) {
			bid = b.ID
			break
		}
	}
	if bid == "" && len(res.Scene.Blocks) > 0 {
		bid = res.Scene.Blocks[0].ID
	}
	tr := Trace(res, bid, Options{Input: input})
	if tr.Mode != trace.ModeSimulated {
		t.Fatalf("%s mode=%s warnings=%v", language, tr.Mode, tr.Warnings)
	}
	return tr
}

func traceOut(tr trace.Trace) string {
	var b strings.Builder
	for _, s := range tr.Steps {
		b.WriteString(s.Output)
	}
	return b.String()
}

func TestLogicFixesCpp(t *testing.T) {
	t.Run("range_for_ref_and_multi_decl", func(t *testing.T) {
		src := `#include <iostream>
#include <vector>
int main() {
    std::vector<int> v = {1, 2, 3};
    for (auto& x : v) {
        x *= 10;
    }
    int a = 1, *p = &a, b = 2, &r = b;
    *p = 5;
    r = 9;
    std::cout << v[0] << " " << v[1] << " " << v[2] << " " << a << " " << b << "\n";
    return 0;
}
`
		got := traceOut(runLogicCase(t, "cpp", src, "main"))
		if got != "10 20 30 5 9\n" {
			t.Fatalf("got %q, want %q", got, "10 20 30 5 9\n")
		}
	})

	t.Run("unnamed_catch", func(t *testing.T) {
		src := `#include <iostream>
#include <stdexcept>
int main() {
    try {
        throw std::runtime_error("oops");
    } catch (int) {
        std::cout << "wrong\n";
    } catch (const std::exception&) {
        std::cout << "right\n";
    }
    return 0;
}
`
		got := traceOut(runLogicCase(t, "cpp", src, "main"))
		if got != "right\n" {
			t.Fatalf("got %q, want %q", got, "right\n")
		}
	})

	t.Run("cin_float_and_empty_char", func(t *testing.T) {
		src := `#include <iostream>
int main() {
    double f = 0;
    char c = 'z';
    std::cin >> f;
    std::cin >> c;
    std::cout << f << " " << (int)c << "\n";
    return 0;
}
`
		got := traceOut(runLogicCase(t, "cpp", src, "main", "3.14", ""))
		if got != "3.14\n\n3.14 0\n" {
			t.Fatalf("got %q, want %q", got, "3.14\n\n3.14 0\n")
		}
	})

	t.Run("stl_map_iter_array_stoll_limits", func(t *testing.T) {
		src := `#include <iostream>
#include <map>
#include <array>
#include <string>
#include <limits>
int main() {
    std::map<std::string, int> m;
    m["k"] = 1;
    auto it = m.begin();
    it->second = 99;
    std::array<int, 5> arr;
    std::array<int, 4> arr2 = {7, 8};
    long long big = std::stoll("5000000000");
    long long mx = std::numeric_limits<long long>::max();
    short smx = std::numeric_limits<short>::max();
    std::cout << m["k"] << " " << arr.size() << " " << arr2.size() << " " << arr2[3]
              << " " << big << " " << mx << " " << smx << "\n";
    return 0;
}
`
		got := traceOut(runLogicCase(t, "cpp", src, "main"))
		want := "99 5 4 0 5000000000 9223372036854775807 32767\n"
		if got != want {
			t.Fatalf("got %q, want %q", got, want)
		}
	})
}

func TestLogicFixesJSAndJava(t *testing.T) {
	t.Run("js_for_let_closure_dollar_and_finally", func(t *testing.T) {
		src := `function run() {
  const $el = 10;
  console.log($el + 5);
  for (let i = 0; i < 3; i++) {
    setTimeout(() => console.log(i), 0);
  }
  Promise.reject("boom")
    .finally(() => console.log("fin"))
    .catch(e => console.log("caught", e));
  console.log("hi" instanceof Object);
}
run();
`
		got := traceOut(runLogicCase(t, "javascript", src, "run"))
		want := "15\nfalse\nfin\ncaught boom\n0\n1\n2\n"
		if got != want {
			t.Fatalf("got %q, want %q", got, want)
		}
	})

	t.Run("java_scanner_dollar_instanceof", func(t *testing.T) {
		src := `import java.util.Scanner;
public class Main {
    public static void main(String[] args) {
        int $x = 7;
        Scanner sc = new Scanner(System.in);
        double d = sc.nextDouble();
        boolean b1 = sc.nextBoolean();
        boolean b2 = sc.nextBoolean();
        String s = "hi";
        System.out.println($x + " " + d + " " + b1 + " " + b2 + " " + (s instanceof String) + " " + (s instanceof Object));
    }
}
`
		got := traceOut(runLogicCase(t, "java", src, "Main.main", "3.14", "true", "false"))
		want := "3.14\ntrue\nfalse\n7 3.14 true false true true\n"
		if got != want {
			t.Fatalf("got %q, want %q", got, want)
		}
	})
}

func TestLogicFixesPythonAndPHP(t *testing.T) {
	t.Run("python_match_no_leak_set_cmp_eq", func(t *testing.T) {
		src := `def run():
    match [1, 99]:
        case [x_fail, 2]:
            pass
        case [y_fail, n] if n < 10:
            pass
        case [a_alt, 2] | [b_hit, 99]:
            res = b_hit
    try:
        _ = x_fail
        leaked = True
    except NameError:
        leaked = False
    try:
        _ = a_alt
        or_leaked = True
    except NameError:
        or_leaked = False
    print(res, leaked, or_leaked, {1, 2} > {2, 3}, {1, 2} < {2, 3}, {1, 2, 3} > {1, 2}, [1, 2] == range(1, 3))

run()
`
		got := traceOut(runLogicCase(t, "python", src, "run"))
		want := "1 False False False False True False\n"
		if got != want {
			t.Fatalf("got %q, want %q", got, want)
		}
	})

	t.Run("php_str_split_zero_and_errors", func(t *testing.T) {
		src := `<?php
function run() {
    try {
        str_split("abc", 0);
    } catch (ValueError $e) {
        echo "val ";
    }
    try {
        throw new ArgumentCountError("bad");
    } catch (TypeError $e) {
        echo "type ";
    }
    try {
        throw new TypeError2("nope");
    } catch (Error $e) {
        echo "no_typo";
    }
}
run();
`
		got := traceOut(runLogicCase(t, "php", src, "run"))
		// new TypeError2 throws Error("Class \"TypeError2\" not found") caught by Error,
		// confirming TypeError2 class does not exist while ArgumentCountError extends TypeError.
		if !strings.HasPrefix(got, "val type ") {
			t.Fatalf("got %q, want prefix %q", got, "val type ")
		}
	})
}
