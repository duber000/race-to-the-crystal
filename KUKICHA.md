# Kukicha notes from the race-to-the-crystal work

Things hit while working on this repo with **kukicha v0.86.12** (`kukicha
version`; the dev build in use stamps the vendored stdlib with
`0.86.12+dev`, the vendored pin is `0.86.12+1804f81c`) on **Go 1.27.4**,
over 2026-11-25 to 2026-11-30.

Every item below was reproduced in a throwaway copy of this module (so the
tracked `.kukicha/stdlib/` was never touched) and quotes the actual
diagnostic. "Missing" items were checked against `kukicha context --stdlib`.

- [Bugs](#bugs) — the tool contradicts its own reference, or silently does
  the wrong thing.
- [Traps](#traps) — works as documented, but cost real time and would be
  cheap to make safer.
- [Missing stdlib functions](#missing-stdlib-functions).
- [Checked and fine](#checked-and-fine) — so nobody re-checks these.

---

## Bugs

### 1. A guard on an `optional reference` *field* is spent by the first method call, and can never be passed on

The reference says: *"narrow it with `isnt empty` before field access, method
calls, dereferencing, or passing it to a non-nullable slot."* For a field of a
reference holder, only the first half holds.

```kukicha
type Holder
    item: optional reference Thing

func takesThing(t: reference Thing) int
    return t.n

# A. one field access after the guard                          -- OK
# C. field access, then a method call                          -- OK
if h.item is empty
    return 0
first := h.item.n
h.item.Bump()
return first

# B. a method call, then a field access                        -- ERROR at the access
if h.item is empty
    return 0
h.item.Bump()
return h.item.n          # [semantic/deref-nullable] cannot access a field of 'h.item':
                         # it is a nullable reference and may be empty; guard it with
                         # `if h.item isnt empty` ...

# D. passing the guarded field to a non-nullable parameter     -- ERROR, first use
if h.item is empty
    return 0
return takesThing(h.item)   # [semantic/nullable-required] cannot pass a nullable reference
                            # as a non-nullable `reference T` parameter: guard it with
                            # `if ... isnt empty` before the call ...

# E. the `as` binding form                                    -- ERROR
if h.item isnt empty as t    # [semantic/undefined] undefined type 't'
    return t.n
```

The same shapes on a **local** all compile: two uses, a use as a non-nullable
argument, and a guard joined by `or` over two locals. Across two *fields*,
`or` also narrows. So the rule as implemented is: a field read does not end
the narrowing, a method call on the field does, and a narrowed field is never
accepted as `reference T`.

Impact: the diagnostic tells you to add the guard you already have. This cost
a few rounds in `server/websocket_handler.kuki` (`client.conn`).

Workaround: copy into a local right after the guard — `var conn: reference T
= h.item` — which aliases the same object and narrows like any local.

Suggestion: treat field narrowing like local narrowing (end it on an
assignment to the field, not on a method call on the referent), and accept
`if h.item isnt empty as t`.

### 2. `kukicha build` re-stamps the whole vendored stdlib and its version marker

In a fresh copy of the tree, the **first successful** `kukicha build` whose
target imports most `stdlib/*` packages rewrites every file under
`.kukicha/stdlib/` (with identical bytes) and sets `KUKICHA_VERSION` to the
compiler's own version string:

```
0.86.12+1804f81c  ->  0.86.12+dev
```

Observed precisely:

| Command | Marker rewritten? |
|---|---|
| `kukicha check ./...`, `kukicha fmt`, `kukicha brew ./...` | never |
| `kukicha build` of a target importing any `stdlib/*` package (`env`, `http`, `log`, `signal`, `sort`, `string`, `maps`, `cast`, `json`, `random` each tried on their own) | yes, once per tree; later builds find it in sync and leave it |
| `kukicha build` of a target importing only raw Go packages (`sync`, `bytes`, `net/http/httputil` tried) | no |
| same, with `KUKICHA_TOOLCHAIN=local` and/or `KUKICHA_DISABLE_STDLIB_PIN_CHECK=1` | unchanged: neither flag stops it |

Reproducer:

```bash
mkdir s && cp go.mod go.sum s/ && cp -r .kukicha s/ && mkdir s/app
cat > s/app/main.kuki <<'KUKI'
petiole main
import "stdlib/env" as env
func main()
    print(len(env.All()))
KUKI
(cd s && kukicha build --skip-build ./app/ && cat .kukicha/stdlib/KUKICHA_VERSION)
# 0.86.12+dev
```

Impact: this repo tracks `.kukicha/stdlib/` in git (the reference tells
consumer repos to), so one `make build` with a dev compiler leaves a tracked
file modified with a `+dev` version string — easy to commit by accident.

Suggestion: never write a build-metadata variant into the marker, or write
only when the content actually changed. `KUKICHA_DISABLE_STDLIB_PIN_CHECK`
is not in `kukicha build --help`; whatever it does, it does not cover this.

### 3. `kukicha build` on a library package is an error — a breaking change that bit silently

```
$ kukicha build ./shared/types/
Error: shared/types declares petiole types — an executable target requires
`petiole main` (go build would write a package archive, not a binary)
```

`kukicha build --skip-build ./shared/types/` works, and the reference says
as much. But the Dockerfiles in this repo were written against a compiler
that accepted `kukicha build ./lib/`; when the compiler moved on, the
workaround was to bypass the stdlib pin check instead of fixing it, and the
images stayed unbuildable for a while (see commit `18a3526`).

Suggestion: a migration note, or let `build` accept a library target with
the `--skip-build` behaviour.

### 4. The documented `make channel of T` does not parse

The syntax table in the language reference lists `make channel of T` in
place of Go's `make(chan T)`:

```
stopPings := make channel of bool
# [syntax/expected-token] expected '(' after 'make'
```

Only `make(channel of bool)` parses. The buffered form `make(channel of bool, 1)`
works too, but is documented nowhere.

### 5. `kukicha fmt` strips parentheses that carry meaning

```kukicha
if a or (b and c)                                  ->  if a or b and c
if (x as float64) < 1.5 or (x < y and y < 10)      ->  if x as float64 < 1.5 or x < y and y < 10
```

Both rewrites are semantically right (`as` binds tightest, then `and`, then
`or`) and both are harder to read than the original; the second now looks
like `x as (float64 < 1.5)`. gofmt preserves parentheses.

### 6. `--explain` after the target path is treated as a path

```
$ kukicha check ./server --explain
Error: stat --explain: no such file or directory
```

Flags have to come before the path (`kukicha check --explain ./server`).

---

## Traps

### A. `is` is an exact Go type assertion, and JSON-decoded containers are `any` all the way down

`if v is map of string to StateDict as m` lowers to a plain Go assertion:

```go
if m, _isOk := v.(map[string]StateDict); _isOk {
```

A value decoded by `json.Parse of map of string to any` (or by `fetch`) has
nested objects as `map[string]interface{}`, lists as `[]interface{}`, numbers
as `float64`. Neither `map[string]StateDict` nor `[]StateDict` matches those,
so the `if` body is simply skipped — no error, at compile time or at runtime.

Both of this repo's runtime bugs from the review work came from this:

- `game/strategy_state.kuki` asserted the typed shapes; over HTTP the
  rebuilt state was always empty and the AI never saw a generator. (Fixed in
  `f2d6ba7`: assert `map of string to any` / `list of any`, then each
  element.)
- A server test asserted `playersVal is list of any` against an in-memory
  `list of JSONMap`; the body never ran and the test passed vacuously.
  (Fixed in `e12954a`.)

Go has the same trap. But Kukicha could make it harder to fall into: a
`cast.AsList of T from v` that accepts `[]any` whose elements are all `T`, or
at least a lint when a `list of T` / `map of K to V` with a non-`any`
element type is asserted and the binding is only used inside the `if`.

Related: `json.ParseValue` returns a `JSONValue` **variant enum**
(`json.Object`, …) — a different shape from `json.Parse of map of string to
any`, and a nicer one for dynamic data. The reference does not say which to
reach for.

### B. Channels are under-documented

`close ch`, buffered `make(channel of T, n)` and `when receive from ticker.C`
inside `select` all work; none is in the reference, and
`kukicha explain concept/channels` reports *"no explanation registered"*.

### C. Printing a value's dynamic type needs raw `fmt` plus `onerr discard`

`fmt.Printf("%T", v)` is rejected with
`[semantic/void-unhandled-error] bare call discards return value and
unhandled error` unless followed by `onerr discard`, and no stdlib package
offers a type-of helper (searched every package for `TypeOf`/`Kind`/
`TypeName`). Debugging trap A would have been quicker with one.

### D. `onerr` on some stdlib calls: "return signature is unknown"

```
fl.Files() onerr discard
# [semantic/onerr-unresolved-call] cannot use onerr on call to fl.Files: return
# signature is unknown. Either register the package in the stdlib registry, or
# add '# kuki:returns N' above this statement
```

Seen with `stdlib/files` and `stdlib/crypto`. Not checked how widespread it
is; the fix the diagnostic offers works.

---

## Missing stdlib functions

1. **`cast.ToInts` / `cast.ToList of T`** — `any` to `list of int` (or `T`),
   handling a `[]any` of `float64`. `cast` has only the scalar `ToIntOr`
   family; this repo hand-rolls it (`numList` in `game/ai_strategy.kuki`).
2. **Decoding an already-decoded value into a struct.** `json.Parse of T from
   text` and `json.ParseInto(text, target)` take text or bytes; nothing takes
   an `any` tree or a `JSONValue`. Every wire-dict reader here walks maps by
   hand (`StrategyStateFromDict`, the AI client's `fillSessionFromData` and
   `TryAutoStart`); the only alternative is re-encoding with `json.Bytes` and
   parsing again.
3. **A typed HTTP GET with headers.** `fetch.GetJSON(url)` takes only a URL.
   With the builder (`fetch.New |> fetch.Method |> fetch.Header |>
   fetch.Retry`) the decode is a second step, or the `fetch.OnSuccess of T
   from reference of wrapper` callback, which decodes into a variable
   declared earlier. A `Request.JSON of T` (or `GetJSON` accepting a
   `Request`) would make the authenticated case a one-liner.
4. **A type-of helper** (`debug.TypeOf(v: any) string`) — see trap C.

---

## Checked and fine

- `json.ParseInto` populates `any`-typed struct fields. (A first experiment
  suggested otherwise; the JSON simply had no matching key.)
- Variant narrowing works as documented: `when` arms narrow without `as`,
  `if x is Case as y` binds.
- `maps.StringOr/IntOr/BoolOr/ListOr`, `maps.Keys/Values`, `cast.ToIntOr/
  ToBoolOr`, `parse.IntOr`, `sort.ByKey`, `test.AssertContains/AssertNotEmpty`
  and `test.AssertEqual(got: any, want: any)` all exist and behave.
- `go vet` flags `client/ai/main.go:165: unreachable code`: the source
  (`runPoll`) ends with `return empty` after `for true`, and the compiler
  lowers it faithfully. Not a compiler issue.
- A parse error in one function suppresses the semantic diagnostics for the
  rest of the package — consistent with the cascade noted in `AGENTS.md`.
