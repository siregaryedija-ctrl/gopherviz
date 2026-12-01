package irsim

import (
	"testing"

	"gopherviz/internal/lang"
	"gopherviz/internal/trace"
)

func hasHeapNext(mem *trace.Memory) bool {
	if mem == nil {
		return false
	}
	for _, o := range mem.Heap {
		for _, f := range o.Fields {
			if isNextField(f.Name) {
				return true
			}
		}
	}
	return false
}

func TestLinkMem(t *testing.T) {
	t.Run("python traversal and reverse", func(t *testing.T) {
		src := `class Node:
    def __init__(self, val, next=None):
        self.val = val
        self.next = next

head = Node(1, Node(2, Node(3)))
prev = None
curr = head
while curr is not None:
    nxt = curr.next
    curr.next = prev
    prev = curr
    curr = nxt
`
		res := lang.Analyze("python", "list.py", src)
		if len(res.Diagnostics) > 0 {
			t.Fatalf("diagnostics: %+v", res.Diagnostics)
		}
		id, ok := res.Scene.BlockAt(9)
		if !ok {
			t.Fatal("missing loop block at line 9")
		}
		tr := Trace(res, id, Options{})
		if tr.Mode != trace.ModeSimulated {
			t.Fatalf("expected simulated mode, got %s (%v)", tr.Mode, tr.Warnings)
		}
		var sawHeap, sawReverse bool
		for _, st := range tr.Steps {
			if hasHeapNext(st.Mem) {
				sawHeap = true
				for _, o := range st.Mem.Heap {
					if o.ID == "obj2" {
						for _, f := range o.Fields {
							if f.Name == "next" && f.Points == "obj1" {
								sawReverse = true
							}
						}
					}
				}
			}
		}
		if !sawHeap || !sawReverse {
			t.Fatalf("expected Step.Mem with reversed link obj2->obj1 (sawHeap=%v sawReverse=%v)", sawHeap, sawReverse)
		}
	})

	t.Run("javascript dict linked list", func(t *testing.T) {
		src := `let c = { val: 3, next: null };
let b = { val: 2, next: c };
let head = { val: 1, next: b };
function walk(head) {
  let curr = head;
  while (curr !== null) {
    console.log(curr.val);
    curr = curr.next;
  }
}
walk(head);
`
		res := lang.Analyze("javascript", "list.js", src)
		if len(res.Diagnostics) > 0 {
			t.Fatalf("diagnostics: %+v", res.Diagnostics)
		}
		id, ok := res.Scene.BlockAt(4)
		if !ok {
			t.Fatal("missing func block at line 4")
		}
		tr := Trace(res, id, Options{})
		if tr.Mode != trace.ModeSimulated {
			t.Fatalf("expected simulated mode, got %s (%v)", tr.Mode, tr.Warnings)
		}
		var sawHeap bool
		for _, st := range tr.Steps {
			if hasHeapNext(st.Mem) {
				sawHeap = true
				break
			}
		}
		if !sawHeap {
			t.Fatalf("expected Step.Mem heap for JS object linked list")
		}
	})

	t.Run("cpp doubly linked list", func(t *testing.T) {
		src := `struct Node { int val; Node* prev; Node* next; };
int main() {
    Node* a = new Node{1, nullptr, nullptr};
    Node* b = new Node{2, a, nullptr};
    a->next = b;
    Node* cur = a;
    while (cur != nullptr) {
        cur = cur->next;
    }
    return 0;
}
`
		res := lang.Analyze("cpp", "list.cpp", src)
		if len(res.Diagnostics) > 0 {
			t.Fatalf("diagnostics: %+v", res.Diagnostics)
		}
		id, ok := res.Scene.BlockAt(2)
		if !ok {
			t.Fatal("missing main block at line 2")
		}
		tr := Trace(res, id, Options{})
		if tr.Mode != trace.ModeSimulated {
			t.Fatalf("expected simulated mode, got %s (%v)", tr.Mode, tr.Warnings)
		}
		var sawPrev bool
		for _, st := range tr.Steps {
			if st.Mem == nil {
				continue
			}
			for _, o := range st.Mem.Heap {
				for _, f := range o.Fields {
					if f.Name == "prev" && f.Points != "" {
						sawPrev = true
					}
				}
			}
		}
		if !sawPrev {
			t.Fatalf("expected Step.Mem with prev pointer for C++ doubly linked list")
		}
	})

	t.Run("non-linked code keeps Mem nil", func(t *testing.T) {
		cases := []struct {
			language, file string
			line           int
			src            string
		}{
			{"python", "plain.py", 2, "s = 0\nfor i in range(3):\n    s += i\n"},
			{"python", "obj.py", 5, "class Box:\n    def __init__(self, x):\n        self.x = x\nb = Box(5)\nfor i in range(2):\n    b.x += 1\n"},
			{"python", "tree.py", 5, "class N:\n    def __init__(self, v, left=None, right=None):\n        self.v = v; self.left = left; self.right = right\nr = N(1, N(2), N(3))\ndef dfs(n):\n    if n is None: return\n    dfs(n.left); dfs(n.right)\ndfs(r)\n"},
		}
		for _, tc := range cases {
			res := lang.Analyze(tc.language, tc.file, tc.src)
			if len(res.Diagnostics) > 0 {
				t.Fatalf("%s diagnostics: %+v", tc.file, res.Diagnostics)
			}
			id, ok := res.Scene.BlockAt(tc.line)
			if !ok {
				t.Fatalf("%s: no block at line %d", tc.file, tc.line)
			}
			tr := Trace(res, id, Options{})
			for _, st := range tr.Steps {
				if st.Mem != nil {
					t.Fatalf("%s: expected st.Mem == nil, got %+v", tc.file, st.Mem)
				}
			}
		}
	})
}
