package irsim

import (
	"fmt"
	"strings"

	"gopherviz/internal/trace"
)

const (
	maxLinkMemVars = 16
	maxLinkMemObjs = 20
)

func isNextField(name string) bool {
	switch strings.ToLower(strings.TrimPrefix(name, "$")) {
	case "next", "nxt", "berikut", "berikutnya", "after", "succ", "next_node", "nextnode":
		return true
	}
	return false
}

func isPrevField(name string) bool {
	switch strings.ToLower(strings.TrimPrefix(name, "$")) {
	case "prev", "previous", "prv", "sebelum", "sebelumnya", "before", "pred", "prev_node", "prevnode":
		return true
	}
	return false
}

func isCommonPtrVar(name string) bool {
	switch strings.ToLower(strings.TrimPrefix(name, "$")) {
	case "head", "tail", "curr", "cur", "current", "prev", "nxt", "next", "node", "ptr", "temp", "tmp", "slow", "fast", "p", "q", "n", "awal", "akhir", "baru":
		return true
	}
	return false
}

// unwrapLinkVal mengikuti pointer hingga 4 tingkat dan mengembalikan identitas object/dict bila ada.
func unwrapLinkVal(v Value) (key any, obj *Object, dict *Dict, ok bool) {
	for i := 0; i < 4 && v.k == kPtr && v.p != nil; i++ {
		switch {
		case v.p.cell != nil:
			v = v.p.cell.get()
		case v.p.list != nil && v.p.idx >= 0 && v.p.idx < len(v.p.list.elems):
			v = v.p.list.elems[v.p.idx]
		case v.p.obj != nil && v.p.field != "":
			fv, found := v.p.obj.fields.get(strV(v.p.field))
			if !found {
				return nil, nil, nil, false
			}
			v = fv
		case v.p.obj != nil:
			v = Value{k: kObj, o: v.p.obj}
		default:
			return nil, nil, nil, false
		}
	}
	switch v.k {
	case kObj:
		if v.o != nil {
			return v.o, v.o, nil, true
		}
	case kDict:
		if v.d != nil {
			return v.d, nil, v.d, true
		}
	}
	return nil, nil, nil, false
}

// nodeFields mengembalikan nama dan nilai field object/dict (melewati method/class).
func nodeFields(it *interp, obj *Object, dict *Dict) ([]string, []Value, string) {
	var d *Dict
	typ := ""
	if obj != nil {
		d = obj.fields
		if obj.class != nil {
			typ = obj.class.name
		}
	} else if dict != nil {
		d = dict
		typ = d.kind
	}
	if d == nil {
		return nil, nil, typ
	}
	names := make([]string, 0, len(d.keys))
	vals := make([]Value, 0, len(d.vals))
	for i, k := range d.keys {
		v := d.vals[i]
		if v.k == kFunc || v.k == kClass {
			continue
		}
		names = append(names, it.display(k, false))
		vals = append(vals, v)
	}
	return names, vals, typ
}

func isLinkNode(it *interp, obj *Object, dict *Dict) bool {
	names, _, _ := nodeFields(it, obj, dict)
	if len(names) == 0 {
		return false
	}
	hasNext := false
	hasLeft, hasRight := false, false
	for _, raw := range names {
		low := strings.ToLower(strings.TrimPrefix(raw, "$"))
		if isNextField(low) {
			hasNext = true
		}
		switch low {
		case "left", "kiri":
			hasLeft = true
		case "right", "kanan":
			hasRight = true
		case "children", "kids", "anak":
			return false
		}
	}
	return hasNext && !(hasLeft && hasRight)
}

// linkMem memotret variabel cakupan & node linked list di heap saat struktur bertautan next/prev terlihat.
func (it *interp) linkMem(e *Env) *trace.Memory {
	r := it.rec
	if e == nil || r.objMode() || r.treeSpec != nil || r.graphSpec != nil || r.gridSpec != nil {
		return nil
	}
	type namedCell struct {
		name string
		val  Value
	}
	var vars []namedCell
	seen := map[string]bool{}
	for s := e; s != nil; s = s.parent {
		for i := len(s.order) - 1; i >= 0; i-- {
			name := s.order[i]
			if seen[name] || name == "_" {
				continue
			}
			v := s.vars[name].get()
			if v.k == kFunc || v.k == kClass {
				continue
			}
			if selfNames[name] {
				continue
			}
			seen[name] = true
			vars = append(vars, namedCell{name, v})
		}
	}
	for i, j := 0, len(vars)-1; i < j; i, j = i+1, j-1 {
		vars[i], vars[j] = vars[j], vars[i]
	}
	if len(vars) > maxLinkMemVars {
		vars = vars[len(vars)-maxLinkMemVars:]
	}

	if r.memIDs == nil {
		r.memIDs = map[any]string{}
	}
	if r.memPtrVars == nil {
		r.memPtrVars = map[string]bool{}
	}
	for _, vr := range vars {
		if key, obj, dict, ok := unwrapLinkVal(vr.val); ok && (r.memIDs[key] != "" || isLinkNode(it, obj, dict)) {
			r.memActive = true
			r.memPtrVars[vr.name] = true
		}
	}
	if !r.memActive {
		return nil
	}

	type queueEntry struct {
		id   string
		obj  *Object
		dict *Dict
	}
	var queue []queueEntry
	enqueued := map[any]bool{}
	idOf := func(key any, obj *Object, dict *Dict) string {
		if id, ok := r.memIDs[key]; ok {
			if !enqueued[key] {
				enqueued[key] = true
				queue = append(queue, queueEntry{id, obj, dict})
			}
			return id
		}
		if len(r.memIDs) >= maxLinkMemObjs {
			return ""
		}
		id := fmt.Sprintf("obj%d", len(r.memIDs)+1)
		r.memIDs[key] = id
		enqueued[key] = true
		queue = append(queue, queueEntry{id, obj, dict})
		return id
	}

	mem := &trace.Memory{Vars: make([]trace.MemVar, 0, len(vars))}
	for _, vr := range vars {
		mv := trace.MemVar{Name: vr.name}
		if key, obj, dict, ok := unwrapLinkVal(vr.val); ok && (r.memIDs[key] != "" || isLinkNode(it, obj, dict)) {
			if id := idOf(key, obj, dict); id != "" {
				r.memPtrVars[vr.name] = true
				mv.Kind = "pointer"
				mv.Points = id
				mem.Vars = append(mem.Vars, mv)
				continue
			}
		}
		if nullish(vr.val) && (r.memPtrVars[vr.name] || isCommonPtrVar(vr.name)) {
			mv.Kind = "pointer"
			mv.Points = "nil"
			mem.Vars = append(mem.Vars, mv)
			continue
		}
		mv.Kind = "value"
		mv.Value = clipText(it.display(vr.val, false), 24)
		mem.Vars = append(mem.Vars, mv)
	}

	for qi := 0; qi < len(queue) && len(mem.Heap) < maxLinkMemObjs; qi++ {
		ent := queue[qi]
		names, vals, typ := nodeFields(it, ent.obj, ent.dict)
		fields := make([]trace.MemField, 0, len(names))
		for i, fname := range names {
			fv := vals[i]
			mf := trace.MemField{Name: fname}
			if fk, fobj, fdict, ok := unwrapLinkVal(fv); ok && (r.memIDs[fk] != "" || isLinkNode(it, fobj, fdict)) {
				if fid := idOf(fk, fobj, fdict); fid != "" {
					mf.Points = fid
					fields = append(fields, mf)
					continue
				}
			}
			if nullish(fv) && (isNextField(fname) || isPrevField(fname)) {
				mf.Points = "nil"
				fields = append(fields, mf)
				continue
			}
			mf.Value = clipText(it.display(fv, false), 24)
			fields = append(fields, mf)
		}
		mem.Heap = append(mem.Heap, trace.MemObj{
			ID:     ent.id,
			Kind:   "struct",
			Type:   typ,
			Fields: fields,
		})
	}
	return mem
}
