# Decisions

Batched questions for the owner. Nothing here blocks work: each item states the default I am
proceeding with. Answer inline (tick the box and write your call) whenever convenient.

## Open

- [ ] **D-001** Keep/revert rule interpretation (opened 2026-12-03T02:44Z). The brief says an iteration is kept
  only if invariants pass, budgets hold and the blind critic prefers it. Early builds cannot hold every
  absolute budget yet, so a literal reading would revert everything. **Default:** keep iff invariants
  pass, *no gate that passed in the last kept build regresses*, no budget gets worse by more than 5 %,
  and the critic prefers the new build blind. The DONE bar still requires every gate to pass
  absolutely on the signature shot plus 3 blind wins in a row.
- [ ] **D-002** Real-device GPU calibration (opened 2026-12-03T02:44Z). Budgets are *modelled*: SwiftShader time ×
  (calibrated SwiftShader GFLOPS ÷ assumed device GFLOPS: desktop 1000, phone 250). Please open
  `index.html?bench=1` on your desktop and a mid-range phone once the bench page lands, and paste the
  numbers here. **Default:** keep the conservative assumed figures.
- [ ] **D-003** Exposure philosophy (opened 2026-12-03T02:44Z). Light is physical everywhere (flux-conserving
  points, real luminances), and the camera's exposure is keyframed like a documentary auto-exposure
  (EV ≈ 31 for the cosmic web → −4 for a sunlit planet → +10 for the street at nautical twilight).
  Consequence: planets near the star read as points, the star blooms when exposed for them. **Default:**
  keep physical light; no fake brightening of the cosmic web beyond exposure.

## Closed

(none yet)
