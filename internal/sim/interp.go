package sim

import (
	"fmt"
	"go/ast"
	"go/token"
	"go/types"
	"math/rand"
	"strings"
	"unicode/utf8"

	"gopherviz/internal/analyzer"
	"gopherviz/internal/explain"
	"gopherviz/internal/race"
	"gopherviz/internal/scene"
	"gopherviz/internal/trace"
	"gopherviz/internal/userinput"
)

// abort menghentikan simulasi lewat panic yang ditangkap di Trace.
type abort struct {
	kind abortKind
	msg  string
}

type abortKind int

const (
	abortDone       abortKind = iota // rekaman cukup (selesai atau dipotong)
	abortStructural                  // nilai tidak diketahui memengaruhi alur
	abortPanic                       // program akan panic
	abortBudget                      // terlalu banyak langkah
)

type flowKind uint8

const (
	fNone flowKind = iota
	fBreak
	fContinue
	fReturn
)

type flow struct {
	k     flowKind
	label string
	ret   []value
}

type env struct {
	vars   map[string]*value
	order  []string
	parent *env
	fn     bool // batas fungsi
}

func newEnv(parent *env, fn bool) *env {
	return &env{vars: map[string]*value{}, parent: parent, fn: fn}
}

func (e *env) lookup(name string) *value {
	for s := e; s != nil; s = s.parent {
		if v, ok := s.vars[name]; ok {
			return v
		}
	}
	return nil
}

func (e *env) define(name string, v value) *value {
	if name == "_" {
		return &value{}
	}
	if _, ok := e.vars[name]; !ok {
		e.order = append(e.order, name)
	}
	cell := &v
	e.vars[name] = cell
	return cell
}

type interp struct {
	raceSpec *race.Spec   // lomba: fungsi fokus dipanggil langsung dengan list acak (race.go)
	budget0  int          // budget awal (lomba: jumlah evaluasi = budget0 - budget)
	work     int          // lomba: jumlah evaluasi selama pemanggilan fungsi fokus
	errCtx   *explain.Ctx // keterangan untuk panic berikutnya (indeks, panjang)
	lastErr  *lastErr     // panic/fatal terakhir (langkah penutup bila tidak terekam)
	p        *analyzer.Program
	curFile  string // file yang sedang berjalan ("" = file fokus); lihat enterFile
	globals  *env
	funcs    map[string]*ast.FuncDecl
	methods  map[string]map[string]*ast.FuncDecl // nama tipe → nama method → deklarasi
	budget   int
	depth    int
	// simpanan nilai sub-ekspresi untuk catatan langkah (notes.go)
	capt      map[ast.Expr]value
	captDepth int
	notes     map[ast.Expr]value
	rec       *recorder
	rng       *rand.Rand
	quiet     int
	pids      int               // penghitung identitas pointer (untuk alamat palsu yang deterministik)
	eids      int               // penghitung identitas error (untuk == dan errors.Is)
	calls     []*callFrame      // pemanggilan fungsi yang sedang berjalan (untuk defer/recover)
	sch       *sched            // penjadwal goroutine
	goEntry   bool              // pemanggilan berikutnya adalah fungsi awal sebuah goroutine
	selfStep  ast.Expr          // pemanggilan yang sudah merekam langkahnya sendiri
	input     *userinput.Source // angka pengganti input user (dibuat saat pertama dipakai)
}

// callFrame menyimpan defer satu pemanggilan fungsi dan panic yang sedang terjadi.
type callFrame struct {
	defers    []deferred
	panicking *goPanic
	inDefers  bool
}

type deferred struct {
	run        func()
	text       string
	at         ast.Node
	hasRecover bool // fungsi yang di-defer memanggil recover()
}

// goPanic adalah panic Go di dalam program yang disimulasikan; bisa ditangkap recover().
type goPanic struct {
	val value
	msg string
}

const maxDepth = 200

func (it *interp) tick() {
	it.budget--
	if it.budget < 0 {
		panic(abort{abortBudget, "the program is too long to simulate"})
	}
}

func (it *interp) line(n ast.Node) int    { return it.p.Line(n.Pos()) }
func (it *interp) text(n ast.Node) string { return it.p.Text(n) }

func (it *interp) structural(msg string) { panic(abort{abortStructural, msg}) }

// panicf mensimulasikan runtime panic Go (indeks di luar batas, bagi nol, dst.).
func (it *interp) panicf(at ast.Node, format string, args ...any) {
	msg := fmt.Sprintf(format, args...)
	it.raise(at, it.newErr(msg, nil), "panic: "+msg)
}

// raise memulai panic. Bila ada defer yang memanggil recover(), panic-nya mungkin
// tertangkap; bila tidak, langkah ini adalah akhir program (reason panic).
func (it *interp) raise(at ast.Node, val value, msg string) {
	err := it.panicInfo(at, msg)
	if it.recording() {
		if it.recoverPending() {
			it.add(trace.Step{Phase: trace.PhaseBody, Line: it.line(at), Note: msg + " → looking for recover() in a defer"}, nil)
		} else {
			it.add(trace.Step{Phase: trace.PhaseExit, Line: it.line(at), Reason: trace.ReasonPanic, Note: msg, Err: err}, nil)
		}
	}
	panic(goPanic{val: val, msg: msg})
}

func (it *interp) recoverPending() bool {
	for _, cf := range it.calls {
		for _, d := range cf.defers {
			if d.hasRecover {
				return true
			}
		}
	}
	return false
}

func (it *interp) warn(msg string) { it.rec.warn(msg) }

// ---------- perekaman ----------

// recording: loop fokus sedang berjalan dan kode yang dieksekusi memang tertulis di dalamnya
// (fungsi lain yang dipanggil dari dalam loop dijalankan dalam mode quiet).
func (it *interp) recording() bool { return it.rec.on() && it.quiet == 0 }

func (it *interp) insideFocus(n ast.Node) bool {
	f := it.rec.focus
	return f != nil && f.Pos() <= n.Pos() && n.End() <= f.End() || it.inFocusMethod(n)
}

func (it *interp) add(s trace.Step, e *env) {
	var vars map[string]string
	if e != nil {
		vars = it.snapshot(e)
		s.Graph = it.graphStep(e)
		s.Cells = it.gridStep(e)
		s.Node = it.treeStep(e)
	}
	if sch := it.sch; sch != nil && (sch.used || len(sch.chans) > 0) {
		s.G, s.Gs, s.Chans = it.curG(), it.gStates(), it.chanStates(e)
	}
	s.File = it.curFile
	if it.rec.objMode() {
		s.Objs, s.Self, s.SelfCopy = it.objSnapshot(e)
		it.rec.obj.lastSig = objSig(s.Objs)
	}
	it.rec.add(s, vars, func() ([]string, []string) { return it.collItems(e) }, func() *trace.Memory { return it.memory(e) })
}

func (it *interp) step(n ast.Node, e *env, note string) {
	if !it.recording() {
		return
	}
	if note == "" {
		note = it.text(n)
	}
	it.add(trace.Step{Phase: trace.PhaseBody, Line: it.line(n), Note: note}, e)
}

// snapshot mengambil variabel di fungsi yang sedang berjalan (cakupan terdalam menang).
func (it *interp) snapshot(e *env) map[string]string {
	out := map[string]string{}
	for s := e; s != nil; s = s.parent {
		for i := len(s.order) - 1; i >= 0; i-- {
			name := s.order[i]
			if _, ok := out[name]; ok || len(out) >= 12 {
				continue
			}
			v := *s.vars[name]
			if v.k == kFunc {
				continue
			}
			out[name] = show(v)
		}
		if s.fn {
			break
		}
	}
	return out
}

// collItems mengembalikan isi koleksi saat ini; untuk map juga key-nya (urutan sisip).
func (it *interp) collItems(e *env) (items, keys []string) {
	if it.rec.coll == "" || e == nil {
		return nil, nil
	}
	cell := e.lookup(it.rec.coll)
	if cell == nil {
		return nil, nil
	}
	var elems []value
	switch cell.k {
	case kSlice:
		elems = cell.sl.elems()
	case kArray:
		elems = cell.arr
	case kMap:
		items, keys = []string{}, []string{}
		if cell.m != nil {
			for _, k := range cell.m.keys {
				v, _ := cell.m.get(k)
				keys = append(keys, format(k))
				items = append(items, format(v))
			}
		}
		return items, keys
	default:
		return nil, nil
	}
	items = make([]string, len(elems))
	for i, v := range elems {
		items[i] = format(v)
	}
	return items, nil
}

// mapKey mengembalikan key bila x berbentuk koleksiMap[k], atau "" dan false.
func (it *interp) mapKey(x ast.Expr, e *env) (string, bool) {
	ix, ok := unparen(x).(*ast.IndexExpr)
	if !ok || it.rec.coll == "" || it.rec.collKind != "map" {
		return "", false
	}
	if id, ok := ix.X.(*ast.Ident); !ok || id.Name != it.rec.coll {
		return "", false
	}
	k, ok := it.liveValue(ix.Index, e)
	if !ok {
		return "", false
	}
	return format(k), true
}

// mapSetOp mencatat penulisan ke elemen map koleksi (m[k] = v, m[k]++, m[k] += v).
func (it *interp) mapSetOp(x ast.Expr, e *env) {
	if !it.recording() {
		return
	}
	if key, ok := it.mapKey(x, e); ok && !it.hasEffects(x) {
		it.rec.op(trace.Op{Op: trace.OpSet, A: -1, Key: key, Value: format(it.evalQuiet(x, e))})
	}
}

// collIndex mengembalikan indeks bila x berbentuk koleksi[i], atau -1.
func (it *interp) collIndex(x ast.Expr, e *env) int {
	ix, ok := unparen(x).(*ast.IndexExpr)
	if !ok || it.rec.coll == "" || it.rec.collKind == "map" {
		return -1
	}
	id, ok := ix.X.(*ast.Ident)
	if !ok || id.Name != it.rec.coll {
		return -1
	}
	v, ok := it.liveValue(ix.Index, e)
	if !ok || v.k != kInt {
		return -1
	}
	return int(v.i)
}

// bindElem mencatat bahwa variabel range name memegang elemen koleksi ke-idx; fungsi
// kembaliannya memulihkan keadaan sebelumnya.
func (it *interp) bindElem(name string, idx int, val string) func() {
	r := it.rec
	if r.elems == nil {
		r.elems = map[string]trace.Elem{}
	}
	prev, had := r.elems[name]
	r.elems[name] = trace.Elem{Idx: idx, Val: val}
	return func() {
		if had {
			r.elems[name] = prev
		} else {
			delete(r.elems, name)
		}
	}
}

// cmpIndex seperti collIndex, ditambah variabel range yang masih memegang elemen koleksi.
func (it *interp) cmpIndex(x ast.Expr, e *env) int {
	if i := it.collIndex(x, e); i >= 0 {
		return i
	}
	id, ok := unparen(x).(*ast.Ident)
	if !ok || it.rec.collKind == "map" {
		return -1
	}
	el, ok := it.rec.elems[id.Name]
	if !ok {
		return -1
	}
	if v := e.lookup(id.Name); v == nil || format(*v) != el.Val {
		return -1
	}
	return el.Idx
}

func unparen(x ast.Expr) ast.Expr {
	for {
		p, ok := x.(*ast.ParenExpr)
		if !ok {
			return x
		}
		x = p.X
	}
}

func (it *interp) evalQuiet(x ast.Expr, e *env) value {
	it.quiet++
	defer func() { it.quiet-- }()
	return it.eval(x, e)
}

// subst menulis ulang ekspresi dengan nilai variabel, mis. "i < n" menjadi "0 < 3".
// evalNote menghitung nilai untuk catatan langkah: panic (mis. indeks di luar batas pada bagian
// yang di program aslinya tidak pernah dihitung karena && / ||) tidak boleh menghentikan program.
func (it *interp) evalNote(x ast.Expr, e *env) (v value, ok bool) {
	defer func() {
		if r := recover(); r != nil {
			if _, isPanic := r.(goPanic); !isPanic {
				panic(r)
			}
			v, ok = value{}, false
		}
	}()
	return it.evalQuiet(x, e), true
}

func (it *interp) subst(x ast.Expr, e *env) string {
	switch n := x.(type) {
	case *ast.BinaryExpr:
		if !isCompare(n.Op) && n.Op != token.LAND && n.Op != token.LOR {
			if v, ok := it.noteValue(n, e); ok {
				return show(v) // aritmetika langsung dihitung: "n-1" menjadi "5"
			}
			return it.text(x)
		}
		if n.Op == token.LAND || n.Op == token.LOR {
			// && / || berhenti lebih awal: sisi kanan yang tidak dihitung program ditulis apa adanya
			if l, ok := it.noteValue(n.X, e); ok && l.k == kBool && l.b == (n.Op == token.LOR) {
				return it.subst(n.X, e) + " " + n.Op.String() + " " + it.text(n.Y)
			}
		}
		return it.subst(n.X, e) + " " + n.Op.String() + " " + it.subst(n.Y, e)
	case *ast.ParenExpr:
		return "(" + it.subst(n.X, e) + ")"
	case *ast.UnaryExpr:
		return n.Op.String() + it.subst(n.X, e)
	case *ast.Ident:
		if cell := e.lookup(n.Name); cell != nil && cell.k != kFunc {
			if v, ok := it.noted(n); ok {
				return show(v) // nilai saat kondisi dihitung, bukan sesudahnya
			}
			return show(*cell)
		}
	case *ast.IndexExpr:
		if v, ok := it.noteValue(n, e); ok {
			return show(v)
		}
	case *ast.CallExpr:
		if id, ok := n.Fun.(*ast.Ident); ok && (id.Name == "len" || id.Name == "cap") && it.isBuiltin(id) {
			if v, ok := it.noteValue(n, e); ok {
				return show(v)
			}
		}
	}
	return it.text(x)
}

func (it *interp) condNote(x ast.Expr, e *env, result bool, prefix string) string {
	src, sub := it.text(x), it.subst(x, e)
	if sub == src {
		return fmt.Sprintf("%s%s → %v", prefix, src, result)
	}
	return fmt.Sprintf("%s%s → %s → %v", prefix, src, sub, result)
}

// effectNote menjelaskan hasil assignment, mis. "sum += v → sum = 12".
func (it *interp) effectNote(n ast.Stmt, lhs []ast.Expr, e *env) string {
	var parts []string
	for _, l := range lhs {
		switch t := unparen(l).(type) {
		case *ast.Ident:
			if t.Name == "_" {
				continue
			}
			if cell := e.lookup(t.Name); cell != nil {
				parts = append(parts, t.Name+" = "+show(*cell))
			}
		case *ast.IndexExpr:
			if !it.hasEffects(t) { // a[f()] = x: indeksnya tidak dihitung ulang
				parts = append(parts, it.text(t)+" = "+show(it.evalQuiet(t, e)))
			}
		}
	}
	if len(parts) == 0 {
		return it.text(n)
	}
	return it.text(n) + " → " + strings.Join(parts, ", ")
}

// ---------- statement ----------

func (it *interp) execList(list []ast.Stmt, e *env) flow {
	for _, s := range list {
		if f := it.exec(s, e); f.k != fNone {
			return f
		}
	}
	return flow{}
}

func (it *interp) exec(s ast.Stmt, e *env) flow {
	it.tick()
	switch n := s.(type) {
	case *ast.BlockStmt:
		return it.execList(n.List, newEnv(e, false))
	case *ast.ExprStmt:
		it.evalCapture(n.X, e)
		if it.selfStep == n.X {
			it.selfStep = nil // pemanggilan ini sudah mencatat langkahnya sendiri (mis. wg.Add)
			break
		}
		note := ""
		if out := it.rec.out.String(); out != "" && it.recording() {
			note = it.text(n) + " → print " + fmt.Sprintf("%q", strings.TrimSuffix(out, "\n"))
		}
		it.step(n, e, note)
		it.classWatch(n, e)
	case *ast.AssignStmt:
		it.withCapture(func() { it.assign(n, e) })
		it.step(n, e, it.effectNote(n, n.Lhs, e))
		it.classWatch(n, e)
	case *ast.IncDecStmt:
		op := token.ADD
		if n.Tok == token.DEC {
			op = token.SUB
		}
		it.withCapture(func() {
			t := it.target(n.X, e, false)
			t.set(it.binary(op, t.get(), intV(1), n))
			it.markColl(n.X, e)
		})
		it.step(n, e, it.effectNote(n, []ast.Expr{n.X}, e))
		it.classWatch(n, e)
	case *ast.DeclStmt:
		it.decl(n.Decl, e)
		it.step(n, e, "")
		it.classWatch(n, e)
	case *ast.IfStmt:
		return it.execIf(n, e)
	case *ast.ForStmt:
		return it.execFor(n, "", e)
	case *ast.RangeStmt:
		return it.execRange(n, "", e)
	case *ast.LabeledStmt:
		switch l := n.Stmt.(type) {
		case *ast.ForStmt:
			return it.execFor(l, n.Label.Name, e)
		case *ast.RangeStmt:
			return it.execRange(l, n.Label.Name, e)
		}
		return it.exec(n.Stmt, e)
	case *ast.BranchStmt:
		label := ""
		if n.Label != nil {
			label = n.Label.Name
		}
		switch n.Tok {
		case token.BREAK:
			if it.recording() {
				it.add(trace.Step{Phase: trace.PhaseBreak, Line: it.line(n), Note: strings.TrimSpace("break "+label) + " → leave the loop"}, e)
			}
			return flow{k: fBreak, label: label}
		case token.CONTINUE:
			if it.recording() {
				it.add(trace.Step{Phase: trace.PhaseContinue, Line: it.line(n), Note: strings.TrimSpace("continue "+label) + " → jump to the next round"}, e)
			}
			return flow{k: fContinue, label: label}
		default:
			it.structural(n.Tok.String() + " is not simulated yet")
		}
	case *ast.ReturnStmt:
		var vals []value
		if len(n.Results) == 1 {
			vals = it.evalMulti(n.Results[0], e, -1)
		} else {
			for _, r := range n.Results {
				vals = append(vals, it.eval(r, e))
			}
		}
		it.step(n, e, it.text(n)+" → leave the function")
		return flow{k: fReturn, ret: vals}
	case *ast.SwitchStmt:
		return it.execSwitch(n, e)
	case *ast.SendStmt:
		ch := it.eval(n.Chan, e)
		v := it.eval(n.Value, e)
		it.chanSend(ch, v, n, it.chanName(n.Chan))
		it.step(n, e, fmt.Sprintf("%s → send %s to %s", it.text(n), show(v), it.chanName(n.Chan)))
	case *ast.SelectStmt:
		return it.execSelect(n, e)
	case *ast.EmptyStmt:
	case *ast.GoStmt:
		it.goStmt(n, e)
	case *ast.DeferStmt:
		it.deferCall(n, e)
		it.step(n, e, "defer noted: "+it.text(n.Call)+" (runs when the function ends)")
	default:
		it.structural(fmt.Sprintf("the statement on line %d is not simulated yet", it.line(n)))
	}
	return flow{}
}

// execIf menjalankan satu rantai if / else if / else. Setiap kondisi yang dicek direkam;
// bila if ini adalah blok fokus, cabang yang dipilih dan akhir blok juga direkam.
func (it *interp) execIf(n *ast.IfStmt, e *env) flow {
	fr, leave := it.enterBlock(n, scene.BlockIf)
	defer leave()
	focus := fr != nil && fr.focus
	branch := 0
	cur, parent := n, e
	for {
		scope := newEnv(parent, false)
		if cur.Init != nil {
			it.exec(cur.Init, scope)
		}
		c := it.cond(cur.Cond, scope, "if")
		if it.recording() {
			r := c
			prefix := "if "
			if cur != n {
				prefix = "else if "
			}
			it.add(trace.Step{Phase: trace.PhaseBody, Line: it.line(cur), Result: &r, Note: it.condNote(cur.Cond, scope, c, prefix)}, scope)
		}
		if c {
			it.branchStep(focus, n, branch, scope, fmt.Sprintf("take branch #%d (%s)", branch+1, strings.TrimSpace(prefixOf(cur == n)+it.text(cur.Cond))))
			return it.blockExit(focus, n, it.exec(cur.Body, scope), scope)
		}
		branch++
		switch el := cur.Else.(type) {
		case *ast.IfStmt:
			cur, parent = el, scope
			continue
		case *ast.BlockStmt:
			it.branchStep(focus, n, branch, scope, "all conditions false → take the else branch")
			return it.blockExit(focus, n, it.exec(el, scope), scope)
		}
		it.branchStep(focus, n, branch, scope, "all conditions false and no else → skip")
		return it.blockExit(focus, n, flow{}, scope)
	}
}

func prefixOf(first bool) string {
	if first {
		return "if "
	}
	return "else if "
}

// branchStep merekam cabang yang dipilih, hanya bila if/switch ini blok fokus.
func (it *interp) branchStep(focus bool, n ast.Node, idx int, e *env, note string) {
	if !focus || !it.recording() {
		return
	}
	b := idx
	it.add(trace.Step{Phase: trace.PhaseBranch, Line: it.line(n), Branch: &b, Note: note}, e)
}

// blockExit merekam akhir if/switch fokus beserta alasannya, lalu meneruskan flow.
func (it *interp) blockExit(focus bool, n ast.Node, f flow, e *env) flow {
	if !focus || !it.recording() {
		return f
	}
	reason, note := trace.ReasonDone, "done, continue to the next line"
	switch f.k {
	case fBreak:
		reason, note = trace.ReasonBreak, "leave because of break"
	case fContinue:
		reason, note = trace.ReasonContinue, "leave because of continue: the outer loop goes to its next round"
	case fReturn:
		reason, note = trace.ReasonReturn, "leave because of return"
	}
	it.add(trace.Step{Phase: trace.PhaseExit, Line: it.p.Line(n.End() - 1), Reason: reason, Note: note}, e)
	return f
}

// cond mengevaluasi kondisi; nilai yang tidak diketahui membuat simulasi beralih ke mode struktur.
func (it *interp) cond(x ast.Expr, e *env, what string) bool {
	v := it.evalCapture(x, e)
	if v.k != kBool {
		why := v.why
		if why == "" {
			why = "its value is unknown"
		}
		it.structural(fmt.Sprintf("the %s condition %q on line %d cannot be computed: %s", what, it.text(x), it.line(x), why))
	}
	return v.b
}

func (it *interp) execSwitch(n *ast.SwitchStmt, e *env) flow {
	fr, leave := it.enterBlock(n, scene.BlockSwitch)
	defer leave()
	focus := fr != nil && fr.focus
	scope := newEnv(e, false)
	if n.Init != nil {
		it.exec(n.Init, scope)
	}
	tag := boolV(true)
	if n.Tag != nil {
		tag = it.eval(n.Tag, scope)
		if focus && it.recording() {
			it.add(trace.Step{Phase: trace.PhaseInit, Line: it.line(n), Note: fmt.Sprintf("switch %s → %s", it.text(n.Tag), show(tag))}, scope)
		}
	}
	def := -1
	for i, s := range n.Body.List {
		cc := s.(*ast.CaseClause)
		if cc.List == nil {
			def = i
			continue
		}
		for _, x := range cc.List {
			v := it.evalCapture(x, scope)
			eq := it.binary(token.EQL, tag, v, x)
			if eq.k != kBool {
				it.structural(fmt.Sprintf("the case on line %d cannot be computed", it.line(x)))
			}
			if focus && it.recording() {
				r := eq.b
				note := fmt.Sprintf("case %s → %s == %s → %v", it.text(x), show(tag), show(v), eq.b)
				if n.Tag == nil {
					note = it.condNote(x, scope, eq.b, "case ")
				}
				it.add(trace.Step{Phase: trace.PhaseCond, Line: it.line(cc), Result: &r, Note: note}, scope)
			}
			if eq.b {
				return it.caseBody(focus, n, cc, i, scope)
			}
		}
	}
	if def >= 0 {
		return it.caseBody(focus, n, n.Body.List[def].(*ast.CaseClause), def, scope)
	}
	it.branchStep(focus, n, len(n.Body.List), scope, "no case matches → skip")
	return it.blockExit(focus, n, flow{}, scope)
}

func (it *interp) caseBody(focus bool, n *ast.SwitchStmt, cc *ast.CaseClause, idx int, e *env) flow {
	if focus {
		it.branchStep(focus, n, idx, e, "take "+map[bool]string{true: "default", false: "case " + it.textList(cc.List)}[cc.List == nil])
	} else {
		it.step(cc, e, "case "+it.textList(cc.List))
	}
	f := it.execList(cc.Body, newEnv(e, false))
	if f.k == fBreak && f.label == "" {
		f = flow{} // break di dalam switch hanya keluar dari switch
	}
	return it.blockExit(focus, n, f, e)
}

func (it *interp) textList(xs []ast.Expr) string {
	if len(xs) == 0 {
		return "default"
	}
	parts := make([]string, len(xs))
	for i, x := range xs {
		parts[i] = it.text(x)
	}
	return strings.Join(parts, ", ")
}

func (it *interp) decl(d ast.Decl, e *env) {
	gd, ok := d.(*ast.GenDecl)
	if !ok || (gd.Tok != token.VAR && gd.Tok != token.CONST) {
		return
	}
	for _, spec := range gd.Specs {
		vs, ok := spec.(*ast.ValueSpec)
		if !ok {
			continue
		}
		var vals []value
		if len(vs.Values) == 1 && len(vs.Names) > 1 {
			vals = it.evalMulti(vs.Values[0], e, len(vs.Names))
		} else {
			for _, x := range vs.Values {
				vals = append(vals, it.eval(x, e))
			}
		}
		for i, name := range vs.Names {
			var v value
			if i < len(vals) {
				v = copyVal(vals[i])
			} else if obj := it.p.Info.Defs[name]; obj != nil {
				v = zeroOf(obj.Type())
			} else {
				v = unknown("type " + name.Name + " is unknown")
			}
			if obj := it.p.Info.Defs[name]; obj != nil {
				v = coerce(v, obj.Type())
			}
			e.define(name.Name, v)
		}
	}
}

// ---------- loop ----------

// enterBlock menyiapkan perekaman untuk blok n (loop, if, switch, fungsi); kembalian
// dipanggil saat blok selesai. Blok fokus menyalakan perekaman; rekursi ke blok fokus
// tidak menambah Run, tetapi tetap tercatat lewat Depth.
func (it *interp) enterBlock(n ast.Node, kind scene.BlockKind) (*frame, func()) {
	r := it.rec
	isFocus := (n == r.focus || it.focusMethod(n)) && r.hold == 0 // trace class: setiap method struct fokus
	if isFocus {
		if r.active == 0 {
			r.runs++
			r.reached = true
			r.dirty = true
		}
		r.active++
	}
	var f *frame
	if it.recording() {
		f = &frame{id: it.p.BlockIDs[n], kind: kind, focus: isFocus}
		r.frames = append(r.frames, f)
	}
	return f, func() {
		if f != nil {
			r.frames = r.frames[:len(r.frames)-1]
		}
		if isFocus {
			r.active--
		}
	}
}

func (it *interp) nextIter(f *frame) {
	if f == nil {
		return
	}
	f.iter++
	if f.focus && f.iter >= it.rec.maxIter {
		it.rec.truncated = true
		it.warn(fmt.Sprintf("the trace is limited to the first %d rounds", it.rec.maxIter))
		panic(abort{kind: abortDone})
	}
}

func (it *interp) exitStep(n ast.Node, e *env, reason trace.Reason, note string) {
	if it.recording() {
		it.add(trace.Step{Phase: trace.PhaseExit, Line: it.line(n), Reason: reason, Note: note}, e)
	}
}

// loopFlow menerapkan break/continue/return dari body ke loop berlabel label.
// done=true berarti loop berhenti; out adalah flow yang diteruskan ke luar.
func (it *interp) loopFlow(f flow, label string, n ast.Node, e *env) (done bool, out flow) {
	switch f.k {
	case fBreak:
		if f.label == "" || f.label == label {
			it.exitStep(n, e, trace.ReasonBreak, "leave the loop because of break")
			return true, flow{}
		}
		it.exitStep(n, e, trace.ReasonBreak, "leave the loop because of break "+f.label)
		return true, f
	case fContinue:
		if f.label == "" || f.label == label {
			return false, flow{}
		}
		it.exitStep(n, e, trace.ReasonBreak, "leave the loop because of continue "+f.label)
		return true, f
	case fReturn:
		it.exitStep(n, e, trace.ReasonReturn, "leave the loop because of return")
		return true, f
	}
	return false, flow{}
}

func (it *interp) execFor(n *ast.ForStmt, label string, e *env) flow {
	fr, leave := it.enterBlock(n, scene.BlockLoop)
	defer leave()
	scope := newEnv(e, false)
	if n.Init != nil {
		it.exec2(n.Init, scope)
		if it.recording() {
			it.add(trace.Step{Phase: trace.PhaseInit, Line: it.line(n), Note: it.effectNote(n.Init, initLHS(n.Init), scope)}, scope)
		}
	}
	var loopVars []string
	if as, ok := n.Init.(*ast.AssignStmt); ok && as.Tok == token.DEFINE && len(scope.order) > 0 {
		loopVars = append([]string(nil), scope.order...)
	}
	for {
		if n.Cond != nil {
			c := it.cond(n.Cond, scope, "loop")
			if it.recording() {
				r := c
				it.add(trace.Step{Phase: trace.PhaseCond, Line: it.line(n), Result: &r, Note: it.condNote(n.Cond, scope, c, "")}, scope)
			}
			if !c {
				it.exitStep(n, scope, trace.ReasonCondFalse, "condition false → leave the loop")
				return flow{}
			}
		}
		f := it.exec(n.Body, scope)
		if done, out := it.loopFlow(f, label, n, scope); done {
			return out
		}
		if len(loopVars) > 0 { // Go 1.22: variabel loop baru setiap putaran
			next := newEnv(e, false)
			for _, name := range loopVars {
				next.define(name, *scope.vars[name])
			}
			scope = next
		}
		if n.Post != nil {
			it.exec2(n.Post, scope)
			if it.recording() {
				it.add(trace.Step{Phase: trace.PhasePost, Line: it.line(n), Note: it.effectNote(n.Post, initLHS(n.Post), scope)}, scope)
			}
		}
		it.nextIter(fr)
	}
}

// exec2 menjalankan statement tanpa merekamnya sebagai langkah body (untuk post loop).
func (it *interp) exec2(s ast.Stmt, e *env) {
	it.quiet++
	defer func() { it.quiet-- }()
	it.exec(s, e)
}

func initLHS(s ast.Stmt) []ast.Expr {
	switch n := s.(type) {
	case *ast.AssignStmt:
		return n.Lhs
	case *ast.IncDecStmt:
		return []ast.Expr{n.X}
	}
	return nil
}

func (it *interp) execRange(n *ast.RangeStmt, label string, e *env) flow {
	x := it.eval(n.X, e) // dievaluasi sekali, sebelum loop dimulai (seperti di Go)
	fr, leave := it.enterBlock(n, scene.BlockLoop)
	defer leave()
	quietAtStart := it.quiet
	framesAtStart := len(it.rec.frames)
	if x.k == kUnknown {
		it.structural(fmt.Sprintf("range %q on line %d cannot be computed: %s", it.text(n.X), it.line(n), x.why))
	}
	scope := newEnv(e, false)
	if it.recording() {
		it.add(trace.Step{Phase: trace.PhaseInit, Line: it.line(n), Note: fmt.Sprintf("range %s (%s)", it.text(n.X), describe(x))}, scope)
	}
	readsColl := false
	if id, ok := unparen(n.X).(*ast.Ident); ok && id.Name == it.rec.coll {
		readsColl = true
	}

	// iterasi memanggil body untuk satu pasangan key/value; mengembalikan false bila loop harus berhenti.
	var result flow
	stopped := false
	iterate := func(k, v value, idx int) bool {
		it.tick()
		iterScope := newEnv(scope, false) // Go 1.22: variabel loop baru setiap putaran
		it.bindRange(n, iterScope, k, v)
		if id, ok := n.Value.(*ast.Ident); ok && readsColl && it.rec.collKind != "map" && id.Name != "_" {
			defer it.bindElem(id.Name, idx, format(v))()
		}
		if it.recording() {
			if readsColl && it.rec.collKind == "map" {
				it.rec.op(trace.Op{Op: trace.OpRead, A: -1, Key: format(k)})
			} else if readsColl {
				it.rec.op(trace.Op{Op: trace.OpRead, A: idx})
			}
			r := true
			it.add(trace.Step{Phase: trace.PhaseCond, Line: it.line(n), Result: &r, Note: it.rangeNote(n, iterScope, idx, x.k == kString)}, iterScope)
		}
		f := it.exec(n.Body, iterScope)
		if done, out := it.loopFlow(f, label, n, iterScope); done {
			result, stopped = out, true
			return false
		}
		it.nextIter(fr)
		return true
	}

	switch x.k {
	case kInt:
		for i := int64(0); i < x.i; i++ {
			if !iterate(intV(i), value{}, int(i)) {
				return result
			}
		}
	case kSlice, kArray, kPtr:
		var elems func(i int) value
		count := 0
		switch {
		case x.k == kSlice:
			count = x.sl.elemsLen()
			elems = func(i int) value { return *x.sl.at(i) } // dibaca langsung: perubahan saat loop terlihat, seperti di Go
		case x.k == kPtr:
			if x.ptr == nil || x.ptr.k != kArray {
				it.structural(fmt.Sprintf("range over this pointer is not simulated yet (line %d)", it.line(n)))
			}
			arr := x.ptr // range atas *array membaca array aslinya, bukan salinan
			count = len(arr.arr)
			elems = func(i int) value { return arr.arr[i] }
		default:
			arr := copyVal(x).arr // range atas array memakai salinan
			count = len(arr)
			elems = func(i int) value { return arr[i] }
		}
		for i := 0; i < count; i++ {
			if !iterate(intV(int64(i)), elems(i), i) {
				return result
			}
		}
	case kString:
		i := 0
		for i < len(x.s) {
			r, size := utf8.DecodeRuneInString(x.s[i:])
			if !iterate(intV(int64(i)), intV(int64(r)), i) {
				return result
			}
			i += size
		}
	case kMap:
		if x.m != nil {
			keys := append([]value(nil), x.m.keys...)
			it.rng.Shuffle(len(keys), func(a, b int) { keys[a], keys[b] = keys[b], keys[a] })
			it.warn("map range order is shuffled: Go does not guarantee the order and it may differ on every run")
			for i, k := range keys {
				v, ok := x.m.get(k)
				if !ok {
					continue // sudah dihapus selama loop
				}
				if !iterate(k, v, i) {
					return result
				}
			}
		}
	case kChan:
		// range atas channel: terima terus sampai channel ditutup dan kosong
		elem := chanElem(it.p.Info.Types[n.X].Type)
		for i := 0; ; i++ {
			v, ok := it.chanRecv(x, n, it.chanName(n.X), elem)
			if !ok {
				break
			}
			if !iterate(v, value{}, i) {
				return result
			}
		}
	case kFunc:
		i := 0
		yield := &funcVal{name: "yield", builtin: func(args []value) []value {
			if stopped {
				it.panicf(n, "range function continued iteration after function for loop body returned false")
			}
			var k, v value
			if len(args) > 0 {
				k = args[0]
			}
			if len(args) > 1 {
				v = args[1]
			}
			// Fungsi iterator dijalankan quiet, tapi body loop yang dipanggil lewat yield harus terekam
			// lagi, dengan tumpukan blok seperti saat range dimulai (bukan di dalam fungsi iterator).
			prev, prevFrames := it.quiet, it.rec.frames
			it.quiet = quietAtStart
			if framesAtStart <= len(prevFrames) {
				it.rec.frames = prevFrames[:framesAtStart:framesAtStart]
			}
			ok := iterate(k, v, i)
			it.quiet, it.rec.frames = prev, prevFrames
			i++
			return []value{boolV(ok)}
		}}
		it.callFunc(x.fn, []value{{k: kFunc, fn: yield}}, n)
		if stopped {
			return result
		}
	default:
		it.structural(fmt.Sprintf("range over this value is not simulated yet (line %d)", it.line(n)))
	}
	if it.recording() {
		r := false
		it.add(trace.Step{Phase: trace.PhaseCond, Line: it.line(n), Result: &r, Note: "no more elements"}, scope)
	}
	it.exitStep(n, scope, trace.ReasonRangeDone, "range done → leave the loop")
	return flow{}
}

func (it *interp) bindRange(n *ast.RangeStmt, e *env, k, v value) {
	assign := func(x ast.Expr, val value) {
		if x == nil {
			return
		}
		if n.Tok == token.DEFINE {
			if id, ok := x.(*ast.Ident); ok {
				if obj := it.p.Info.Defs[id]; obj != nil {
					val = coerce(val, obj.Type())
				}
				e.define(id.Name, copyVal(val)) // variabel range adalah salinan elemen, seperti di Go
			}
			return
		}
		it.target(x, e, false).set(copyVal(val))
	}
	assign(n.Key, k)
	assign(n.Value, v)
}

func (it *interp) rangeNote(n *ast.RangeStmt, e *env, idx int, overString bool) string {
	var parts []string
	for _, x := range []ast.Expr{n.Key, n.Value} {
		if id, ok := x.(*ast.Ident); ok && id.Name != "_" {
			if cell := e.lookup(id.Name); cell != nil {
				part := id.Name + " = " + show(*cell)
				if overString && x == n.Value && cell.k == kInt {
					part += fmt.Sprintf(" (%q)", rune(cell.i)) // rune juga ditampilkan sebagai huruf
				}
				parts = append(parts, part)
			}
		}
	}
	note := fmt.Sprintf("take element #%d", idx+1)
	if len(parts) > 0 {
		note += ": " + strings.Join(parts, ", ")
	}
	return note
}

// ---------- assignment ----------

type target struct {
	get func() value
	set func(value)
}

func (it *interp) assign(n *ast.AssignStmt, e *env) {
	if n.Tok != token.ASSIGN && n.Tok != token.DEFINE {
		op := assignOp[n.Tok]
		t := it.target(n.Lhs[0], e, false)
		v := it.binary(op, t.get(), it.eval(n.Rhs[0], e), n)
		if tv, ok := it.p.Info.Types[n.Lhs[0]]; ok {
			v = coerce(v, tv.Type)
		}
		t.set(v)
		it.markColl(n.Lhs[0], e)
		return
	}

	var rhs []value
	if len(n.Rhs) == 1 && len(n.Lhs) > 1 {
		rhs = it.evalMulti(n.Rhs[0], e, len(n.Lhs))
	} else {
		for _, r := range n.Rhs {
			rhs = append(rhs, it.eval(r, e))
		}
	}
	for len(rhs) < len(n.Lhs) {
		rhs = append(rhs, unknown("number of values does not match"))
	}
	it.detectOps(n, e, rhs)
	targets := make([]target, len(n.Lhs))
	for i, l := range n.Lhs {
		targets[i] = it.target(l, e, n.Tok == token.DEFINE)
	}
	for i, t := range targets {
		v := copyVal(rhs[i])
		if id, ok := n.Lhs[i].(*ast.Ident); ok {
			if obj := it.p.Info.Defs[id]; obj != nil {
				v = coerce(v, obj.Type())
			} else if obj := it.p.Info.Uses[id]; obj != nil {
				v = coerce(v, obj.Type())
			}
		}
		t.set(v)
	}
	for _, l := range n.Lhs {
		it.markColl(l, e)
	}
}

var assignOp = map[token.Token]token.Token{
	token.ADD_ASSIGN: token.ADD, token.SUB_ASSIGN: token.SUB, token.MUL_ASSIGN: token.MUL,
	token.QUO_ASSIGN: token.QUO, token.REM_ASSIGN: token.REM, token.AND_ASSIGN: token.AND,
	token.OR_ASSIGN: token.OR, token.XOR_ASSIGN: token.XOR, token.SHL_ASSIGN: token.SHL,
	token.SHR_ASSIGN: token.SHR, token.AND_NOT_ASSIGN: token.AND_NOT,
}

// markColl menandai isi koleksi berubah bila x adalah koleksi atau elemennya,
// dan mencatat operasi set untuk elemen map.
func (it *interp) markColl(x ast.Expr, e *env) {
	if it.rec.coll == "" || !it.recording() {
		return
	}
	switch t := unparen(x).(type) {
	case *ast.Ident:
		if t.Name == it.rec.coll {
			it.rec.dirty = true
		}
	case *ast.IndexExpr:
		if id, ok := t.X.(*ast.Ident); ok && id.Name == it.rec.coll {
			it.rec.dirty = true
			it.mapSetOp(x, e)
		}
	}
}

// detectOps mengenali operasi koleksi pada assignment: tukar, ubah elemen, append.
func (it *interp) detectOps(n *ast.AssignStmt, e *env, rhs []value) {
	if it.rec.coll == "" || !it.recording() {
		return
	}
	if len(n.Lhs) == 2 && len(n.Rhs) == 2 {
		l0, l1 := it.collIndex(n.Lhs[0], e), it.collIndex(n.Lhs[1], e)
		r0, r1 := it.collIndex(n.Rhs[0], e), it.collIndex(n.Rhs[1], e)
		if l0 >= 0 && l1 >= 0 && r0 == l1 && r1 == l0 && l0 != l1 {
			a, b := min(l0, l1), max(l0, l1)
			it.rec.op(trace.Op{Op: trace.OpSwap, A: a, B: &b})
			return
		}
	}
	for i, l := range n.Lhs {
		if idx := it.collIndex(l, e); idx >= 0 {
			it.rec.op(trace.Op{Op: trace.OpSet, A: idx, Value: format(rhs[i])})
			continue
		}
		id, ok := l.(*ast.Ident)
		if !ok || id.Name != it.rec.coll || i >= len(n.Rhs) {
			continue
		}
		if sx, ok := n.Rhs[i].(*ast.SliceExpr); ok && rhs[i].k == kSlice { // s = s[:len(s)-1] / s = s[1:]: pop
			if x, ok := sx.X.(*ast.Ident); ok && x.Name == id.Name {
				if cell := e.lookup(id.Name); cell != nil && cell.k == kSlice {
					if op, ok := popOp(cell.sl.elems(), rhs[i].sl.elems()); ok {
						it.rec.op(op)
						continue
					}
				}
			}
		}
		if call, ok := n.Rhs[i].(*ast.CallExpr); ok {
			if fn, ok := call.Fun.(*ast.Ident); ok && fn.Name == "append" && rhs[i].k == kSlice && rhs[i].sl.elemsLen() > 0 {
				elems := rhs[i].sl.elems()
				it.rec.op(trace.Op{Op: trace.OpAppend, A: len(elems) - 1, Value: format(elems[len(elems)-1])})
			}
		}
	}
}

func (it *interp) target(x ast.Expr, e *env, define bool) target {
	switch t := unparen(x).(type) {
	case *ast.Ident:
		if t.Name == "_" {
			return target{get: func() value { return value{} }, set: func(value) {}}
		}
		var cell *value
		if define {
			if c, ok := e.vars[t.Name]; ok {
				cell = c // := dengan variabel yang sudah ada di cakupan yang sama
			} else {
				cell = e.define(t.Name, value{})
			}
		} else if cell = e.lookup(t.Name); cell == nil {
			cell = it.globals.define(t.Name, unknown(t.Name+" is unknown"))
		}
		return target{get: func() value { return *cell }, set: func(v value) { *cell = v }}
	case *ast.IndexExpr:
		base := it.eval(t.X, e)
		if base.k == kMap {
			key := it.eval(t.Index, e)
			if base.m == nil {
				it.panicf(t, "assignment to entry in nil map")
			}
			zero := zeroOf(it.p.Info.Types[t].Type)
			return target{
				get: func() value {
					if v, ok := base.m.get(key); ok {
						return v
					}
					return zero
				},
				set: func(v value) { base.m.set(key, v) },
			}
		}
		ref := it.ref(t, e)
		return target{get: func() value { return *ref }, set: func(v value) { *ref = v }}
	case *ast.SelectorExpr, *ast.StarExpr:
		ref := it.ref(t, e)
		return target{get: func() value { return *ref }, set: func(v value) { *ref = v }}
	}
	it.structural(fmt.Sprintf("assignment to %q is not simulated yet (line %d)", it.text(x), it.line(x)))
	return target{}
}

// addressable melaporkan apakah x punya alamat (variabel, elemen, field, *p).
func addressable(x ast.Expr) bool {
	switch unparen(x).(type) {
	case *ast.Ident, *ast.IndexExpr, *ast.SelectorExpr, *ast.StarExpr:
		return true
	}
	return false
}

// ref mengembalikan alamat variabel, elemen slice/array, field struct, atau sel yang
// ditunjuk pointer, supaya bisa diubah di tempat.
func (it *interp) ref(x ast.Expr, e *env) *value {
	switch t := unparen(x).(type) {
	case *ast.Ident:
		if cell := e.lookup(t.Name); cell != nil {
			return cell
		}
	case *ast.StarExpr:
		v := it.eval(t.X, e)
		if v.k != kPtr {
			break
		}
		if v.ptr == nil {
			it.panicf(t, "runtime error: invalid memory address or nil pointer dereference")
		}
		return v.ptr
	case *ast.SelectorExpr:
		sel := it.p.Info.Selections[t]
		if sel == nil || sel.Kind() != types.FieldVal {
			break
		}
		var base *value
		if addressable(t.X) {
			if _, isPkg := it.p.Info.Uses[identOf(t.X)].(*types.PkgName); !isPkg {
				base = it.ref(t.X, e)
			}
		}
		if base == nil {
			v := it.eval(t.X, e)
			base = &v
		}
		return it.fieldPath(base, sel.Index(), t)
	case *ast.IndexExpr:
		v := it.eval(t.X, e)
		var base *value
		switch {
		case v.k == kArray && addressable(t.X):
			base = it.ref(t.X, e) // array adalah nilai: ubah langsung di variabelnya
		case v.k == kPtr && v.ptr != nil && v.ptr.k == kArray:
			base = v.ptr
		default:
			base = &v // slice berbagi data, jadi salinan header cukup
		}
		idx := it.index(t, it.eval(t.Index, e), it.lenOf(*base))
		switch base.k {
		case kSlice:
			return base.sl.at(idx)
		case kArray:
			return &base.arr[idx]
		}
	}
	it.structural(fmt.Sprintf("the simulator cannot change %q yet (line %d)", it.text(x), it.line(x)))
	return nil
}

func (it *interp) lenOf(v value) int {
	switch v.k {
	case kSlice:
		return v.sl.elemsLen()
	case kArray:
		return len(v.arr)
	case kString:
		return len(v.s)
	}
	return -1
}

func (it *interp) index(at ast.Node, i value, length int) int {
	if i.k != kInt {
		it.structural(fmt.Sprintf("the index on line %d cannot be computed", it.line(at)))
	}
	if length < 0 {
		it.structural(fmt.Sprintf("indexing %q is not simulated yet", it.text(at)))
	}
	if i.i < 0 || i.i >= int64(length) {
		it.errCtx = &explain.Ctx{Value: fmt.Sprint(i.i), Len: length}
		it.panicf(at, "runtime error: index out of range [%d] with length %d", i.i, length)
	}
	return int(i.i)
}

// ---------- program ----------

func (it *interp) initGlobals() {
	it.methods = map[string]map[string]*ast.FuncDecl{}
	// Fungsi dan method dulu, supaya variabel global boleh memanggil fungsi yang ditulis di bawahnya.
	for _, d := range allDecls(it.p) { // termasuk file lain di package yang sama
		n, ok := d.(*ast.FuncDecl)
		if !ok || n.Name == nil {
			continue
		}
		if n.Recv == nil {
			it.funcs[n.Name.Name] = n
			continue
		}
		if t := recvTypeName(n); t != "" {
			if it.methods[t] == nil {
				it.methods[t] = map[string]*ast.FuncDecl{}
			}
			it.methods[t][n.Name.Name] = n
		}
	}
	for _, d := range allDecls(it.p) {
		if n, ok := d.(*ast.GenDecl); ok && n.Tok == token.VAR {
			restore := it.enterFile(n.Pos())
			it.decl(n, it.globals)
			restore()
		}
	}
}

// deferCall mengevaluasi fungsi dan argumen sekarang (aturan Go) lalu menyimpan
// pemanggilannya untuk dijalankan saat fungsi yang sedang berjalan selesai.
func (it *interp) deferCall(n *ast.DeferStmt, e *env) {
	if len(it.calls) == 0 {
		return
	}
	call := n.Call
	d := deferred{text: it.text(call), at: n}
	switch f := unparen(call.Fun).(type) {
	case *ast.Ident:
		if it.isBuiltin(f) {
			if f.Name == "recover" {
				d.hasRecover = true
				d.run = func() { it.recoverValue(call) }
				break
			}
			switch f.Name {
			case "delete", "copy", "panic", "print", "println", "close":
				args := it.args(call, e)
				d.run = func() { it.builtinApply(f.Name, args, call) }
			default:
				d.run = func() { it.builtin(f.Name, call, e) }
			}
			break
		}
		fv := it.eval(f, e)
		args := it.args(call, e)
		d.run = func() { it.callValue(fv, args, call) }
		d.hasRecover = fv.k == kFunc && fv.fn != nil &&
			((fv.fn.decl != nil && callsRecover(fv.fn.decl.Body)) || (fv.fn.lit != nil && callsRecover(fv.fn.lit.Body)))
	case *ast.SelectorExpr:
		if typ := syncType(it.p.Info.Selections[f]); typ != "" {
			cell := it.syncTarget(f, e)
			args := it.args(call, e)
			method := f.Sel.Name
			d.run = func() { it.syncApply(cell, f, call, e, typ, method, args) }
			break
		}
		if pn, ok := it.p.Info.Uses[identOf(f.X)].(*types.PkgName); ok {
			args := it.args(call, e)
			path, name := pn.Imported().Path(), f.Sel.Name
			d.run = func() { it.pkgApply(path, name, args, call) }
			break
		}
		recv, decl := it.receiver(f, e)
		args := it.args(call, e)
		if decl != nil {
			d.run = func() {
				it.callFunc(&funcVal{name: recvTypeName(decl) + "." + decl.Name.Name, decl: decl, recv: &recv}, args, call)
			}
			d.hasRecover = callsRecover(decl.Body)
		}
	default:
		fv := it.eval(call.Fun, e)
		args := it.args(call, e)
		d.run = func() { it.callValue(fv, args, call) }
		d.hasRecover = fv.k == kFunc && fv.fn != nil && fv.fn.lit != nil && callsRecover(fv.fn.lit.Body)
	}
	if d.run == nil {
		it.warn(fmt.Sprintf("defer %s is not simulated yet", d.text))
		return
	}
	cf := it.calls[len(it.calls)-1]
	cf.defers = append(cf.defers, d)
}

func identOf(x ast.Expr) *ast.Ident {
	id, _ := x.(*ast.Ident)
	return id
}

func callsRecover(body *ast.BlockStmt) bool {
	found := false
	if body == nil {
		return false
	}
	ast.Inspect(body, func(n ast.Node) bool {
		if c, ok := n.(*ast.CallExpr); ok {
			if id, ok := c.Fun.(*ast.Ident); ok && id.Name == "recover" {
				found = true
			}
		}
		return !found
	})
	return found
}

func (it *interp) callValue(fv value, args []value, at ast.Node) []value {
	if fv.k != kFunc || fv.fn == nil {
		it.panicf(at, "runtime error: invalid memory address or nil pointer dereference")
	}
	return it.callFunc(fv.fn, args, at)
}

// runBody menjalankan isi fungsi, lalu semua defer-nya (terbalik, seperti Go), juga saat
// panic. Bila sebuah defer memanggil recover(), panic berhenti dan fungsi kembali normal.
func (it *interp) runBody(list []ast.Stmt, scope *env, cf *callFrame, named []*ast.Ident) (f flow, recovered bool) {
	defer func() {
		r := recover()
		if r != nil {
			gp, ok := r.(goPanic)
			if !ok {
				panic(r) // abort simulator: tidak menjalankan defer
			}
			cf.panicking = &gp
		}
		it.runDefers(cf)
		if cf.panicking != nil {
			p := *cf.panicking
			panic(p) // tidak di-recover: lanjut ke pemanggil
		}
		if r != nil {
			f, recovered = flow{}, true
		}
	}()
	f = it.execList(list, scope)
	// "return x" mengisi named result dulu, baru defer berjalan (defer boleh mengubahnya)
	if f.k == fReturn && len(named) > 0 && len(f.ret) == len(named) {
		for i, n := range named {
			if cell := scope.lookup(n.Name); cell != nil {
				*cell = f.ret[i]
			}
		}
	}
	return f, false
}

func (it *interp) runDefers(cf *callFrame) {
	cf.inDefers = true
	for len(cf.defers) > 0 {
		d := cf.defers[len(cf.defers)-1]
		cf.defers = cf.defers[:len(cf.defers)-1]
		if it.recording() {
			it.add(trace.Step{Phase: trace.PhaseBody, Line: it.line(d.at), Note: "running defer: " + d.text}, nil)
		}
		d.run()
	}
	cf.inDefers = false
}

// recoverValue menjalankan recover(): menghentikan panic yang sedang berjalan bila
// dipanggil dari fungsi yang di-defer.
func (it *interp) recoverValue(at ast.Node) value {
	for i := len(it.calls) - 1; i >= 0; i-- {
		cf := it.calls[i]
		if cf.inDefers && cf.panicking != nil {
			p := cf.panicking
			cf.panicking = nil
			if it.recording() {
				it.add(trace.Step{Phase: trace.PhaseBody, Line: it.line(at), Note: "recover() catches " + p.msg + " → the program continues"}, nil)
			}
			return p.val
		}
	}
	return value{k: kNil}
}

func (it *interp) isBuiltin(id *ast.Ident) bool {
	_, ok := it.p.Info.Uses[id].(*types.Builtin)
	return ok
}

// popOp mengenali satu elemen yang keluar dari depan (antrian) atau belakang (tumpukan) slice.
func popOp(before, after []value) (trace.Op, bool) {
	if len(after) != len(before)-1 || len(before) == 0 {
		return trace.Op{}, false
	}
	same := func(a, b []value) bool {
		for i := range a {
			if format(a[i]) != format(b[i]) {
				return false
			}
		}
		return true
	}
	if same(after, before[:len(before)-1]) {
		return trace.Op{Op: trace.OpPop, A: len(before) - 1, Value: format(before[len(before)-1])}, true
	}
	if same(after, before[1:]) {
		return trace.Op{Op: trace.OpPop, A: 0, Value: format(before[0])}, true
	}
	return trace.Op{}, false
}
