# Chapter 9: The Strategy Ladder

**Example: `learn/examples/09-strategy-ladder/`**

The game ships three AI strategies you can fight (or study):

| Strategy | Behavior |
|----------|----------|
| `random` | picks a legal action at random |
| `aggressive` | attacks if possible, else best move toward objectives, else deploys |
| `defensive` | deploys first, moves defensively, rarely attacks |

Change the opponent by configuring the simulation:

```kukicha
cfg := learn.NewConfig()
cfg.AIStrategy = gamepkg.AIStrategyName.AGGRESSIVE
sim := learn.NewSimulation(cfg)
sim.Run(PlayTurn)
```

(Add `import "race-to-the-crystal/game" as gamepkg` — the enum lives in
the game package, and cases are written `EnumName.CASE`.)

The example in `09-strategy-ladder` is the "kill first" rung: pick the
attack that kills (`WillKill`), else the highest damage, else march,
else deploy.

```kukicha
for a in actions
    switch a as v
        when gamepkg.AttackAction
            if not found or v.WillKill or v.Damage > best_damage
                best_damage = v.Damage
                best_attacker = v.AttackerID as int
                best_defender = v.DefenderID as int
                found = true
```

## The ladder

Your goal is to climb these rungs, each one beating the last:

1. **Random** — `strategy=random` behavior, reimplemented with
   `random.Int(0, len(actions))`.
2. **MarchBot** — always deploy the strongest reserve, always march
   (your chapters 4-6 code).
3. **Killer** — the chapter example: kill-first attacks.
4. **Aggressive-lite** — attacks, then march toward *objectives*
   (the crystal plus generators nobody holds), then deploy.
5. **Your own** — a strategy with a named personality and a weakness
   the next rung exploits.

## What the AI knows that you should

The production strategies live in `game/ai_strategy.kuki`. Read
`getObjectives`: it lists the crystal *and every generator that isn't
disabled* as a march target. That is why aggressive ends up on the
generators — not because a generator lowers the crystal requirement (it
doesn't), but because **holding one banks charge in its own right**:
+5 a turn, +10 for the Reactor, each with a buff on top. A strategy that
only ever marches on the crystal is leaving charge on the table.

A note on balance: the game's AI is deliberately modest, and so is a
pure MarchBot. Whether your Killer beats `aggressive` is not something
to assume — it is exercise 1.

## Your turn

1. Fight the ladder: run your chapter-9 example against `random`,
   then `aggressive`, then `defensive`. Record wins/losses and turn
   counts. (Run with `timeout 120` — aggressive games can run long.)
2. Add generator raids: when no attack is available, march toward the
   *nearest generator* instead of the crystal.
   `api.GeneratorPositions()` gives the four cells in G1-to-G4 order;
   pick the nearest with your `Distance` helper (for player 0 that is
   the first one, top-left). `api.Observe()` tells you which generators
   are already held.
3. Write a `Defender` that keeps two tokens on the crystal —
   `api.CrystalPosition()` — to charge it, and re-deploys to replace
   losses. Does it beat your Killer?
