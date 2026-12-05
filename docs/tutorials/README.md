# Learn to Program with Kukicha — Race to the Crystal Edition

A hands-on course for programmers who want to learn Kukicha by writing
programs that play the game. Modeled on *Learn to Program with Minecraft*
(Craig Richardson): instead of scripting a Minecraft world with Python,
you script a Race to the Crystal game with Kukicha.

**You need:** a working Kukicha toolchain and this repo. Nothing else —
no server, no browser, no setup. The simulation runs the whole game
in-process: your `PlayTurn` function drives the *real* game engine, and
the other seats are played by the game's own AI strategies.

## How it works

Your program is a `PlayTurn` function. The simulation creates a fresh
game, makes you player 0, fills the other seats with AI players, and
calls your function at the start of every one of your turns:

```kukicha
petiole main

import "race-to-the-crystal/learn" as learn

func PlayTurn(api: reference learn.LearnerAPI)
    api.Say("my turn!")
    api.Place(10, 2, 2)
    api.Done()

func main()
    sim := learn.NewSimulation(learn.NewConfig())
    sim.Run(PlayTurn)
```

Run it with:

```bash
kukicha run learn/examples/01-hello/
```

**The rules of the game:** an 18x18 board with the crystal at (9,9),
four generators at the quadrants, and deployment corners for each player.
You win by being first to 80 crystal charge: hold the crystal with 2
tokens for +10 per turn and hold generators for +5 per turn (Reactor
+10). Every turn is two phases: MOVEMENT (move or deploy) then ACTION
(attack or end). The simulation ends your turn for you when `PlayTurn` returns.

**Three details that will save you time:**

- You may only take *one* action per phase — after a `Place` or `Move`
  the phase becomes ACTION, so you cannot place three tokens in one turn.
- Your starting three tokens are auto-deployed at (0,0), (1,0), (2,0) —
  the rest wait in your reserve.
- **Ask the board, don't memorize it.** The crystal sits at
  `api.CrystalPosition()` and the generators at `api.GeneratorPositions()`.
  The board is generated when the game is created; a coordinate typed
  from memory is a bug waiting for the next board change. (This course
  once hardcoded (12,12) from an older 24x24 board, and every "MarchBot"
  silently stopped six cells short of the crystal when the board became
  18x18 — nothing failed, the bots just never arrived.)

One thing about `api.Board()`: the `*` marks the deployment corner of
*every* seat, including the two empty seats in a two-player game. Your
corner is the one your tokens start in — top-left for player 0.

## Where this fits in the learning path

This course is the **command-an-existing-game** track, modeled on
*Learn to Program with Minecraft*: you script an existing game world
through a typed API, and the payoff is a strategy that beats the AI.
It assumes you already program in some language.

The companion track is the **game tutorials in the `game` repo at
`~/repos/kukicha/game`** (part of
Kukicha's stdlib) — the *build-your-own-game* track: 8 lessons writing
2D browser games with `stdlib/game` (drawing, input, animation,
collision), capped by a full Breakout clone. No game engine experience
required.

- Complete beginners: the game tutorials make the gentler first step,
  then this course as your second project
- Programmers new to Kukicha: either track works standalone — this
  course for API-driven strategy code, the game repo for making things

For language fundamentals, the Kukicha main repo's
`~/repos/go/kukicha/docs/tutorials/` (beginner, shell-to-kukicha,
web-app, data-scripting) covers the CLI/scripting side of the language.

## Course map

Chapter *N* lives in example `NN-…` — the numbers match.

| Ch | Topic | Example |
|----|-------|---------|
| 1 | Your first program | `01-hello` |
| 2 | Variables and types | `02-variables` |
| 3 | Decisions and math | `03-decisions` |
| 4 | Loops | `04-loops` |
| 5 | Functions | `05-functions` |
| 6 | Lists and maps | `06-collections` |
| 7 | Types and methods | `07-strategist` |
| 8 | Reading the game: the action list | `08-first-strategy` |
| 9 | The strategy ladder | `09-strategy-ladder` |
| 10 | Going live (REST) | none — needs a running server; see [10-going-live.md](10-going-live.md) |
| — | Bonus: formations, structured results, memo | `bonus-formation` (after chapter 7) |

## The LearnerAPI cheat sheet

| Call | What it does |
|------|--------------|
| `api.Say(msg)` | print a message |
| `api.Board()` | ASCII map of the 18x18 grid |
| `api.Observe()` | full situation report |
| `api.Victory()` | victory conditions + crystal progress |
| `api.CrystalPosition()` | the crystal's cell (a `Position` with `.X` / `.Y`) |
| `api.GeneratorPositions()` | the four generator cells, G1 to G4 |
| `api.Reserve()` | map of health -> tokens remaining |
| `api.Tokens()` / `api.MyTokens()` | description / list of your token ids |
| `api.TokenPosition(id)` | where one of your tokens is |
| `api.Place(health, x, y)` | deploy a reserve token (MOVEMENT) |
| `api.Move(id, x, y)` | move a token (MOVEMENT) |
| `api.Attack(a, b)` | attack with token a at token b (ACTION) |
| `api.Actions()` | the typed list of what you may do right now |
| `api.Done()` | end your turn (optional — the simulation does it) |
| `api.Memo(k, v)` / `api.Recall(k)` | remember a value between turns |
| `api.TurnNumber()` / `api.MyTurn()` / `api.Phase()` | game info |

Every action call returns an `ActionResult` with `.Success` and a
human-readable `.Message`; call it as a bare statement when you don't
need the result, or capture it (`result := api.Place(10, 2, 2)`) when
you do.

For the full language, see the Kukicha `SKILL.md` and `cookbook.md`.
Every diagnostic the compiler throws has an explanation:
`kukicha explain <code>` or `kukicha check --explain`.
