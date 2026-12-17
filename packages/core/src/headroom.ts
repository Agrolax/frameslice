/**
 * Feedback on the frame budget, in the spirit of TCP's congestion window.
 *
 * The scheduler plans each batch against cost estimates. When those read high
 * (tile-based GPUs report time a pass spent waiting as GPU time), the budget
 * looks full when it is not, and jobs sit out frames that had room. The gate
 * watches what actually reaches the screen instead: while new pictures arrive
 * on time and the budget is still leaving jobs out, it lets the budget stretch
 * a little; as soon as a picture comes late it pulls the stretch back.
 *
 * With headroom the scheduler then runs what a plain loop would run, and it
 * only holds jobs back when frames really overrun.
 */
export interface HeadroomOptions {
  /** Largest stretch of the budget. Default 6. */
  max?: number;
  /** Stretch factor after a run of on-time frames. Default 1.25. */
  grow?: number;
  /** Factor applied on a late frame. Default 0.7. */
  shrink?: number;
  /** On-time pictures in a row before the budget may stretch. Default 12. */
  streak?: number;
  /** A gap longer than this many target frames is late. Default 1.5. */
  lateFactor?: number;
}

export class HeadroomGate {
  /** The current stretch: 1 means the budget as configured. */
  scale = 1;
  private readonly max: number;
  private readonly grow: number;
  private readonly shrink: number;
  private readonly need: number;
  private readonly lateFactor: number;
  private onTime = 0;
  private leftOut = false;
  private lastPicture = -1;

  constructor(opts: HeadroomOptions = {}) {
    this.max = opts.max ?? 6;
    this.grow = opts.grow ?? 1.25;
    this.shrink = opts.shrink ?? 0.7;
    this.need = opts.streak ?? 12;
    this.lateFactor = opts.lateFactor ?? 1.5;
  }

  reset(): void {
    this.scale = 1;
    this.onTime = 0;
    this.leftOut = false;
    this.lastPicture = -1;
  }

  /**
   * One display frame.
   * @param nowMs time of the frame
   * @param drew whether it put a new picture on screen
   * @param targetMs the frame time aimed for
   * @param budgetLeftJobsOut whether the budget left a job out this frame
   * @returns the new scale
   */
  observe(nowMs: number, drew: boolean, targetMs: number, budgetLeftJobsOut: boolean): number {
    if (budgetLeftJobsOut) this.leftOut = true;
    if (!drew) {
      // A frame with no new picture is no evidence of room, and if it
      // stretches the gap past late the next picture will say so.
      this.onTime = 0;
      return this.scale;
    }
    const gap = this.lastPicture >= 0 ? nowMs - this.lastPicture : targetMs;
    this.lastPicture = nowMs;
    if (gap > targetMs * this.lateFactor) {
      this.scale = Math.max(1, this.scale * this.shrink);
      this.onTime = 0;
      this.leftOut = false;
      return this.scale;
    }
    if (++this.onTime >= this.need) {
      if (this.leftOut) this.scale = Math.min(this.max, this.scale * this.grow);
      this.onTime = 0;
      this.leftOut = false;
    }
    return this.scale;
  }
}
