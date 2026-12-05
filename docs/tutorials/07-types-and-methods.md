# Chapter 7: Types and Methods

**Example: `learn/examples/07-strategist/`**

Free functions work, but a strategy has state: a name, a target, a move
count. Give it a type.

## Declaring a type

```kukicha
type Strategist
    name: string
    targetX: int
    targetY: int
    moveCount: int
```

`type Name` followed by indented fields. Build values with a literal:
`Strategist{name: "MarchBot", targetX: 9, targetY: 9, moveCount: 0}` —
except you shouldn't type the crystal's coordinates. A constructor
function keeps the defaults in one place *and* asks the board where the
crystal actually is:

```kukicha
func NewStrategist(api: reference learn.LearnerAPI) Strategist
    crystal := api.CrystalPosition()
    return Strategist{name: "MarchBot", targetX: crystal.X, targetY: crystal.Y, moveCount: 0}
```

## Methods

A method binds a function to a type. The receiver comes first with
`on`:

```kukicha
func Describe on s: reference Strategist string
    return "{s.name} (heading to {s.targetX},{s.targetY}; {s.moveCount} moves made)"

func Step on s: reference Strategist(api: reference learn.LearnerAPI, tid: int)
    pos := api.TokenPosition(tid)
    ...
    if dx isnt 0 or dy isnt 0
        result := api.Move(tid, pos.X + dx, pos.Y + dy)
        if result.Success
            s.moveCount = s.moveCount + 1
```

Call them with dot syntax: `bot.Describe()`, `bot.Step(api, tid)`.
The `reference` receiver matters: `Step` mutates `moveCount`, so the
method must receive the object by reference, not a copy. And notice it
counts *moves*, not attempts: only a `Move` that reports `Success`
bumps the counter — you get one move a turn, and the others fail with
`wrong_phase`.

## The game forgets your objects

Here is the catch that makes this chapter interesting: **your object
does not survive between turns.** `PlayTurn` runs fresh every turn. The
fix is to rebuild your strategist each turn and restore from remembered
state only the fields that *change*:

```kukicha
bot := NewStrategist(api)
bot.moveCount = parse.IntOr(api.Recall("bot_moves"), 0)

# ...play the turn...

api.Memo("bot_moves", "{bot.moveCount}")
```

`Memo`/`Recall` is the game's notebook: strings in, strings out. Store
numbers as strings and parse them back with `parse.IntOr` — which also
handles the first turn, when `Recall` returns `""`.

Two rules that fall out of that:

- **Only remember what changes.** `name` and the target are defaults
  the constructor sets; recalling them is wasted work.
- **`""` is a valid string.** Don't write `bot.name = api.Recall("bot_name")`
  "to be safe" — the first turn returns `""`, which is not an error,
  just an empty name, and you'd memo the empty name right back. The
  example shipped with exactly that bug and printed
  ` (heading to 9,9; 3 moves made)` — a blank name on every turn.
  Recall into a number (`IntOr` gives 0) or guard with `isnt empty`.

## Your turn

1. Add a `deploys` field to `Strategist` and a `Deploy(api) bool` method
   that places a 10hp token at (2,2) when `api.Reserve()[10] > 0`. Bump
   `deploys` only on `Success`, and remember it across turns like
   `moveCount`.
2. Add a `Decide(api) bool` method that returns whether the strategist
   wants to deploy this turn, and call it from `PlayTurn`.
3. Give `Strategist` a `team` — a list of token ids — and teach `Step`
   to march the whole team. Rebuild the team from `MyTokens()` each turn.
